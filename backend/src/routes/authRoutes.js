const express = require("express");
const authController = require("../controllers/authController");
const { authenticateToken } = require("../middleware/authMiddleware");
const { createRateLimiter } = require("../middleware/rateLimitMiddleware");

const router = express.Router();

const invitationValidationLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 40,
  keyPrefix: "invite_validate",
  message: "Too many invitation validation attempts. Please wait and try again.",
});

const registrationLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyPrefix: "auth_register",
  message: "Too many registration attempts. Please wait and try again.",
});

router.post("/login", authController.login);
router.post(
  "/invitations/validate",
  invitationValidationLimiter,
  authController.validateInvitation
);
router.post("/register", registrationLimiter, authController.register);
router.get("/me", authenticateToken, authController.getProfile);
router.patch("/me", authenticateToken, authController.updateProfile);
router.patch("/me/password", authenticateToken, authController.changePassword);

module.exports = router;
