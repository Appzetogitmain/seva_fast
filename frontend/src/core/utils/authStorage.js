import { getRoleFromToken, isTokenExpired } from "./token";

function extractTokenCandidate(rawValue) {
  if (rawValue == null) return null;

  const trimmed = String(rawValue).trim();
  if (!trimmed) return null;

  if (/^bearer\s+/i.test(trimmed)) {
    return trimmed.replace(/^bearer\s+/i, "").trim();
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      const nestedToken =
        parsed?.token ||
        parsed?.accessToken ||
        parsed?.jwt ||
        parsed?.result?.token ||
        null;
      return nestedToken ? extractTokenCandidate(nestedToken) : null;
    } catch {
      return trimmed;
    }
  }

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return extractTokenCandidate(trimmed.slice(1, -1));
  }

  return trimmed;
}

export function normalizeStoredToken(rawValue) {
  const token = extractTokenCandidate(rawValue);
  return token ? String(token).trim() : null;
}

export function getStoredAuthToken(storageKey, { allowExpired = false } = {}) {
  const normalized = normalizeStoredToken(localStorage.getItem(storageKey));
  if (!normalized) return null;
  if (!allowExpired && isTokenExpired(normalized)) {
    localStorage.removeItem(storageKey);
    return null;
  }
  return normalized;
}

export function hasValidStoredAuthToken(storageKey) {
  return Boolean(getStoredAuthToken(storageKey));
}

const RENEWABLE_STORAGE_KEYS = {
  customer: "auth_customer",
  seller: "auth_seller",
  delivery: "auth_delivery",
};

/**
 * Save the renewed token the server sends to active users. It only replaces the
 * exact token the request was made with, so a late response can't log someone
 * back in after logout or overwrite a different account's session.
 */
export function storeRenewedToken(requestConfig, renewedToken) {
  if (!renewedToken) return;
  const role = getRoleFromToken(renewedToken);
  const storageKey = RENEWABLE_STORAGE_KEYS[role];
  if (!storageKey) return;

  const sentToken = normalizeStoredToken(requestConfig?.headers?.Authorization);
  const storedToken = normalizeStoredToken(localStorage.getItem(storageKey));
  if (!sentToken || sentToken !== storedToken) return;

  localStorage.setItem(storageKey, renewedToken);

  // Keep the copy in Flutter native storage in step, as login() does.
  try {
    window.Flutter?.postMessage(
      JSON.stringify({ type: "save_auth_token", role, token: renewedToken }),
    );
  } catch (error) {
    console.warn("[auth] Failed to persist renewed token to Flutter bridge:", error);
  }
}
