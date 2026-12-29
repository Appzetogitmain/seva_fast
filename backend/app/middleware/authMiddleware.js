import jwt from "jsonwebtoken";
import handleResponse from "../utils/helper.js";
import Seller from "../models/seller.js";
import Delivery from "../models/delivery.js";
import Customer from "../models/customer.js";
import { checkSubadminAccess } from "./subadminPermissions.js";
import { REFRESHED_TOKEN_HEADER, renewSessionToken } from "../services/authTokenService.js";

function extractJwtFromHeaders(req) {
  const authHeader = String(req.headers.authorization || "").trim();
  if (authHeader) {
    const parts = authHeader.split(/\s+/);
    if (parts.length >= 2 && /^bearer$/i.test(parts[0])) {
      return parts[1];
    }

    // Allow raw JWT in Authorization header for non-standard clients.
    // Still requires signature verification so it doesn't weaken auth.
    if (authHeader.split(".").length === 3) {
      return authHeader;
    }
  }

  const xAccessToken = String(req.headers["x-access-token"] || "").trim();
  if (xAccessToken && xAccessToken.split(".").length === 3) {
    return xAccessToken;
  }

  return null;
}

/* ===============================
   Verify Token
================================ */
/* Blocked / deleted customer check.
   Tokens are long-lived JWTs, so blocking a customer must also cut off
   sessions that are already logged in. Result is cached briefly per id to
   avoid a DB hit on every request; admin block/delete clears the entry. */
const CUSTOMER_ACCESS_TTL_MS = 60 * 1000;
const customerAccessCache = new Map(); // id -> { allowed, reason, at }

export function markCustomerAccessChanged(customerId) {
  customerAccessCache.delete(String(customerId));
}

async function getCustomerAccess(customerId) {
  const key = String(customerId);
  const cached = customerAccessCache.get(key);
  if (cached && Date.now() - cached.at < CUSTOMER_ACCESS_TTL_MS) return cached;

  const customer = await Customer.findById(customerId).select("isActive").lean();
  const entry = !customer
    ? { allowed: false, reason: "This account no longer exists.", status: 403, code: "ACCOUNT_DELETED", at: Date.now() }
    : customer.isActive === false
      ? { allowed: false, reason: "Your account has been blocked. Please contact support.", status: 403, code: "ACCOUNT_BLOCKED", at: Date.now() }
      : { allowed: true, at: Date.now() };
  if (customerAccessCache.size > 10000) customerAccessCache.clear();
  customerAccessCache.set(key, entry);
  return entry;
}

export const verifyToken = async (req, res, next) => {
  let decoded;
  try {
    const token = extractJwtFromHeaders(req);

    if (!token) {
      return handleResponse(res, 401, "Unauthorized, token missing");
    }

    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return handleResponse(res, 401, "Invalid or expired token");
  }

  req.user = decoded; // { id, role }

  if (decoded?.role === "customer" || decoded?.role === "user") {
    try {
      const access = await getCustomerAccess(decoded.id);
      if (!access.allowed) {
        return handleResponse(res, access.status, access.reason, { code: access.code });
      }
    } catch {
      // DB hiccup: don't lock everyone out; fall through.
    }
  }

  // Sliding session: active users get a fresh token, so they stay logged in.
  try {
    const renewedToken = await renewSessionToken(decoded);
    if (renewedToken) res.setHeader(REFRESHED_TOKEN_HEADER, renewedToken);
  } catch {
    // The current token is still valid; renewal is retried on the next request.
  }

  return next();
};

/* ===============================
   Optional Verify Token (for public routes that need user context)
================================ */
export const optionalVerifyToken = (req, res, next) => {
  try {
    const token = extractJwtFromHeaders(req);

    if (token) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        req.user = decoded; // { id, role }
      } catch (error) {
        // Token is invalid, but we don't block the request
        req.user = null;
      }
    }

    next();
  } catch (error) {
    // Don't block the request, just continue without user
    next();
  }
};

/* ===============================
   Role Based Access
================================ */
export const allowRoles = (...roles) => {
  return async (req, res, next) => {
    const userRole = req.user?.role;

    // Sub-admins: any route open to admins is open to them ONLY if their
    // assigned permissions cover it (see subadminPermissions.js). Previously
    // allowRoles("admin") let every sub-admin through to everything.
    if (userRole === "sub-admin" && (roles.includes("admin") || roles.includes("sub-admin"))) {
      try {
        const access = await checkSubadminAccess(req);
        if (!access.allowed) return handleResponse(res, 403, access.reason);
        return next();
      } catch (error) {
        return handleResponse(res, 500, "Permission check failed");
      }
    }

    if (!roles.includes(userRole)) {
      return handleResponse(res, 403, "Access denied");
    }
    next();
  };
};

/* ===============================
   Ensure seller can access seller-only operational routes
================================ */
export const requireApprovedSeller = async (req, res, next) => {
  try {
    if (req.user?.role !== "seller") {
      return next();
    }

    const seller = await Seller.findById(req.user.id)
      .select("isVerified isActive applicationStatus rejectionReason")
      .lean();

    if (!seller) {
      return handleResponse(res, 401, "Seller account not found");
    }

    const applicationStatus =
      seller.applicationStatus || (seller.isVerified ? "approved" : "pending");
    const isApproved =
      seller.isVerified === true &&
      seller.isActive === true &&
      applicationStatus === "approved";

    if (!isApproved) {
      const message =
        applicationStatus === "rejected"
          ? "Seller application rejected. Please contact admin support."
          : "Seller account is pending admin approval.";

      return handleResponse(res, 403, message, {
        applicationStatus,
        isVerified: seller.isVerified === true,
        isActive: seller.isActive === true,
        rejectionReason: seller.rejectionReason || "",
      });
    }

    next();
  } catch (error) {
    return handleResponse(res, 500, "Unable to validate seller approval status");
  }
};

/* ===============================
   Ensure delivery partner can access operational routes
================================ */
export const requireApprovedDelivery = async (req, res, next) => {
  try {
    if (req.user?.role !== "delivery") {
      return next();
    }

    const delivery = await Delivery.findById(req.user.id)
      .select("isVerified")
      .lean();

    if (!delivery) {
      return handleResponse(res, 401, "Delivery partner account not found");
    }

    if (delivery.isVerified !== true) {
      return handleResponse(res, 403, "Delivery partner account is pending approval.", {
        isVerified: false,
        applicationStatus: "pending",
      });
    }

    next();
  } catch (error) {
    return handleResponse(res, 500, "Unable to validate delivery partner approval status");
  }
};
