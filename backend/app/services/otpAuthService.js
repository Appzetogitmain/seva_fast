import crypto from "crypto";
import Customer from "../models/customer.js";
import { sendSmsIndiaHubOtp } from "./smsIndiaHubService.js";
import { generateOTP, useRealSMS } from "../utils/otp.js";
import { getRedisClient } from "../config/redis.js";
import { isValidE164Phone, maskPhone, normalizePhoneNumber } from "../utils/phone.js";
import { getOtpHashSecret } from "../config/secrets.js";

const OTP_EXPIRY_MINUTES = () => parseInt(process.env.OTP_EXPIRY_MINUTES || "5", 10);
const OTP_RESEND_COOLDOWN_SECONDS = () =>
  parseInt(process.env.OTP_RESEND_COOLDOWN_SECONDS || "60", 10);
const OTP_MAX_FAILED_ATTEMPTS = () =>
  parseInt(process.env.OTP_MAX_FAILED_ATTEMPTS || "5", 10);
const OTP_LOCKOUT_MINUTES = () =>
  parseInt(process.env.OTP_LOCKOUT_MINUTES || "15", 10);
const OTP_SEND_LIMIT_WINDOW_SECONDS = () =>
  parseInt(process.env.OTP_SEND_LIMIT_WINDOW_SECONDS || "900", 10);
const OTP_SEND_LIMIT_PER_WINDOW = () =>
  parseInt(process.env.OTP_SEND_LIMIT_PER_WINDOW || "5", 10);
const OTP_VERIFY_LIMIT_WINDOW_SECONDS = () =>
  parseInt(process.env.OTP_VERIFY_LIMIT_WINDOW_SECONDS || "900", 10);
const OTP_VERIFY_LIMIT_PER_WINDOW = () =>
  parseInt(process.env.OTP_VERIFY_LIMIT_PER_WINDOW || "20", 10);
function otpHashSecret() {
  return getOtpHashSecret();
}

function hashOtp(phone, otp) {
  return crypto
    .createHmac("sha256", otpHashSecret())
    .update(`${phone}:${otp}`)
    .digest("hex");
}

async function incrementWindowCounter(redisKey, { limit, windowSeconds }) {
  const redis = getRedisClient();
  if (redis) {
    try {
      const [count] = await Promise.all([
        redis.incr(redisKey),
        redis.expire(redisKey, windowSeconds),
      ]);
      return Number(count) <= limit;
    } catch {
      // fallback below
    }
  }

  if (!globalThis.__OTP_WINDOW_COUNTER__) {
    globalThis.__OTP_WINDOW_COUNTER__ = new Map();
  }
  const now = Date.now();
  const map = globalThis.__OTP_WINDOW_COUNTER__;
  const entry = map.get(redisKey);
  if (!entry || entry.expiresAt <= now) {
    map.set(redisKey, {
      count: 1,
      expiresAt: now + windowSeconds * 1000,
    });
    return true;
  }
  entry.count += 1;
  map.set(redisKey, entry);
  return entry.count <= limit;
}

function otpAuditLog(event, meta) {
  console.log(
    JSON.stringify({
      level: "info",
      ts: new Date().toISOString(),
      event,
      ...meta,
    }),
  );
}

async function dispatchCustomerOtpSms({ phone, otp }) {
  return sendSmsIndiaHubOtp({ phone, otp });
}


export function normalizeAndValidatePhone(rawPhone) {
  const phone = normalizePhoneNumber(rawPhone);
  if (!isValidE164Phone(phone)) {
    const err = new Error("Invalid phone number format");
    err.statusCode = 400;
    throw err;
  }
  return phone;
}

