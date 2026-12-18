const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");

const app = require("../src/app");
const authModel = require("../src/models/authModel");
const accountAuditModel = require("../src/models/accountAuditModel");
const accountManagementService = require("../src/services/accountManagementService");
const authService = require("../src/services/authService");
const { getJwtSecret } = require("../src/config/env");
const { resetRateLimiters, setRateLimitStoreForTests } = require("../src/middleware/rateLimitMiddleware");

function createInMemoryDeletionStore() {
  const members = new Map([
    [
      1,
      {
        id: 1,
        full_name: "Addisu Hirbo",
        phone: "0911000001",
        email: "addisu@example.com",
        username: "addisu",
        password_hash: "hash_admin",
        is_active: 1,
        account_role: "SUPER_ADMIN",
        token_version: 1,
        deleted_at: null,
        deleted_by: null,
        deletion_reason: null,
      },
    ],
    [
      2,
      {
        id: 2,
        full_name: "Active Normal",
        phone: "0911000002",
        email: "active@example.com",
        username: "active_member",
        password_hash: "hash_active",
        is_active: 1,
        account_role: "NORMAL_MEMBER",
        token_version: 1,
        deleted_at: null,
        deleted_by: null,
        deletion_reason: null,
      },
    ],
    [
      3,
      {
        id: 3,
        full_name: "Suspended Normal",
        phone: "0911000003",
        email: "suspended@example.com",
        username: "suspended_member",
        password_hash: "hash_susp",
        is_active: 0,
        account_role: "NORMAL_MEMBER",
        token_version: 2,
        deleted_at: null,
        deleted_by: null,
        deletion_reason: null,
      },
    ],
  ]);

  const notifications = [{ id: 10, recipient_id: 3 }];
  const devices = [{ device_token: "dev_3", user_id: 3 }];
  const businessRecords = {
    customers: [{ id: 100, created_by: 3, full_name: "Preserved Customer" }],
    orders: [{ id: 200, taken_by: 3, order_number: "ORD-200" }],
    financial_movements: [{ id: 300, recorded_by: 3, amount: 500 }],
    activities: [{ id: 400, actor_id: 3, activity_type: "ORDER_CREATED" }],
  };
  const auditLogs = [];

  return {
    members,
    notifications,
    devices,
    businessRecords,
    auditLogs,
    induceAuditFailure: false,
    locked: false,
  };
}

function createMockPool(store) {
  return {
    async getConnection() {
      let snapshot = null;
      let inTx = false;

      const client = {
        async beginTransaction() {
          inTx = true;
          snapshot = {
            members: new Map(
              Array.from(store.members.entries()).map(([k, v]) => [k, { ...v }])
            ),
            notifications: store.notifications.map((n) => ({ ...n })),
            devices: store.devices.map((d) => ({ ...d })),
            auditLogs: store.auditLogs.map((a) => ({ ...a })),
          };
        },
        async commit() {
          inTx = false;
          snapshot = null;
        },
        async rollback() {
          if (inTx && snapshot) {
            store.members = snapshot.members;
            store.notifications.splice(0, store.notifications.length, ...snapshot.notifications);
            store.devices.splice(0, store.devices.length, ...snapshot.devices);
            store.auditLogs.splice(0, store.auditLogs.length, ...snapshot.auditLogs);
          }
          inTx = false;
        },
        release() {},
        async query(sql, params = []) {
          if (sql.includes("FROM information_schema.columns")) {
            return { rows: [{ "?column?": 1 }] };
          }
          if (sql.includes("FROM family_members") && sql.includes("FOR UPDATE")) {
            const id = Number(params[0]);
            const row = store.members.get(id);
            return { rows: row ? [{ ...row }] : [] };
          }
          if (sql.startsWith("DELETE FROM notifications")) {
            const id = Number(params[0]);
            for (let i = store.notifications.length - 1; i >= 0; i--) {
              if (store.notifications[i].recipient_id === id) {
                store.notifications.splice(i, 1);
              }
            }
            return { rowCount: 1, rows: [] };
          }
          if (sql.startsWith("DELETE FROM device_registrations")) {
            const id = Number(params[0]);
            for (let i = store.devices.length - 1; i >= 0; i--) {
              if (store.devices[i].user_id === id) {
                store.devices.splice(i, 1);
              }
            }
            return { rowCount: 1, rows: [] };
          }
          if (sql.includes("UPDATE family_members") && sql.includes("deleted_at = CURRENT_TIMESTAMP")) {
            const [id, scrubbedName, scrubbedUsername, adminId, reason] = params;
            const row = store.members.get(Number(id));
            if (
              !row ||
              row.account_role !== "NORMAL_MEMBER" ||
              row.is_active !== 0 ||
              row.deleted_at !== null
            ) {
              return { rowCount: 0, rows: [] };
            }
            const deletedAt = new Date().toISOString();
            row.full_name = scrubbedName;
            row.phone = null;
            row.email = null;
            row.username = scrubbedUsername;
            row.password_hash = "!DELETED_ACCOUNT!";
            row.is_active = 0;
            row.token_version += 1;
            row.deleted_at = deletedAt;
            row.deleted_by = adminId;
            row.deletion_reason = reason;
            return { rowCount: 1, rows: [{ id: row.id, deleted_at: deletedAt }] };
          }
          if (sql.includes("INSERT INTO account_audit_logs")) {
            if (store.induceAuditFailure) {
              throw new Error("Simulated audit log DB failure");
            }
            const entry = {
              id: store.auditLogs.length + 1,
              actor_id: params[0],
              target_member_id: params[1],
              invitation_id: params[2],
              action: params[3],
              details: params[4] ? JSON.parse(params[4]) : null,
              subject_snapshot: params[5] ? JSON.parse(params[5]) : null,
              created_at: new Date().toISOString(),
            };
            store.auditLogs.push(entry);
            return { rowCount: 1, rows: [entry] };
          }
          return { rows: [], rowCount: 0 };
        },
      };

      return client;
    },
  };
}

