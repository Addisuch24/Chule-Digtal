const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  assertLocalBootstrapEnvironment,
  parseArgs,
  runBootstrap,
} = require("../scripts/bootstrap-super-admin");

const {
  TEST_INVITER_USERNAME,
  assertLocalTestEnvironment,
  createLocalTestInvitation,
  cleanupDisposableTestUser,
} = require("../scripts/test-invitation-fixture");

const pool = require("../src/config/db");

function createMockPool({
  databaseName = "chule_digital_local",
  existingSuperAdminRows = [],
  targetRows = [],
  updateRowCount = 1,
} = {}) {
  const state = {
    begun: false,
    committed: false,
    rolledBack: false,
    released: false,
    queries: [],
  };

  const mockClient = {
    async beginTransaction() {
      state.begun = true;
    },
    async commit() {
      state.committed = true;
    },
    async rollback() {
      state.rolledBack = true;
    },
    release() {
      state.released = true;
    },
    async query(sql, params = []) {
      state.queries.push({ sql: sql.trim(), params });
      if (sql.includes("SELECT current_database()")) {
        return { rows: [{ db: databaseName }] };
      }
      if (sql.includes("WHERE account_role = 'SUPER_ADMIN'")) {
        return { rows: existingSuperAdminRows };
      }
      if (sql.includes("FROM family_members WHERE")) {
        return { rows: targetRows };
      }
      if (sql.includes("UPDATE family_members")) {
        return { rowCount: updateRowCount, rows: [] };
      }
      if (sql.includes("INSERT INTO account_audit_logs")) {
        return { rowCount: 1, rows: [] };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  return {
    state,
    pool: {
      async getConnection() {
        return mockClient;
      },
    },
  };
}

test("Super Admin Bootstrap Security Guards (Unit & Mock Transaction)", async (t) => {
  await t.test("1. ALLOW_PROD_BOOTSTRAP is completely removed and NODE_ENV=production is rejected", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../scripts/bootstrap-super-admin.js"),
      "utf8"
    );
    assert.equal(src.includes("ALLOW_PROD_BOOTSTRAP"), false);

    assert.throws(
      () =>
        assertLocalBootstrapEnvironment({
          NODE_ENV: "production",
          PGHOST: "127.0.0.1",
          ALLOW_PROD_BOOTSTRAP: "true",
        }),
      /NODE_ENV=production/
    );
  });

  await t.test("2. Rejects DATABASE_URL, SUPABASE_DB_URL, and non-localhost hosts", () => {
    assert.throws(
      () =>
        assertLocalBootstrapEnvironment({
          NODE_ENV: "development",
          DATABASE_URL: "postgresql://user:pass@localhost:5432/chule_digital_local",
        }),
      /DATABASE_URL/
    );

    assert.throws(
      () =>
        assertLocalBootstrapEnvironment({
          NODE_ENV: "development",
          SUPABASE_DB_URL: "postgresql://postgres:pw@aws-0.pooler.supabase.com:6543/postgres",
        }),
      /SUPABASE_DB_URL/
    );

    assert.throws(
      () =>
        assertLocalBootstrapEnvironment({
          NODE_ENV: "development",
          PGHOST: "db.project.supabase.co",
        }),
      /non-local host/
    );

    for (const host of ["localhost", "127.0.0.1", "::1"]) {
      assert.doesNotThrow(() =>
        assertLocalBootstrapEnvironment({
          NODE_ENV: "development",
          PGHOST: host,
        })
      );
    }
  });

  await t.test("3. CLI argument validation rejects missing --confirm, missing target, and invalid --user-id", () => {
    assert.throws(() => parseArgs(["node", "script", "--username", "addisu"]), /--confirm/);
    assert.throws(() => parseArgs(["node", "script", "--confirm"]), /explicit target/);
    assert.throws(() => parseArgs(["node", "script", "--confirm", "--username", ""]), /--username/);
    assert.throws(() => parseArgs(["node", "script", "--confirm", "--user-id", "0"]), /positive integer/);
    assert.throws(() => parseArgs(["node", "script", "--confirm", "--user-id", "-3"]), /positive integer/);
    assert.throws(() => parseArgs(["node", "script", "--confirm", "--user-id", "1.5"]), /positive integer/);
    assert.throws(() => parseArgs(["node", "script", "--confirm", "--user-id", "abc"]), /positive integer/);

    const valid = parseArgs(["node", "script", "--user-id", "1", "--username", "Addisu", "--confirm"]);
    assert.equal(valid.userId, 1);
    assert.equal(valid.username, "addisu");
    assert.equal(valid.confirm, true);
  });

  await t.test("4. Rejects non-chule_digital_local database inside transaction and rolls back", async () => {
    const mock = createMockPool({ databaseName: "postgres" });
    await assert.rejects(
      () =>
        runBootstrap(
          { username: "addisu", confirm: true },
          mock.pool,
          { NODE_ENV: "development", PGHOST: "127.0.0.1" }
        ),
      /chule_digital_local/
    );
    assert.equal(mock.state.begun, true);
    assert.equal(mock.state.rolledBack, true);
    assert.equal(mock.state.committed, false);
    assert.equal(mock.state.released, true);
    assert.equal(
      mock.state.queries.some((q) => q.sql.includes("UPDATE family_members")),
      false
    );
  });

  await t.test("5. Rejects promotion if a SUPER_ADMIN already exists", async () => {
    const mock = createMockPool({
      existingSuperAdminRows: [{ id: 1, username: "addisu", full_name: "Addisu Hirbo" }],
    });
    await assert.rejects(
      () =>
        runBootstrap(
          { username: "other", confirm: true },
          mock.pool,
          { NODE_ENV: "development", PGHOST: "127.0.0.1" }
        ),
      /already exists/
    );
    assert.equal(mock.state.rolledBack, true);
    assert.equal(mock.state.committed, false);
  });

  await t.test("6. Rejects ambiguous --username and --user-id mismatch, missing target, inactive target, or non-NORMAL_MEMBER", async () => {
    const mismatchMock = createMockPool({
      targetRows: [
        {
          id: 1,
          full_name: "Addisu Hirbo",
          username: "addisu",
          is_active: 1,
          account_role: "NORMAL_MEMBER",
        },
      ],
    });
    await assert.rejects(
      () =>
        runBootstrap(
          { userId: 1, username: "someone_else", confirm: true },
          mismatchMock.pool,
          { NODE_ENV: "development", PGHOST: "127.0.0.1" }
        ),
      /Ambiguous target/
    );
    assert.equal(mismatchMock.state.rolledBack, true);

    const missingMock = createMockPool({ targetRows: [] });
    await assert.rejects(
      () =>
        runBootstrap(
          { userId: 999, confirm: true },
          missingMock.pool,
          { NODE_ENV: "development", PGHOST: "127.0.0.1" }
        ),
      /Target account not found/
    );
    assert.equal(missingMock.state.rolledBack, true);

    const inactiveMock = createMockPool({
      targetRows: [
        {
          id: 2,
          full_name: "Suspended User",
          username: "suspended",
          is_active: 0,
          account_role: "NORMAL_MEMBER",
        },
      ],
    });
    await assert.rejects(
      () =>
        runBootstrap(
          { userId: 2, confirm: true },
          inactiveMock.pool,
          { NODE_ENV: "development", PGHOST: "127.0.0.1" }
        ),
      /inactive\/suspended/
    );
    assert.equal(inactiveMock.state.rolledBack, true);

    const nonNormalMock = createMockPool({
      targetRows: [
        {
          id: 3,
          full_name: "Unknown Role",
          username: "weird",
          is_active: 1,
          account_role: "OTHER_ROLE",
        },
      ],
    });
    await assert.rejects(
      () =>
        runBootstrap(
          { userId: 3, confirm: true },
          nonNormalMock.pool,
          { NODE_ENV: "development", PGHOST: "127.0.0.1" }
        ),
      /NORMAL_MEMBER/
    );
    assert.equal(nonNormalMock.state.rolledBack, true);
  });

  await t.test("7. Valid mock target executes atomic promotion and audit log", async () => {
    const mock = createMockPool({
      targetRows: [
        {
          id: 1,
          full_name: "Addisu Hirbo",
          username: "addisu",
          is_active: 1,
          account_role: "NORMAL_MEMBER",
        },
      ],
    });
    const promoted = await runBootstrap(
      { userId: 1, username: "addisu", confirm: true },
      mock.pool,
      { NODE_ENV: "development", PGHOST: "127.0.0.1" }
    );
    assert.equal(promoted.id, 1);
    assert.equal(mock.state.committed, true);
    assert.equal(mock.state.rolledBack, false);
    assert.ok(mock.state.queries.some((q) => q.sql.includes("UPDATE family_members")));
    assert.ok(mock.state.queries.some((q) => q.sql.includes("INSERT INTO account_audit_logs")));
  });
});

test("Local Test Invitation Fixture Guards & Unaccepted Invitation Cleanup", async (t) => {
  await t.test("1. Rejects production, Supabase, non-local hosts, and non-test accounts", async () => {
    assert.throws(
      () => assertLocalTestEnvironment({ NODE_ENV: "production", PGHOST: "127.0.0.1" }),
      /NODE_ENV=production/
    );
    assert.throws(
      () => assertLocalTestEnvironment({ SUPABASE_DB_URL: "postgresql://..." }),
      /SUPABASE_DB_URL/
    );
    assert.throws(
      () => assertLocalTestEnvironment({ PGHOST: "10.20.30.40" }),
      /non-local host/
    );

    await assert.rejects(
      () => createLocalTestInvitation("addisu@example.com", pool),
      /non-test email/
    );
    await assert.rejects(
      () => cleanupDisposableTestUser("addisu", { poolInstance: pool }),
      /non-test username/
    );
  });

  await t.test("2. Cleans up unaccepted test invitations owned by the fixture without touching existing records", async () => {
    const beforeId1 = await pool.query(
      "SELECT id, username, account_role FROM family_members WHERE id = 1"
    );

    const ts = Date.now();
    const testUsername = `auth_test_user_fix_${ts}`;
    const testEmail = `${testUsername}@test.local`;

    const created = await createLocalTestInvitation(testEmail, pool);
    assert.ok(created.invitationUrl.includes("/register?invite="));

    const beforeCleanup = await pool.query(
      `
        SELECT inv.id
        FROM member_invitations inv
        JOIN family_members fm ON fm.id = inv.invited_by
        WHERE LOWER(inv.email) = LOWER($1)
          AND fm.username = $2
          AND inv.accepted_by IS NULL
      `,
      [testEmail, TEST_INVITER_USERNAME]
    );
    assert.equal(beforeCleanup.rows.length, 1);

    await cleanupDisposableTestUser(testUsername, { email: testEmail, poolInstance: pool });

    const afterCleanup = await pool.query(
      "SELECT id FROM member_invitations WHERE LOWER(email) = LOWER($1)",
      [testEmail]
    );
    assert.equal(afterCleanup.rows.length, 0);

    // Confirm id = 1 (addisu) remains completely untouched by fixture create/cleanup
    const afterId1 = await pool.query(
      "SELECT id, username, account_role FROM family_members WHERE id = 1"
    );
    assert.equal(afterId1.rows[0].username, "addisu");
    assert.equal(afterId1.rows[0].account_role, beforeId1.rows[0].account_role);
  });
});
