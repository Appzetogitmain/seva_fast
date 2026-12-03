import crypto from "crypto";
import WhatsAppMessage from "../../models/whatsappMessage.js";
import { getWhatsAppConfig } from "../../config/whatsapp.js";
import logger from "../../services/logger.js";

/**
 * Meta status webhook.
 *
 * This is the only way delivery/read state ever reaches us — the send call
 * returns just a wamid, and everything after that (delivered, read, failed
 * at the carrier) arrives here asynchronously. The WhatsAppMessage model has
 * always had deliveredAt/readAt fields; under the previous device gateway
 * nothing populated them.
 *
 * Mounted OUTSIDE the admin router: Meta calls it unauthenticated, so the
 * X-Hub-Signature-256 HMAC is the only thing standing between this endpoint
 * and forged status updates.
 */

const META_STATUS_TO_LOCAL = {
  sent: "sent",
  delivered: "delivered",
  read: "read",
  failed: "failed",
};

const STATUS_TIMESTAMP_FIELD = {
  sent: "sentAt",
  delivered: "deliveredAt",
  read: "readAt",
};

// Never move a message backwards: Meta does not guarantee ordering, so a
// late "sent" callback must not undo an already-recorded "read".
const STATUS_RANK = { queued: 0, sent: 1, delivered: 2, read: 3, failed: 1 };

/**
 * Timing-safe HMAC check over the RAW request body. express.raw must be
 * mounted for this path — a re-serialized JSON body will not match the
 * signature Meta computed over the original bytes.
 */
export function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  if (!signatureHeader || !appSecret || !rawBody) return false;

  const expected = `sha256=${crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
  const received = String(signatureHeader);

  const expectedBuf = Buffer.from(expected, "utf8");
  const receivedBuf = Buffer.from(received, "utf8");
  if (expectedBuf.length !== receivedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

/** GET handshake — Meta calls this once when the webhook URL is saved. */
export const verifyWhatsAppWebhook = (req, res) => {
  const config = getWhatsAppConfig();
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (!config?.webhookVerifyToken) {
    logger.error("WhatsApp webhook verification attempted but META_WA_WEBHOOK_VERIFY_TOKEN is not set");
    return res.sendStatus(500);
  }

  if (mode === "subscribe" && token === config.webhookVerifyToken) {
    logger.info("WhatsApp webhook verified by Meta");
    return res.status(200).send(challenge);
  }

  logger.warn("WhatsApp webhook verification rejected", { mode });
  return res.sendStatus(403);
};

async function applyStatusUpdate(status) {
  const waMessageId = status.id;
  const localStatus = META_STATUS_TO_LOCAL[status.status];
  if (!waMessageId || !localStatus) return;

  const record = await WhatsAppMessage.findOne({ waMessageId }).select("status").lean();
  if (!record) return;

  // Ignore out-of-order callbacks that would regress the status.
  if ((STATUS_RANK[localStatus] ?? 0) < (STATUS_RANK[record.status] ?? 0)) return;

  const update = { status: localStatus };

  const timestampField = STATUS_TIMESTAMP_FIELD[status.status];
  if (timestampField) {
    update[timestampField] = status.timestamp
      ? new Date(Number(status.timestamp) * 1000)
      : new Date();
  }

  if (status.status === "failed") {
    const err = Array.isArray(status.errors) ? status.errors[0] : null;
    update.failureReason = err?.title
      ? `${err.title}${err.error_data?.details ? ` — ${err.error_data.details}` : ""}`
      : "Delivery failed";
    update.metaErrorCode = err?.code ?? null;
  }

  if (status.conversation?.origin?.type) {
    update.conversationCategory = status.conversation.origin.type;
  }

  await WhatsAppMessage.updateOne({ waMessageId }, { $set: update });
}

/**
 * POST handler. Always answers 200 quickly — Meta retries with backoff on
 * any non-2xx and will eventually disable a webhook that keeps erroring, so
 * a bug in our own processing must not cost us the subscription.
 */
export const handleWhatsAppWebhook = async (req, res) => {
  const config = getWhatsAppConfig();

  if (!config?.appSecret) {
    logger.error("WhatsApp webhook received but META_WA_APP_SECRET is not set");
    return res.sendStatus(500);
  }

  // express.raw gives a Buffer; fall back to a re-serialized body only if
  // some other parser got there first (signature will then likely fail).
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));

  if (!verifyMetaSignature(rawBody, req.get("x-hub-signature-256"), config.appSecret)) {
    logger.warn("WhatsApp webhook rejected: invalid signature");
    return res.sendStatus(401);
  }

  res.sendStatus(200);

  let payload;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch (error) {
    logger.error("WhatsApp webhook payload was not valid JSON", { message: error.message });
    return undefined;
  }

  try {
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        for (const status of value.statuses || []) {
          await applyStatusUpdate(status);
        }
      }
    }
  } catch (error) {
    logger.error("Failed to process WhatsApp webhook", { message: error.message });
  }

  return undefined;
};

export default { verifyWhatsAppWebhook, handleWhatsAppWebhook, verifyMetaSignature };
