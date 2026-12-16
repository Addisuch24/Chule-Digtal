#!/usr/bin/env node
/**
 * Local Test-Only Invitation & Cleanup Fixture for Android JVM Integration Tests.
 *
 * Strictly refuses to execute in production, against remote hosts, or against
 * any database other than local `chule_digital_local`.
 * Never creates or promotes any SUPER_ADMIN account.
 */

const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });

const pool = require("../src/config/db");
const { getWebAppUrl } = require("../src/config/env");
const {
  normalizeEmail,
  isValidEmail,
  generateInvitationToken,
  hashInvitationToken,
} = require("../src/utils/invitationUtils");

const TEST_INVITER_USERNAME = "__android_test_inviter__";
const ALLOWED_TEST_PREFIXES = [
  "integ_test_user_",
  "order_test_user_",
  "fin_test_user_",
  "audit_user_",
  "realtime_user_",
  "auth_test_user_",
];

function assertLocalTestEnvironment(env = process.env) {
  if (env.NODE_ENV === "production") {
    throw new Error("Refusing to run test fixture in NODE_ENV=production.");
  }
  if (
    (env.SUPABASE_DB_URL && env.SUPABASE_DB_URL.trim() !== "") ||
    (env.DATABASE_URL && env.DATABASE_URL.trim() !== "")
  ) {
    throw new Error("Refusing to run test fixture when DATABASE_URL/SUPABASE_DB_URL is set.");
  }
  const host = (env.PGHOST || env.DB_HOST || "127.0.0.1").trim();
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new Error(`Refusing to run test fixture against non-local host: ${host}`);
  }
}

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--create-invite") args.action = "create-invite";
    else if (a === "--cleanup") args.action = "cleanup";
    else if (a === "--email" && argv[i + 1]) args.email = argv[++i];
    else if (a === "--username" && argv[i + 1]) args.username = argv[++i];
  }
  return args;
}

function isDisposableTestUsername(username) {
  const normalized = String(username || "").trim().toLowerCase();
  return ALLOWED_TEST_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

async function createLocalTestInvitation(email, poolInstance = pool, env = process.env) {
  assertLocalTestEnvironment(env);
  const normalizedEmail = normalizeEmail(email);
  if (!isValidEmail(normalizedEmail)) {
    throw new Error("Valid test email is required.");
  }

  const localPart = normalizedEmail.split("@")[0];
  if (!isDisposableTestUsername(localPart)) {
    throw new Error("Refusing to create test invitation for a non-test email.");
  }

  const client = await poolInstance.getConnection();
  try {
    await client.beginTransaction();

    const dbCheck = await client.query("SELECT current_database() AS db");
    if (dbCheck.rows[0]?.db !== "chule_digital_local") {
      throw new Error(`Wrong database: ${dbCheck.rows[0]?.db}. Expected chule_digital_local.`);
    }

    // Ensure dedicated test-only NORMAL_MEMBER inviter fixture exists (never SUPER_ADMIN)
    let inviterRes = await client.query(
      "SELECT id FROM family_members WHERE username = $1 AND account_role = 'NORMAL_MEMBER' LIMIT 1",
      [TEST_INVITER_USERNAME]
    );

    let inviterId;
    if (inviterRes.rows.length > 0) {
      inviterId = inviterRes.rows[0].id;
    } else {
      const randomPassHash = await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 10);
      const inserted = await client.query(
        `
          INSERT INTO family_members (
            full_name, email, username, password_hash, is_active, account_role, token_version
          )
          VALUES ($1, $2, $3, $4, 1, 'NORMAL_MEMBER', 1)
          RETURNING id
        `,
        [
          "Android Test Fixture Inviter",
          "android_test_fixture_inviter@test.local",
          TEST_INVITER_USERNAME,
          randomPassHash,
        ]
      );
      inviterId = inserted.rows[0].id;
    }

    // Expire any stale pending invite for this disposable email
    await client.query(
      `
        UPDATE member_invitations
        SET status = 'EXPIRED', updated_at = CURRENT_TIMESTAMP
        WHERE LOWER(email) = LOWER($1) AND status = 'PENDING'
      `,
      [normalizedEmail]
    );

    const rawToken = generateInvitationToken();
    const tokenHash = hashInvitationToken(rawToken);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

    await client.query(
      `
        INSERT INTO member_invitations (email, token_hash, status, invited_by, expires_at)
        VALUES ($1, $2, 'PENDING', $3, $4)
      `,
      [normalizedEmail, tokenHash, inviterId, expiresAt]
    );

    await client.commit();

    const invitationUrl = `${getWebAppUrl()}/register?invite=${rawToken}`;
    return { invitationUrl };
  } catch (err) {
    try {
      await client.rollback();
    } catch (_) {
      // Ignore rollback error
    }
    throw err;
  } finally {
    client.release();
  }
}

