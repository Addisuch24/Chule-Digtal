const pool = require("../config/db");

async function expireStaleInvitations(client = pool) {
  await client.query(
    `
      UPDATE member_invitations
      SET
        status = 'EXPIRED',
        updated_at = CURRENT_TIMESTAMP
      WHERE status = 'PENDING'
        AND expires_at <= CURRENT_TIMESTAMP
    `
  );
}

async function findActivePendingByEmail(email, client = pool) {
  const result = await client.query(
    `
      SELECT id, email, status, invited_by, expires_at, created_at
      FROM member_invitations
      WHERE LOWER(email) = LOWER($1)
        AND status = 'PENDING'
        AND expires_at > CURRENT_TIMESTAMP
      LIMIT 1
    `,
    [email]
  );

  return result.rows[0] || null;
}

async function createInvitation({ email, tokenHash, invitedBy, expiresAt }, client = pool) {
  const result = await client.query(
    `
      INSERT INTO member_invitations (
        email,
        token_hash,
        status,
        invited_by,
        expires_at
      )
      VALUES ($1, $2, 'PENDING', $3, $4)
      RETURNING
        id,
        email,
        status,
        invited_by,
        expires_at,
        accepted_by,
        accepted_at,
        revoked_by,
        revoked_at,
        created_at,
        updated_at
    `,
    [email, tokenHash, invitedBy, expiresAt]
  );

  return result.rows[0];
}

async function findInvitationByTokenHash(tokenHash, client = pool, { forUpdate = false } = {}) {
  const lockClause = forUpdate ? "FOR UPDATE" : "";
  const result = await client.query(
    `
      SELECT
        id,
        email,
        status,
        invited_by,
        accepted_by,
        revoked_by,
        expires_at,
        accepted_at,
        revoked_at,
        created_at,
        updated_at
      FROM member_invitations
      WHERE token_hash = $1
      LIMIT 1
      ${lockClause}
    `,
    [tokenHash]
  );

  return result.rows[0] || null;
}

async function findInvitationById(invitationId, client = pool, { forUpdate = false } = {}) {
  const lockClause = forUpdate ? "FOR UPDATE" : "";
  const result = await client.query(
    `
      SELECT
        id,
        email,
        status,
        invited_by,
        accepted_by,
        revoked_by,
        expires_at,
        accepted_at,
        revoked_at,
        created_at,
        updated_at
      FROM member_invitations
      WHERE id = $1
      LIMIT 1
      ${lockClause}
    `,
    [invitationId]
  );

  return result.rows[0] || null;
}

async function markInvitationExpired(invitationId, client = pool) {
  const result = await client.query(
    `
      UPDATE member_invitations
      SET
        status = 'EXPIRED',
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
        AND status = 'PENDING'
      RETURNING id, status, updated_at
    `,
    [invitationId]
  );

  return result.rows[0] || null;
}

async function markInvitationAccepted(invitationId, acceptedBy, client = pool) {
  const result = await client.query(
    `
      UPDATE member_invitations
      SET
        status = 'ACCEPTED',
        accepted_by = $2,
        accepted_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
        AND status = 'PENDING'
      RETURNING
        id,
        email,
        status,
        accepted_by,
        accepted_at
    `,
    [invitationId, acceptedBy]
  );

  return result.rows[0] || null;
}

async function revokeInvitation(invitationId, revokedBy, client = pool) {
  const result = await client.query(
    `
      UPDATE member_invitations
      SET
        status = 'REVOKED',
        revoked_by = $2,
        revoked_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
        AND status = 'PENDING'
      RETURNING
        id,
        email,
        status,
        invited_by,
        revoked_by,
        revoked_at,
        expires_at,
        created_at,
        updated_at
    `,
    [invitationId, revokedBy]
  );

  return result.rows[0] || null;
}

async function listInvitations(client = pool) {
  await expireStaleInvitations(client);

  const result = await client.query(
    `
      SELECT
        inv.id,
        inv.email,
        inv.status,
        inv.invited_by,
        inviter.full_name AS invited_by_name,
        inviter.username AS invited_by_username,
        inv.accepted_by,
        accepter.full_name AS accepted_by_name,
        accepter.username AS accepted_by_username,
        inv.revoked_by,
        revoker.full_name AS revoked_by_name,
        inv.expires_at,
        inv.accepted_at,
        inv.revoked_at,
        inv.created_at,
        inv.updated_at
      FROM member_invitations inv
      LEFT JOIN family_members inviter ON inviter.id = inv.invited_by
      LEFT JOIN family_members accepter ON accepter.id = inv.accepted_by
      LEFT JOIN family_members revoker ON revoker.id = inv.revoked_by
      ORDER BY inv.created_at DESC, inv.id DESC
    `
  );

  return result.rows;
}

module.exports = {
  expireStaleInvitations,
  findActivePendingByEmail,
  createInvitation,
  findInvitationByTokenHash,
  findInvitationById,
  markInvitationExpired,
  markInvitationAccepted,
  revokeInvitation,
  listInvitations,
};
