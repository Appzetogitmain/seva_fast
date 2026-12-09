import WhatsAppTemplate from "../../models/whatsappTemplate.js";
import { WHATSAPP_MESSAGE_TYPES } from "./whatsapp.constants.js";
import { getWhatsAppConfig } from "../../config/whatsapp.js";
import logger from "../../services/logger.js";

/**
 * Message copy, and the bridge between our named-placeholder templates and
 * Meta's positional template format.
 *
 * We keep authoring the copy with readable named placeholders ({name},
 * {orderNumber}, ...). Meta only understands positional {{1}}, {{2}}, so at
 * submission time toMetaBody() rewrites the text and at send time
 * buildTemplateComponents() emits the parameters in the SAME order. Both
 * derive that order from extractPlaceholders(), so the two can never drift:
 * edit the text, and the parameter order follows automatically.
 *
 * Text resolution order (unchanged from before):
 *   1. Admin-edited row in the WhatsAppTemplate collection (DB)
 *   2. WHATSAPP_TEMPLATE_* env var
 *   3. Hardcoded default below
 *
 * IMPORTANT: because Meta must approve the exact body before it can be sent,
 * editing the text here only produces a *draft*. It does not change what goes
 * out until it has been resubmitted and approved (see whatsapp.metaTemplates.js).
 */
function envOrDefault(envKey, fallback) {
  const value = process.env[envKey];
  return value && String(value).trim() ? String(value).trim() : fallback;
}

