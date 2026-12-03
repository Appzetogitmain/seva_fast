function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === "") return defaultValue;
  return String(value).trim().toLowerCase() === "true";
}

export function isWhatsAppEnabled() {
  return parseBool(process.env.WHATSAPP_ENABLED, false);
}

/**
 * Lazily reads Meta WhatsApp Cloud API config from env on every call so
 * credentials added at runtime (env reload, process restart) are picked up
 * without a stale cached singleton.
 *
 * Returns null when disabled or incomplete — callers must treat that as
 * "gracefully skip", never throw into the caller's flow.
 *
 * Only phoneNumberId + accessToken are required to SEND. businessAccountId
 * is required only for template management (list/submit), and appSecret +
 * webhookVerifyToken only for the inbound status webhook, so their absence
 * must not disable sending.
 */
export function getWhatsAppConfig() {
  if (!isWhatsAppEnabled()) return null;

  const accessToken = String(process.env.META_WA_ACCESS_TOKEN || "").trim();
  const phoneNumberId = String(process.env.META_WA_PHONE_NUMBER_ID || "").trim();

  if (!accessToken || !phoneNumberId) {
    return null;
  }

  const graphVersion = String(process.env.META_WA_GRAPH_VERSION || "v23.0").trim();

  return {
    accessToken,
    phoneNumberId,
    businessAccountId: String(process.env.META_WA_BUSINESS_ACCOUNT_ID || "").trim(),
    appId: String(process.env.META_WA_APP_ID || "").trim(),
    appSecret: String(process.env.META_WA_APP_SECRET || "").trim(),
    webhookVerifyToken: String(process.env.META_WA_WEBHOOK_VERIFY_TOKEN || "").trim(),
    graphVersion,
    baseUrl: `https://graph.facebook.com/${graphVersion}`,
    defaultLanguage: String(process.env.META_WA_DEFAULT_LANGUAGE || "en").trim(),
    timeoutMs: parseInt(process.env.META_WA_SEND_TIMEOUT_MS || "15000", 10),
  };
}

/**
 * Whether to block sends against templates we have not recorded as APPROVED.
 * On by default: Meta would reject them anyway, and failing locally gives a
 * far clearer reason. Set false if templates are managed outside this app
 * (created by hand in WhatsApp Manager and never synced).
 */
export function requireApprovedTemplate() {
  return parseBool(process.env.WHATSAPP_REQUIRE_APPROVED_TEMPLATE, true);
}

export function isWhatsAppConfigured() {
  return getWhatsAppConfig() !== null;
}

/** Template management (list/submit) additionally needs the WABA id. */
export function canManageTemplates() {
  const config = getWhatsAppConfig();
  return Boolean(config?.businessAccountId);
}

/** The status webhook is only mounted/verified when both of these are set. */
export function isWebhookConfigured() {
  const config = getWhatsAppConfig();
  return Boolean(config?.appSecret && config?.webhookVerifyToken);
}

export default {
  isWhatsAppEnabled,
  getWhatsAppConfig,
  isWhatsAppConfigured,
  requireApprovedTemplate,
  canManageTemplates,
  isWebhookConfigured,
};
