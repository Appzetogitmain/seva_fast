import {
  NOTIFICATION_EVENTS,
  NOTIFICATION_ROLES,
  ROLE_TO_RECIPIENT_MODEL,
} from "./notification.constants.js";

function normalizeId(value) {
  if (!value) return null;
  if (typeof value === "object" && value._id) {
    return String(value._id);
  }
  return String(value);
}

function normalizeIdList(value) {
  if (Array.isArray(value)) {
    return value.map(normalizeId).filter(Boolean);
  }
  const single = normalizeId(value);
  return single ? [single] : [];
}

function truncateText(text, maxLen = 140) {
  const value = String(text || "").trim();
  if (!value) return "";
  if (value.length <= maxLen) return value;
  return `${value.slice(0, Math.max(0, maxLen - 3))}...`;
}

function buildAppPath(path) {
  const normalized = String(path || "/").trim() || "/";
  return normalized.startsWith("/") ? normalized : `/${normalized}`;
}

function buildOrderLink(orderId) {
  const id = String(orderId || "").trim();
  if (!id) return buildAppPath("/orders");
  return buildAppPath(`/orders/${encodeURIComponent(id)}`);
}

function buildCustomerSupportLink(ticketId) {
  const id = String(ticketId || "").trim();
  return id
    ? buildAppPath(`/chat?ticketId=${encodeURIComponent(id)}`)
    : buildAppPath("/chat");
}

function buildAdminSupportLink(ticketId) {
  const id = String(ticketId || "").trim();
  return id
    ? buildAppPath(`/admin/support-tickets?ticketId=${encodeURIComponent(id)}`)
    : buildAppPath("/admin/support-tickets");
}

function buildSellerInventoryLink(productId) {
  const id = String(productId || "").trim();
  return id
    ? buildAppPath(`/seller/inventory?productId=${encodeURIComponent(id)}`)
    : buildAppPath("/seller/inventory");
}

function buildAdminOrderLink(orderId) {
  const id = String(orderId || "").trim();
  return id
    ? buildAppPath(`/admin/orders/view/${encodeURIComponent(id)}`)
    : buildAppPath("/admin/orders/all");
}

function buildAdminReturnsLink(orderId) {
  const id = String(orderId || "").trim();
  return id
    ? buildAppPath(`/admin/returns?orderId=${encodeURIComponent(id)}`)
    : buildAppPath("/admin/returns");
}

function buildSellerReturnsLink(orderId) {
  const id = String(orderId || "").trim();
  return id
    ? buildAppPath(`/seller/returns?orderId=${encodeURIComponent(id)}`)
    : buildAppPath("/seller/returns");
}

function buildSellerOrderLink(orderId) {
  const id = String(orderId || "").trim();
  return id
    ? buildAppPath(`/seller/orders?orderId=${encodeURIComponent(id)}`)
    : buildAppPath("/seller/orders");
}

function buildSellerPhotoOrderLink(orderId) {
  const id = String(orderId || "").trim();
  return id
    ? buildAppPath(`/seller/photo-orders?orderId=${encodeURIComponent(id)}`)
    : buildAppPath("/seller/photo-orders");
}

function buildDeliveryOrderLink(orderId) {
  const id = String(orderId || "").trim();
  return id
    ? buildAppPath(`/delivery/order-details/${encodeURIComponent(id)}`)
    : buildAppPath("/delivery");
}

function buildAdminProductsLink(productId) {
  const id = String(productId || "").trim();
  return id
    ? buildAppPath(`/admin/products?productId=${encodeURIComponent(id)}`)
    : buildAppPath("/admin/products");
}

function buildProductDetailLink(productId) {
  const id = String(productId || "").trim();
  return id ? buildAppPath(`/product/${encodeURIComponent(id)}`) : buildAppPath("/");
}