export async function issueCustomerOtp({
  name = "",
  rawPhone,
  flow,
  ipAddress = "unknown",
  referralCode = "",
  deviceId = "",
}) {
  const phone = normalizeAndValidatePhone(rawPhone);
  const now = new Date();

  const sendAllowed = await incrementWindowCounter(`otp:send:phone:${phone}`, {
    limit: OTP_SEND_LIMIT_PER_WINDOW(),
    windowSeconds: OTP_SEND_LIMIT_WINDOW_SECONDS(),
  });
  if (!sendAllowed) {
    const err = new Error("Too many OTP requests. Try again later.");
    err.statusCode = 429;
    throw err;
  }

  let customer = await Customer.findOne({ phone }).select(
    "+otpHash +otpExpiresAt +otpFailedAttempts +otpLockedUntil +otpLastSentAt +otpSessionVersion +otp +otpExpiry",
  );

  const isTestNumber = phone === "+916268423925" || phone === "+919111966732";

  if (flow === "login") {
    if (!customer) {
      otpAuditLog("customer_otp_login_account_missing", {
        phone: maskPhone(phone),
        ipAddress,
      });
      const err = new Error("No account found for this number. Please sign up.");
      err.statusCode = 404;
      err.code = "ACCOUNT_NOT_FOUND";
      throw err;
    }

    if (!customer.isVerified) {
      otpAuditLog("customer_otp_login_account_unverified", {
        phone: maskPhone(phone),
        ipAddress,
      });
      const err = new Error("Account not verified. Please complete sign up.");
      err.statusCode = 404;
      err.code = "ACCOUNT_NOT_FOUND";
      throw err;
    }
  } else if (flow === "signup") {
    if (customer && customer.isVerified) {
      otpAuditLog("customer_otp_signup_account_exists", {
        phone: maskPhone(phone),
        ipAddress,
      });
      const err = new Error("An account already exists with this number. Please login.");
      err.statusCode = 409;
      err.code = "ACCOUNT_ALREADY_EXISTS";
      throw err;
    }
  }

  if (!customer) {
    let referredBy = null;
    if (referralCode) {
      if (referralCode.toUpperCase() === "SEVAFAST") {
        let adminUser = await Customer.findOne({ referralCode: "SEVAFAST", role: "admin" });
        if (!adminUser) {
           adminUser = await Customer.create({
               name: "SEVAFAST Admin",
               phone: "+910000000000",
               role: "admin",
               referralCode: "SEVAFAST",
               isVerified: true
           });
        }
        referredBy = adminUser._id;
      } else {
        const referrer = await Customer.findOne({ referralCode: referralCode.toUpperCase() });
        if (referrer) {
          referredBy = referrer._id;
        } else {
          const err = new Error("Invalid Referral Code");
          err.statusCode = 400;
          throw err;
        }
      }
    }

    customer = await Customer.create({
      name: name || "Customer",
      phone,
      isVerified: false,
      referralCode: crypto.randomBytes(4).toString('hex').toUpperCase(),
      referredBy,
      signupIp: ipAddress && ipAddress !== "unknown" ? String(ipAddress) : "",
      signupDeviceId: String(deviceId || "").trim().slice(0, 100),
    });
    customer = await Customer.findById(customer._id).select(
      "+otpHash +otpExpiresAt +otpFailedAttempts +otpLockedUntil +otpLastSentAt +otpSessionVersion +otp +otpExpiry",
    );
  } else if (!customer.isVerified) {
    if (name && (!customer.name || customer.name === "Customer")) {
      customer.name = name;
    }
    if (referralCode && !customer.referredBy) {
      if (referralCode.toUpperCase() === "SEVAFAST") {
        let adminUser = await Customer.findOne({ referralCode: "SEVAFAST", role: "admin" });
        if (!adminUser) {
          adminUser = await Customer.create({
            name: "SEVAFAST Admin",
            phone: "+910000000000",
            role: "admin",
            referralCode: "SEVAFAST",
            isVerified: true,
          });
        }
        customer.referredBy = adminUser._id;
      } else {
        const referrer = await Customer.findOne({ referralCode: referralCode.toUpperCase() });
        if (referrer && String(referrer._id) !== String(customer._id)) {
          customer.referredBy = referrer._id;
        }
      }
    }
  }

  if (customer.otpLockedUntil && customer.otpLockedUntil > now) {
    const err = new Error("OTP verification is temporarily locked for this number");
    err.statusCode = 423;
    throw err;
  }

  const lastSentAt = customer.otpLastSentAt ? new Date(customer.otpLastSentAt) : null;
  const cooldownMs = OTP_RESEND_COOLDOWN_SECONDS() * 1000;
  if (lastSentAt && now.getTime() - lastSentAt.getTime() < cooldownMs) {
    const waitSec = Math.ceil((cooldownMs - (now.getTime() - lastSentAt.getTime())) / 1000);
    const err = new Error(`Please wait ${waitSec}s before requesting another OTP`);
    err.statusCode = 429;
    throw err;
  }

  let otp = generateOTP();
  if (isTestNumber) {
    otp = "123456";
  }
  customer.otpHash = hashOtp(phone, otp);
  customer.otpExpiresAt = new Date(now.getTime() + OTP_EXPIRY_MINUTES() * 60 * 1000);
  customer.otpFailedAttempts = 0;
  customer.otpLockedUntil = null;
  customer.otpLastSentAt = now;
  customer.otpSessionVersion = (customer.otpSessionVersion || 0) + 1;

  // Backward compatibility with legacy fields; raw OTP is intentionally not stored.
  customer.otp = undefined;
  customer.otpExpiry = undefined;

  await customer.save();

  if (useRealSMS() && !isTestNumber) {
    try {
      await dispatchCustomerOtpSms({ phone, otp });
    } catch (error) {
      // Allow an immediate retry. The OTP stays valid in case a timed-out SMS arrives.
      customer.otpLastSentAt = undefined;
      await customer.save();
      throw error;
    }
    otpAuditLog("customer_otp_sms_dispatched", {
      phone: maskPhone(phone),
      flow,
      ipAddress,
      mode: "real",
    });
  } else {
    otpAuditLog("customer_otp_mock_mode", {
      phone: maskPhone(phone),
      flow,
      ipAddress,
      mode: isTestNumber ? "test_number" : "mock",
    });
  }

  return { sent: true, phone };
}

