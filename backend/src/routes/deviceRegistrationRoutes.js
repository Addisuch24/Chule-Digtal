const express = require("express");
const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("../config/env");
const deviceRegistrationController = require("../controllers/deviceRegistrationController");
const { createRateLimiter } = require("../middleware/rateLimitMiddleware");

const router = express.Router();

const deviceMutationLimiter = createRateLimiter({
  window: "1 m",
  max: 30,
  keyPrefix: "device_tokens",
  keyType: "ip_or_user",
  failMode: "degraded",
  message: "Too many device registration requests. Please try again shortly.",
});

function optionalAuthenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    req.user = null;
    return next();
  }

  const parts = authHeader.split(" ");
  if (parts.length === 2 && parts[0] === "Bearer") {
    try {
      const secret = getJwtSecret();
      const decoded = jwt.verify(parts[1], secret);
      req.user = {
        id: decoded.id ?? decoded.userId,
        username: decoded.username,
      };
    } catch (e) {
      req.user = null;
    }
  }
  next();
}

// Register or update device push token (logged in or logged out)
router.post(
  "/register",
  optionalAuthenticate,
  deviceMutationLimiter,
  deviceRegistrationController.registerDevice
);

// Disassociate user from device upon logout (retains logged-out delivery)
router.post(
  "/logout",
  deviceMutationLimiter,
  deviceRegistrationController.logoutDevice
);

// Unregister / opt-out
router.delete(
  "/:deviceToken",
  deviceMutationLimiter,
  deviceRegistrationController.unregisterDevice
);
router.post(
  "/unregister",
  deviceMutationLimiter,
  deviceRegistrationController.unregisterDevice
);

module.exports = router;