function eventDefinition(eventType) {
  switch (eventType) {
    case NOTIFICATION_EVENTS.ORDER_PLACED:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.CUSTOMER,
            recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
            title: () => "Order Placed",
            body: () => "Your order has been placed successfully.",
          },
          {
            role: NOTIFICATION_ROLES.ADMIN,
            recipientIds: (payload) => normalizeIdList(payload.adminIds),
            title: () => "New Order Placed 🛒",
            body: (payload) =>
              payload.orderId
                ? `A customer placed order #${payload.orderId}.`
                : "A customer placed a new order.",
          },
        ],
      };
    case NOTIFICATION_EVENTS.PAYMENT_SUCCESS:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Payment Successful",
        body: () => "Payment received for your order.",
      };
    case NOTIFICATION_EVENTS.ORDER_CONFIRMED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Order Confirmed",
        body: () => "Seller has confirmed your order.",
      };
    case NOTIFICATION_EVENTS.ORDER_PACKED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Order Packed",
        body: () => "Your order is packed and ready.",
      };
    case NOTIFICATION_EVENTS.OUT_FOR_DELIVERY:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Out For Delivery",
        body: () => "Your order is on the way.",
      };
    case NOTIFICATION_EVENTS.ORDER_DELIVERED:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.CUSTOMER,
            recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
            title: () => "Order Delivered",
            body: () => "Your order has been delivered.",
          },
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => normalizeIdList(payload.sellerId),
            title: () => "Order Delivered ✅",
            body: (payload) =>
              payload.orderId
                ? `Order #${payload.orderId} has been delivered to the customer.`
                : "Your order has been delivered to the customer.",
          },
          {
            role: NOTIFICATION_ROLES.DELIVERY,
            recipientIds: (payload) => normalizeIdList(payload.deliveryId),
            title: () => "Delivery Completed! 🏁",
            body: (payload) =>
              payload.orderId
                ? `You have successfully delivered order #${payload.orderId}.`
                : "Delivery completed successfully.",
          },
          {
            role: NOTIFICATION_ROLES.ADMIN,
            recipientIds: (payload) => normalizeIdList(payload.adminIds),
            title: () => "Order Delivered ✅",
            body: (payload) =>
              payload.orderId
                ? `Order #${payload.orderId} has been delivered to the customer.`
                : "An order has been delivered to the customer.",
          },
        ],
      };
    case NOTIFICATION_EVENTS.ORDER_CANCELLED:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.CUSTOMER,
            recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
            title: () => "Order Cancelled",
            body: (payload) => payload.customerMessage || "Your order has been cancelled.",
          },
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => normalizeIdList(payload.sellerId || payload.sellerIds),
            title: () => "Order Cancelled",
            body: (payload) =>
              payload.sellerMessage ||
              (payload.orderId
                ? `Order #${payload.orderId} has been cancelled.`
                : "An order has been cancelled."),
          },
        ],
      };
    case NOTIFICATION_EVENTS.REFUND_INITIATED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Refund Initiated",
        body: () => "Refund has been initiated for your order.",
      };
    case NOTIFICATION_EVENTS.REFERRAL_CASHBACK_CREDITED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Referral Cashback Credited 🎉",
        body: (payload) => {
          const amount = Number(payload?.data?.amount || 0);
          const friend = String(payload?.data?.friendName || "your friend");
          return `₹${amount.toLocaleString("en-IN")} has been added to your wallet because ${friend} completed their first order.`;
        },
      };
    case NOTIFICATION_EVENTS.REFUND_COMPLETED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Refund Completed",
        body: () => "Refund has been completed.",
      };
    case NOTIFICATION_EVENTS.NEW_ORDER:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) =>
          normalizeIdList(payload.sellerId || payload.sellerIds),
        title: () => "New Order",
        body: (payload) => {
          const amount = Number(payload.sellerEarning);
          const amountSuffix =
            Number.isFinite(amount) && amount > 0
              ? ` Your earning: ₹${Math.round(amount).toLocaleString("en-IN")}.`
              : "";
          return payload.orderId
            ? `New order #${payload.orderId} received.${amountSuffix}`
            : `You have received a new order.${amountSuffix}`;
        },
      };
    case NOTIFICATION_EVENTS.SELLER_TIMEOUT_ALERT:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId || payload.sellerIds),
        title: () => "Action Required: Order Pending",
        body: (payload) => payload.sellerMessage || `Order #${payload.orderId} is pending acceptance over 10 min.`,
      };
    case NOTIFICATION_EVENTS.NO_RIDER_ALERT:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId || payload.sellerIds),
        title: () => "Action Required: No Rider Available",
        body: (payload) => payload.sellerMessage || `No rider accepted Order #${payload.orderId}. Please assign own delivery boy or cancel.`,
      };
    case NOTIFICATION_EVENTS.NEW_PHOTO_ORDER:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => normalizeIdList(payload.sellerId),
            title: () => "New Photo Order 📸",
            body: (payload) => {
              const customerName = String(payload.customerName || "").trim();
              return customerName
                ? `${customerName} sent you a photo order. Tap to view.`
                : "A customer sent you a photo order. Tap to view.";
            },
          },
          {
            role: NOTIFICATION_ROLES.ADMIN,
            recipientIds: (payload) => normalizeIdList(payload.adminIds),
            title: () => "New Photo Order 📸",
            body: (payload) => {
              const customerName = String(payload.customerName || "").trim() || "A customer";
              const sellerName = String(payload.sellerName || "").trim() || "a seller";
              return `${customerName} sent a photo order to ${sellerName}. Tap to view.`;
            },
          },
        ],
      };
    case NOTIFICATION_EVENTS.PHOTO_ORDER_MESSAGE:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: (payload) =>
          `Message from ${String(payload.customerName || "").trim() || "Customer"}`,
        body: (payload) => truncateText(payload.text || "New message on your photo order"),
      };
    case NOTIFICATION_EVENTS.DELIVERY_ASSIGNED:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: () => "Delivery Assigned",
        body: (payload) =>
          payload.orderId
            ? `You have been assigned order #${payload.orderId}.`
            : "A new delivery has been assigned to you.",
      };
    case NOTIFICATION_EVENTS.NEW_DELIVERY_BROADCAST:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryIds),
        title: (payload) =>
          payload.isExpress ? "⚡ Express Delivery Request" : "New Delivery Request 🛍️",
        body: (payload) =>
          payload.orderId
            ? `${payload.isExpress ? "Express order" : "New order"} #${payload.orderId} is available nearby.`
            : "A new delivery request is available nearby.",
      };
    case NOTIFICATION_EVENTS.ORDER_READY:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: () => "Order Ready",
        body: (payload) =>
          payload.orderId
            ? `Order #${payload.orderId} is ready for pickup.`
            : "An order is ready for pickup.",
      };
    case NOTIFICATION_EVENTS.SHIPMENT_AWB_ASSIGNED:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.CUSTOMER,
            recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
            title: () => "Order Shipped 📦",
            body: (payload) => {
              const via = payload.courierName ? ` via ${payload.courierName}` : "";
              const awb = payload.awbCode ? ` AWB: ${payload.awbCode}.` : "";
              return `Your order${payload.orderId ? ` #${payload.orderId}` : ""} is being shipped${via}.${awb}`;
            },
          },
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => normalizeIdList(payload.sellerId),
            title: () => "Shipment Created 📦",
            body: (payload) => {
              const via = payload.courierName ? ` with ${payload.courierName}` : "";
              const awb = payload.awbCode ? ` (AWB ${payload.awbCode})` : "";
              return `Order #${payload.orderId} is booked${via}${awb}. Keep the package ready for pickup.`;
            },
          },
        ],
      };
    case NOTIFICATION_EVENTS.SHIPMENT_STATUS_UPDATE:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.CUSTOMER,
            recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
            title: (payload) => payload.customerTitle || "Shipment Update",
            body: (payload) => payload.customerBody || `Your order is now: ${payload.shipmentStatus}.`,
          },
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => (payload.notifySeller ? normalizeIdList(payload.sellerId) : []),
            title: (payload) => payload.sellerTitle || "Shipment Update",
            body: (payload) =>
              payload.sellerBody || `Order #${payload.orderId} shipment status: ${payload.shipmentStatus}.`,
          },
        ],
      };
    case NOTIFICATION_EVENTS.RIDER_ARRIVED_AT_STORE:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => normalizeIdList(payload.sellerId),
            title: () => "Delivery Partner Arrived 🛵",
            body: (payload) =>
              payload.orderId
                ? `The delivery partner has reached your shop for order #${payload.orderId}. Please hand over the order.`
                : "The delivery partner has reached your shop. Please hand over the order.",
          },
          {
            role: NOTIFICATION_ROLES.CUSTOMER,
            recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
            title: () => "Picking Up Your Order",
            body: () => "Your delivery partner has reached the store to pick up your order.",
          },
        ],
      };
    // ── Return Workflow Events ──────────────────────────────────────────────
    case NOTIFICATION_EVENTS.RETURN_REQUESTED:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => normalizeIdList(payload.sellerId),
            title: () => "Return Request Received",
            body: (payload) =>
              payload.orderId
                ? `Customer has requested a return for order #${payload.orderId}.`
                : "A new return request has been received.",
          },
          {
            role: NOTIFICATION_ROLES.ADMIN,
            recipientIds: (payload) => normalizeIdList(payload.adminIds),
            title: () => "New Return Request",
            body: (payload) =>
              payload.orderId
                ? `Customer requested a return for order #${payload.orderId}. Seller will review.`
                : "A new return request needs monitoring.",
          },
        ],
      };
    case NOTIFICATION_EVENTS.RETURN_APPROVED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "Return Approved ✅",
        body: (payload) =>
          payload.orderId
            ? `Your return request for order #${payload.orderId} has been approved. A delivery partner will collect the product.`
            : "Your return request has been approved.",
      };
    case NOTIFICATION_EVENTS.RETURN_REJECTED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "Return Request Rejected",
        body: (payload) =>
          `Your return request for order #${payload.orderId || ""} was rejected.${payload.data?.reason ? " Reason: " + payload.data.reason : ""
          }`,
      };
    case NOTIFICATION_EVENTS.NEW_RETURN_BROADCAST:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryIds),
        title: () => "New Return Pickup Task 📦",
        body: (payload) =>
          payload.orderId
            ? `Return pickup for order #${payload.orderId} is available nearby.`
            : "A new return pickup task is available nearby.",
      };
    case NOTIFICATION_EVENTS.RETURN_PICKUP_ASSIGNED:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: () => "Return Pickup Assigned",
        body: (payload) =>
          `Return pickup for order #${payload.orderId || ""}.${payload.data?.commission
            ? " Commission: ₹" + payload.data.commission + "."
            : ""
          } Check app for details.`,
      };
    case NOTIFICATION_EVENTS.RETURN_PICKUP_OTP:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "Your Return Pickup OTP 🔐",
        body: (payload) =>
          payload.data?.otp
            ? `Your return pickup OTP is ${payload.data.otp}. Share this with the delivery partner. Valid for 10 mins.`
            : "Your return pickup OTP has been sent.",
      };
    case NOTIFICATION_EVENTS.RETURN_DROP_OTP:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: () => "Return Drop OTP 🔐",
        body: (payload) =>
          payload.data?.otp
            ? `Return drop OTP for order #${payload.orderId}: ${payload.data.otp}. Share with delivery partner.`
            : "A return drop OTP has been generated.",
      };
    case NOTIFICATION_EVENTS.RETURN_COMPLETED:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => normalizeIdList(payload.sellerId),
            title: () => "Product Returned to Store",
            body: (payload) =>
              `Product for order #${payload.orderId || ""} has been returned. Admin QC is pending.`,
          },
          {
            role: NOTIFICATION_ROLES.ADMIN,
            recipientIds: (payload) => normalizeIdList(payload.adminIds),
            title: () => "Return Ready for QC",
            body: (payload) =>
              `Order #${payload.orderId || ""} returned to seller. Compare photos and complete QC.`,
          },
        ],
      };
    case NOTIFICATION_EVENTS.RETURN_QC_PASSED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "QC Passed — Refund Initiated 💸",
        body: (payload) =>
          `Quality check passed for order #${payload.orderId || ""}. Refund of ₹${payload.data?.refundAmount || 0
          } credited to your wallet.`,
      };
    case NOTIFICATION_EVENTS.RETURN_QC_FAILED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "QC Failed — No Refund",
        body: (payload) =>
          `Quality check failed for order #${payload.orderId || ""}. No refund will be issued.${payload.data?.note ? " Note: " + payload.data.note : ""
          }`,
      };
    case NOTIFICATION_EVENTS.SUPPORT_TICKET_MESSAGE:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.ADMIN,
            recipientIds: (payload) => {
              const fromRole = String(payload.fromRole || "").toLowerCase();
              if (fromRole === "admin") return [];
              return normalizeIdList(payload.adminIds);
            },
            title: (payload) => {
              const name = String(payload.userName || "Customer").trim() || "Customer";
              return `Support message from ${name}`;
            },
            body: (payload) => truncateText(payload.messageText || "New message"),
          },
          {
            role: NOTIFICATION_ROLES.CUSTOMER,
            recipientIds: (payload) => {
              const fromRole = String(payload.fromRole || "").toLowerCase();
              if (fromRole !== "admin") return [];
              return normalizeIdList(payload.userId || payload.customerId);
            },
            title: () => "Support reply",
            body: (payload) => truncateText(payload.messageText || "New message"),
          },
        ],
      };
    case NOTIFICATION_EVENTS.LOW_STOCK_ALERT:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: (payload) => {
          const productName = String(payload.productName || "Product").trim() || "Product";
          return `${productName} is running low`;
        },
        body: (payload) => {
          const variantName = String(payload.variantName || "").trim();
          const currentStock = Number(payload.currentStock || 0);
          const itemLabel = variantName ? `${variantName}` : "this item";
          return `Only ${currentStock} left for ${itemLabel}. Restock soon.`;
        },
      };
    case NOTIFICATION_EVENTS.PRODUCT_UPDATED_BY_SELLER:
      return {
        role: NOTIFICATION_ROLES.ADMIN,
        recipientIds: (payload) => normalizeIdList(payload.adminIds),
        title: () => "Seller updated a product",
        body: (payload) => {
          const sellerName = String(payload.sellerName || "A seller").trim() || "A seller";
          const productName = String(payload.productName || "a product").trim() || "a product";
          return `${sellerName} updated ${productName}. Review the latest changes.`;
        },
      };
    case NOTIFICATION_EVENTS.NEW_SELLER_REGISTERED:
      return {
        role: NOTIFICATION_ROLES.ADMIN,
        recipientIds: (payload) => normalizeIdList(payload.adminIds),
        title: () => "New seller registration",
        body: (payload) => {
          const shopName = String(payload.shopName || "").trim();
          const sellerName = String(payload.sellerName || "A seller").trim() || "A seller";
          return shopName
            ? `${sellerName} registered shop "${shopName}". Review the application.`
            : `${sellerName} submitted a new seller application.`;
        },
      };
    case NOTIFICATION_EVENTS.NEW_DELIVERY_REGISTERED:
      return {
        role: NOTIFICATION_ROLES.ADMIN,
        recipientIds: (payload) => normalizeIdList(payload.adminIds),
        title: () => "New Delivery Partner Registration",
        body: (payload) => {
          const deliveryName = String(payload.deliveryName || "A delivery partner").trim() || "A delivery partner";
          return `${deliveryName} submitted a new delivery partner application.`;
        },
      };
    case NOTIFICATION_EVENTS.DELIVERY_APPROVED:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: () => "Application Approved! 🎉",
        body: () => "Your delivery partner application has been approved. You can now start receiving orders.",
      };
    case NOTIFICATION_EVENTS.DELIVERY_REJECTED:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: () => "Application Update",
        body: () => "Your delivery partner application has been reviewed and unfortunately rejected at this time.",
      };
    case NOTIFICATION_EVENTS.PRODUCT_DEMAND_REGISTERED:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: () => "Customer Wants This Product 🙋",
        body: (payload) => {
          const productName = String(payload.productName || "a product").trim() || "a product";
          return `A customer is waiting for ${productName} to come back in stock. Restock soon to win the sale.`;
        },
      };
    case NOTIFICATION_EVENTS.PRODUCT_BACK_IN_STOCK:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.customerId || payload.userId),
        title: () => "Back In Stock! 🎉",
        body: (payload) => {
          const productName = String(payload.productName || "An item").trim() || "An item";
          return `${productName} you wanted is back in stock. Grab it before it sells out again!`;
        },
      };
    case NOTIFICATION_EVENTS.BIRTHDAY_WISH:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: (payload) => {
          const firstName = String(payload.name || "").trim().split(/\s+/)[0];
          return firstName ? `Happy Birthday, ${firstName}! 🎂` : "Happy Birthday! 🎂";
        },
        body: () => "Wishing you a wonderful day from SEVA FAST. Enjoy your special day!",
      };
    default:
      return null;
  }
}

