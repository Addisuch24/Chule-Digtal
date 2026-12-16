const pool = require("../config/db");

let cachedHasSubjectSnapshot = null;

async function hasSubjectSnapshotColumn(client = pool) {
  if (cachedHasSubjectSnapshot !== null) {
    return cachedHasSubjectSnapshot;
  }
  try {
    const res = await client.query(
      `
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'account_audit_logs'
          AND column_name = 'subject_snapshot'
        LIMIT 1
      `
    );
    cachedHasSubjectSnapshot = res.rows.length > 0;
  } catch {
    cachedHasSubjectSnapshot = false;
  }
  return cachedHasSubjectSnapshot;
}

function resetAuditSchemaCache(override = null) {
  cachedHasSubjectSnapshot = override;
}

async function recordAuditLog(
  {
    actorId = null,
    targetMemberId = null,
    invitationId = null,
    action,
    details = null,
    subjectSnapshot = null,
    ipAddress = null,
  },
  client = pool
) {
  const hasSnapshotCol = await hasSubjectSnapshotColumn(client);

  if (hasSnapshotCol) {
    const result = await client.query(
      `
        INSERT INTO account_audit_logs (
          actor_id,
          target_member_id,
          invitation_id,
          action,
          details,
          subject_snapshot,
          ip_address
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, actor_id, target_member_id, invitation_id, action, details, subject_snapshot, created_at
      `,
      [
        actorId,
        targetMemberId,
        invitationId,
        action,
        details ? JSON.stringify(details) : null,
        subjectSnapshot ? JSON.stringify(subjectSnapshot) : null,
        ipAddress || null,
      ]
    );
    return result.rows[0];
  }

  const mergedDetails =
    subjectSnapshot && details
      ? { ...details, subjectSnapshot }
      : subjectSnapshot
      ? { subjectSnapshot }
      : details;

  const result = await client.query(
    `
      INSERT INTO account_audit_logs (
        actor_id,
        target_member_id,
        invitation_id,
        action,
        details,
        ip_address
      )
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, actor_id, target_member_id, invitation_id, action, details, created_at
    `,
    [
      actorId,
      targetMemberId,
      invitationId,
      action,
      mergedDetails ? JSON.stringify(mergedDetails) : null,
      ipAddress || null,
    ]
  );

  return result.rows[0];
}

async function listAuditLogs({ limit = 100 } = {}, client = pool) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 300));
  const hasSnapshotCol = await hasSubjectSnapshotColumn(client);
  const snapshotSelect = hasSnapshotCol ? "log.subject_snapshot," : "";

  const result = await client.query(
    `
      SELECT
        log.id,
        log.actor_id,
        actor.full_name AS actor_name,
        actor.username AS actor_username,
        log.target_member_id,
        target.full_name AS target_name,
        target.username AS target_username,
        log.invitation_id,
        log.action,
        log.details,
        ${snapshotSelect}
        log.created_at
      FROM account_audit_logs log
      LEFT JOIN family_members actor ON actor.id = log.actor_id
      LEFT JOIN family_members target ON target.id = log.target_member_id
      ORDER BY log.created_at DESC, log.id DESC
      LIMIT $1
    `,
    [safeLimit]
  );

  return result.rows;
}

module.exports = {
  recordAuditLog,
  listAuditLogs,
  hasSubjectSnapshotColumn,
  resetAuditSchemaCache,
};
