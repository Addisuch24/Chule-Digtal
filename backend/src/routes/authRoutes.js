const express = require("express");
const authController = require("../controllers/authController");
const { authenticateToken } = require("../middleware/authMiddleware");
const {
  createRateLimiter,
  RATE_LIMIT_POLICIES,
} = require("../middleware/rateLimitMiddleware");

const router = express.Router();

const loginLimiter = createRateLimiter(RATE_LIMIT_POLICIES.login);
const invitationValidationLimiter = createRateLimiter(
  RATE_LIMIT_POLICIES.invitationValidation
);
const registrationLimiter = createRateLimiter(RATE_LIMIT_POLICIES.registration);
const profileUpdateLimiter = createRateLimiter(RATE_LIMIT_POLICIES.profileUpdate);
const passwordChangeLimiter = createRateLimiter(
  RATE_LIMIT_POLICIES.passwordChange
);

router.post("/login", loginLimiter, authController.login);
router.post(
  "/invitations/validate",
  invitationValidationLimiter,
  authController.validateInvitation
);
router.post("/register", registrationLimiter, authController.register);
router.get("/me", authenticateToken, authController.getProfile);
router.patch(
  "/me",
  authenticateToken,
  profileUpdateLimiter,
  authController.updateProfile
);
router.patch(
  "/me/password",
  authenticateToken,
  passwordChangeLimiter,
  authController.changePassword
);

module.exports = router;
