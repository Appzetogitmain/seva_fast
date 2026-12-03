import axios from "axios";
import { getWhatsAppConfig } from "../../config/whatsapp.js";
import { maskPhone } from "../../utils/phone.js";
import logger from "../../services/logger.js";

/**
 * Meta WhatsApp Cloud API client.
 *
 * Unlike the device/QR gateway this replaced, Meta only permits free-form
 * text inside a 24-hour window opened by the customer messaging us first.
 * Every business-initiated message (every automated notification and every
 * campaign this app sends) MUST therefore go through sendWhatsAppTemplateMessage
 * with a template Meta has already approved.
 *
 * sendWhatsAppTextMessage is retained ONLY for replying inside that 24h
 * window; it is not used by the dispatcher and will be rejected by Meta
 * (error 131047) if called outside a live customer-service window.
 */

// Meta expects the destination in international format without a leading
// '+' (our numbers are normalized to E.164 upstream).
function toMetaPhone(e164Phone) {
  return String(e164Phone || "").replace(/^\+/, "");
}

function requireConfig() {
  const config = getWhatsAppConfig();
  if (!config) {
    const error = new Error("WhatsApp is not configured");
    error.statusCode = 500;
    error.code = "WHATSAPP_NOT_CONFIGURED";
    throw error;
  }
  return config;
}

function messagesUrl(config) {
  return `${config.baseUrl}/${config.phoneNumberId}/messages`;
}

/**
 * Meta error codes that mean "this will succeed if tried again later"
 * (throttling / transient upstream), as opposed to a permanent rejection
 * like an invalid number or an unapproved template.
 */
const RETRYABLE_META_CODES = new Set([
  4,      // application request limit reached
  80007,  // rate limit hit
  130429, // cloud API message throughput limit
  131048, // spam rate limit hit
  131056, // pair rate limit hit
  133016, // temporarily blocked for throughput
  1,      // unknown/internal
  2,      // temporary service unavailable
]);

/**
 * Meta signals failure with a real HTTP 4xx/5xx and a structured
 * error object, unlike the device gateway's always-200-check-the-body
 * contract. Surface the numeric code so callers can distinguish a
 * throttle (retry later) from a permanent rejection (mark failed).
 */
function mapMetaError(error) {
  const metaError = error.response?.data?.error;
  const message = metaError
    ? `${metaError.message}${metaError.error_data?.details ? ` — ${metaError.error_data.details}` : ""}`
    : error.message || "WhatsApp send failed";

  const mapped = new Error(message);
  mapped.statusCode = error.response ? 502 : 500;
  mapped.metaCode = metaError?.code ?? null;
  mapped.metaSubcode = metaError?.error_subcode ?? null;
  mapped.retryable = RETRYABLE_META_CODES.has(metaError?.code) || !error.response;
  return mapped;
}

function extractResult(response) {
  const data = response.data || {};
  const contact = Array.isArray(data.contacts) ? data.contacts[0] : null;
  const message = Array.isArray(data.messages) ? data.messages[0] : null;

  return {
    success: true,
    // Meta's wamid — the key the status webhook later reports delivery/read against.
    waMessageId: message?.id || "",
    ackStatus: message?.message_status || "accepted",
    waId: contact?.wa_id || "",
    raw: data,
  };
}

async function postToMeta(config, payload, context) {
  try {
    const response = await axios.post(messagesUrl(config), payload, {
      timeout: config.timeoutMs,
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        "Content-Type": "application/json",
      },
    });
    return extractResult(response);
  } catch (error) {
    const mapped = error.statusCode ? error : mapMetaError(error);
    logger.error(`WhatsApp ${context} send failed`, {
      to: maskPhone(payload.to),
      metaCode: mapped.metaCode,
      retryable: mapped.retryable,
      message: mapped.message,
    });
    throw mapped;
  }
}

/**
 * Sends an approved Meta template. `components` is Meta's own component
 * array (built by whatsapp.templates.js) — header media, body parameters
 * and any button parameters, in Meta's positional order.
 */
export async function sendWhatsAppTemplateMessage({ to, templateName, languageCode, components = [] }) {
  const config = requireConfig();

  if (!templateName) {
    const error = new Error("WhatsApp template name is required");
    error.statusCode = 400;
    throw error;
  }

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: toMetaPhone(to),
    type: "template",
    template: {
      name: templateName,
      language: { code: languageCode || config.defaultLanguage },
      ...(components.length ? { components } : {}),
    },
  };

  const result = await postToMeta(config, payload, `template "${templateName}"`);
  return { ...result, templateName, languageCode: languageCode || config.defaultLanguage };
}

/**
 * Free-form text. ONLY valid inside a 24-hour customer-service window
 * (i.e. replying to a customer who messaged us). Business-initiated sends
 * must use sendWhatsAppTemplateMessage instead.
 */
export async function sendWhatsAppTextMessage({ to, message, previewUrl = false }) {
  const config = requireConfig();

  if (!message || !String(message).trim()) {
    const error = new Error("WhatsApp message text is required");
    error.statusCode = 400;
    throw error;
  }

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: toMetaPhone(to),
    type: "text",
    text: { preview_url: Boolean(previewUrl), body: String(message) },
  };

  return postToMeta(config, payload, "text");
}

/**
 * Free-form image with optional caption. Same 24-hour-window restriction
 * as sendWhatsAppTextMessage — campaigns use an IMAGE-header template.
 */
export async function sendWhatsAppImageMessage({ to, imageUrl, caption = "" }) {
  const config = requireConfig();

  const url = String(imageUrl || "").trim();
  if (!url) {
    const error = new Error("WhatsApp image URL is required");
    error.statusCode = 400;
    throw error;
  }

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: toMetaPhone(to),
    type: "image",
    image: { link: url, ...(caption ? { caption: String(caption) } : {}) },
  };

  return postToMeta(config, payload, "image");
}

/** Marks an inbound customer message as read (blue ticks). Best effort. */
export async function markMessageAsRead(waMessageId) {
  const config = getWhatsAppConfig();
  if (!config || !waMessageId) return false;

  try {
    await axios.post(
      messagesUrl(config),
      { messaging_product: "whatsapp", status: "read", message_id: waMessageId },
      {
        timeout: config.timeoutMs,
        headers: { Authorization: `Bearer ${config.accessToken}`, "Content-Type": "application/json" },
      },
    );
    return true;
  } catch (error) {
    logger.warn("Failed to mark WhatsApp message as read", { message: error.message });
    return false;
  }
}

export default {
  sendWhatsAppTemplateMessage,
  sendWhatsAppTextMessage,
  sendWhatsAppImageMessage,
  markMessageAsRead,
};