export const TEMPLATE_MAP = {
  [WHATSAPP_MESSAGE_TYPES.ORDER_PLACED]: {
    envKey: "WHATSAPP_TEMPLATE_ORDER_PLACED",
    metaName: "order_placed",
    category: "UTILITY",
    default: "Hi {name}, your order #{orderNumber} has been placed successfully. Amount: {amount}. We'll notify you when it's out for delivery.",
    label: "Order Placed",
  },
  [WHATSAPP_MESSAGE_TYPES.OUT_FOR_DELIVERY]: {
    envKey: "WHATSAPP_TEMPLATE_OUT_FOR_DELIVERY",
    metaName: "out_for_delivery",
    category: "UTILITY",
    default: "Hi {name}, your order #{orderNumber} is out for delivery.",
    label: "Out for Delivery",
  },
  [WHATSAPP_MESSAGE_TYPES.ORDER_DELIVERED]: {
    envKey: "WHATSAPP_TEMPLATE_ORDER_DELIVERED",
    metaName: "order_delivered",
    category: "UTILITY",
    default: "Hi {name}, your order #{orderNumber} has been delivered. Amount: {amount}. Thank you for shopping with us!",
    label: "Order Delivered",
  },
  [WHATSAPP_MESSAGE_TYPES.ORDER_CANCELLED]: {
    envKey: "WHATSAPP_TEMPLATE_ORDER_CANCELLED",
    metaName: "order_cancelled",
    category: "UTILITY",
    default: "Hi {name}, your order #{orderNumber} has been cancelled. Current status: {status}. If you did not request this or need any help, please contact SevaFast support.",
    label: "Order Cancelled",
  },
  [WHATSAPP_MESSAGE_TYPES.WALLET_UPDATE]: {
    envKey: "WHATSAPP_TEMPLATE_WALLET_UPDATE",
    metaName: "wallet_update",
    category: "UTILITY",
    default: "Hi {name}, your SevaFast wallet has been updated. An amount of {amount} has been {direction} your wallet. Reason: {reason}. Your new wallet balance is {balance}. You can view the full transaction history in the SevaFast app.",
    label: "Wallet Update",
  },
  [WHATSAPP_MESSAGE_TYPES.PLAN_PURCHASED]: {
    envKey: "WHATSAPP_TEMPLATE_PLAN_PURCHASED",
    metaName: "plan_purchased",
    category: "UTILITY",
    default: "Hi {name}, you've successfully subscribed to the {planName} plan for {amount}! Valid for {validityDays} days (till {expiryDate}). Benefits: {features}. Thank you for choosing SevaFast!",
    label: "Plan Purchased",
  },
  // Birthday has two variants: the coupon issue is best-effort, so when it
  // fails we must still be able to send a plain wish. A Meta template's
  // parameter count is fixed at approval time, hence two separate templates.
  [WHATSAPP_MESSAGE_TYPES.BIRTHDAY_WISH]: {
    envKey: "WHATSAPP_TEMPLATE_BIRTHDAY_WISH",
    metaName: "birthday_wish",
    // Meta auto-recategorized this to MARKETING on approval — a birthday
    // greeting is not transactional. Submitting it as UTILITY now fails with
    // a category-mismatch error, and it counts against marketing limits.
    category: "MARKETING",
    default: "Happy Birthday {name}! Wishing you a wonderful day from all of us at SevaFast.",
    label: "Birthday Wish",
  },
  [WHATSAPP_MESSAGE_TYPES.BIRTHDAY_WISH_COUPON]: {
    envKey: "WHATSAPP_TEMPLATE_BIRTHDAY_WISH_COUPON",
    metaName: "birthday_wish_coupon",
    category: "MARKETING",
    default: "Happy Birthday {name}! Here's a gift from all of us at SevaFast: use code {couponCode} to get {discount} on your next order, valid till {validTill}. Enjoy your special day!",
    label: "Birthday Wish (with coupon)",
  },
  // Campaign bodies are admin-authored per campaign, so the approved template
  // carries the text as a single {message} parameter wrapped in fixed copy
  // (Meta rejects a body that is nothing but parameters).
  [WHATSAPP_MESSAGE_TYPES.CAMPAIGN]: {
    envKey: "WHATSAPP_TEMPLATE_CAMPAIGN",
    metaName: "campaign_text",
    category: "MARKETING",
    default: "Hi {name}, here's an update from SevaFast. {message} Open the SevaFast app to explore more offers and place your order today.",
    label: "Campaign (text)",
  },
  [WHATSAPP_MESSAGE_TYPES.CAMPAIGN_IMAGE]: {
    envKey: "WHATSAPP_TEMPLATE_CAMPAIGN_IMAGE",
    metaName: "campaign_image",
    category: "MARKETING",
    hasImageHeader: true,
    default: "Hi {name}, here's an update from SevaFast. {message} Open the SevaFast app to explore more offers and place your order today.",
    label: "Campaign (image)",
  },
  // v2 campaign copy. The v1 wrapper above buries the admin's own message in
  // fixed marketing boilerplate; these cut it to roughly half (52 chars of
  // fixed copy vs 110) so the admin's own text carries the message.
  //
  // Do not shorten further: Meta rejects a body with "too many variables for
  // its length". "Hi {name}, {message} - Team SevaFast" (10.5 fixed chars per
  // variable) was rejected on 2026-12-09; this sits at 26.0, above the 19.0
  // that Meta has actually accepted. See the ratio test in
  // __tests__/whatsapp-meta.node-test.js.
  [WHATSAPP_MESSAGE_TYPES.CAMPAIGN_V2]: {
    envKey: "WHATSAPP_TEMPLATE_CAMPAIGN_V2",
    metaName: "campaign_text_v2",
    category: "MARKETING",
    default: "Hi {name}, news from SevaFast: {message} Open the app to know more.",
    label: "Campaign (text, v2)",
  },
  [WHATSAPP_MESSAGE_TYPES.CAMPAIGN_IMAGE_V2]: {
    envKey: "WHATSAPP_TEMPLATE_CAMPAIGN_IMAGE_V2",
    metaName: "campaign_image_v2",
    category: "MARKETING",
    hasImageHeader: true,
    default: "Hi {name}, news from SevaFast: {message} Open the app to know more.",
    label: "Campaign (image, v2)",
  },
};

/**
 * Campaign sends prefer the v2 template and fall back to v1.
 *
 * Both are submitted to Meta independently, so while v2 is PENDING (or if
 * Meta rejects it) campaigns keep going out on the approved v1 instead of
 * failing. Once Meta approves v2 the switch happens on its own, with no
 * code change or redeploy.
 */
