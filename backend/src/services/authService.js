const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const pool = require("../config/db");
const authModel = require("../models/authModel");
const invitationModel = require("../models/invitationModel");
const accountAuditModel = require("../models/accountAuditModel");
const { getJwtSecret } = require("../config/env");
const {
  normalizeEmail,
  extractInvitationToken,
  hashInvitationToken,
  maskEmail,
} = require("../utils/invitationUtils");

function createAuthError(message, code, statusCode) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function formatUserResponse(user) {
  if (!user) return null;
  return {
    id: user.id,
    full_name: user.full_name,
    phone: user.phone,
    email: user.email,
    username: user.username,
    is_active: user.is_active ? 1 : 0,
    account_role: user.account_role || "NORMAL_MEMBER",
    created_at: user.created_at,
    updated_at: user.updated_at,
  };
}

function signAuthToken(user) {
  const secret = getJwtSecret();
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      tokenVersion: Number(user.token_version || 1),
    },
    secret,
    {
      expiresIn: process.env.JWT_EXPIRES_IN || "7d",
    }
  );
}

async function login(username, password) {
  const normalizedUsername = username ? username.trim().toLowerCase() : "";
  const user = await authModel.findFamilyMemberByUsername(normalizedUsername);

  if (!user) {
    console.warn(`[AUTH DIAGNOSTIC] Login failed: User '${normalizedUsername}' not found in database.`);
    return null;
  }

  const passwordMatches = await bcrypt.compare(password, user.password_hash);
  if (!passwordMatches) {
    console.warn(`[AUTH DIAGNOSTIC] Login failed: Password mismatch for user ID ${user.id}.`);
    return null;
  }

  const isActiveBool = Boolean(user.is_active);
  if (!isActiveBool) {
    console.warn(`[AUTH DIAGNOSTIC] Login blocked: User ID ${user.id} is suspended (is_active = 0).`);
    throw createAuthError(
      "Your account is suspended. Please contact the Super Admin.",
      "ACCOUNT_SUSPENDED",
      403
    );
  }

  console.log(`[AUTH DIAGNOSTIC] Login successful for user '${user.username}' (ID: ${user.id}).`);

  const token = signAuthToken(user);

  return {
    token,
    user: {
      id: user.id,
      full_name: user.full_name,
      phone: user.phone,
      email: user.email,
      username: user.username,
      is_active: 1,
      account_role: user.account_role || "NORMAL_MEMBER",
      created_at: user.created_at,
    },
  };
}

async function validateInvitation(invitationInput) {
  const rawToken = extractInvitationToken(invitationInput);
  if (!rawToken) {
    throw createAuthError(
      "Please enter a valid invitation link.",
      "INVALID_INVITATION_FORMAT",
      400
    );
  }

  const tokenHash = hashInvitationToken(rawToken);
  const invitation = await invitationModel.findInvitationByTokenHash(tokenHash);

  if (!invitation) {
    throw createAuthError(
      "Invitation link is invalid or could not be found.",
      "INVITATION_NOT_FOUND",
      404
    );
  }

  if (invitation.status === "REVOKED") {
    throw createAuthError(
      "This invitation has been revoked by the Super Admin.",
      "INVITATION_REVOKED",
      410
    );
  }

  if (invitation.status === "ACCEPTED") {
    throw createAuthError(
      "This invitation has already been used.",
      "INVITATION_USED",
      410
    );
  }

  if (
    invitation.status === "EXPIRED" ||
    new Date(invitation.expires_at).getTime() <= Date.now()
  ) {
    if (invitation.status === "PENDING") {
      await invitationModel.markInvitationExpired(invitation.id);
    }
    throw createAuthError(
      "This invitation has expired. Please request a new invitation from the Super Admin.",
      "INVITATION_EXPIRED",
      410
    );
  }

  const existingEmail = await authModel.findFamilyMemberByEmail(invitation.email);
  if (existingEmail) {
    throw createAuthError(
      "An account for this email address is already registered.",
      "EMAIL_EXISTS",
      409
    );
  }

  return {
    valid: true,
    email: invitation.email,
    maskedEmail: maskEmail(invitation.email),
    expiresAt: invitation.expires_at,
    status: "PENDING",
  };
}

