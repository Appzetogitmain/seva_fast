import mongoose from "mongoose";

export const WHATSAPP_CAMPAIGN_TYPES = [
  "offer",
  "sale",
  "new_launch",
  "new_service",
  "festival",
  "announcement",
  "custom",
];

export const WHATSAPP_CAMPAIGN_CONTENT_TYPES = ["text", "image"];
export const WHATSAPP_AUDIENCE_TYPES = ["all", "selected"];
export const WHATSAPP_SCHEDULE_TYPES = ["immediate", "scheduled"];
export const WHATSAPP_CAMPAIGN_STATUSES = [
  "draft",
  "scheduled",
  "sending",
  "sent",
  "failed",
  "cancelled",
];

const whatsappCampaignSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },
    campaignType: {
      type: String,
      enum: WHATSAPP_CAMPAIGN_TYPES,
      default: "announcement",
    },
    // "text"  -> sent via the approved "campaign_text" Meta template.
    // "image" -> sent via "campaign_image", an IMAGE-header template with
    //            the same body; imageUrl becomes the header media.
    contentType: {
      type: String,
      enum: WHATSAPP_CAMPAIGN_CONTENT_TYPES,
      default: "text",
    },
    // The admin-authored campaign copy. It is passed to Meta as the
    // {message} parameter of the approved campaign template (the recipient's
    // name fills {name}). Meta forbids newlines in a parameter value, so
    // multi-line copy is flattened to a single line at send time.
    message: {
      type: String,
      required: true,
      trim: true,
    },
    // Required when contentType is "image" — a Cloudinary-hosted image URL
    // uploaded via POST /admin/whatsapp/campaigns/upload-image.
    imageUrl: {
      type: String,
      trim: true,
      default: "",
    },
    audienceType: {
      type: String,
      enum: WHATSAPP_AUDIENCE_TYPES,
      required: true,
    },
    targetCustomerIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    scheduleType: {
      type: String,
      enum: WHATSAPP_SCHEDULE_TYPES,
      default: "immediate",
    },
    scheduledAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: WHATSAPP_CAMPAIGN_STATUSES,
      default: "draft",
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
      default: null,
    },
    stats: {
      totalRecipients: { type: Number, default: 0 },
      sent: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
      skipped: { type: Number, default: 0 },
    },
    dispatchedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    failureReason: {
      type: String,
      default: "",
    },
  },
  { timestamps: true },
);

whatsappCampaignSchema.index({ status: 1, scheduleType: 1, scheduledAt: 1 });
whatsappCampaignSchema.index({ status: 1, scheduleType: 1, createdAt: 1 });

export default mongoose.models.WhatsAppCampaign ||
  mongoose.model("WhatsAppCampaign", whatsappCampaignSchema);
