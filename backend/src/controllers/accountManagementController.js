const accountManagementService = require("../services/accountManagementService");
const { getTrustedClientIp } = require("../utils/clientIp");

function getClientIp(req) {
  return getTrustedClientIp(req);
}

function handleError(res, error, fallbackMessage) {
  if (error.statusCode) {
    return res.status(error.statusCode).json({
      success: false,
      code: error.code,
      message: error.message,
    });
  }

  console.error("[ACCOUNT MANAGEMENT ERROR]", error.message);
  return res.status(500).json({
    success: false,
    message: fallbackMessage,
  });
}

async function createInvitation(req, res) {
  try {
    const email = req.body?.email;
    const result = await accountManagementService.createInvitation({
      adminId: req.user.id,
      email,
      ipAddress: getClientIp(req),
    });

    return res.status(201).json({
      success: true,
      message: "Invitation created successfully",
      data: result,
    });
  } catch (error) {
    return handleError(res, error, "Failed to create invitation");
  }
}

async function listInvitations(req, res) {
  try {
    const invitations = await accountManagementService.listInvitations();
    return res.status(200).json({
      success: true,
      message: "Invitations retrieved successfully",
      data: invitations,
    });
  } catch (error) {
    return handleError(res, error, "Failed to retrieve invitations");
  }
}

async function revokeInvitation(req, res) {
  try {
    const revoked = await accountManagementService.revokeInvitation({
      adminId: req.user.id,
      invitationId: req.params.invitationId,
      ipAddress: getClientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: "Invitation revoked successfully",
      data: revoked,
    });
  } catch (error) {
    return handleError(res, error, "Failed to revoke invitation");
  }
}

async function listMembers(req, res) {
  try {
    const members = await accountManagementService.listMembers();
    return res.status(200).json({
      success: true,
      message: "Members retrieved successfully",
      data: members,
    });
  } catch (error) {
    return handleError(res, error, "Failed to retrieve members");
  }
}

async function getMemberDetails(req, res) {
  try {
    const member = await accountManagementService.getMemberDetails(req.params.memberId);
    return res.status(200).json({
      success: true,
      message: "Member details retrieved successfully",
      data: member,
    });
  } catch (error) {
    return handleError(res, error, "Failed to retrieve member details");
  }
}

async function suspendMember(req, res) {
  try {
    const updated = await accountManagementService.suspendMember({
      adminId: req.user.id,
      targetMemberId: req.params.memberId,
      reason: req.body?.reason,
      ipAddress: getClientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: "Member suspended successfully",
      data: updated,
    });
  } catch (error) {
    return handleError(res, error, "Failed to suspend member");
  }
}

async function reactivateMember(req, res) {
  try {
    const updated = await accountManagementService.reactivateMember({
      adminId: req.user.id,
      targetMemberId: req.params.memberId,
      ipAddress: getClientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: "Member reactivated successfully",
      data: updated,
    });
  } catch (error) {
    return handleError(res, error, "Failed to reactivate member");
  }
}

async function listAuditActivity(req, res) {
  try {
    const logs = await accountManagementService.listAuditActivity(req.query.limit);
    return res.status(200).json({
      success: true,
      message: "Account activity retrieved successfully",
      data: logs,
    });
  } catch (error) {
    return handleError(res, error, "Failed to retrieve account activity");
  }
}

async function deleteMember(req, res) {
  try {
    const confirmUsername =
      req.body?.confirmUsername ??
      req.headers["x-confirm-username"] ??
      req.query?.confirmUsername;

    const result = await accountManagementService.deleteMember({
      adminId: req.user.id,
      targetMemberId: req.params.memberId,
      confirmUsername,
      reason: req.body?.reason,
      ipAddress: getClientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: "Member account permanently deleted",
      data: result,
    });
  } catch (error) {
    return handleError(res, error, "Failed to permanently delete member");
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