async function register({
  invitationInput,
  fullName,
  phone,
  email,
  username,
  password,
  ipAddress = null,
}) {
  const rawToken = extractInvitationToken(invitationInput);
  if (!rawToken) {
    throw createAuthError(
      "A valid invitation link is required to register.",
      "INVITATION_REQUIRED",
      400
    );
  }

  const tokenHash = hashInvitationToken(rawToken);
  const normalizedUsername = username.trim().toLowerCase();
  const normalizedSubmittedEmail = email ? normalizeEmail(email) : "";

  const client = await pool.getConnection();
  try {
    await client.beginTransaction();

    const invitation = await invitationModel.findInvitationByTokenHash(tokenHash, client, {
      forUpdate: true,
    });

    if (!invitation) {
      await client.rollback();
      throw createAuthError(
        "Invitation link is invalid or could not be found.",
        "INVITATION_NOT_FOUND",
        404
      );
    }

    if (invitation.status === "REVOKED") {
      await client.rollback();
      throw createAuthError(
        "This invitation has been revoked by the Super Admin.",
        "INVITATION_REVOKED",
        410
      );
    }

    if (invitation.status === "ACCEPTED") {
      await client.rollback();
      throw createAuthError(
        "This invitation has already been used.",
        "INVITATION_USED",
        410
      );
    }

    if (
      invitation.status === "EXPIRED" ||
      new Date(invitation.expires_at).getTime() <= Date.now()
    ) {
      if (invitation.status === "PENDING") {
        await invitationModel.markInvitationExpired(invitation.id, client);
        await client.commit();
      } else {
        await client.rollback();
      }
      throw createAuthError(
        "This invitation has expired. Please request a new invitation from the Super Admin.",
        "INVITATION_EXPIRED",
        410
      );
    }

    if (
      normalizedSubmittedEmail &&
      normalizedSubmittedEmail !== normalizeEmail(invitation.email)
    ) {
      await client.rollback();
      throw createAuthError(
        "The email address does not match the invited email.",
        "INVITATION_EMAIL_MISMATCH",
        403
      );
    }

    const existingUsername = await authModel.findFamilyMemberByUsername(
      normalizedUsername,
      client
    );
    if (existingUsername) {
      await client.rollback();
      throw createAuthError("Username already exists", "USERNAME_EXISTS", 409);
    }

    const existingEmail = await authModel.findFamilyMemberByEmail(
      invitation.email,
      client
    );
    if (existingEmail) {
      await client.rollback();
      throw createAuthError(
        "Google account email is already registered",
        "EMAIL_EXISTS",
        409
      );
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const newUserId = await authModel.createFamilyMember(
      fullName.trim(),
      phone && phone.trim() ? phone.trim() : null,
      invitation.email,
      normalizedUsername,
      passwordHash,
      client
    );

    const acceptedRow = await invitationModel.markInvitationAccepted(
      invitation.id,
      newUserId,
      client
    );
    if (!acceptedRow) {
      await client.rollback();
      throw createAuthError(
        "This invitation has already been used.",
        "INVITATION_USED",
        410
      );
    }

    await accountAuditModel.recordAuditLog(
      {
        actorId: newUserId,
        targetMemberId: newUserId,
        invitationId: invitation.id,
        action: "INVITATION_ACCEPTED",
        details: {
          email: maskEmail(invitation.email),
          username: normalizedUsername,
        },
        ipAddress,
      },
      client
    );

    const createdUser = await authModel.findFamilyMemberById(newUserId, client);
    await client.commit();

    return formatUserResponse(createdUser);
  } catch (error) {
    try {
      await client.rollback();
    } catch (_) {
      // Ignore rollback error if transaction already closed
    }
    throw error;
  } finally {
    client.release();
  }
}

async function getProfile(userId) {
  const user = await authModel.findFamilyMemberById(userId);
  if (!user || !user.is_active) {
    return null;
  }
  return formatUserResponse(user);
}

async function updateProfile(userId, { fullName, phone }, ipAddress = null) {
  const updated = await authModel.updateOwnProfile(userId, { fullName, phone });
  if (!updated) {
    throw createAuthError("Account not found", "NOT_FOUND", 404);
  }

  await accountAuditModel.recordAuditLog({
    actorId: userId,
    targetMemberId: userId,
    action: "PROFILE_UPDATED",
    details: {
      updatedFields: ["full_name", "phone"],
    },
    ipAddress,
  });

  return formatUserResponse(updated);
}

async function changePassword(userId, { currentPassword, newPassword }, ipAddress = null) {
  const user = await authModel.findFamilyMemberWithPasswordById(userId);
  if (!user || !user.is_active) {
    throw createAuthError("Account not found or inactive", "NOT_FOUND", 404);
  }

  const matches = await bcrypt.compare(currentPassword, user.password_hash);
  if (!matches) {
    throw createAuthError(
      "Current password is incorrect.",
      "INVALID_CURRENT_PASSWORD",
      400
    );
  }

  const newHash = await bcrypt.hash(newPassword, 10);
  const updated = await authModel.updateOwnPassword(userId, newHash);

  await accountAuditModel.recordAuditLog({
    actorId: userId,
    targetMemberId: userId,
    action: "PASSWORD_CHANGED",
    details: {
      username: user.username,
    },
    ipAddress,
  });

  const refreshedToken = signAuthToken(updated);

  return {
    token: refreshedToken,
  };
}

module.exports = {
  login,
  validateInvitation,
  register,
  getProfile,
  updateProfile,
  changePassword,
};
