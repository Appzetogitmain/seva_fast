import axios from "axios";
import { buildMessage, toIndianNumber } from "../utils/smsHelpers.js";

const SMS_INDIA_SUCCESS_CODE = "000";
const SMS_INDIA_DEFAULT_BASE_URL = "https://cloud.smsindiahub.in";
const SMS_INDIA_PATH = "/vendorsms/pushsms.aspx";
const MIN_TIMEOUT_MS = 15000;
const SEND_FAILED_MESSAGE = "We could not send the OTP. Please try again.";

// SMS_INDIA_HUB_URL may be a base address (e.g. the Cloudflare Worker relay) or
// the full legacy endpoint; the path is always the same.
function resolveSmsUrl() {
  const baseUrl =
    String(process.env.SMS_INDIA_HUB_URL || "").trim() || SMS_INDIA_DEFAULT_BASE_URL;
  return new URL(SMS_INDIA_PATH, baseUrl).toString();
}

function resolveTimeoutMs() {
  const parsed = parseInt(process.env.SMS_INDIA_HUB_TIMEOUT_MS || "", 10);
  return Number.isFinite(parsed) ? Math.max(parsed, MIN_TIMEOUT_MS) : MIN_TIMEOUT_MS;
}

function getSmsIndiaConfig() {
  return {
    apiKey: String(process.env.SMS_INDIA_HUB_API_KEY || "").trim(),
    senderId: String(process.env.SMS_INDIA_HUB_SENDER_ID || "").trim(),
    dltTemplateId: String(
      process.env.SMS_INDIA_HUB_DLT_TEMPLATE_ID ||
        "",
    ).trim(),
    gatewayId: String(process.env.SMS_INDIA_HUB_GWID || "2").trim(),
    peId: String(process.env.SMS_INDIA_HUB_PE_ID || "").trim(),
    url: resolveSmsUrl(),
    timeoutMs: resolveTimeoutMs(),
  };
}

// SMS India HUB can answer HTTP 200 even when it refuses the message, so only an
// explicit ErrorCode "000" counts as accepted. Plain text ("Failed#...") is an error.
function parseSmsIndiaResponse(payload) {
  let result = payload;
  if (typeof payload === "string") {
    try {
      result = JSON.parse(payload);
    } catch {
      result = null;
    }
  }
  const code = result && typeof result === "object" ? result.ErrorCode : null;
  return { code: code ? String(code) : null };
}

function mapSmsIndiaError(code) {
  const reasons = {
    "001": "configuration issue",
    "006": "DLT template mismatch",
    "007": "invalid API key",
    "021": "credits exhausted",
  };
  const error = new Error(SEND_FAILED_MESSAGE);
  error.statusCode = 502;
  error.providerCode = code;
  error.reason = reasons[code] || "not accepted";
  return error;
}

// Never log the request URL or the raw axios error: both contain the API key and OTP.
function logSmsFailure({ phone, status, code, reason }) {
  console.error(
    JSON.stringify({
      level: "error",
      ts: new Date().toISOString(),
      event: "sms_send_failed",
      status: status ?? null,
      code: code ?? null,
      reason,
      phoneLast4: toIndianNumber(phone).slice(-4),
    }),
  );
}

export async function sendSmsIndiaHubOtp({ phone, otp }) {
  const config = getSmsIndiaConfig();
  const requiredConfig = {
    apiKey: config.apiKey,
    senderId: config.senderId,
    url: config.url,
    dltTemplateId: config.dltTemplateId,
    templateText: String(process.env.SMS_INDIA_HUB_TEMPLATE_TEXT || "").trim(),
  };
  const missing = Object.entries(requiredConfig)
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length > 0) {
    const error = new Error(`Missing SMS India HUB config: ${missing.join(", ")}`);
    error.statusCode = 500;
    throw error;
  }

  let response;
  try {
    response = await axios.get(config.url, {
      params: {
        APIKey: config.apiKey,
        msisdn: toIndianNumber(phone),
        sid: config.senderId,
        msg: buildMessage(otp),
        fl: "0",
        gwid: config.gatewayId,
        ...(config.dltTemplateId
          ? {
              DLT_TE_ID: config.dltTemplateId,
              dlttemplateid: config.dltTemplateId,
              templateid: config.dltTemplateId,
            }
          : {}),
        ...(config.peId
          ? {
              PE_ID: config.peId,
              EntityId: config.peId,
              entityid: config.peId,
            }
          : {}),
      },
      timeout: config.timeoutMs,
      validateStatus: () => true,
    });
  } catch (requestError) {
    // No retry: after a timeout the message may still have been delivered.
    logSmsFailure({ phone, code: requestError.code, reason: "request failed" });
    throw mapSmsIndiaError(null);
  }

  const { code } = parseSmsIndiaResponse(response.data);
  const httpOk = response.status >= 200 && response.status < 300;

  if (!httpOk || code !== SMS_INDIA_SUCCESS_CODE) {
    const error = mapSmsIndiaError(code);
    logSmsFailure({ phone, status: response.status, code, reason: error.reason });
    throw error;
  }

  return { provider: "sms_india_hub", providerCode: code };
}

export const __testables = {
  getSmsIndiaConfig,
  mapSmsIndiaError,
  parseSmsIndiaResponse,
};
