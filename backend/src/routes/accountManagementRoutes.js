const express = require("express");
const accountManagementController = require("../controllers/accountManagementController");
const {
  authenticateToken,
  requireSuperAdmin,
} = require("../middleware/authMiddleware");
const {
  createRateLimiter,
  RATE_LIMIT_POLICIES,
} = require("../middleware/rateLimitMiddleware");

const router = express.Router();

const invitationAdminLimiter = createRateLimiter(
  RATE_LIMIT_POLICIES.invitationAdmin
);
const accountStatusAdminLimiter = createRateLimiter(
  RATE_LIMIT_POLICIES.accountStatusAdmin
);
const accountDeletionLimiter = createRateLimiter(
  RATE_LIMIT_POLICIES.accountDeletion
);
const accountReadAdminLimiter = createRateLimiter(
  RATE_LIMIT_POLICIES.accountReadAdmin
);

// Every administrative account-management endpoint requires authenticated SUPER_ADMIN
router.use(authenticateToken, requireSuperAdmin);

router.post(
  "/invitations",
  invitationAdminLimiter,
  accountManagementController.createInvitation
);
router.get(
  "/invitations",
  accountReadAdminLimiter,
  accountManagementController.listInvitations
);
router.post(
  "/invitations/:invitationId/revoke",
  invitationAdminLimiter,
  accountManagementController.revokeInvitation
);

router.get(
  "/members",
  accountReadAdminLimiter,
  accountManagementController.listMembers
);
router.get(
  "/members/:memberId",
  accountReadAdminLimiter,
  accountManagementController.getMemberDetails
);
router.post(
  "/members/:memberId/suspend",
  accountStatusAdminLimiter,
  accountManagementController.suspendMember
);
router.post(
  "/members/:memberId/reactivate",
  accountStatusAdminLimiter,
  accountManagementController.reactivateMember
);
router.delete(
  "/members/:memberId",
  accountDeletionLimiter,
  accountManagementController.deleteMember
);

router.get(
  "/activity",
  accountReadAdminLimiter,
  accountManagementController.listAuditActivity
);

module.exports = router;
