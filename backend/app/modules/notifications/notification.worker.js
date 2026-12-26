import Notification from "./notification.model.js";
import PushToken from "./token.model.js";
import NotificationPreference from "./preference.model.js";
import Seller from "../../models/seller.js";
import Delivery from "../../models/delivery.js";
import {
  notificationQueue,
  notificationDeadQueue,
  NOTIFICATION_JOB_NAMES,
  getNotificationQueueStats,
} from "./notification.queue.js";
import { sendFCM } from "./firebase.service.js";
import {
  INVALID_FCM_TOKEN_CODES,
  NOTIFICATION_QUEUE_CONCURRENCY,
  NOTIFICATION_QUEUE_JOB_TIMEOUT_MS,
} from "./notification.constants.js";
import { isRedisEnabled } from "../../config/redis.js";
import logger from "../../services/logger.js";
import {
  incrementCounter,
  recordHistogram,
  setGauge,
} from "../../services/metrics.js";

function failedCodeOf(responseItem) {
  return String(responseItem?.error?.code || "").trim();
}

function shouldRetryForResponses(responses = []) {
  if (!responses.length) return true;
  for (const response of responses) {
    if (response?.success) return false;
    const code = failedCodeOf(response);
    if (!INVALID_FCM_TOKEN_CODES.has(code)) {
      return true;
    }
  }
  return false;
}

async function refreshQueueMetrics() {
  try {
    const stats = await getNotificationQueueStats();
    setGauge("notifications_queue_size", Number(stats.size || 0));
    setGauge("notifications_queue_waiting", Number(stats.waiting || 0));
    setGauge("notifications_queue_active", Number(stats.active || 0));
    setGauge("notifications_queue_failed", Number(stats.failed || 0));
  } catch (error) {
    logger.debug("Notification queue metrics refresh failed", {
      message: error.message,
    });
  }
}

async function deactivateInvalidTokens(tokens = [], responses = []) {
  const invalidUpdates = [];

  responses.forEach((response, index) => {
    if (response?.success) return;
    const code = failedCodeOf(response);
    if (!INVALID_FCM_TOKEN_CODES.has(code)) return;
    const tokenDoc = tokens[index];
    if (tokenDoc?._id) {
      let reason = "FCM_TOKEN_INVALID";
      if (code === "messaging/mismatched-credential") {
        reason = "FCM_SENDER_ID_MISMATCH";
        logger.warn("[NotificationWorker] Token rejected with SenderId mismatch", {
          tokenId: tokenDoc._id,
          platform: tokenDoc.platform,
          role: tokenDoc.role,
          message: "The mobile app was built with a different Firebase project than the backend service account. Align google-services.json or set FIREBASE_SERVICE_ACCOUNT_APP.",
        });
      }
      invalidUpdates.push({ id: tokenDoc._id, reason });
    }
  });

  if (!invalidUpdates.length) {
    return 0;
  }

  // Group by reason and batch update via updateMany
  const byReason = new Map();
  for (const item of invalidUpdates) {
    if (!byReason.has(item.reason)) {
      byReason.set(item.reason, []);
    }
    byReason.get(item.reason).push(item.id);
  }

  for (const [reason, ids] of byReason.entries()) {
    await PushToken.updateMany(
      { _id: { $in: ids } },
      {
        $set: {
          isActive: false,
          invalidReason: reason,
          invalidatedAt: new Date(),
          lastUsedAt: new Date(),
        },
      },
    );
  }

  incrementCounter("notifications_invalid_tokens_total", {}, invalidUpdates.length);
  return invalidUpdates.length;
}

const tokenTime = (doc) => new Date(doc?.lastUsedAt || 0).getTime() || 0;

/**
 * Browser tokens registered after the newest app token. FCM keeps accepting app
 * tokens long after the user has moved to a browser, so an old app token must not
 * silence the browser they use now. Older browser tokens stay excluded: they are
 * most likely the same phone before the app was installed.
 */
export function selectWebTokensNewerThanApp(webTokens = [], appTokens = []) {
  const newestApp = Math.max(0, ...appTokens.map(tokenTime));
  return webTokens.filter((doc) => tokenTime(doc) > newestApp);
}