export async function verifyCustomerOtpCode({
  rawPhone,
  otp,
  ipAddress = "unknown",
}) {
  const phone = normalizeAndValidatePhone(rawPhone);
  const code = String(otp || "").trim();
  if (!/^\d{4,8}$/.test(code)) {
    const err = new Error("Invalid OTP format");
    err.statusCode = 400;
    throw err;
  }

  const verifyAllowed = await incrementWindowCounter(`otp:verify:phone:${phone}`, {
    limit: OTP_VERIFY_LIMIT_PER_WINDOW(),
    windowSeconds: OTP_VERIFY_LIMIT_WINDOW_SECONDS(),
  });
  if (!verifyAllowed) {
    const err = new Error("Too many OTP verification attempts. Try again later.");
    err.statusCode = 429;
    throw err;
  }

  const customer = await Customer.findOne({ phone }).select(
    "+otpHash +otpExpiresAt +otpFailedAttempts +otpLockedUntil +otpSessionVersion +otp +otpExpiry",
  );
  if (!customer) {
    const err = new Error("Invalid or expired OTP");
    err.statusCode = 400;
    throw err;
  }

  const now = new Date();
  if (customer.otpLockedUntil && customer.otpLockedUntil > now) {
    const err = new Error("Too many failed attempts. Please try again later.");
    err.statusCode = 423;
    throw err;
  }

  if (!customer.otpHash || !customer.otpExpiresAt || customer.otpExpiresAt <= now) {
    const err = new Error("Invalid or expired OTP");
    err.statusCode = 400;
    throw err;
  }

  const isTestNumber = phone === "+916268423925" || phone === "+919111966732";
  const isValid = (isTestNumber && code === "123456") || (hashOtp(phone, code) === customer.otpHash);
  if (!isValid) {
    customer.otpFailedAttempts = (customer.otpFailedAttempts || 0) + 1;

    if (customer.otpFailedAttempts >= OTP_MAX_FAILED_ATTEMPTS()) {
      customer.otpLockedUntil = new Date(
        now.getTime() + OTP_LOCKOUT_MINUTES() * 60 * 1000,
      );
    }

    await customer.save();
    otpAuditLog("customer_otp_verify_failed", {
      phone: maskPhone(phone),
      ipAddress,
      failedAttempts: customer.otpFailedAttempts,
      lockedUntil: customer.otpLockedUntil || null,
    });

    const err = new Error("Invalid or expired OTP");
    err.statusCode = customer.otpLockedUntil ? 423 : 400;
    throw err;
  }

  // A customer who was not yet verified is completing signup now; anyone
  // already verified is an existing customer logging in. Callers use this to
  // apply referral codes to new signups only. ($locals is never saved.)
  customer.$locals.isNewSignup = customer.isVerified !== true;

  customer.isVerified = true;
  customer.otpHash = undefined;
  customer.otpExpiresAt = undefined;
  customer.otpFailedAttempts = 0;
  customer.otpLockedUntil = undefined;
  customer.otpSessionVersion = (customer.otpSessionVersion || 0) + 1;
  customer.otp = undefined;
  customer.otpExpiry = undefined;
  customer.lastLogin = now;

  // Ensure legacy users have a referral code
  if (!customer.referralCode) {
    customer.referralCode = crypto.randomBytes(4).toString('hex').toUpperCase();
  }

  await customer.save();

  if (customer.referredBy) {
    import("./finance/commissionService.js").then(({ checkAndRewardMonthlyReferralTarget }) => {
      checkAndRewardMonthlyReferralTarget(customer.referredBy);
    }).catch(err => {
      console.error("Error calling checkAndRewardMonthlyReferralTarget:", err);
    });
  }

  otpAuditLog("customer_otp_verify_success", {
    phone: maskPhone(phone),
    ipAddress,
  });

  return customer;
}

export function sanitizeCustomer(customerDoc) {
  if (!customerDoc) return null;
  const obj = customerDoc.toObject ? customerDoc.toObject() : { ...customerDoc };
  delete obj.password;
  delete obj.__v;
  delete obj.updatedAt;
  delete obj.otp;
  delete obj.otpHash;
  delete obj.otpExpiry;
  delete obj.otpExpiresAt;
  delete obj.otpFailedAttempts;
  delete obj.otpLockedUntil;
  delete obj.otpLastSentAt;
  delete obj.otpSessionVersion;
  return obj;
}