function eventData(eventType, payload = {}, role) {
  if (eventType === NOTIFICATION_EVENTS.LOW_STOCK_ALERT) {
    const productId = String(payload.productId || "").trim() || undefined;
    return {
      eventType,
      productId,
      currentStock: Number(payload.currentStock || 0),
      threshold: Number(payload.threshold || 0),
      variantSku: String(payload.variantSku || "").trim() || undefined,
      variantName: String(payload.variantName || "").trim() || undefined,
      imageUrl: String(payload.imageUrl || "").trim() || undefined,
      link: buildSellerInventoryLink(productId),
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.SUPPORT_TICKET_MESSAGE) {
    const ticketId = String(payload.ticketId || "").trim() || undefined;
    const link =
      role === NOTIFICATION_ROLES.ADMIN
        ? buildAdminSupportLink(ticketId)
        : buildCustomerSupportLink(ticketId);

    return {
      eventType,
      ticketId,
      link,
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.PRODUCT_UPDATED_BY_SELLER) {
    const productId = String(payload.productId || "").trim() || undefined;
    return {
      eventType,
      productId,
      sellerId: String(payload.sellerId || "").trim() || undefined,
      sellerName: String(payload.sellerName || "").trim() || undefined,
      productName: String(payload.productName || "").trim() || undefined,
      link: buildAdminProductsLink(productId),
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.NEW_SELLER_REGISTERED) {
    const sellerId = String(payload.sellerId || "").trim() || undefined;
    return {
      eventType,
      sellerId,
      sellerName: String(payload.sellerName || "").trim() || undefined,
      shopName: String(payload.shopName || "").trim() || undefined,
      email: String(payload.email || "").trim() || undefined,
      phone: String(payload.phone || "").trim() || undefined,
      link: buildAppPath("/admin/pending-sellers"),
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.NEW_DELIVERY_REGISTERED) {
    const deliveryId = String(payload.deliveryId || "").trim() || undefined;
    return {
      eventType,
      deliveryId,
      deliveryName: String(payload.deliveryName || "").trim() || undefined,
      email: String(payload.email || "").trim() || undefined,
      phone: String(payload.phone || "").trim() || undefined,
      link: buildAppPath("/admin/pending-riders"),
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.DELIVERY_APPROVED || eventType === NOTIFICATION_EVENTS.DELIVERY_REJECTED) {
    const deliveryId = String(payload.deliveryId || "").trim() || undefined;
    return {
      eventType,
      deliveryId,
      link: buildAppPath("/delivery"),
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.PRODUCT_DEMAND_REGISTERED) {
    const productId = String(payload.productId || "").trim() || undefined;
    return {
      eventType,
      productId,
      variantSku: String(payload.variantSku || "").trim() || undefined,
      link: buildAppPath("/seller/demands"),
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.PRODUCT_BACK_IN_STOCK) {
    const productId = String(payload.productId || "").trim() || undefined;
    return {
      eventType,
      productId,
      variantSku: String(payload.variantSku || "").trim() || undefined,
      link: buildProductDetailLink(productId),
      ...(payload.data || {}),
    };
  }

  if (
    eventType === NOTIFICATION_EVENTS.NEW_PHOTO_ORDER ||
    eventType === NOTIFICATION_EVENTS.PHOTO_ORDER_MESSAGE
  ) {
    const orderId = String(payload.orderId || "").trim() || undefined;
    return {
      eventType,
      orderId,
      link:
        role === NOTIFICATION_ROLES.ADMIN
          ? buildAppPath("/admin/photo-orders")
          : buildSellerPhotoOrderLink(orderId),
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.REFERRAL_CASHBACK_CREDITED) {
    return {
      eventType,
      link: buildAppPath("/wallet"),
      amount: String(payload?.data?.amount ?? ""),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.BIRTHDAY_WISH) {
    return {
      eventType,
      birthdayYear: payload.birthdayYear,
      link: buildAppPath("/profile"),
      ...(payload.data || {}),
    };
  }

  const orderId = String(payload.orderId || "").trim() || undefined;
  const checkoutGroupId = String(payload.checkoutGroupId || "").trim() || undefined;
  const link =
    role === NOTIFICATION_ROLES.ADMIN &&
      (eventType === NOTIFICATION_EVENTS.RETURN_REQUESTED ||
        eventType === NOTIFICATION_EVENTS.RETURN_COMPLETED)
      ? buildAdminReturnsLink(orderId)
      : role === NOTIFICATION_ROLES.ADMIN
        ? buildAdminOrderLink(orderId)
      : role === NOTIFICATION_ROLES.SELLER &&
          (eventType === NOTIFICATION_EVENTS.RETURN_REQUESTED ||
            eventType === NOTIFICATION_EVENTS.RETURN_COMPLETED)
        ? buildSellerReturnsLink(orderId)
        : role === NOTIFICATION_ROLES.SELLER
          ? buildSellerOrderLink(orderId)
          : role === NOTIFICATION_ROLES.DELIVERY
            ? buildDeliveryOrderLink(orderId)
            : buildOrderLink(orderId);
  return {
    eventType,
    orderId,
    checkoutGroupId,
    link,
    ...(payload.data || {}),
  };
}

export function buildNotification(eventType, payload = {}) {
  const result = eventDefinition(eventType);
  if (!result) return [];

  const definitions = result.multi ? result.definitions : [result];
  const notifications = [];

  for (const def of definitions) {
    const recipientIds = def.recipientIds(payload);
    if (!recipientIds.length) continue;

    const role = def.role;
    const title = def.title(payload);
    const body = def.body(payload);
    const data = eventData(eventType, payload, role);

    recipientIds.forEach((recipientId) => {
      notifications.push({
        userId: recipientId,
        role,
        recipient: recipientId,
        recipientModel: ROLE_TO_RECIPIENT_MODEL[role],
        type: eventType,
        title,
        body,
        message: body,
        data,
        channel: "push",
        provider: "fcm",
      });
    });
  }

  return notifications;
}

export default {
  buildNotification,
};
