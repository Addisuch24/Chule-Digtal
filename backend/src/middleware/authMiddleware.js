const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("../config/env");
const authModel = require("../models/authModel");

async function authenticateToken(req, res, next) {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({
        success: false,
        message: "Authorization header is required",
      });
    }

    const parts = authHeader.split(" ");

    if (parts.length !== 2 || parts[0] !== "Bearer") {
      return res.status(401).json({
        success: false,
        message: "Invalid authorization format",
      });
    }

    const token = parts[1];
    const secret = getJwtSecret();

    const decoded = jwt.verify(token, secret);
    const userId = decoded.id ?? decoded.userId;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired token",
      });
    }

    const user = await authModel.findFamilyMemberById(userId);
    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Account not found",
      });
    }

    if (!user.is_active) {
      return res.status(401).json({
        success: false,
        code: "ACCOUNT_SUSPENDED",
        message: "Your account has been suspended. Please contact the Super Admin.",
      });
    }

    if (
      decoded.tokenVersion !== undefined &&
      Number(decoded.tokenVersion) !== Number(user.token_version)
    ) {
      return res.status(401).json({
        success: false,
        code: "SESSION_REVOKED",
        message: "Session is no longer valid. Please sign in again.",
      });
    }

    req.user = {
      id: user.id,
      username: user.username,
      fullName: user.full_name,
      email: user.email,
      accountRole: user.account_role || "NORMAL_MEMBER",
      isActive: Boolean(user.is_active),
    };

    next();
  } catch (error) {
    console.warn(`[AUTH MIDDLEWARE DIAGNOSTIC] Token verification failed: ${error.message}`);
    return res.status(401).json({
      success: false,
      message: "Invalid or expired token",
    });
  }
}

function requireSuperAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: "Authentication is required",
    });
  }

  if (req.user.accountRole !== "SUPER_ADMIN") {
    return res.status(403).json({
      success: false,
      message: "Forbidden: Super Admin access is required",
    });
  }

  next();
}

module.exports = {
  authenticateToken,
  requireSuperAdmin,
};