export async function deliverNotificationById(notificationId) {
  if (!notificationId) {
    return;
  }

  const notification = await Notification.findById(notificationId);
  if (!notification) {
    return;
  }

  // Sellers/delivery partners who are currently logged out should not
  // receive any push/sound for order notifications — the Notification doc
  // above is still recorded so it shows up in their in-app list once they
  // log back in, but the push itself is suppressed here.
  const role = String(notification.role || "").toLowerCase();
  if (role === "seller" || role === "delivery") {
    const Model = role === "delivery" ? Delivery : Seller;
    const account = await Model.findById(notification.userId).select("isLoggedIn").lean();
    if (!account || account.isLoggedIn !== true) {
      await Notification.updateOne(
        { _id: notification._id },
        {
          $set: {
            status: "sent",
            failureReason: "Recipient is logged out — push suppressed",
            deliveryStats: { attempted: 0, sent: 0, failed: 0, invalidTokens: 0 },
          },
        },
      );
      incrementCounter("notifications_total", {
        status: "sent",
        eventType: notification.type,
        role: notification.role,
      });
      return;
    }
  }

  const preference = await NotificationPreference.findOne({
    userId: notification.userId,
    role: notification.role,
  }).lean();

  if (preference && preference.pushNotifications === false) {
    await Notification.updateOne(
      { _id: notification._id },
      {
        $set: {
          status: "sent",
          failureReason: "Push notifications disabled by user preference",
          deliveryStats: {
            attempted: 0,
            sent: 0,
            failed: 0,
            invalidTokens: 0,
          },
        },
      },
    );
    incrementCounter("notifications_total", {
      status: "sent",
      eventType: notification.type,
      role: notification.role,
    });
    return;
  }

  const tokens = await PushToken.find({
    userId: notification.userId,
    role: notification.role,
    isActive: true,
  })
    .sort({ lastUsedAt: -1 })
    .lean();

  if (!tokens.length) {
    await Notification.updateOne(
      { _id: notification._id },
      {
        $set: {
          status: "failed",
          failureReason: "No active push tokens for user",
          deliveryStats: {
            attempted: 0,
            sent: 0,
            failed: 0,
            invalidTokens: 0,
          },
        },
      },
    );
    incrementCounter("notifications_total", {
      status: "failed",
      eventType: notification.type,
      role: notification.role,
    });
    return;
  }

  const ORDER_ALERT_EVENT_TYPES = new Set([
    "NEW_ORDER",
    "NEW_DELIVERY_BROADCAST",
    "NEW_RETURN_BROADCAST",
    "DELIVERY_ASSIGNED",
    "ORDER_READY",
    "RIDER_ARRIVED_AT_STORE",
    "SELLER_TIMEOUT_ALERT",
    "NO_RIDER_ALERT",
    "NEW_PHOTO_ORDER",
  ]);
  const isOrderAlertType = ORDER_ALERT_EVENT_TYPES.has(
    String(notification.type || "").toUpperCase()
  );

  // Split tokens by platform (web vs app) so each can use appropriate Firebase client
  const webTokens = tokens.filter((t) => t.platform !== "app");
  const appTokens = tokens.filter((t) => t.platform === "app");

  const sendPayload = {
    title: notification.title,
    body: notification.body || notification.message,
    message: notification.message,
    data: notification.data || {},
  };

  const baseOptions = {
    sound: preference?.sound !== false,
    vibration: preference?.vibration !== false,
    orderAlert: isOrderAlertType,
  };

  // Tokens carry no device id, so we can't tell whether a user's web and app tokens
  // are the same phone. Prefer the app token to avoid the same push showing twice.
  // Order alerts also go to browsers used more recently than the app; otherwise web
  // tokens are only used when there is no app token, or every app token failed.
  const sendToTokens = (tokenDocs, platform) => {
    const uniqueDocs = [];
    const seen = new Set();
    for (const doc of tokenDocs) {
      if (!doc.token || seen.has(doc.token)) continue;
      seen.add(doc.token);
      uniqueDocs.push(doc);
    }
    return sendFCM(
      uniqueDocs.map((t) => t.token),
      sendPayload,
      { ...baseOptions, platform },
    ).then((res) => ({ ...res, tokenDocs: uniqueDocs }));
  };

  const dispatch = async () => {
    if (appTokens.length === 0) {
      return webTokens.length > 0 ? [await sendToTokens(webTokens, "web")] : [];
    }
    const appResult = await sendToTokens(appTokens, "app");
    if (Number(appResult.successCount || 0) === 0 && webTokens.length > 0) {
      return [appResult, await sendToTokens(webTokens, "web")];
    }
    const recentWebTokens = isOrderAlertType
      ? selectWebTokensNewerThanApp(webTokens, appTokens)
      : [];
    if (recentWebTokens.length > 0) {
      try {
        return [appResult, await sendToTokens(recentWebTokens, "web")];
      } catch (error) {
        // The app push already went out; don't report the whole notification as failed.
        logger.warn("Browser order alert failed after app push", {
          notificationId: String(notification._id),
          message: error.message,
        });
      }
    }
    return [appResult];
  };

  let aggregatedResponse = {
    successCount: 0,
    failureCount: 0,
    responses: [],
    tokensOrdered: [],
  };

  try {
    const results = await Promise.race([
      dispatch(),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("FCM send timeout")),
          NOTIFICATION_QUEUE_JOB_TIMEOUT_MS(),
        ),
      ),
    ]);

    for (const res of results) {
      aggregatedResponse.successCount += Number(res?.successCount || 0);
      aggregatedResponse.failureCount += Number(res?.failureCount || 0);
      aggregatedResponse.responses.push(...(res?.responses || []));
      aggregatedResponse.tokensOrdered.push(...(res?.tokenDocs || []));
    }
  } catch (error) {
    await Notification.updateOne(
      { _id: notification._id },
      {
        $set: {
          status: "failed",
          failureReason: error.message,
        },
      },
    );
    incrementCounter("notifications_total", {
      status: "failed",
      eventType: notification.type,
      role: notification.role,
    });
    throw error;
  }

  const attempted = Number(aggregatedResponse.tokensOrdered.length || 0);
  const sent = Number(aggregatedResponse.successCount || 0);
  const failed = Number(aggregatedResponse.failureCount || 0);
  const responses = aggregatedResponse.responses || [];
  const invalidTokens = await deactivateInvalidTokens(aggregatedResponse.tokensOrdered, responses);
  const status = sent > 0 ? "sent" : "failed";
  const update = {
    status,
    failureReason: status === "failed" ? "Failed to deliver notification" : "",
    deliveryStats: {
      attempted,
      sent,
      failed,
      invalidTokens,
    },
  };
  if (status === "sent") {
    update.sentAt = new Date();
  }

  await Notification.updateOne({ _id: notification._id }, { $set: update });
  incrementCounter("notifications_total", {
    status,
    eventType: notification.type,
    role: notification.role,
  });

  if (sent === 0 && shouldRetryForResponses(responses)) {
    throw new Error("All notification sends failed");
  }
}

