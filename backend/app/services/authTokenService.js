import jwt from "jsonwebtoken";
import Customer from "../models/customer.js";
import Seller from "../models/seller.js";
import Delivery from "../models/delivery.js";
import { getJwtSecret } from "../config/secrets.js";

export const REFRESHED_TOKEN_HEADER = "X-Refreshed-Token";

const SESSION_EXPIRES_IN = "30d";
// Renew at most about once a day per session, not on every request.
const RENEW_AFTER_SECONDS = 24 * 60 * 60;

// Admin roles are deliberately absent: admin sessions are never auto-renewed.
const RENEWABLE_ACCOUNTS = {
  customer: { model: Customer, activeField: "isActive" },
  seller: { model: Seller, activeField: "isActive" },
  delivery: { model: Delivery, activeField: null },
};

export function signSessionToken(id, role) {
  return jwt.sign({ id, role }, getJwtSecret(), { expiresIn: SESSION_EXPIRES_IN });
}

/**
 * Returns a fresh token for an already verified payload, or null when the
 * session is too new to renew, the role is not renewable, or the account is
 * missing/deactivated.
 */
export async function renewSessionToken(decoded) {
  const account = Object.hasOwn(RENEWABLE_ACCOUNTS, decoded?.role ?? "")
    ? RENEWABLE_ACCOUNTS[decoded.role]
    : null;
  if (!account || !decoded.id || !decoded.iat) return null;
  if (Date.now() / 1000 - decoded.iat < RENEW_AFTER_SECONDS) return null;

  const record = await account.model
    .findById(decoded.id)
    .select(account.activeField || "_id")
    .lean();
  if (!record) return null;
  if (account.activeField && record[account.activeField] === false) return null;

  return signSessionToken(decoded.id, decoded.role);
}
