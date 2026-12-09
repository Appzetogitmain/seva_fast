import Customer from "../../models/customer.js";
import WhatsAppCampaign from "../../models/whatsappCampaign.js";
import WhatsAppMessage from "../../models/whatsappMessage.js";
import { isValidE164Phone, normalizePhoneNumber, maskPhone } from "../../utils/phone.js";
import { sendWhatsAppTemplateMessage } from "./whatsapp.service.js";
import { getWhatsAppConfig, requireApprovedTemplate } from "../../config/whatsapp.js";
import { buildTemplateComponents, resolveCampaignMessageType } from "./whatsapp.templates.js";
import logger from "../../services/logger.js";

/**
 * Meta caps how many unique customers a number may message per rolling 24h
 * (the messaging limit tier — a new number starts at 250 and is raised by
 * Meta as it builds quality history). Exceeding it fails every remaining
 * send, so a campaign larger than the cap is sent in daily slices: each run
 * sends up to the cap, then reschedules itself for the next day. The unique
 * dedupeKey means already-contacted recipients are skipped on the next pass,
 * so slicing needs no cursor of its own.
 */
function getDailyCap() {
  return Math.max(parseInt(process.env.WHATSAPP_CAMPAIGN_DAILY_CAP || "250", 10), 1);
}

/** Small gap between sends to stay under Meta's throughput ceiling. */
function getSendDelayMs() {
  return Math.max(parseInt(process.env.WHATSAPP_CAMPAIGN_SEND_DELAY_MS || "120", 10), 0);
}

const sleep = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

/** How many recipient docs to pull from Mongo per cursor batch. */
function getRecipientBatchSize() {
  return Math.min(Math.max(parseInt(process.env.WHATSAPP_CAMPAIGN_BATCH_SIZE || "500", 10), 1), 5000);
}

function buildRecipientFilter(campaign) {
  if (campaign.audienceType === "selected") {
    if (!campaign.targetCustomerIds?.length) return null;
    return { _id: { $in: campaign.targetCustomerIds }, isActive: true };
  }
  return { role: "user", isActive: true, isVerified: true };
}

/**
 * Total audience size, counted in Mongo rather than by measuring an
 * in-memory array, so stats never require holding the list.
 */
async function countRecipients(campaign) {
  const filter = buildRecipientFilter(campaign);
  if (!filter) return 0;
  return Customer.countDocuments(filter);
}

/**
 * Streams the audience from Mongo one batch at a time via a cursor.
 *
 * The previous implementation did Customer.find(...).lean() and held EVERY
 * matching customer in a single array, so peak memory grew with the customer
 * table — a few hundred thousand customers was enough to OOM the process.
 * A cursor keeps resident memory flat (one batch) regardless of audience
 * size, and because the daily cap usually stops the run early, we also stop
 * reading early instead of having paid to load the whole list up front.
 *
 * Sorted by _id so each daily slice walks the audience in a stable order;
 * the unique dedupeKey index is what actually prevents re-sends, so no
 * cursor position needs to be persisted between runs.
 */
async function forEachRecipientBatch(campaign, handleBatch) {
  const filter = buildRecipientFilter(campaign);
  if (!filter) return;

  const batchSize = getRecipientBatchSize();
  const cursor = Customer.find(filter)
    .select("_id name phone")
    .sort({ _id: 1 })
    .lean()
    .batchSize(batchSize)
    .cursor();

  let batch = [];
  try {
    for await (const doc of cursor) {
      batch.push(doc);
      if (batch.length >= batchSize) {
        const shouldContinue = await handleBatch(batch);
        batch = [];
        if (shouldContinue === false) return;
      }
    }
    if (batch.length) {
      await handleBatch(batch);
    }
  } finally {
    // Release the server-side cursor promptly on early exit (cap reached,
    // throttle, or a thrown error) instead of waiting for it to time out.
    await cursor.close().catch(() => {});
  }
}

/**
 * Returns one of: "sent" | "failed" | "skipped" | "throttled".
 * "throttled" aborts the run and reschedules — Meta is telling us the
 * number has hit its limit, so continuing would just burn the rest of the
 * list into failures.
 */
async function sendToRecipient(campaign, recipient, messageType) {
  const phone = normalizePhoneNumber(recipient.phone);

  if (!isValidE164Phone(phone)) {
    return "skipped";
  }

  const dedupeKey = `campaign:${campaign._id}:${recipient._id}`;
  let record;
  try {
    record = await WhatsAppMessage.create({
      customer: recipient._id,
      phone,
      messageType,
      relatedCampaign: campaign._id,
      dedupeKey,
      status: "queued",
    });
  } catch (error) {
    if (error?.code === 11000) {
      // Already sent to this recipient for this campaign — skip, never resend.
      return "skipped";
    }
    logger.error("Failed to create WhatsApp campaign message record", {
      campaignId: String(campaign._id),
      message: error.message,
    });
    return "failed";
  }

  if (!getWhatsAppConfig()) {
    await WhatsAppMessage.updateOne(
      { _id: record._id },
      { $set: { status: "failed", failureReason: "WhatsApp is not configured" } },
    );
    return "failed";
  }

  const built = await buildTemplateComponents(
    messageType,
    { name: recipient.name || "there", message: campaign.message },
    { imageUrl: campaign.imageUrl },
  );

  if (!built) {
    await WhatsAppMessage.updateOne(
      { _id: record._id },
      { $set: { status: "failed", failureReason: "No approved campaign template available" } },
    );
    return "failed";
  }

  if (!built.approved && requireApprovedTemplate()) {
    await WhatsAppMessage.updateOne(
      { _id: record._id },
      {
        $set: {
          status: "failed",
          failureReason: `Meta has not approved template "${built.templateName}" yet (${built.metaStatus}).`,
        },
      },
    );
    return "failed";
  }

  try {
    const result = await sendWhatsAppTemplateMessage({
      to: phone,
      templateName: built.templateName,
      languageCode: built.languageCode,
      components: built.components,
    });

    await WhatsAppMessage.updateOne(
      { _id: record._id },
      {
        $set: {
          status: "sent",
          waMessageId: result.waMessageId,
          templateName: built.templateName,
          languageCode: built.languageCode,
          renderedText: built.renderedText,
          sentAt: new Date(),
        },
      },
    );
    return "sent";
  } catch (error) {
    await WhatsAppMessage.updateOne(
      { _id: record._id },
      {
        $set: {
          status: "failed",
          failureReason: error.message,
          templateName: built.templateName,
          metaErrorCode: error.metaCode || null,
        },
      },
    );
    logger.error("WhatsApp campaign message send failed", {
      campaignId: String(campaign._id),
      phone: maskPhone(phone),
      metaCode: error.metaCode,
      message: error.message,
    });

    // Reset the row so the next daily slice retries this recipient rather
    // than the dedupe key locking in a throttle-induced failure.
    if (error.retryable) {
      await WhatsAppMessage.deleteOne({ _id: record._id });
      return "throttled";
    }
    return "failed";
  }
}