export async function processNotificationJob(job) {
  const { notificationId } = job.data || {};
  await deliverNotificationById(notificationId);
}

export function registerNotificationQueueProcessors() {
  if (!isRedisEnabled()) {
    logger.info("Redis disabled, skipping notification queue processor registration");
    return;
  }

  notificationQueue.process(
    NOTIFICATION_JOB_NAMES.SEND,
    NOTIFICATION_QUEUE_CONCURRENCY(),
    async (job) => {
      const startTime = Date.now();
      try {
        await processNotificationJob(job);
        incrementCounter("queue_jobs_total", {
          queue: "notifications",
          status: "completed",
        });
        recordHistogram("queue_job_duration_seconds", (Date.now() - startTime) / 1000, {
          queue: "notifications",
        });
      } catch (error) {
        incrementCounter("queue_jobs_total", {
          queue: "notifications",
          status: "failed",
        });
        recordHistogram("queue_job_duration_seconds", (Date.now() - startTime) / 1000, {
          queue: "notifications",
        });
        throw error;
      } finally {
        await refreshQueueMetrics();
      }
    },
  );

  notificationQueue.on("failed", async (job, err) => {
    logger.error("Notification queue job failed", {
      queue: "notifications",
      jobId: job?.id,
      attemptsMade: job?.attemptsMade,
      error: err?.message,
    });

    const attempts = Number(job?.opts?.attempts || 1);
    if (Number(job?.attemptsMade || 0) >= attempts) {
      try {
        await notificationDeadQueue.add(
          NOTIFICATION_JOB_NAMES.DEAD_LETTER,
          {
            failedJobId: job?.id,
            originalData: job?.data || {},
            error: err?.message || "Unknown error",
            failedAt: new Date().toISOString(),
          },
          {
            removeOnComplete: true,
            removeOnFail: false,
          },
        );
      } catch (deadError) {
        logger.error("Failed to enqueue dead-letter notification job", {
          message: deadError.message,
        });
      }
    }
  });

  notificationQueue.on("completed", (job) => {
    logger.debug("Notification queue job completed", {
      queue: "notifications",
      jobId: job?.id,
    });
  });

  logger.info("Notification queue processors registered", {
    queue: "notifications",
    deadQueue: "notifications-dead",
    concurrency: NOTIFICATION_QUEUE_CONCURRENCY(),
  });
}

export default {
  deliverNotificationById,
  registerNotificationQueueProcessors,
};
