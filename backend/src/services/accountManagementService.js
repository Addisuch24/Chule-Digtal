const pool = require("../config/db");
const authModel = require("../models/authModel");
const invitationModel = require("../models/invitationModel");
const accountAuditModel = require("../models/accountAuditModel");
const socketService = require("./socketService");
const { getWebAppUrl } = require("../config/env");
const {
  normalizeEmail,
  isValidEmail,
  generateInvitationToken,
  hashInvitationToken,
  maskEmail,
} = require("../utils/invitationUtils");

const INVITATION_TTL_MS = 24 * 60 * 60 * 1000;

function createManagementError(message, code, statusCode) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

async function createInvitation({ adminId, email, ipAddress = null }) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || !isValidEmail(normalizedEmail)) {
    throw createManagementError(
      "Please enter a valid email address.",
      "INVALID_EMAIL",
      400
    );
  }

  const client = await pool.getConnection();
  try {
    await client.beginTransaction();

    const existingMember = await authModel.findFamilyMemberByEmail(
      normalizedEmail,
      client
    );
    if (existingMember) {
      await client.rollback();
      throw createManagementError(
        "A family member with this email is already registered.",
        "EMAIL_EXISTS",
        409
      );
    }

    await invitationModel.expireStaleInvitations(client);

    const activePending = await invitationModel.findActivePendingByEmail(
      normalizedEmail,
      client
    );
    if (activePending) {
      await client.rollback();
      throw createManagementError(
        "An active pending invitation already exists for this email. Revoke it first before generating a new one.",
        "PENDING_INVITATION_EXISTS",
        409
      );
    }

    const rawToken = generateInvitationToken();
    const tokenHash = hashInvitationToken(rawToken);
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

    const invitation = await invitationModel.createInvitation(
      {
        email: normalizedEmail,
        tokenHash,
        invitedBy: adminId,
        expiresAt,
      },
      client
    );

    await accountAuditModel.recordAuditLog(
      {
        actorId: adminId,
        invitationId: invitation.id,
        action: "INVITATION_CREATED",
        details: {
          email: maskEmail(normalizedEmail),
          expiresAt: expiresAt.toISOString(),
        },
        ipAddress,
      },
      client
    );

    await client.commit();

    const invitationUrl = `${getWebAppUrl()}/register?invite=${rawToken}`;

    return {
      invitation,
      invitationUrl,
    };
  } catch (error) {
    try {
      await client.rollback();
    } catch (_) {
      // Ignore rollback errors
    }
    throw error;
  } finally {
    client.release();
  }
}

async function listInvitations() {
  return invitationModel.listInvitations();
}

async function revokeInvitation({ adminId, invitationId, ipAddress = null }) {
  const id = Number(invitationId);
  if (!Number.isInteger(id) || id <= 0) {
    throw createManagementError("Invalid invitation ID.", "INVALID_ID", 400);
  }

  const client = await pool.getConnection();
  try {
    await client.beginTransaction();

    const invitation = await invitationModel.findInvitationById(id, client, {
      forUpdate: true,
    });

    if (!invitation) {
      await client.rollback();
      throw createManagementError("Invitation not found.", "NOT_FOUND", 404);
    }

    if (invitation.status !== "PENDING") {
      await client.rollback();
      throw createManagementError(
        `Invitation cannot be revoked because its status is ${invitation.status}.`,
        "INVITATION_NOT_PENDING",
        409
      );
    }

    if (new Date(invitation.expires_at).getTime() <= Date.now()) {
      await invitationModel.markInvitationExpired(id, client);
      await client.commit();
      throw createManagementError(
        "Invitation has already expired.",
        "INVITATION_EXPIRED",
        409
      );
    }

    const revoked = await invitationModel.revokeInvitation(id, adminId, client);

    await accountAuditModel.recordAuditLog(
      {
        actorId: adminId,
        invitationId: id,
        action: "INVITATION_REVOKED",
        details: {
          email: maskEmail(invitation.email),
        },
        ipAddress,
      },
      client
    );

    await client.commit();
    return revoked;
  } catch (error) {
    try {
      await client.rollback();
    } catch (_) {
      // Ignore rollback errors
    }
    throw error;
  } finally {
    client.release();
  }
}

async function listMembers() {
  return authModel.listAllMembers();
}

async function getMemberDetails(memberId) {
  const id = Number(memberId);
  if (!Number.isInteger(id) || id <= 0) {
    throw createManagementError("Invalid member ID.", "INVALID_ID", 400);
  }

  const member = await authModel.findFamilyMemberById(id);
  if (!member) {
    throw createManagementError("Member not found.", "NOT_FOUND", 404);
  }

  return member;
}