/**
 * Atomically claims the campaign (draft/scheduled -> sending) before doing
 * any work. If two triggers race (e.g. the immediate-send call right after
 * creation and a scheduler tick), only one wins the claim — the other is a
 * silent no-op — so a campaign can never be sent twice.
 */
export async function dispatchCampaign(campaignId) {
  const campaign = await WhatsAppCampaign.findOneAndUpdate(
    { _id: campaignId, status: { $in: ["draft", "scheduled"] } },
    { $set: { status: "sending", dispatchedAt: new Date() } },
    { new: true },
  );

  if (!campaign) {
    return null;
  }

  // Prefers the v2 (short-wrapper) template, falling back to v1 while Meta
  // still has v2 under review, so a pending template never blocks a send.
  const hasImage = campaign.contentType === "image" && Boolean(campaign.imageUrl);
  const messageType = await resolveCampaignMessageType(hasImage);

  try {
    const totalRecipientCount = await countRecipients(campaign);
    const cap = getDailyCap();
    const delayMs = getSendDelayMs();

    let sent = 0;
    let failed = 0;
    let skipped = 0;
    let throttled = false;
    let processed = 0;
    let stoppedEarly = false;

    // Consume the audience in cursor batches. Returning false from the batch
    // handler stops the cursor, so hitting the cap or a Meta throttle costs
    // nothing for the untouched remainder of the list.
    await forEachRecipientBatch(campaign, async (batch) => {
      for (const recipient of batch) {
        if (sent >= cap) {
          stoppedEarly = true;
          return false;
        }

        const outcome = await sendToRecipient(campaign, recipient, messageType);
        processed += 1;

        if (outcome === "sent") {
          sent += 1;
          await sleep(delayMs);
        } else if (outcome === "failed") {
          failed += 1;
        } else if (outcome === "throttled") {
          throttled = true;
          stoppedEarly = true;
          logger.warn("WhatsApp campaign throttled by Meta, rescheduling remainder", {
            campaignId: String(campaign._id),
            sentThisRun: sent,
            processedThisRun: processed,
          });
          return false;
        } else {
          skipped += 1;
        }
      }
      return true;
    });

    const remaining = stoppedEarly ? Math.max(totalRecipientCount - processed, 0) : 0;

    // More recipients than today's allowance: park the campaign back in
    // "scheduled" for tomorrow. The job picks it up and the dedupe index
    // makes the next run resume exactly where this one stopped.
    if (remaining > 0) {
      const nextRun = new Date(Date.now() + 24 * 60 * 60 * 1000);
      await WhatsAppCampaign.updateOne(
        { _id: campaign._id },
        {
          $set: {
            status: "scheduled",
            scheduleType: "scheduled",
            scheduledAt: nextRun,
            failureReason: throttled
              ? "Paused: Meta messaging limit reached, resuming next run"
              : "Paused: daily messaging cap reached, resuming next run",
            "stats.totalRecipients": totalRecipientCount,
          },
          $inc: {
            "stats.sent": sent,
            "stats.failed": failed,
            "stats.skipped": skipped,
          },
        },
      );
      return { totalRecipients: totalRecipientCount, sent, failed, skipped, remaining, resumesAt: nextRun };
    }

    const totalSent = (campaign.stats?.sent || 0) + sent;
    const finalStatus = totalRecipientCount === 0 ? "failed" : totalSent > 0 ? "sent" : "failed";

    await WhatsAppCampaign.updateOne(
      { _id: campaign._id },
      {
        $set: {
          status: finalStatus,
          completedAt: new Date(),
          failureReason: totalRecipientCount === 0 ? "No eligible recipients found" : "",
          "stats.totalRecipients": totalRecipientCount,
        },
        $inc: {
          "stats.sent": sent,
          "stats.failed": failed,
          "stats.skipped": skipped,
        },
      },
    );

    return { totalRecipients: totalRecipientCount, sent, failed, skipped, remaining: 0 };
  } catch (error) {
    await WhatsAppCampaign.updateOne(
      { _id: campaign._id },
      { $set: { status: "failed", failureReason: error.message, completedAt: new Date() } },
    );
    logger.error("WhatsApp campaign dispatch failed", {
      campaignId: String(campaignId),
      message: error.message,
    });
    throw error;
  }
}

export default { dispatchCampaign };
