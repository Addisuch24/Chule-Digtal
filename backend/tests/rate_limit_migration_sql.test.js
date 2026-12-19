const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const pool = require("../src/config/db");

const MIGRATIONS_DIR = path.join(
  __dirname,
  "../../database/postgresql/migrations/supabase_preview_or_prod"
);

function readSql(filename) {
  return fs.readFileSync(path.join(MIGRATIONS_DIR, filename), "utf8");
}

function stripSqlComments(sql) {
  return sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
}

function stripSqlCommentsAndLiterals(sql) {
  return stripSqlComments(sql).replace(/'(?:''|[^'])*'/g, "''");
}

test("Supabase Rate-Limiting Migration Security & SQL Validation Suite", async (t) => {
  await t.test("1. Precheck and postcheck scripts are strictly READ ONLY and warn about project identity", () => {
    for (const file of [
      "20261218_00_precheck_rate_limit_and_realtime.sql",
      "20261218_02_postcheck_rate_limit_and_realtime.sql",
    ]) {
      const sql = readSql(file);
      assert.match(sql, /BEGIN READ ONLY;/i, `${file} must start a READ ONLY transaction`);
      assert.match(sql, /ROLLBACK;/i, `${file} must end with ROLLBACK`);
      assert.match(
        sql,
        /current_database\(\)\s*=\s*'postgres'.*(Preview|Production)/is,
        `${file} must explicitly warn that current_database()='postgres' does not distinguish Preview from Production`
      );

      const executableSql = stripSqlCommentsAndLiterals(sql);
      assert.doesNotMatch(
        executableSql,
        /\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|GRANT|REVOKE)\b/i,
        `${file} must not contain mutating SQL outside comments`
      );
    }
  });

  await t.test("2. Migration 20261218_01 enforces RLS, SECURITY DEFINER, pinned search_path, atomicity, and revokes", () => {
    const sql = readSql("20261218_01_add_postgres_rate_limiting.sql");
    const executableSql = stripSqlComments(sql);

    assert.match(executableSql, /\bBEGIN;/i);
    assert.match(executableSql, /\bCOMMIT;/i);
    assert.match(executableSql, /IF current_database\(\) <> 'postgres' THEN/i);
    assert.match(executableSql, /has_schema_privilege\(current_user,\s*'public',\s*'CREATE'\)/i);
    assert.match(executableSql, /ALTER TABLE public\.rate_limit_entries ENABLE ROW LEVEL SECURITY;/i);
    assert.doesNotMatch(executableSql, /CREATE POLICY/i, "rate_limit_entries must have zero permissive policies");

    // Both functions must pin SECURITY DEFINER and safe search_path
    const secDefMatches = executableSql.match(/SECURITY DEFINER/gi) || [];
    const searchPathMatches = executableSql.match(/SET search_path = public, pg_temp/gi) || [];
    assert.strictEqual(secDefMatches.length, 2);
    assert.strictEqual(searchPathMatches.length, 2);

    // Atomic concurrency + bounded stale cleanup
    assert.match(executableSql, /ON CONFLICT \(key\) DO UPDATE/i);
    assert.match(executableSql, /LIMIT 25\s+FOR UPDATE SKIP LOCKED/i);

    // Least-privilege revokes across table and both functions
    assert.match(executableSql, /REVOKE ALL ON TABLE public\.rate_limit_entries FROM PUBLIC;/i);
    assert.match(executableSql, /REVOKE ALL ON FUNCTION public\.consume_rate_limit\(text, integer, integer\) FROM PUBLIC;/i);
    assert.match(executableSql, /REVOKE ALL ON FUNCTION public\.cleanup_expired_rate_limits\(integer\) FROM PUBLIC;/i);
    for (const role of ["anon", "authenticated", "service_role"]) {
      assert.match(executableSql, new RegExp(`REVOKE ALL ON TABLE public\\.rate_limit_entries FROM ${role};`, "i"));
      assert.match(
        executableSql,
        new RegExp(`REVOKE ALL ON FUNCTION public\\.consume_rate_limit\\(text, integer, integer\\) FROM ${role};`, "i")
      );
      assert.match(
        executableSql,
        new RegExp(`REVOKE ALL ON FUNCTION public\\.cleanup_expired_rate_limits\\(integer\\) FROM ${role};`, "i")
      );
    }
  });

  await t.test("3. Rollback drops only objects created by 20261218_01 using RESTRICT", () => {
    const rollback = readSql("20261218_01_add_postgres_rate_limiting.rollback.sql");
    const executableSql = stripSqlComments(rollback);

    assert.match(executableSql, /\bBEGIN;/i);
    assert.match(executableSql, /\bCOMMIT;/i);
    assert.match(executableSql, /IF current_database\(\) <> 'postgres' THEN/i);
    assert.doesNotMatch(executableSql, /\bCASCADE\b/i, "Rollback must never use CASCADE");

    assert.match(executableSql, /DROP FUNCTION IF EXISTS public\.cleanup_expired_rate_limits\(integer\) RESTRICT;/i);
    assert.match(executableSql, /DROP FUNCTION IF EXISTS public\.consume_rate_limit\(text, integer, integer\) RESTRICT;/i);
    assert.match(executableSql, /DROP INDEX IF EXISTS public\.idx_rate_limit_entries_reset_at RESTRICT;/i);
    assert.match(executableSql, /DROP TABLE IF EXISTS public\.rate_limit_entries RESTRICT;/i);

    const dropLines = executableSql
      .split(/\r?\n/)
      .filter((line) => /^\s*DROP\b/i.test(line));
    assert.strictEqual(dropLines.length, 4, "Rollback must drop only the 4 migration objects");
  });

  await t.test("4. Read-only precheck & postcheck SQL execute cleanly against local PostgreSQL", async () => {
    const precheck = readSql("20261218_00_precheck_rate_limit_and_realtime.sql");
    const postcheck = readSql("20261218_02_postcheck_rate_limit_and_realtime.sql");

    const client = await pool.connect();
    try {
      await client.query(precheck);
      await client.query(postcheck);

      const privCheck = await client.query(
        `SELECT
           has_table_privilege('public', 'public.rate_limit_entries', 'SELECT') AS pub_sel,
           has_function_privilege('public', 'public.consume_rate_limit(text, integer, integer)', 'EXECUTE') AS pub_consume,
           has_function_privilege('public', 'public.cleanup_expired_rate_limits(integer)', 'EXECUTE') AS pub_clean`
      );
      assert.strictEqual(privCheck.rows[0].pub_sel, false);
      assert.strictEqual(privCheck.rows[0].pub_consume, false);
      assert.strictEqual(privCheck.rows[0].pub_clean, false);
    } finally {
      client.release();
    }
  });
});
