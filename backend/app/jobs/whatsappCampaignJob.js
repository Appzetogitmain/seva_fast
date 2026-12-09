import WhatsAppCampaign from "../models/whatsappCampaign.js";
import { dispatchCampaign } from "../modules/whatsapp/whatsappCampaign.service.js";
import logger from "../services/logger.js";

export function isWhatsAppCampaignJobEnabled() {
  return String(process.env.WHATSAPP_CAMPAIGN_JOB_ENABLED ?? "true").toLowerCase() !== "false";
}

export function getWhatsAppCampaignJobInterval() {
  return parseInt(process.env.WHATSAPP_CAMPAIGN_JOB_INTERVAL_MS || "60000", 10);
}

/**
 * Campaigns dispatched per tick. Each one can send up to the daily cap, so
 * this bounds how much work a single tick takes on; the rest wait for the
 * next tick rather than piling into one very long run.
 */
export function getMaxCampaignsPerRun() {
  return Math.max(parseInt(process.env.WHATSAPP_CAMPAIGN_MAX_PER_RUN || "3", 10), 1);
}

export async function processScheduledWhatsAppCampaigns() {
  const now = new Date();

  /**
   * This job is the only dispatcher for both paths:
   *   - "scheduled" campaigns whose time has come, and
   *   - "immediate" campaigns, which the controller leaves as "draft" for us
   *     to claim on the next tick (it no longer sends inline).
   *
   * "draft" is only ever written for immediate campaigns, so there is no
   * saved-but-unsent draft to accidentally fire. The claim inside
   * dispatchCampaign is atomic, so overlapping ticks cannot double-send.
   */
  const dueCampaigns = await WhatsAppCampaign.find({
    $or: [
      { status: "scheduled", scheduleType: "scheduled", scheduledAt: { $lte: now } },
      { status: "draft", scheduleType: "immediate" },
    ],
  })
    .select("_id")
    .sort({ createdAt: 1 })
    .limit(getMaxCampaignsPerRun())
    .lean();

  let dispatched = 0;
  for (const campaign of dueCampaigns) {
    try {
      const result = await dispatchCampaign(campaign._id);
      if (result) dispatched += 1;
    } catch (error) {
      logger.error("Scheduled WhatsApp campaign dispatch failed", {
        campaignId: String(campaign._id),
        message: error.message,
      });
    }
  }

  if (dueCampaigns.length) {
    logger.info("WhatsApp campaign job completed", { due: dueCampaigns.length, dispatched });
  }

  return { due: dueCampaigns.length, dispatched };
}

export function getWhatsAppCampaignJobHandler() {
  return processScheduledWhatsAppCampaigns;
}

export default {
  isWhatsAppCampaignJobEnabled,
  getWhatsAppCampaignJobInterval,
  getMaxCampaignsPerRun,
  getWhatsAppCampaignJobHandler,
  processScheduledWhatsAppCampaigns,
};
