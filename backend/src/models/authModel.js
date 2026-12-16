const pool = require("../config/db");

let cachedHasDeletionColumns = null;

async function hasDeletionColumns(client = pool) {
  if (cachedHasDeletionColumns !== null) {
    return cachedHasDeletionColumns;
  }
  try {
    const res = await client.query(
      `
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'family_members'
          AND column_name = 'deleted_at'
        LIMIT 1
      `
    );
    cachedHasDeletionColumns = res.rows.length > 0;
  } catch {
    cachedHasDeletionColumns = false;
  }
  return cachedHasDeletionColumns;
}

function resetAuthSchemaCache(override = null) {
  cachedHasDeletionColumns = override;
}

async function findFamilyMemberByUsername(username, client = pool) {
  const normalized = username ? username.trim().toLowerCase() : "";
  const hasDeletedAt = await hasDeletionColumns(client);
  const deletedFilter = hasDeletedAt ? "AND deleted_at IS NULL" : "";

  const result = await client.query(
    `
      SELECT
        id,
        full_name,
        phone,
        email,
        username,
        password_hash,
        is_active,
        account_role,
        token_version,
        suspended_at,
        suspended_by,
        suspension_reason,
        created_at,
        updated_at
      FROM family_members
      WHERE LOWER(username) = LOWER($1)
        ${deletedFilter}
      LIMIT 1
    `,
    [normalized]
  );

  return result.rows[0] || null;
}

async function findFamilyMemberByEmail(email, client = pool) {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  const hasDeletedAt = await hasDeletionColumns(client);
  const deletedFilter = hasDeletedAt ? "AND deleted_at IS NULL" : "";

  const result = await client.query(
    `
      SELECT
        id,
        full_name,
        phone,
        email,
        username,
        password_hash,
        is_active,
        account_role,
        token_version,
        suspended_at,
        suspended_by,
        suspension_reason,
        created_at,
        updated_at
      FROM family_members
      WHERE LOWER(email) = LOWER($1)
        ${deletedFilter}
      LIMIT 1
    `,
    [normalized]
  );

  return result.rows[0] || null;
}

async function findFamilyMemberById(id, client = pool) {
  const hasDeletedAt = await hasDeletionColumns(client);
  const deletedFilter = hasDeletedAt ? "AND deleted_at IS NULL" : "";

  const result = await client.query(
    `
      SELECT
        id,
        full_name,
        phone,
        email,
        username,
        is_active,
        account_role,
        token_version,
        suspended_at,
        suspended_by,
        suspension_reason,
        created_at,
        updated_at
      FROM family_members
      WHERE id = $1
        ${deletedFilter}
      LIMIT 1
    `,
    [id]
  );

  return result.rows[0] || null;
}

async function findFamilyMemberWithPasswordById(id, client = pool) {
  const hasDeletedAt = await hasDeletionColumns(client);
  const deletedFilter = hasDeletedAt ? "AND deleted_at IS NULL" : "";

  const result = await client.query(
    `
      SELECT
        id,
        full_name,
        phone,
        email,
        username,
        password_hash,
        is_active,
        account_role,
        token_version,
        created_at,
        updated_at
      FROM family_members
      WHERE id = $1
        ${deletedFilter}
      LIMIT 1
    `,
    [id]
  );

  return result.rows[0] || null;
}

async function createFamilyMember(
  fullName,
  phone,
  email,
  username,
  passwordHash,
  client = pool
) {
  const result = await client.query(
    `
      INSERT INTO family_members
      (
        full_name,
        phone,
        email,
        username,
        password_hash,
        is_active,
        account_role,
        token_version
      )
      VALUES ($1, $2, $3, $4, $5, 1, 'NORMAL_MEMBER', 1)
      RETURNING id
    `,
    [
      fullName.trim(),
      phone && phone.trim() ? phone.trim() : null,
      email && email.trim() ? email.trim().toLowerCase() : null,
      username.trim().toLowerCase(),
      passwordHash,
    ]
  );

  return result.rows[0].id;
}

async function updateOwnProfile(userId, { fullName, phone }, client = pool) {
  const hasDeletedAt = await hasDeletionColumns(client);
  const deletedFilter = hasDeletedAt ? "AND deleted_at IS NULL" : "";

  const result = await client.query(
    `
      UPDATE family_members
      SET
        full_name = $1,
        phone = $2,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $3
        ${deletedFilter}
      RETURNING
        id,
        full_name,
        phone,
        email,
        username,
        is_active,
        account_role,
        token_version,
        created_at,
        updated_at
    `,
    [fullName.trim(), phone && phone.trim() ? phone.trim() : null, userId]
  );

  return result.rows[0] || null;
}

