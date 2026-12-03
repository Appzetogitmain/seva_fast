import axios from "axios";
import WhatsAppTemplate from "../../models/whatsappTemplate.js";
import { getWhatsAppConfig } from "../../config/whatsapp.js";
import {
  TEMPLATE_MAP,
  extractPlaceholders,
  toMetaBody,
  exampleValuesFor,
  getMetaTemplateName,
  getTemplateForType,
} from "./whatsapp.templates.js";
import { getSampleHeaderHandle } from "./whatsapp.mediaUpload.js";
import logger from "../../services/logger.js";

/**
 * Template lifecycle against Meta's WABA message_templates edge.
 *
 * Meta approves the exact body text, so our locally-authored copy is only a
 * draft until submitted and approved here. Approval is asynchronous (minutes
 * to ~24h), which is why syncTemplatesFromMeta() exists — it pulls the
 * current review state back and promotes approved copy into approvedText,
 * the only field the dispatcher will send.
 */

function requireTemplateConfig() {
  const config = getWhatsAppConfig();
  if (!config) {
    const error = new Error("WhatsApp is not configured");
    error.statusCode = 500;
    throw error;
  }
  if (!config.businessAccountId) {
    const error = new Error(
      "META_WA_BUSINESS_ACCOUNT_ID is required for template management",
    );
    error.statusCode = 500;
    throw error;
  }
  return config;
}

function templatesUrl(config) {
  return `${config.baseUrl}/${config.businessAccountId}/message_templates`;
}

function authHeaders(config) {
  return { Authorization: `Bearer ${config.accessToken}`, "Content-Type": "application/json" };
}

function mapError(error, fallback) {
  const metaError = error.response?.data?.error;
  const mapped = new Error(metaError?.error_user_msg || metaError?.message || error.message || fallback);
  mapped.statusCode = error.response?.status === 400 ? 400 : 502;
  mapped.metaCode = metaError?.code ?? null;
  return mapped;
}

/**
 * Builds Meta's component array for submission from our named-placeholder
 * draft. The placeholder order here is the same order buildTemplateComponents()
 * uses at send time, so {{1}} always receives the right value.
 */
export async function buildSubmissionComponents(messageType, text) {
  const entry = TEMPLATE_MAP[messageType];
  const placeholders = extractPlaceholders(text);
  const components = [];

  if (entry?.hasImageHeader) {
    // Meta requires a resumable-upload handle here, not an image URL.
    components.push({
      type: "HEADER",
      format: "IMAGE",
      example: { header_handle: [await getSampleHeaderHandle()] },
    });
  }

  const body = { type: "BODY", text: toMetaBody(text, placeholders) };
  if (placeholders.length) {
    body.example = { body_text: [exampleValuesFor(placeholders)] };
  }
  components.push(body);

  // Meta requires marketing messages to offer an opt-out path.
  if (entry?.category === "MARKETING") {
    components.push({ type: "FOOTER", text: "Reply STOP to opt out" });
  }

  return components;
}