async function cleanupDisposableTestUser(username, { email = null, poolInstance = pool, env = process.env } = {}) {
  assertLocalTestEnvironment(env);
  const normalized = String(username || "").trim().toLowerCase();
  if (!isDisposableTestUsername(normalized)) {
    throw new Error(`Refusing cleanup for non-test username: ${normalized}`);
  }

  const normalizedEmail = email ? normalizeEmail(email) : null;
  if (normalizedEmail) {
    const localPart = normalizedEmail.split("@")[0];
    if (!isDisposableTestUsername(localPart)) {
      throw new Error("Refusing cleanup for non-test email.");
    }
  }

  const client = await poolInstance.getConnection();
  try {
    await client.beginTransaction();

    const dbCheck = await client.query("SELECT current_database() AS db");
    if (dbCheck.rows[0]?.db !== "chule_digital_local") {
      throw new Error(`Wrong database: ${dbCheck.rows[0]?.db}. Expected chule_digital_local.`);
    }

    const inviterRes = await client.query(
      "SELECT id FROM family_members WHERE username = $1 AND account_role = 'NORMAL_MEMBER' LIMIT 1",
      [TEST_INVITER_USERNAME]
    );
    const inviterId = inviterRes.rows[0]?.id || null;

    const userRes = await client.query(
      `
        SELECT id, email, account_role
        FROM family_members
        WHERE LOWER(username) = LOWER($1)
          AND account_role = 'NORMAL_MEMBER'
          AND id <> 1
        LIMIT 1
      `,
      [normalized]
    );

    if (userRes.rows.length > 0) {
      const userId = userRes.rows[0].id;
      const userEmail = userRes.rows[0].email;
      await client.query("DELETE FROM notifications WHERE recipient_id = $1", [userId]);
      await client.query("DELETE FROM financial_movements WHERE recorded_by = $1", [userId]);
      await client.query("DELETE FROM orders WHERE taken_by = $1", [userId]);
      await client.query("DELETE FROM customer_notes WHERE created_by = $1", [userId]);
      await client.query("DELETE FROM business_notes WHERE created_by = $1", [userId]);
      await client.query("DELETE FROM customers WHERE created_by = $1", [userId]);
      await client.query("DELETE FROM activities WHERE actor_id = $1", [userId]);
      await client.query("DELETE FROM member_invitations WHERE accepted_by = $1", [userId]);
      if (inviterId && userEmail) {
        await client.query(
          `
            DELETE FROM member_invitations
            WHERE invited_by = $1
              AND accepted_by IS NULL
              AND LOWER(email) = LOWER($2)
          `,
          [inviterId, userEmail]
        );
      }
      await client.query(
        "DELETE FROM family_members WHERE id = $1 AND account_role = 'NORMAL_MEMBER' AND id <> 1",
        [userId]
      );
    }

    // Also remove any unaccepted/expired test invitations owned by the test fixture inviter for this test username/email
    if (inviterId) {
      if (normalizedEmail) {
        await client.query(
          `
            DELETE FROM member_invitations
            WHERE invited_by = $1
              AND accepted_by IS NULL
              AND LOWER(email) = LOWER($2)
          `,
          [inviterId, normalizedEmail]
        );
      } else {
        await client.query(
          `
            DELETE FROM member_invitations
            WHERE invited_by = $1
              AND accepted_by IS NULL
              AND LOWER(SPLIT_PART(email, '@', 1)) = LOWER($2)
          `,
          [inviterId, normalized]
        );
      }
    }

    await client.commit();
  } catch (err) {
    try {
      await client.rollback();
    } catch (_) {
      // Ignore rollback error
    }
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  assertLocalTestEnvironment();
  const args = parseArgs(process.argv);

  if (args.action === "create-invite" && args.email) {
    const res = await createLocalTestInvitation(args.email);
    process.stdout.write(JSON.stringify(res) + "\n");
  } else if (args.action === "cleanup" && args.username) {
    await cleanupDisposableTestUser(args.username, { email: args.email || null });
  } else {
    console.error("Usage: test-invitation-fixture.js (--create-invite --email <email> | --cleanup --username <username>)");
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error("Fixture error:", err.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await pool.end();
    });
}

module.exports = {
  TEST_INVITER_USERNAME,
  ALLOWED_TEST_PREFIXES,
  assertLocalTestEnvironment,
  parseArgs,
  isDisposableTestUsername,
  createLocalTestInvitation,
  cleanupDisposableTestUser,
};
