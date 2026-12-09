import mongoose from "mongoose";

// One editable row per automated event type — these are the only message
// types the order/birthday dispatcher ever looks up (see whatsapp.templates.js).
export const WHATSAPP_TEMPLATE_TYPES = [
  "order_placed",
  "out_for_delivery",
  "order_delivered",
  "order_cancelled",
  "wallet_update",
  "plan_purchased",
  "birthday_wish",
  "birthday_wish_coupon",
  "campaign",
  "campaign_image",
  "campaign_v2",
  "campaign_image_v2",
];

// Mirrors Meta's template review states, plus NOT_SUBMITTED for a template
// that only exists locally so far.
export const META_TEMPLATE_STATUSES = [
  "NOT_SUBMITTED",
  "PENDING",
  "APPROVED",
  "REJECTED",
  "PAUSED",
  "DISABLED",
];

const whatsappTemplateSchema = new mongoose.Schema(
  {
    messageType: {
      type: String,
      enum: WHATSAPP_TEMPLATE_TYPES,
      required: true,
      unique: true,
    },
    // Admin-authored draft, with named {placeholders}. Editing this does
    // NOT change what customers receive — it must be submitted to Meta and
    // approved first, at which point it is copied into approvedText.
    text: {
      type: String,
      required: true,
      trim: true,
    },
    // The exact copy Meta has approved. This is the only text the dispatcher
    // will ever send, so an unapproved edit can never reach a customer.
    approvedText: {
      type: String,
      trim: true,
      default: "",
    },
    metaTemplateId: { type: String, trim: true, default: "" },
    metaTemplateName: { type: String, trim: true, default: "" },
    metaLanguage: { type: String, trim: true, default: "en" },
    metaCategory: { type: String, trim: true, default: "UTILITY" },
    metaStatus: {
      type: String,
      enum: META_TEMPLATE_STATUSES,
      default: "NOT_SUBMITTED",
      index: true,
    },
    metaRejectedReason: { type: String, trim: true, default: "" },
    submittedAt: { type: Date, default: null },
    lastSyncedAt: { type: Date, default: null },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },
  },
  { timestamps: true },
);

export default mongoose.models.WhatsAppTemplate ||
  mongoose.model("WhatsAppTemplate", whatsappTemplateSchema);
