const express = require("express");
const accountManagementController = require("../controllers/accountManagementController");
const {
  authenticateToken,
  requireSuperAdmin,
} = require("../middleware/authMiddleware");

const router = express.Router();

// Every administrative account-management endpoint requires authenticated SUPER_ADMIN
router.use(authenticateToken, requireSuperAdmin);

router.post("/invitations", accountManagementController.createInvitation);
router.get("/invitations", accountManagementController.listInvitations);
router.post(
  "/invitations/:invitationId/revoke",
  accountManagementController.revokeInvitation
);

router.get("/members", accountManagementController.listMembers);
router.get("/members/:memberId", accountManagementController.getMemberDetails);
router.post(
  "/members/:memberId/suspend",
  accountManagementController.suspendMember
);
router.post(
  "/members/:memberId/reactivate",
  accountManagementController.reactivateMember
);
router.delete(
  "/members/:memberId",
  accountManagementController.deleteMember
);

router.get("/activity", accountManagementController.listAuditActivity);

module.exports = router;