async function suspendMember({
  adminId,
  targetMemberId,
  reason = null,
  ipAddress = null,
}) {
  const targetId = Number(targetMemberId);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    throw createManagementError("Invalid member ID.", "INVALID_ID", 400);
  }

  if (Number(adminId) === targetId) {
    throw createManagementError(
      "Super Admin cannot suspend their own account.",
      "CANNOT_SUSPEND_SELF",
      400
    );
  }

  const client = await pool.getConnection();
  try {
    await client.beginTransaction();

    const target = await authModel.findFamilyMemberById(targetId, client);
    if (!target) {
      await client.rollback();
      throw createManagementError("Member not found.", "NOT_FOUND", 404);
    }

    if (target.account_role === "SUPER_ADMIN") {
      await client.rollback();
      throw createManagementError(
        "The Super Admin account cannot be suspended.",
        "CANNOT_SUSPEND_SUPER_ADMIN",
        403
      );
    }

    if (!target.is_active) {
      await client.rollback();
      throw createManagementError(
        "Member account is already suspended.",
        "ALREADY_SUSPENDED",
        409
      );
    }

    const updated = await authModel.suspendMember(
      targetId,
      adminId,
      reason,
      client
    );

    await accountAuditModel.recordAuditLog(
      {
        actorId: adminId,
        targetMemberId: targetId,
        action: "MEMBER_SUSPENDED",
        details: {
          username: target.username,
          reason: reason ? String(reason).trim() : null,
        },
        ipAddress,
      },
      client
    );

    await client.commit();

    await socketService.disconnectUserSockets(
      targetId,
      "Your account has been suspended by the Super Admin."
    );

    return updated;
  } catch (error) {
    try {
      await client.rollback();
    } catch (_) {
      // Ignore rollback errors
    }
    throw error;
  } finally {
    client.release();
  }
}

async function reactivateMember({ adminId, targetMemberId, ipAddress = null }) {
  const targetId = Number(targetMemberId);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    throw createManagementError("Invalid member ID.", "INVALID_ID", 400);
  }

  const client = await pool.getConnection();
  try {
    await client.beginTransaction();

    const target = await authModel.findFamilyMemberById(targetId, client);
    if (!target) {
      await client.rollback();
      throw createManagementError("Member not found.", "NOT_FOUND", 404);
    }

    if (target.is_active) {
      await client.rollback();
      throw createManagementError(
        "Member account is already active.",
        "ALREADY_ACTIVE",
        409
      );
    }

    const updated = await authModel.reactivateMember(targetId, client);

    await accountAuditModel.recordAuditLog(
      {
        actorId: adminId,
        targetMemberId: targetId,
        action: "MEMBER_REACTIVATED",
        details: {
          username: target.username,
        },
        ipAddress,
      },
      client
    );

    await client.commit();
    return updated;
  } catch (error) {
    try {
      await client.rollback();
    } catch (_) {
      // Ignore rollback errors
    }
    throw error;
  } finally {
    client.release();
  }
}

async function listAuditActivity(limit = 100) {
  return accountAuditModel.listAuditLogs({ limit });
}

async function deleteMember({
  adminId,
  targetMemberId,
  confirmUsername = null,
  reason = null,
  ipAddress = null,
  poolInstance = pool,
}) {
  const targetId = Number(targetMemberId);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    throw createManagementError("Invalid member ID.", "INVALID_ID", 400);
  }

  if (Number(adminId) === targetId) {
    throw createManagementError(
      "Super Admin cannot delete their own account.",
      "CANNOT_DELETE_SELF",
      400
    );
  }

  const client = await poolInstance.getConnection();
  try {
    await client.beginTransaction();

    const deletionSupported = await authModel.hasDeletionColumns(client);
    if (!deletionSupported) {
      await client.rollback();
      throw createManagementError(
        "Permanent account deletion migration has not been applied to the database.",
        "MIGRATION_REQUIRED",
        503
      );
    }

    const target = await authModel.findFamilyMemberForDeletion(targetId, client);
    if (!target || target.deleted_at) {
      await client.rollback();
      throw createManagementError(
        "Member account not found or already deleted.",
        "NOT_FOUND",
        404
      );
    }

    if (target.account_role === "SUPER_ADMIN") {
      await client.rollback();
      throw createManagementError(
        "Super Admin accounts cannot be permanently deleted.",
        "CANNOT_DELETE_SUPER_ADMIN",
        403
      );
    }

    if (Boolean(target.is_active)) {
      await client.rollback();
      throw createManagementError(
        "Member account must be suspended before permanent deletion.",
        "ACCOUNT_NOT_SUSPENDED",
        409
      );
    }

    if (confirmUsername !== null && confirmUsername !== undefined) {
      if (String(confirmUsername).trim() !== target.username) {
        await client.rollback();
        throw createManagementError(
          "Confirmation username does not match the target account username.",
          "USERNAME_CONFIRMATION_MISMATCH",
          400
        );
      }
    }

    const deleted = await authModel.permanentlyDeleteMember(
      targetId,
      adminId,
      reason,
      client
    );
    if (!deleted) {
      await client.rollback();
      throw createManagementError(
        "Member account could not be deleted because its state changed concurrently.",
        "CONCURRENT_MODIFICATION",
        409
      );
    }

    await accountAuditModel.recordAuditLog(
      {
        actorId: adminId,
        targetMemberId: targetId,
        action: "MEMBER_PERMANENTLY_DELETED",
        subjectSnapshot: {
          memberId: targetId,
          username: target.username,
        },
        details: {
          deletedUsername: target.username,
          reason: reason ? String(reason).trim() : null,
          preservedBusinessHistory: true,
        },
        ipAddress,
      },
      client
    );

    await client.commit();

    await socketService.disconnectUserSockets(
      targetId,
      "This account has been permanently deleted by the Super Admin."
    );

    return {
      id: targetId,
      deleted: true,
      deletedAt: deleted.deleted_at,
      preservedBusinessHistory: true,
    };
  } catch (error) {
    try {
      await client.rollback();
    } catch (_) {
      // Ignore rollback errors
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  createInvitation,
  listInvitations,
  revokeInvitation,
  listMembers,
  getMemberDetails,
  suspendMember,
  reactivateMember,
  deleteMember,
  listAuditActivity,
};