export async function resolveCampaignMessageType(hasImage) {
  const v2 = hasImage ? WHATSAPP_MESSAGE_TYPES.CAMPAIGN_IMAGE_V2 : WHATSAPP_MESSAGE_TYPES.CAMPAIGN_V2;
  const v1 = hasImage ? WHATSAPP_MESSAGE_TYPES.CAMPAIGN_IMAGE : WHATSAPP_MESSAGE_TYPES.CAMPAIGN;

  const row = await WhatsAppTemplate.findOne({ messageType: v2 }).select("metaStatus").lean();
  return row?.metaStatus === "APPROVED" ? v2 : v1;
}

// Example values used when submitting a template to Meta for approval —
// Meta requires a sample for every parameter and rejects obviously empty ones.
const PARAM_EXAMPLES = {
  name: "Ramesh",
  orderNumber: "SF10234",
  amount: "Rs. 1,250",
  status: "Cancelled",
  direction: "credited to",
  reason: "Order refund",
  balance: "Rs. 2,400",
  planName: "SevaFast Plus",
  validityDays: "90",
  expiryDate: "12 Mar 2027",
  features: "Free delivery, priority support",
  couponCode: "BDAY20",
  discount: "20% off",
  validTill: "31 Dec 2026",
  message: "Our biggest sale of the year is live with up to 50% off.",
};

/**
 * Ordered, de-duplicated list of {placeholder} names in a template body.
 * This single function defines the positional order used BOTH when
 * submitting the template to Meta and when sending parameters, which is
 * what keeps {{1}}/{{2}} aligned with the values we pass.
 */
export function extractPlaceholders(text) {
  const keys = [];
  const regex = /\{(\w+)\}/g;
  let match;
  while ((match = regex.exec(String(text || ""))) !== null) {
    if (!keys.includes(match[1])) keys.push(match[1]);
  }
  return keys;
}

/** Rewrites "{name} ... {amount}" into Meta's "{{1}} ... {{2}}". */
export function toMetaBody(text, placeholders = null) {
  const keys = placeholders || extractPlaceholders(text);
  return String(text || "").replace(/\{(\w+)\}/g, (match, key) => {
    const index = keys.indexOf(key);
    return index === -1 ? match : `{{${index + 1}}}`;
  });
}

export function exampleValuesFor(placeholders) {
  return placeholders.map((key) => PARAM_EXAMPLES[key] || key);
}

/**
 * Meta rejects parameter values containing newlines, tabs or 4+ consecutive
 * spaces (error 132000 / "invalid parameter"), and caps the rendered body at
 * 1024 characters. Admin-authored campaign copy routinely contains newlines,
 * so every value is flattened here rather than failing the send.
 */
