const authService = require("../services/authService");
const { getTrustedClientIp } = require("../utils/clientIp");

function getClientIp(req) {
  return getTrustedClientIp(req);
}

async function login(req, res) {
  try {
    const { username, password } = req.body;

    if (!username || !username.trim()) {
      return res.status(400).json({
        success: false,
        message: "Username is required",
      });
    }

    if (!password) {
      return res.status(400).json({
        success: false,
        message: "Password is required",
      });
    }

    const result = await authService.login(username.trim(), password);

    if (!result) {
      return res.status(401).json({
        success: false,
        message: "Invalid username or password",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Login successful",
      data: result,
    });
  } catch (error) {
    if (error.code === "ACCOUNT_SUSPENDED") {
      return res.status(error.statusCode || 403).json({
        success: false,
        code: "ACCOUNT_SUSPENDED",
        message: error.message,
      });
    }

    console.error("[AUTH DIAGNOSTIC] Login exception:", error.message);

    return res.status(500).json({
      success: false,
      message: "Login failed",
    });
  }
}

async function validateInvitation(req, res) {
  try {
    const invitationInput =
      req.body?.invitationLink ?? req.body?.token ?? req.body?.invitationToken ?? "";

    const data = await authService.validateInvitation(invitationInput);

    return res.status(200).json({
      success: true,
      message: "Invitation is valid",
      data,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }

    console.error("[AUTH DIAGNOSTIC] Validate invitation error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to validate invitation",
    });
  }
}

async function register(req, res) {
  try {
    const {
      invitationLink,
      invitationToken,
      token,
      fullName,
      phone,
      email,
      googleAccount,
      username,
      password,
    } = req.body || {};

    const invitationInput = invitationLink ?? invitationToken ?? token ?? "";
    if (!invitationInput || !String(invitationInput).trim()) {
      return res.status(400).json({
        success: false,
        code: "INVITATION_REQUIRED",
        message: "A valid invitation link is required to register.",
      });
    }

    const nameToUse = fullName || req.body.name;
    const emailToUse = email || googleAccount;

    if (!nameToUse || !nameToUse.trim()) {
      return res.status(400).json({
        success: false,
        message: "Full name is required",
      });
    }

    if (emailToUse && emailToUse.trim()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(emailToUse.trim())) {
        return res.status(400).json({
          success: false,
          message: "Please enter a valid Google account email address",
        });
      }
    }

    if (!username || !username.trim()) {
      return res.status(400).json({
        success: false,
        message: "Username is required",
      });
    }

    if (!password) {
      return res.status(400).json({
        success: false,
        message: "Password is required",
      });
    }

    if (password.length < 4) {
      return res.status(400).json({
        success: false,
        message: "Password must be at least 4 characters",
      });
    }

    const result = await authService.register({
      invitationInput,
      fullName: nameToUse.trim(),
      phone: phone ? phone.trim() : null,
      email: emailToUse ? emailToUse.trim() : null,
      username: username.trim(),
      password,
      ipAddress: getClientIp(req),
    });

    return res.status(201).json({
      success: true,
      message: "Family member registered successfully",
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }

    if (error.code === "ER_DUP_ENTRY" || error.code === "23505") {
      const isEmail =
        (error.message && error.message.includes("email")) ||
        (error.detail && error.detail.includes("email"));
      if (isEmail) {
        return res.status(409).json({
          success: false,
          message: "Google account email is already registered",
        });
      }
      return res.status(409).json({
        success: false,
        message: "Username or email already exists",
      });
    }

    console.error("[AUTH DIAGNOSTIC] Registration error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Family member registration failed",
    });
  }
}

async function getProfile(req, res) {
  try {
    const userId = req.user.id;
    const userProfile = await authService.getProfile(userId);

    if (!userProfile) {
      return res.status(404).json({
        success: false,
        message: "Account not found or inactive",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Profile retrieved successfully",
      data: userProfile,
    });
  } catch (error) {
    console.error("[AUTH DIAGNOSTIC] Get profile error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to retrieve user profile",
    });
  }
}

async function updateProfile(req, res) {
  try {
    const body = req.body || {};

    const forbiddenPrivilegeFields = [
      "account_role",
      "accountRole",
      "role",
      "is_active",
      "isActive",
      "suspended_at",
      "suspendedAt",
      "suspended_by",
      "suspendedBy",
      "token_version",
      "tokenVersion",
    ];
    for (const field of forbiddenPrivilegeFields) {
      if (Object.prototype.hasOwnProperty.call(body, field)) {
        return res.status(403).json({
          success: false,
          message: "Account privileges and status cannot be modified via profile updates",
        });
      }
    }

    if (
      (Object.prototype.hasOwnProperty.call(body, "email") &&
        body.email !== req.user.email) ||
      (Object.prototype.hasOwnProperty.call(body, "username") &&
        body.username !== req.user.username)
    ) {
      return res.status(403).json({
        success: false,
        message: "Email and username cannot be changed via profile updates",
      });
    }

    const fullName = body.fullName ?? body.full_name;
    const phone = body.phone;

    if (!fullName || !String(fullName).trim()) {
      return res.status(400).json({
        success: false,
        message: "Full name is required",
      });
    }

    if (String(fullName).trim().length > 150) {
      return res.status(400).json({
        success: false,
        message: "Full name must be 150 characters or less",
      });
    }

    if (phone && String(phone).trim().length > 30) {
      return res.status(400).json({
        success: false,
        message: "Phone number must be 30 characters or less",
      });
    }

    const updatedProfile = await authService.updateProfile(
      req.user.id,
      {
        fullName: String(fullName).trim(),
        phone: phone ? String(phone).trim() : null,
      },
      getClientIp(req)
    );

    return res.status(200).json({
      success: true,
      message: "Profile updated successfully",
      data: updatedProfile,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }
    console.error("[AUTH DIAGNOSTIC] Update profile error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to update profile",
    });
  }
}

async function changePassword(req, res) {
  try {
    const { currentPassword, newPassword } = req.body || {};

    if (!currentPassword) {
      return res.status(400).json({
        success: false,
        message: "Current password is required",
      });
    }

    if (!newPassword || String(newPassword).length < 4) {
      return res.status(400).json({
        success: false,
        message: "New password must be at least 4 characters",
      });
    }

    if (currentPassword === newPassword) {
      return res.status(400).json({
        success: false,
        message: "New password must be different from your current password",
      });
    }

    const result = await authService.changePassword(
      req.user.id,
      { currentPassword, newPassword },
      getClientIp(req)
    );

    return res.status(200).json({
      success: true,
      message: "Password updated successfully",
      data: result,
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }
    console.error("[AUTH DIAGNOSTIC] Change password error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Failed to change password",
    });
  }
}

module.exports = {
  login,
  validateInvitation,
  register,
  getProfile,
  updateProfile,
  changePassword,
};
