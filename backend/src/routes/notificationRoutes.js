const express = require("express");
const notificationController = require("../controllers/notificationController");
const { authenticateToken } = require("../middleware/authMiddleware");
const {
  createRateLimiter,
  RATE_LIMIT_POLICIES,
} = require("../middleware/rateLimitMiddleware");

const router = express.Router();
const mutationLimiter = createRateLimiter(RATE_LIMIT_POLICIES.businessMutation);

router.use(authenticateToken);

router.post(
  "/",
  mutationLimiter,
  notificationController.createNotification
);

router.get(
  "/",
  notificationController.getNotificationsByRecipient
);
router.get(
  "/unread",
  (req, res, next) => {
    req.query.unread = "true";
    return notificationController.getNotificationsByRecipient(req, res, next);
  }
);
router.get(
  "/unread-count",
  notificationController.getUnreadNotificationCount
);
router.patch(
  "/read-all",
  mutationLimiter,
  notificationController.markAllNotificationsAsRead
);
router.get(
  "/recipient/:recipientId",
  notificationController.getNotificationsByRecipient
);
router.patch(
  "/:notificationId/read",
  mutationLimiter,
  notificationController.markNotificationAsRead
);
router.get(
  "/recipient/:recipientId/unread-count",
  notificationController.getUnreadNotificationCount
);
router.post("/bulk-delete", mutationLimiter, notificationController.deleteNotifications);
router.delete("/bulk", mutationLimiter, notificationController.deleteNotifications);
router.delete("/all", mutationLimiter, notificationController.deleteAllNotifications);
router.delete("/:notificationId", mutationLimiter, notificationController.deleteNotification);

router.get(
  "/:notificationId",
  notificationController.getNotificationById
);

module.exports = router;