export function sanitizeParam(value, maxLength = 900) {
  let text = value === undefined || value === null ? "" : String(value);
  text = text.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim();
  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength - 1).trimEnd()}…`;
  }
  // A Meta parameter may not be empty — fall back to a single space.
  return text || " ";
}

export function getTemplateDefinition(messageType) {
  return TEMPLATE_MAP[messageType] || null;
}

/** Meta template name for a type, env-overridable per deployment. */
export function getMetaTemplateName(messageType) {
  const entry = TEMPLATE_MAP[messageType];
  if (!entry) return "";
  const envKey = `META_WA_TEMPLATE_NAME_${messageType.toUpperCase()}`;
  return String(process.env[envKey] || entry.metaName).trim();
}

/**
 * Single read returning both the copy to send and Meta's review state, so
 * callers can refuse to send against a template Meta has not approved
 * instead of burning an API call on a guaranteed rejection.
 */
export async function resolveTemplate(messageType) {
  const entry = TEMPLATE_MAP[messageType];
  if (!entry) return null;

  let metaStatus = "NOT_SUBMITTED";
  let approvedText = "";

  try {
    const dbTemplate = await WhatsAppTemplate.findOne({ messageType }).lean();
    if (dbTemplate) {
      metaStatus = dbTemplate.metaStatus || "NOT_SUBMITTED";
      // Only approved copy may be sent — a freshly edited draft that Meta has
      // not approved yet must not change what customers actually receive.
      approvedText = dbTemplate.approvedText || "";
    }
  } catch (error) {
    logger.error("Failed to read WhatsApp template from database, falling back", {
      messageType,
      message: error.message,
    });
  }

  return {
    text: approvedText || envOrDefault(entry.envKey, entry.default),
    metaStatus,
    approved: metaStatus === "APPROVED",
  };
}

export async function getTemplateForType(messageType) {
  const resolved = await resolveTemplate(messageType);
  return resolved ? resolved.text : null;
}

/**
 * Builds the full Meta send payload for a message type: the approved
 * template name, language, and the BODY parameters in positional order
 * (plus an IMAGE header for image campaigns).
 */
export async function buildTemplateComponents(messageType, vars = {}, options = {}) {
  const entry = TEMPLATE_MAP[messageType];
  if (!entry) return null;

  const config = getWhatsAppConfig();
  const resolved = await resolveTemplate(messageType);
  if (!resolved?.text) return null;
  const { text } = resolved;

  const placeholders = extractPlaceholders(text);
  const components = [];

  if (entry.hasImageHeader && options.imageUrl) {
    components.push({
      type: "header",
      parameters: [{ type: "image", image: { link: options.imageUrl } }],
    });
  }

  if (placeholders.length) {
    components.push({
      type: "body",
      parameters: placeholders.map((key) => ({
        type: "text",
        text: sanitizeParam(vars[key]),
      })),
    });
  }

  return {
    templateName: getMetaTemplateName(messageType),
    languageCode: options.languageCode || config?.defaultLanguage || "en",
    components,
    metaStatus: resolved.metaStatus,
    approved: resolved.approved,
    // Rendered copy, stored on the tracking row so admins can see exactly
    // what each customer received without re-resolving the template.
    renderedText: renderTemplate(text, vars),
  };
}

/**
 * Effective template per event type for the admin panel — resolves the same
 * priority chain as getTemplateForType() but also reports where each value
 * came from and its Meta approval state.
 */
export async function listEffectiveTemplates() {
  const dbTemplates = await WhatsAppTemplate.find({}).lean();
  const dbByType = new Map(dbTemplates.map((t) => [t.messageType, t]));

  return Object.entries(TEMPLATE_MAP).map(([messageType, entry]) => {
    const dbRow = dbByType.get(messageType);
    const fallbackText = envOrDefault(entry.envKey, entry.default);
    const approvedText = dbRow?.approvedText || "";
    const draftText = dbRow?.text || "";
    const liveText = approvedText || fallbackText;

    return {
      messageType,
      label: entry.label,
      // What customers receive today.
      text: liveText,
      // What an admin has edited but Meta has not approved yet.
      draftText: draftText && draftText !== liveText ? draftText : "",
      hasPendingEdit: Boolean(draftText && draftText !== liveText),
      variables: extractPlaceholders(liveText),
      previewMetaBody: toMetaBody(draftText || liveText),
      source: approvedText ? "database" : process.env[entry.envKey] ? "env" : "default",
      defaultText: entry.default,
      metaTemplateName: getMetaTemplateName(messageType),
      metaCategory: entry.category,
      metaStatus: dbRow?.metaStatus || "NOT_SUBMITTED",
      metaRejectedReason: dbRow?.metaRejectedReason || "",
      metaLanguage: dbRow?.metaLanguage || "en",
      hasImageHeader: Boolean(entry.hasImageHeader),
      lastSyncedAt: dbRow?.lastSyncedAt || null,
      updatedAt: dbRow?.updatedAt || null,
    };
  });
}

/** Replaces {key} placeholders with vars[key]; leaves unknown placeholders untouched. */
export function renderTemplate(template, vars = {}) {
  return String(template || "").replace(/\{(\w+)\}/g, (match, key) => {
    const value = vars[key];
    return value !== undefined && value !== null && value !== "" ? String(value) : match;
  });
}

export default {
  TEMPLATE_MAP,
  resolveTemplate,
  extractPlaceholders,
  toMetaBody,
  exampleValuesFor,
  sanitizeParam,
  getTemplateDefinition,
  getMetaTemplateName,
  getTemplateForType,
  buildTemplateComponents,
  listEffectiveTemplates,
  renderTemplate,
};
