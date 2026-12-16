#!/usr/bin/env node
/**
 * Controlled One-Time Local Super Admin Bootstrap Script.
 *
 * Usage:
 *   node scripts/bootstrap-super-admin.js --username <username> --confirm
 *   node scripts/bootstrap-super-admin.js --user-id <id> --confirm
 *
 * Safety rules:
 * - Refuses to run without --confirm and an explicit target (--username / --user-id).
 * - Always refuses NODE_ENV=production.
 * - Always refuses DATABASE_URL or SUPABASE_DB_URL.
 * - Requires a localhost PostgreSQL host (localhost, 127.0.0.1, ::1).
 * - Verifies current_database() === 'chule_digital_local' inside the transaction.
 * - Validates --user-id as a positive integer and rejects mismatched --username/--user-id.
 * - Refuses to run if any SUPER_ADMIN already exists (also enforced by DB unique index).
 * - Requires target account to exist, be active, and currently have NORMAL_MEMBER role.
 */

const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });

const ALLOWED_LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"];
const EXPECTED_LOCAL_DB = "chule_digital_local";

function assertLocalBootstrapEnvironment(env = process.env) {
  if (env.NODE_ENV === "production") {
    throw new Error("Refusing to run Super Admin bootstrap in NODE_ENV=production.");
  }

  if (
    (env.DATABASE_URL && env.DATABASE_URL.trim() !== "") ||
    (env.SUPABASE_DB_URL && env.SUPABASE_DB_URL.trim() !== "")
  ) {
    throw new Error(
      "Refusing to run Super Admin bootstrap when DATABASE_URL or SUPABASE_DB_URL is configured."
    );
  }

  const host = (env.PGHOST || env.DB_HOST || "127.0.0.1").trim();
  if (!ALLOWED_LOCAL_HOSTS.includes(host)) {
    throw new Error(
      `Refusing to run Super Admin bootstrap against non-local host: ${host}`
    );
  }
}

function parseArgs(argv) {
  const args = { confirm: false };

  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--confirm") {
      args.confirm = true;
    } else if (token === "--username") {
      const val = argv[++i];
      if (!val || val.startsWith("--") || !val.trim()) {
        throw new Error("--username requires a non-empty value.");
      }
      args.username = val.trim().toLowerCase();
    } else if (token === "--user-id") {
      const raw = argv[++i];
      if (!raw || raw.startsWith("--") || !/^\d+$/.test(raw.trim())) {
        throw new Error("--user-id must be a positive integer.");
      }
      const parsed = Number(raw.trim());
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new Error("--user-id must be a positive integer.");
      }
      args.userId = parsed;
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  if (!args.confirm) {
    throw new Error("Missing required --confirm flag.");
  }

  if (!args.username && !args.userId) {
    throw new Error("An explicit target (--username or --user-id) is required.");
  }

  return args;
}

async function runBootstrap(args, poolInstance, env = process.env) {
  assertLocalBootstrapEnvironment(env);

  const client = await poolInstance.getConnection();
  try {
    await client.beginTransaction();

    const dbCheck = await client.query("SELECT current_database() AS db");
    const currentDb = dbCheck.rows[0]?.db;
    if (currentDb !== EXPECTED_LOCAL_DB) {
      throw new Error(
        `Wrong database: '${currentDb}'. Bootstrap is restricted to '${EXPECTED_LOCAL_DB}'.`
      );
    }

    const existingSuperAdmin = await client.query(
      "SELECT id, username, full_name FROM family_members WHERE account_role = 'SUPER_ADMIN' LIMIT 1"
    );
    if (existingSuperAdmin.rows.length > 0) {
      const current = existingSuperAdmin.rows[0];
      throw new Error(
        `A SUPER_ADMIN already exists (id=${current.id}, username=${current.username}). Aborting.`
      );
    }

    const targetQuery = args.userId
      ? {
          sql: "SELECT id, full_name, username, email, is_active, account_role FROM family_members WHERE id = $1 FOR UPDATE",
          params: [args.userId],
        }
      : {
          sql: "SELECT id, full_name, username, email, is_active, account_role FROM family_members WHERE LOWER(username) = LOWER($1) FOR UPDATE",
          params: [args.username],
        };

    const targetRes = await client.query(targetQuery.sql, targetQuery.params);
    if (targetRes.rows.length === 0) {
      throw new Error("Target account not found.");
    }

    const target = targetRes.rows[0];

    if (
      args.userId &&
      args.username &&
      String(target.username || "").trim().toLowerCase() !== args.username
    ) {
      throw new Error(
        "Ambiguous target: --username and --user-id do not identify the same account."
      );
    }

    if (!target.is_active) {
      throw new Error(
        "Target account is inactive/suspended and cannot become Super Admin."
      );
    }

    if (target.account_role !== "NORMAL_MEMBER") {
      throw new Error(
        `Target account role must be NORMAL_MEMBER, found '${target.account_role}'.`
      );
    }

    const updateRes = await client.query(
      `
        UPDATE family_members
        SET account_role = 'SUPER_ADMIN',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1
          AND account_role = 'NORMAL_MEMBER'
      `,
      [target.id]
    );

    if (updateRes.rowCount !== 1) {
      throw new Error("Failed to promote target account cleanly.");
    }

    await client.query(
      `
        INSERT INTO account_audit_logs (
          actor_id,
          target_member_id,
          action,
          details
        )
        VALUES ($1, $1, 'SUPER_ADMIN_BOOTSTRAPPED', $2)
      `,
      [
        target.id,
        JSON.stringify({
          username: target.username,
          method: "local_cli_bootstrap",
        }),
      ]
    );

    await client.commit();
    return target;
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
  let pool = null;
  try {
    const args = parseArgs(process.argv);
    assertLocalBootstrapEnvironment(process.env);
    pool = require("../src/config/db");
    const promoted = await runBootstrap(args, pool, process.env);
    console.log(
      `Successfully promoted account id=${promoted.id} (username=${promoted.username}, full_name=${promoted.full_name}) to SUPER_ADMIN.`
    );
  } catch (err) {
    console.error("Bootstrap failed:", err.message);
    process.exitCode = 1;
  } finally {
    if (pool) {
      await pool.end().catch(() => {});
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  ALLOWED_LOCAL_HOSTS,
  EXPECTED_LOCAL_DB,
  assertLocalBootstrapEnvironment,
  parseArgs,
  runBootstrap,
};