async function updateOwnPassword(userId, passwordHash, client = pool) {
  const hasDeletedAt = await hasDeletionColumns(client);
  const deletedFilter = hasDeletedAt ? "AND deleted_at IS NULL" : "";

  const result = await client.query(
    `
      UPDATE family_members
      SET
        password_hash = $1,
        token_version = token_version + 1,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
        ${deletedFilter}
      RETURNING
        id,
        username,
        account_role,
        token_version,
        updated_at
    `,
    [passwordHash, userId]
  );

  return result.rows[0] || null;
}

async function listAllMembers(client = pool) {
  const hasDeletedAt = await hasDeletionColumns(client);
  const deletedFilter = hasDeletedAt ? "WHERE fm.deleted_at IS NULL" : "";

  const result = await client.query(
    `
      SELECT
        fm.id,
        fm.full_name,
        fm.phone,
        fm.email,
        fm.username,
        fm.is_active,
        fm.account_role,
        fm.suspended_at,
        fm.suspended_by,
        suspender.full_name AS suspended_by_name,
        fm.suspension_reason,
        fm.created_at,
        fm.updated_at
      FROM family_members fm
      LEFT JOIN family_members suspender ON suspender.id = fm.suspended_by
      ${deletedFilter}
      ORDER BY
        CASE WHEN fm.account_role = 'SUPER_ADMIN' THEN 0 ELSE 1 END,
        fm.created_at ASC,
        fm.id ASC
    `
  );

  return result.rows;
}

async function suspendMember(memberId, adminId, reason = null, client = pool) {
  const hasDeletedAt = await hasDeletionColumns(client);
  const deletedFilter = hasDeletedAt ? "AND deleted_at IS NULL" : "";

  const result = await client.query(
    `
      UPDATE family_members
      SET
        is_active = 0,
        suspended_at = CURRENT_TIMESTAMP,
        suspended_by = $2,
        suspension_reason = $3,
        token_version = token_version + 1,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
        AND account_role <> 'SUPER_ADMIN'
        ${deletedFilter}
      RETURNING
        id,
        full_name,
        phone,
        email,
        username,
        is_active,
        account_role,
        suspended_at,
        suspended_by,
        suspension_reason,
        created_at,
        updated_at
    `,
    [memberId, adminId, reason ? reason.trim() : null]
  );

  return result.rows[0] || null;
}

async function reactivateMember(memberId, client = pool) {
  const hasDeletedAt = await hasDeletionColumns(client);
  const deletedFilter = hasDeletedAt ? "AND deleted_at IS NULL" : "";

  const result = await client.query(
    `
      UPDATE family_members
      SET
        is_active = 1,
        suspended_at = NULL,
        suspended_by = NULL,
        suspension_reason = NULL,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
        ${deletedFilter}
      RETURNING
        id,
        full_name,
        phone,
        email,
        username,
        is_active,
        account_role,
        suspended_at,
        suspended_by,
        suspension_reason,
        created_at,
        updated_at
    `,
    [memberId]
  );

  return result.rows[0] || null;
}

async function findFamilyMemberForDeletion(memberId, client = pool) {
  const result = await client.query(
    `
      SELECT
        id,
        full_name,
        phone,
        email,
        username,
        is_active,
        account_role,
        token_version,
        deleted_at
      FROM family_members
      WHERE id = $1
      LIMIT 1
      FOR UPDATE
    `,
    [memberId]
  );

  return result.rows[0] || null;
}

async function permanentlyDeleteMember(memberId, adminId, reason = null, client = pool) {
  await client.query("DELETE FROM notifications WHERE recipient_id = $1", [memberId]);
  await client.query("DELETE FROM device_registrations WHERE user_id = $1", [memberId]);

  const scrubbedUsername = `deleted_member_${memberId}_${Date.now()}`;
  const scrubbedName = `Deleted Member (FM-${memberId})`;

  const result = await client.query(
    `
      UPDATE family_members
      SET
        full_name = $2,
        phone = NULL,
        email = NULL,
        username = $3,
        password_hash = '!DELETED_ACCOUNT!',
        is_active = 0,
        token_version = token_version + 1,
        deleted_at = CURRENT_TIMESTAMP,
        deleted_by = $4,
        deletion_reason = $5,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
        AND account_role = 'NORMAL_MEMBER'
        AND is_active = 0
        AND deleted_at IS NULL
      RETURNING id, deleted_at
    `,
    [
      memberId,
      scrubbedName,
      scrubbedUsername,
      adminId,
      reason ? String(reason).trim() : null,
    ]
  );

  return result.rows[0] || null;
}

module.exports = {
  hasDeletionColumns,
  resetAuthSchemaCache,
  findFamilyMemberByUsername,
  findFamilyMemberByEmail,
  findFamilyMemberById,
  findFamilyMemberWithPasswordById,
  createFamilyMember,
  updateOwnProfile,
  updateOwnPassword,
  listAllMembers,
  suspendMember,
  reactivateMember,
  findFamilyMemberForDeletion,
  permanentlyDeleteMember,
};
