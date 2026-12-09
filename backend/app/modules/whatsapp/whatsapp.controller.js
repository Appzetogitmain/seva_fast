import handleResponse from "../../utils/helper.js";
import WhatsAppCampaign from "../../models/whatsappCampaign.js";
import WhatsAppMessage from "../../models/whatsappMessage.js";
import WhatsAppTemplate, { WHATSAPP_TEMPLATE_TYPES } from "../../models/whatsappTemplate.js";
import Customer from "../../models/customer.js";
import { createCampaignSchema, updateTemplateSchema, validateSchema } from "../../validation/whatsappValidation.js";
import { listEffectiveTemplates } from "./whatsapp.templates.js";
import {
  submitTemplateToMeta,
  submitAllTemplates,
  syncTemplatesFromMeta,
} from "./whatsapp.metaTemplates.js";
import {
  getWhatsAppConfig,
  isWhatsAppEnabled,
  canManageTemplates,
  isWebhookConfigured,
} from "../../config/whatsapp.js";
import { uploadToCloudinary } from "../../services/mediaService.js";

// ── Config status (admin) — never returns the API key ──────────────────────

export const getWhatsAppConfigStatus = async (req, res) => {
  try {
    const config = getWhatsAppConfig();
    return handleResponse(res, 200, "WhatsApp config status", {
      provider: "meta_cloud_api",
      enabled: isWhatsAppEnabled(),
      configured: Boolean(config),
      accessTokenSet: Boolean(config?.accessToken),
      phoneNumberId: config?.phoneNumberId || "",
      businessAccountId: config?.businessAccountId || "",
      canManageTemplates: canManageTemplates(),
      webhookConfigured: isWebhookConfigured(),
      graphVersion: config?.graphVersion || "",
      baseUrl: config?.baseUrl || "",
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

// ── Campaigns (admin) ──────────────────────────────────────────────────────

export const createCampaign = async (req, res) => {
  try {
    const payload = validateSchema(createCampaignSchema, req.body);

    if (payload.audienceType === "selected") {
      const validCount = await Customer.countDocuments({ _id: { $in: payload.targetCustomerIds } });
      if (validCount !== payload.targetCustomerIds.length) {
        return handleResponse(res, 400, "One or more selected customers were not found");
      }
    }

    const campaign = await WhatsAppCampaign.create({
      ...payload,
      status: payload.scheduleType === "scheduled" ? "scheduled" : "draft",
      createdBy: req.user?.id || null,
    });

    /**
     * Immediate campaigns are NOT dispatched inline here. A bulk send walks
     * the whole customer table and can run for minutes; doing that in the
     * API process ties its lifetime to this request's process and loses the
     * run on a deploy or restart mid-send.
     *
     * Instead the campaign row itself is the queue: it stays "draft" with
     * scheduleType "immediate", and whatsappCampaignJob — which runs in the
     * scheduler process — claims it on its next tick (default 60s) via the
     * same atomic draft->sending transition used by scheduled campaigns.
     * That gives one dispatch path, crash recovery for free, and keeps long
     * sends off the request-serving process.
     */
    return handleResponse(
      res,
      201,
      payload.scheduleType === "immediate"
        ? "Campaign created and queued for sending"
        : "Campaign scheduled",
      campaign,
    );
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/**
 * POST /api/admin/whatsapp/campaigns/upload-image (admin only)
 * Uploads a campaign offer image to Cloudinary. Returns the public URL to be
 * passed as `imageUrl` when creating a campaign with contentType "image".
 * Request: multipart/form-data with field "image".
 */
export const uploadCampaignImage = async (req, res) => {
  try {
    if (!req.file) {
      return handleResponse(res, 400, "An image file is required");
    }

    const url = await uploadToCloudinary(req.file.buffer, "whatsapp-campaigns", {
      mimeType: req.file.mimetype,
      resourceType: "image",
    });

    return handleResponse(res, 200, "Image uploaded", { url });
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

export const listCampaigns = async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const filter = {};
    if (req.query.status) filter.status = req.query.status;

    const [items, total] = await Promise.all([
      WhatsAppCampaign.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      WhatsAppCampaign.countDocuments(filter),
    ]);

    return handleResponse(res, 200, "Campaigns fetched", { items, total, page, limit });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const getCampaign = async (req, res) => {
  try {
    const campaign = await WhatsAppCampaign.findById(req.params.id).lean();
    if (!campaign) return handleResponse(res, 404, "Campaign not found");
    return handleResponse(res, 200, "Campaign fetched", campaign);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const cancelCampaign = async (req, res) => {
  try {
    const campaign = await WhatsAppCampaign.findOneAndUpdate(
      { _id: req.params.id, status: "scheduled" },
      { $set: { status: "cancelled" } },
      { new: true },
    );
    if (!campaign) {
      return handleResponse(res, 400, "Only scheduled campaigns that have not been sent yet can be cancelled");
    }
    return handleResponse(res, 200, "Campaign cancelled", campaign);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const getCampaignMessages = async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);

    const filter = { relatedCampaign: req.params.id };
    const [items, total] = await Promise.all([
      WhatsAppMessage.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate("customer", "name phone")
        .lean(),
      WhatsAppMessage.countDocuments(filter),
    ]);

    return handleResponse(res, 200, "Campaign messages fetched", { items, total, page, limit });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

// ── Message templates (admin) ───────────────────────────────────────────────
// Source of truth for the 5 automated event templates (order lifecycle +
// birthday). The dispatcher (whatsapp.templates.js) reads this same
// collection first, falling back to env vars / hardcoded defaults if a row
// doesn't exist yet — so editing here takes effect immediately, no redeploy.

export const listWhatsAppTemplates = async (req, res) => {
  try {
    const templates = await listEffectiveTemplates();
    return handleResponse(res, 200, "WhatsApp templates fetched", templates);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const updateWhatsAppTemplate = async (req, res) => {
  try {
    const { messageType } = req.params;
    if (!WHATSAPP_TEMPLATE_TYPES.includes(messageType)) {
      return handleResponse(res, 400, "Unknown template type");
    }
    const payload = validateSchema(updateTemplateSchema, req.body);

    // Meta approves the exact body text, so this only saves a DRAFT. It has
    // no effect on what customers receive until it is submitted and approved
    // (POST /templates/:messageType/submit, then /templates/sync).
    const template = await WhatsAppTemplate.findOneAndUpdate(
      { messageType },
      { $set: { text: payload.text, updatedBy: req.user?.id || null, metaStatus: "NOT_SUBMITTED" } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );

    return handleResponse(
      res,
      200,
      "Draft saved. Submit it to Meta for approval before it goes live.",
      template,
    );
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

export const resetWhatsAppTemplate = async (req, res) => {
  try {
    const { messageType } = req.params;
    if (!WHATSAPP_TEMPLATE_TYPES.includes(messageType)) {
      return handleResponse(res, 400, "Unknown template type");
    }
    await WhatsAppTemplate.deleteOne({ messageType });
    return handleResponse(res, 200, "Template reset to default");
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/** Submits one template's draft to Meta for approval. */
export const submitTemplate = async (req, res) => {
  try {
    const { messageType } = req.params;
    if (!WHATSAPP_TEMPLATE_TYPES.includes(messageType)) {
      return handleResponse(res, 400, "Unknown template type");
    }
    const result = await submitTemplateToMeta(messageType, {
      language: req.body?.language || "en",
    });
    return handleResponse(res, 200, "Template submitted to Meta for approval", result);
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/** Bootstrap: submits every template Meta does not already have. */
export const submitAllTemplatesToMeta = async (req, res) => {
  try {
    const results = await submitAllTemplates({ language: req.body?.language || "en" });
    return handleResponse(res, 200, "Templates submitted to Meta", results);
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/**
 * Pulls approval state back from Meta. Approved drafts are promoted to
 * approvedText here — this is the call that makes new copy go live.
 */
export const syncTemplates = async (req, res) => {
  try {
    const results = await syncTemplatesFromMeta();
    return handleResponse(res, 200, "Templates synced from Meta", results);
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

// ── Message tracking (admin) ───────────────────────────────────────────────

export const listWhatsAppMessages = async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.messageType) filter.messageType = req.query.messageType;
    if (req.query.customerId) filter.customer = req.query.customerId;
    if (req.query.orderId) filter.relatedOrder = req.query.orderId;

    const [items, total] = await Promise.all([
      WhatsAppMessage.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate("customer", "name phone")
        .lean(),
      WhatsAppMessage.countDocuments(filter),
    ]);

    return handleResponse(res, 200, "WhatsApp messages fetched", { items, total, page, limit });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export default {
  getWhatsAppConfigStatus,
  uploadCampaignImage,
  createCampaign,
  listCampaigns,
  getCampaign,
  cancelCampaign,
  getCampaignMessages,
  listWhatsAppTemplates,
  updateWhatsAppTemplate,
  resetWhatsAppTemplate,
  submitTemplate,
  submitAllTemplatesToMeta,
  syncTemplates,
  listWhatsAppMessages,
};
