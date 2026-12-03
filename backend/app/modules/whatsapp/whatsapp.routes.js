import express from "express";
import multer from "multer";
import { verifyToken, allowRoles } from "../../middleware/authMiddleware.js";
import {
  getWhatsAppConfigStatus,
  uploadCampaignImage,
  createCampaign,
  listCampaigns,
  getCampaign,
  cancelCampaign,
  getCampaignMessages,
  listWhatsAppTemplates,
  updateWhatsAppTemplate,
  resetWhatsAppTemplate,
  submitTemplate,
  submitAllTemplatesToMeta,
  syncTemplates,
  listWhatsAppMessages,
} from "./whatsapp.controller.js";
import { verifyWhatsAppWebhook, handleWhatsAppWebhook } from "./whatsapp.webhook.js";

const upload = multer({ storage: multer.memoryStorage() });

// Admin-only campaign management + message tracking, mounted at /api/admin/whatsapp
const whatsappAdminRouter = express.Router();
whatsappAdminRouter.use(verifyToken);
whatsappAdminRouter.use(allowRoles("admin"));

whatsappAdminRouter.get("/config-status", getWhatsAppConfigStatus);
whatsappAdminRouter.post("/campaigns/upload-image", upload.single("image"), uploadCampaignImage);
whatsappAdminRouter.post("/campaigns", createCampaign);
whatsappAdminRouter.get("/campaigns", listCampaigns);
whatsappAdminRouter.get("/campaigns/:id", getCampaign);
whatsappAdminRouter.post("/campaigns/:id/cancel", cancelCampaign);
whatsappAdminRouter.get("/campaigns/:id/messages", getCampaignMessages);
whatsappAdminRouter.get("/messages", listWhatsAppMessages);
whatsappAdminRouter.get("/templates", listWhatsAppTemplates);
whatsappAdminRouter.post("/templates/sync", syncTemplates);
whatsappAdminRouter.post("/templates/submit-all", submitAllTemplatesToMeta);
whatsappAdminRouter.put("/templates/:messageType", updateWhatsAppTemplate);
whatsappAdminRouter.post("/templates/:messageType/submit", submitTemplate);
whatsappAdminRouter.delete("/templates/:messageType", resetWhatsAppTemplate);

/**
 * Public webhook, mounted at /api/whatsapp/webhook — Meta calls this
 * unauthenticated, so it must sit outside the admin router. Authenticity is
 * established by the X-Hub-Signature-256 HMAC inside the handler, which
 * requires the raw body (see the express.raw mount in index.js).
 */
const whatsappWebhookRouter = express.Router();
whatsappWebhookRouter.get("/webhook", verifyWhatsAppWebhook);
whatsappWebhookRouter.post("/webhook", handleWhatsAppWebhook);

export { whatsappAdminRouter, whatsappWebhookRouter };
export default whatsappAdminRouter;
