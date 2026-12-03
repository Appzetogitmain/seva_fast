import Order from "../../models/order.js";
import Customer from "../../models/customer.js";
import WhatsAppMessage from "../../models/whatsappMessage.js";
import { isValidE164Phone, normalizePhoneNumber, maskPhone } from "../../utils/phone.js";
import { sendWhatsAppTemplateMessage } from "./whatsapp.service.js";
import { buildTemplateComponents } from "./whatsapp.templates.js";
import { WHATSAPP_MESSAGE_TYPES, ORDER_EVENT_TO_WHATSAPP_MESSAGE_TYPE } from "./whatsapp.constants.js";
import { NOTIFICATION_EVENTS } from "../notifications/notification.constants.js";
import { getWhatsAppConfig, requireApprovedTemplate } from "../../config/whatsapp.js";
import { issueBirthdayCoupon, formatCouponDiscountLabel } from "../../services/birthdayCouponService.js";
import logger from "../../services/logger.js";

function formatAmount(value) {
  const num = Number(value || 0);
  return `Rs. ${num.toLocaleString("en-IN")}`;
}

function formatShortDate(date) {
  return new Date(date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

/**
 * Creates the tracking record first (claiming the dedupe key atomically via
 * the unique index on dedupeKey), then attempts the send. Every branch below
 * only ever updates the WhatsAppMessage row and logs — it never throws back
 * to the caller, so a WhatsApp outage can't affect order/birthday flows.
 *
 * All business-initiated sends go out as Meta-approved templates; `vars`
 * are the named placeholder values, converted to Meta's positional
 * parameters by buildTemplateComponents().
 */
async function recordAndSend({ customerId, phone: rawPhone, messageType, dedupeKey, relatedOrder, vars = {}, imageUrl = "" }) {
  // Some existing customer records predate phone normalization and are
  // still stored as bare 10-digit numbers — normalize here so those
  // customers aren't silently skipped for every WhatsApp notification.
  const phone = normalizePhoneNumber(rawPhone);

  let record;
  try {
    record = await WhatsAppMessage.create({
      customer: customerId || null,
      phone,
      messageType,
      relatedOrder: relatedOrder || null,
      dedupeKey,
      status: "queued",
    });
  } catch (error) {
    if (error?.code === 11000) {
      // Same event already recorded — never send the same notification twice.
      return;
    }
    logger.error("Failed to create WhatsApp message tracking record", {
      messageType,
      dedupeKey,
      message: error.message,
    });
    return;
  }

  const fail = (reason) =>
    WhatsAppMessage.updateOne(
      { _id: record._id },
      { $set: { status: "failed", failureReason: reason } },
    );

  if (!isValidE164Phone(phone)) {
    await fail("Invalid or missing WhatsApp-compatible phone number");
    return;
  }

  if (!getWhatsAppConfig()) {
    await fail("WhatsApp is not configured");
    return;
  }

  const built = await buildTemplateComponents(messageType, vars, { imageUrl });
  if (!built) {
    await fail(`No WhatsApp template configured for ${messageType}`);
    return;
  }

  // Meta rejects a send against a template it has not approved, so stop here
  // with a reason an admin can act on rather than a generic Graph API error.
  if (!built.approved && requireApprovedTemplate()) {
    await fail(
      `Meta has not approved template "${built.templateName}" yet (${built.metaStatus}). ` +
        "Submit it and run a template sync.",
    );
    return;
  }

  try {
    const result = await sendWhatsAppTemplateMessage({
      to: phone,
      templateName: built.templateName,
      languageCode: built.languageCode,
      components: built.components,
    });

    await WhatsAppMessage.updateOne(
      { _id: record._id },
      {
        $set: {
          status: "sent",
          waMessageId: result.waMessageId,
          templateName: built.templateName,
          languageCode: built.languageCode,
          renderedText: built.renderedText,
          sentAt: new Date(),
        },
      },
    );
  } catch (error) {
    await WhatsAppMessage.updateOne(
      { _id: record._id },
      {
        $set: {
          status: "failed",
          failureReason: error.message,
          templateName: built.templateName,
          metaErrorCode: error.metaCode || null,
        },
      },
    );
    logger.error("WhatsApp automated message send failed", {
      messageType,
      phone: maskPhone(phone),
      metaCode: error.metaCode,
      message: error.message,
    });
  }
}

async function handleOrderEvent(eventType, payload) {
  const messageType = ORDER_EVENT_TO_WHATSAPP_MESSAGE_TYPE[eventType];
  if (!messageType) return;

  const orderId = String(payload.orderId || "").trim();
  if (!orderId) return;

  const order = await Order.findOne({ orderId })
    .select("orderId customer address pricing paymentBreakdown status orderStatus")
    .populate("customer", "name phone")
    .lean();

  if (!order || !order.customer) return;

  await recordAndSend({
    customerId: order.customer._id,
    phone: order.customer.phone || order.address?.phone || "",
    messageType,
    dedupeKey: `order:${order.orderId}:${messageType}`,
    relatedOrder: order._id,
    vars: {
      name: order.customer.name || "Customer",
      orderNumber: order.orderId,
      amount: formatAmount(order.paymentBreakdown?.grandTotal || order.pricing?.total || 0),
      status: order.orderStatus || order.status || "",
    },
  });
}

/**
 * Fires for every customer wallet credit/debit that settles something owed
 * to them — return refunds, cancellation refunds, cashback, admin manual
 * adjustments, etc. Callers pass the resulting balance and a human reason
 * directly in payload.data since a wallet event isn't always tied to a
 * single order's pricing snapshot the way handleOrderEvent's lookups assume.
 */
async function handleWalletEvent(payload) {
  const customerId = payload.customerId || payload.userId;
  if (!customerId) return;

  const customer = await Customer.findById(customerId).select("name phone").lean();
  if (!customer) return;

  const data = payload.data || {};

  await recordAndSend({
    customerId: customer._id,
    phone: customer.phone,
    messageType: WHATSAPP_MESSAGE_TYPES.WALLET_UPDATE,
    dedupeKey: data.dedupeKey || `wallet:${customerId}:${Date.now()}`,
    relatedOrder: payload.orderObjectId || null,
    vars: {
      name: customer.name || "Customer",
      amount: formatAmount(data.amount),
      direction: data.direction === "debited" ? "debited from" : "credited to",
      reason: data.reason || "Wallet update",
      balance: formatAmount(data.balance),
    },
  });
}

/**
 * Fires the instant a customer's membership plan purchase actually takes
 * effect (free-plan activation or paid-plan payment verification) — never
 * at "order initiated," only once the plan is actually granted.
 */
async function handlePlanPurchaseEvent(payload) {
  const customerId = payload.customerId || payload.userId;
  if (!customerId) return;

  const customer = await Customer.findById(customerId).select("name phone").lean();
  if (!customer) return;

  const data = payload.data || {};
  const features = Array.isArray(data.features) && data.features.length > 0
    ? data.features.join(", ")
    : "see app for details";

  await recordAndSend({
    customerId: customer._id,
    phone: customer.phone,
    messageType: WHATSAPP_MESSAGE_TYPES.PLAN_PURCHASED,
    dedupeKey: data.dedupeKey || `plan:${customerId}:${Date.now()}`,
    relatedOrder: null,
    vars: {
      name: customer.name || "Customer",
      planName: data.planName || "your",
      amount: formatAmount(data.amount),
      validityDays: data.validityDays || "",
      expiryDate: data.expiryDate ? formatShortDate(data.expiryDate) : "",
      features,
    },
  });
}

/**
 * A Meta template's parameter count is fixed at approval time, so the
 * coupon variant is a separate approved template rather than text appended
 * at runtime. Coupon issuance stays best-effort: if it fails we fall back
 * to the plain birthday template instead of dropping the wish entirely.
 */
async function handleBirthdayEvent(payload) {
  const customerId = payload.userId || payload.customerId;
  if (!customerId) return;

  const customer = await Customer.findById(customerId).select("name phone").lean();
  if (!customer) return;

  const year = payload.birthdayYear || new Date().getFullYear();
  const name = customer.name || "there";

  let coupon = null;
  try {
    coupon = await issueBirthdayCoupon(customer, year);
  } catch (error) {
    logger.error("Failed to issue birthday coupon", {
      customerId: String(customer._id),
      year,
      message: error.message,
    });
  }

  const messageType = coupon
    ? WHATSAPP_MESSAGE_TYPES.BIRTHDAY_WISH_COUPON
    : WHATSAPP_MESSAGE_TYPES.BIRTHDAY_WISH;

  await recordAndSend({
    customerId: customer._id,
    phone: customer.phone,
    messageType,
    // Keyed on the year, not the variant, so a retry can't send both.
    dedupeKey: `birthday:${customer._id}:${year}`,
    relatedOrder: null,
    vars: coupon
      ? {
          name,
          couponCode: coupon.code,
          discount: formatCouponDiscountLabel(coupon),
          validTill: formatShortDate(coupon.validTill),
        }
      : { name },
  });
}

export async function dispatchWhatsAppForEvent(eventType, payload = {}) {
  if (eventType === NOTIFICATION_EVENTS.BIRTHDAY_WISH) {
    await handleBirthdayEvent(payload);
    return;
  }
  if (
    eventType === NOTIFICATION_EVENTS.WALLET_UPDATED ||
    eventType === NOTIFICATION_EVENTS.REFERRAL_CASHBACK_CREDITED
  ) {
    await handleWalletEvent(payload);
    return;
  }
  if (eventType === NOTIFICATION_EVENTS.PLAN_PURCHASED) {
    await handlePlanPurchaseEvent(payload);
    return;
  }
  if (ORDER_EVENT_TO_WHATSAPP_MESSAGE_TYPE[eventType]) {
    await handleOrderEvent(eventType, payload);
  }
}

export default { dispatchWhatsAppForEvent };