test("Permanent Account Deletion Security & Transaction Suite (Isolated Mock)", async (t) => {
  let store;
  let mockPool;
  let server;
  let apiBase;

  const origFindById = authModel.findFamilyMemberById;
  const origFindByUsername = authModel.findFamilyMemberByUsername;
  const origDeleteMemberService = accountManagementService.deleteMember;

  async function request(path, method = "GET", body = null, token = null, headers = {}) {
    const res = await fetch(`${apiBase}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, body: data };
  }

  const isolatedRateLimitStore = new Map();

  t.before(async () => {
    resetRateLimiters();
    setRateLimitStoreForTests({
      async limit(key, max, windowMs) {
        const now = Date.now();
        const existing = isolatedRateLimitStore.get(key);
        if (!existing || existing.reset <= now) {
          const entry = { count: 1, reset: now + windowMs };
          isolatedRateLimitStore.set(key, entry);
          return {
            success: true,
            limit: max,
            remaining: Math.max(0, max - 1),
            reset: entry.reset,
          };
        }
        existing.count += 1;
        return {
          success: existing.count <= max,
          limit: max,
          remaining: Math.max(0, max - existing.count),
          reset: existing.reset,
        };
      },
    });
    store = createInMemoryDeletionStore();
    mockPool = createMockPool(store);

    authModel.resetAuthSchemaCache(true);
    accountAuditModel.resetAuditSchemaCache(true);

    // Route authModel lookups used by authenticateToken/authService to our isolated store
    authModel.findFamilyMemberById = async (id) => {
      const m = store.members.get(Number(id));
      if (!m || m.deleted_at) return null;
      return { ...m };
    };
    authModel.findFamilyMemberByUsername = async (username) => {
      const normalized = String(username || "").trim().toLowerCase();
      for (const m of store.members.values()) {
        if (!m.deleted_at && m.username.toLowerCase() === normalized) {
          return { ...m };
        }
      }
      return null;
    };
    accountManagementService.deleteMember = (opts) =>
      origDeleteMemberService({ ...opts, poolInstance: mockPool });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    apiBase = `http://127.0.0.1:${port}/api`;
  });

  t.beforeEach(() => {
    resetRateLimiters();
    isolatedRateLimitStore.clear();
  });

  t.after(async () => {
    resetRateLimiters();
    isolatedRateLimitStore.clear();
    setRateLimitStoreForTests(null);
    authModel.findFamilyMemberById = origFindById;
    authModel.findFamilyMemberByUsername = origFindByUsername;
    accountManagementService.deleteMember = origDeleteMemberService;
    authModel.resetAuthSchemaCache(null);
    accountAuditModel.resetAuditSchemaCache(null);
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  function signFor(id) {
    const m = store.members.get(id);
    return jwt.sign(
      { id: m.id, username: m.username, tokenVersion: m.token_version },
      getJwtSecret(),
      { expiresIn: "1h" }
    );
  }

  await t.test("1. Unauthenticated request is rejected with 401", async () => {
    const res = await request("/account-management/members/3", "DELETE");
    assert.equal(res.status, 401);
  });

  await t.test("2. Normal member receives 403 Forbidden", async () => {
    const normalToken = signFor(2);
    const res = await request(
      "/account-management/members/3",
      "DELETE",
      { confirmUsername: "suspended_member" },
      normalToken
    );
    assert.equal(res.status, 403);
  });

  await t.test("3. Invalid member ID, missing account, self-deletion, Super Admin deletion, active account, and username mismatch are rejected", async () => {
    const adminToken = signFor(1);

    const badId = await request("/account-management/members/abc", "DELETE", null, adminToken);
    assert.equal(badId.status, 400);

    const missing = await request("/account-management/members/9999", "DELETE", null, adminToken);
    assert.equal(missing.status, 404);

    const selfDel = await request("/account-management/members/1", "DELETE", null, adminToken);
    assert.equal(selfDel.status, 400);

    // Also verify service directly rejects deleting any SUPER_ADMIN even by another actor
    await assert.rejects(
      () =>
        accountManagementService.deleteMember({
          adminId: 99,
          targetMemberId: 1,
          poolInstance: mockPool,
        }),
      /Super Admin accounts cannot be permanently deleted/
    );

    const activeDel = await request(
      "/account-management/members/2",
      "DELETE",
      { confirmUsername: "active_member" },
      adminToken
    );
    assert.equal(activeDel.status, 409);

    const mismatchDel = await request(
      "/account-management/members/3",
      "DELETE",
      { confirmUsername: "wrong_name" },
      adminToken
    );
    assert.equal(mismatchDel.status, 400);
  });

  await t.test("4. Transaction rolls back cleanly on induced failure without mutating member or business state", async () => {
    const adminToken = signFor(1);
    store.induceAuditFailure = true;

    const failRes = await request(
      "/account-management/members/3",
      "DELETE",
      { confirmUsername: "suspended_member" },
      adminToken
    );
    assert.equal(failRes.status, 500);

    store.induceAuditFailure = false;

    const intact = store.members.get(3);
    assert.equal(intact.username, "suspended_member");
    assert.equal(intact.email, "suspended@example.com");
    assert.equal(intact.deleted_at, null);
    assert.equal(store.notifications.length, 1);
    assert.equal(store.devices.length, 1);
    assert.equal(store.auditLogs.length, 0);
  });

  await t.test("5. Super Admin deletes eligible suspended member atomically, scrubs PII, invalidates sessions, preserves business/audit history, and handles repeated/concurrent calls", async () => {
    const adminToken = signFor(1);
    const staleTargetToken = signFor(3);

    // Concurrent deletion requests for member 3
    const [resA, resB] = await Promise.all([
      request(
        "/account-management/members/3",
        "DELETE",
        { confirmUsername: "suspended_member", reason: "No longer with business" },
        adminToken
      ),
      request(
        "/account-management/members/3",
        "DELETE",
        { confirmUsername: "suspended_member" },
        adminToken
      ),
    ]);

    const successes = [resA, resB].filter((r) => r.status === 200);
    const failures = [resA, resB].filter((r) => r.status !== 200);
    assert.equal(successes.length, 1, "Only one concurrent deletion may succeed");
    assert.equal(failures.length, 1, "Second concurrent deletion must fail cleanly");
    assert.ok([404, 409].includes(failures[0].status));

    // Repeated deletion returns 404
    const repeatRes = await request(
      "/account-management/members/3",
      "DELETE",
      { confirmUsername: "suspended_member" },
      adminToken
    );
    assert.equal(repeatRes.status, 404);

    // Personal PII and credentials scrubbed
    const deletedRow = store.members.get(3);
    assert.ok(deletedRow.deleted_at !== null);
    assert.equal(deletedRow.email, null);
    assert.equal(deletedRow.phone, null);
    assert.equal(deletedRow.password_hash, "!DELETED_ACCOUNT!");
    assert.ok(deletedRow.username.startsWith("deleted_member_3_"));
    assert.equal(store.notifications.length, 0);
    assert.equal(store.devices.length, 0);

    // Old username cannot authenticate
    const loginAttempt = await authService.login("suspended_member", "any");
    assert.equal(loginAttempt, null);

    // Old JWT cannot access protected resources
    const protectedCall = await request("/auth/me", "GET", null, staleTargetToken);
    assert.equal(protectedCall.status, 401);

    // Audit event recorded with historical identifier snapshot
    assert.equal(store.auditLogs.length, 1);
    assert.equal(store.auditLogs[0].action, "MEMBER_PERMANENTLY_DELETED");
    assert.equal(store.auditLogs[0].target_member_id, 3);
    assert.equal(store.auditLogs[0].subject_snapshot.username, "suspended_member");

    // Business records remain untouched and still reference original actor id = 3
    assert.equal(store.businessRecords.customers.length, 1);
    assert.equal(store.businessRecords.customers[0].created_by, 3);
    assert.equal(store.businessRecords.orders.length, 1);
    assert.equal(store.businessRecords.orders[0].taken_by, 3);
    assert.equal(store.businessRecords.financial_movements.length, 1);
    assert.equal(store.businessRecords.financial_movements[0].recorded_by, 3);
    assert.equal(store.businessRecords.activities.length, 1);
    assert.equal(store.businessRecords.activities[0].actor_id, 3);
  });
});