/** Submits (or resubmits) one message type's draft to Meta for approval. */
export async function submitTemplateToMeta(messageType, { language = "en" } = {}) {
  const config = requireTemplateConfig();
  const entry = TEMPLATE_MAP[messageType];
  if (!entry) {
    const error = new Error(`Unknown WhatsApp message type: ${messageType}`);
    error.statusCode = 400;
    throw error;
  }

  const row = await WhatsAppTemplate.findOne({ messageType }).lean();
  const text = row?.text || (await getTemplateForType(messageType));
  const name = getMetaTemplateName(messageType);

  const payload = {
    name,
    language,
    category: entry.category,
    components: await buildSubmissionComponents(messageType, text),
  };

  let result;
  try {
    const response = await axios.post(templatesUrl(config), payload, {
      timeout: config.timeoutMs,
      headers: authHeaders(config),
    });
    result = response.data || {};
  } catch (error) {
    const mapped = mapError(error, "Template submission failed");

    // Meta reports an existing template two different ways depending on
    // whether the name or the name+language pair already exists. Both mean
    // "nothing to do", so re-running the bootstrap stays safe and quiet —
    // the sync afterwards pulls the real state.
    const alreadyPresent =
      mapped.metaCode === 2388023 ||
      /already exists/i.test(mapped.message) ||
      /already\s+\w+\s+content for this template/i.test(mapped.message);

    // A category mismatch means Meta auto-recategorized the template on
    // approval (it does this for anything it judges non-transactional).
    // Surface it as actionable rather than a bare API error.
    const categoryMismatch = /category\s+\w+\s+doesn.t match/i.test(mapped.message);
    if (categoryMismatch) {
      const actual = /already associated with this template,\s*(\w+)/i.exec(mapped.message)?.[1];
      logger.warn("WhatsApp template category differs from Meta's", {
        messageType,
        name,
        ours: entry.category,
        meta: actual || "unknown",
      });
      const err = new Error(
        `Meta has this template as ${actual || "a different category"}, not ${entry.category}. ` +
          `Update category for "${messageType}" in whatsapp.templates.js to match, or delete the template at Meta and resubmit.`,
      );
      err.statusCode = 400;
      throw err;
    }

    if (alreadyPresent) {
      logger.info("WhatsApp template already present at Meta, skipping create", { messageType, name });
      await WhatsAppTemplate.updateOne(
        { messageType },
        { $set: { metaTemplateName: name, metaCategory: entry.category, metaLanguage: language }, $setOnInsert: { text } },
        { upsert: true, setDefaultsOnInsert: true },
      );
      return { messageType, name, status: "EXISTS", skipped: true };
    }
    logger.error("WhatsApp template submission failed", { messageType, name, message: mapped.message });
    throw mapped;
  }

  await WhatsAppTemplate.updateOne(
    { messageType },
    {
      $set: {
        text,
        metaTemplateId: result.id || "",
        metaTemplateName: name,
        metaLanguage: language,
        metaCategory: result.category || entry.category,
        metaStatus: result.status || "PENDING",
        metaRejectedReason: "",
        submittedAt: new Date(),
      },
    },
    { upsert: true, setDefaultsOnInsert: true },
  );

  logger.info("WhatsApp template submitted to Meta", { messageType, name, status: result.status });
  return { messageType, name, status: result.status || "PENDING", id: result.id || "" };
}

/** Submits every template that is not already APPROVED at Meta. */
export async function submitAllTemplates({ language = "en" } = {}) {
  const results = [];
  for (const messageType of Object.keys(TEMPLATE_MAP)) {
    try {
      results.push(await submitTemplateToMeta(messageType, { language }));
    } catch (error) {
      results.push({ messageType, error: error.message });
    }
  }
  return results;
}

export async function fetchMetaTemplates() {
  const config = requireTemplateConfig();
  try {
    const response = await axios.get(templatesUrl(config), {
      timeout: config.timeoutMs,
      headers: authHeaders(config),
      params: { fields: "id,name,status,category,language,components,rejected_reason", limit: 100 },
    });
    return response.data?.data || [];
  } catch (error) {
    throw mapError(error, "Failed to fetch templates from Meta");
  }
}

/**
 * Pulls current review state from Meta into our rows. When a template is
 * APPROVED, the submitted draft is promoted into approvedText — the moment
 * the dispatcher starts using the new copy.
 */
export async function syncTemplatesFromMeta() {
  const remote = await fetchMetaTemplates();
  const byName = new Map(remote.map((t) => [t.name, t]));
  const synced = [];

  for (const [messageType, entry] of Object.entries(TEMPLATE_MAP)) {
    const name = getMetaTemplateName(messageType);
    const match = byName.get(name);
    if (!match) {
      synced.push({ messageType, name, status: "NOT_SUBMITTED" });
      continue;
    }

    const row = await WhatsAppTemplate.findOne({ messageType }).lean();
    const draft = row?.text || entry.default;

    const update = {
      metaTemplateId: match.id || "",
      metaTemplateName: name,
      metaStatus: match.status || "PENDING",
      metaCategory: match.category || entry.category,
      metaLanguage: match.language || "en",
      metaRejectedReason: match.rejected_reason && match.rejected_reason !== "NONE" ? match.rejected_reason : "",
      lastSyncedAt: new Date(),
    };

    // Promote the draft only once Meta has actually approved it.
    if (match.status === "APPROVED") {
      update.approvedText = draft;
    }

    await WhatsAppTemplate.updateOne(
      { messageType },
      { $set: update, $setOnInsert: { text: draft } },
      { upsert: true, setDefaultsOnInsert: true },
    );

    synced.push({ messageType, name, status: match.status, approved: match.status === "APPROVED" });
  }

  logger.info("WhatsApp templates synced from Meta", { count: synced.length });
  return synced;
}

/** True when the given message type has Meta-approved copy ready to send. */
export async function isTemplateApproved(messageType) {
  const row = await WhatsAppTemplate.findOne({ messageType }).select("metaStatus").lean();
  return row?.metaStatus === "APPROVED";
}

export default {
  buildSubmissionComponents,
  submitTemplateToMeta,
  submitAllTemplates,
  fetchMetaTemplates,
  syncTemplatesFromMeta,
  isTemplateApproved,
};
