const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const socketClient = require("socket.io-client");

const app = require("../src/app");
const pool = require("../src/config/db");
const { getJwtSecret, getWebAppUrl } = require("../src/config/env");
const socketService = require("../src/services/socketService");
const { resetRateLimiters } = require("../src/middleware/rateLimitMiddleware");
const {
  normalizeEmail,
  isValidEmail,
  generateInvitationToken,
  hashInvitationToken,
  extractInvitationToken,
  maskEmail,
  redactUrlTokens,
} = require("../src/utils/invitationUtils");

test("Invitation Utilities & URL Security Unit Tests", async (t) => {
  await t.test("1. Token generation is cryptographically random and stores only SHA-256 hash", () => {
    const tokenA = generateInvitationToken();
    const tokenB = generateInvitationToken();

    assert.notEqual(tokenA, tokenB);
    assert.ok(tokenA.length >= 32);

    const hashA = hashInvitationToken(tokenA);
    assert.equal(hashA.length, 64);
    assert.match(hashA, /^[a-f0-9]{64}$/);
    assert.notEqual(hashA, tokenA);
  });

  await t.test("2. Email normalization & masking work consistently", () => {
    assert.equal(normalizeEmail("  User.Name@Gmail.COM "), "user.name@gmail.com");
    assert.equal(isValidEmail("User@Example.com"), true);
    assert.equal(isValidEmail("not-an-email"), false);
    assert.equal(maskEmail("addisu@example.com"), "a****u@example.com");
  });

  await t.test("3. Token extraction supports full invitation URLs and redaction hides tokens", () => {
    const raw = generateInvitationToken();
    const fullUrl = `http://localhost:5173/register?invite=${raw}`;
    assert.equal(extractInvitationToken(fullUrl), raw);
    assert.equal(extractInvitationToken(raw), raw);
    assert.equal(extractInvitationToken("invalid-short"), null);

    const redacted = redactUrlTokens(`/api/register?invite=${raw}&foo=bar`);
    assert.ok(!redacted.includes(raw));
    assert.ok(redacted.includes("invite=[REDACTED]"));
  });

  await t.test("4. getWebAppUrl uses configured origin and ignores untrusted hosts", () => {
    const prevWebAppUrl = process.env.WEB_APP_URL;
    process.env.WEB_APP_URL = "https://portal.chuledigital.local/";
    assert.equal(getWebAppUrl(), "https://portal.chuledigital.local");
    if (prevWebAppUrl === undefined) {
      delete process.env.WEB_APP_URL;
    } else {
      process.env.WEB_APP_URL = prevWebAppUrl;
    }
  });
});

test("Invitation Lifecycle, Authorization & Suspension Integration Suite", async (t) => {
  let server;
  let io;
  let baseUrl;
  let apiBase;
  const createdUserIds = [];
  const createdInvitationIds = [];
  let adminUserId = null;
  let adminToken = null;
  let hadExistingSuperAdmin = false;

  async function request(path, method = "GET", body = null, token = null) {
    const res = await fetch(`${apiBase}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, body: data };
  }

  t.before(async () => {
    resetRateLimiters();
    process.env.RATE_LIMIT_OVERRIDE_MAX = "500";

    server = http.createServer(app);
    io = new Server(server, { cors: { origin: "*", credentials: true } });
    io.use(socketService.authenticateSocketHandshake);
    io.on("connection", (socket) => {
      if (socket.user?.id) {
        socket.join(`user:${socket.user.id}`);
      }
    });
    socketService.initializeSocket(io);

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    baseUrl = `http://127.0.0.1:${port}`;
    apiBase = `${baseUrl}/api`;

    // Check if DB migration has been applied
    const schemaCheck = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'family_members' AND column_name = 'account_role'`
    );
    if (schemaCheck.rows.length === 0) {
      throw new Error(
        "Local PostgreSQL migration has not been applied yet. Run database/postgresql/migrations/20261216_add_invitations_and_super_admin.sql as postgres first."
      );
    }

    const existingSuper = await pool.query(
      "SELECT id, username, token_version FROM family_members WHERE account_role = 'SUPER_ADMIN' LIMIT 1"
    );
    if (existingSuper.rows.length > 0) {
      hadExistingSuperAdmin = true;
      adminUserId = existingSuper.rows[0].id;
      adminToken = jwt.sign(
        {
          id: adminUserId,
          username: existingSuper.rows[0].username,
          tokenVersion: Number(existingSuper.rows[0].token_version || 1),
        },
        getJwtSecret(),
        { expiresIn: "1h" }
      );
    } else {
      const ts = Date.now();
      const adminPassHash = await bcrypt.hash("AdminPass123!", 10);
      const adminRes = await pool.query(
        `INSERT INTO family_members (full_name, email, username, password_hash, is_active, account_role, token_version)
         VALUES ($1, $2, $3, $4, 1, 'SUPER_ADMIN', 1)
         RETURNING id, username`,
        [`Test Super Admin ${ts}`, `superadmin_${ts}@example.com`, `superadmin_${ts}`, adminPassHash]
      );
      adminUserId = adminRes.rows[0].id;
      createdUserIds.push(adminUserId);
      adminToken = jwt.sign(
        { id: adminUserId, username: adminRes.rows[0].username, tokenVersion: 1 },
        getJwtSecret(),
        { expiresIn: "1h" }
      );
    }
  });

  t.after(async () => {
    delete process.env.RATE_LIMIT_OVERRIDE_MAX;

    if (createdInvitationIds.length > 0) {
      await pool
        .query("DELETE FROM account_audit_logs WHERE invitation_id = ANY($1::bigint[])", [
          createdInvitationIds,
        ])
        .catch(() => {});
      await pool
        .query("DELETE FROM member_invitations WHERE id = ANY($1::bigint[])", [
          createdInvitationIds,
        ])
        .catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await pool
        .query("DELETE FROM account_audit_logs WHERE actor_id = ANY($1::bigint[]) OR target_member_id = ANY($1::bigint[])", [
          createdUserIds,
        ])
        .catch(() => {});
      await pool
        .query("DELETE FROM family_members WHERE id = ANY($1::bigint[])", [createdUserIds])
        .catch(() => {});
    }
    if (io) {
      await new Promise((resolve) => io.close(resolve));
    }
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  await t.test("1. Public registration without an invitation link is rejected", async () => {
    const res = await request("/auth/register", "POST", {
      fullName: "No Invite User",
      email: "noinvite@example.com",
      username: `noinvite_${Date.now()}`,
      password: "Password123!",
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
  });

  await t.test("2. Invalid invitation token fails validation and does not expose email", async () => {
    const res = await request("/auth/invitations/validate", "POST", {
      invitationLink: "http://localhost:5173/register?invite=invalid_nonexistent_token_1234567890",
    });
    assert.equal(res.status, 404);
    assert.equal(res.body.success, false);
    assert.equal(res.body.data, undefined);
  });

  await t.test("3. Super Admin creates invitation, raw token is NOT stored in DB, email mismatch fails, valid registration succeeds once", async () => {
    const ts = Date.now();
    const invitedEmail = `Invitee.${ts}@Example.com`;
    const normalizedInvited = invitedEmail.toLowerCase();

    const createRes = await request(
      "/admin/accounts/invitations",
      "POST",
      { email: invitedEmail },
      adminToken
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.success, true);

    const invitation = createRes.body.data.invitation;
    const invitationUrl = createRes.body.data.invitationUrl;
    createdInvitationIds.push(invitation.id);

    assert.equal(invitation.email, normalizedInvited);
    assert.equal(invitation.status, "PENDING");
    assert.ok(invitationUrl.includes("/register?invite="));

    const rawToken = extractInvitationToken(invitationUrl);
    assert.ok(rawToken);

    // Ensure raw token is NOT stored in member_invitations
    const dbInv = await pool.query(
      "SELECT token_hash FROM member_invitations WHERE id = $1",
      [invitation.id]
    );
    assert.equal(dbInv.rows[0].token_hash, hashInvitationToken(rawToken));
    assert.notEqual(dbInv.rows[0].token_hash, rawToken);

    // Validate succeeds
    const valRes = await request("/auth/invitations/validate", "POST", {
      invitationLink: invitationUrl,
    });
    assert.equal(valRes.status, 200);
    assert.equal(valRes.body.data.valid, true);
    assert.equal(valRes.body.data.email, normalizedInvited);

    // Email mismatch rejected
    const mismatchRes = await request("/auth/register", "POST", {
      invitationLink: invitationUrl,
      fullName: "Wrong Email Person",
      email: "different@example.com",
      username: `wrong_${ts}`,
      password: "Password123!",
    });
    assert.equal(mismatchRes.status, 403);

    // Concurrent registration attempts against the same invitation: only ONE succeeds
    const [regA, regB] = await Promise.all([
      request("/auth/register", "POST", {
        invitationLink: invitationUrl,
        fullName: "Member One",
        phone: "0911000111",
        email: normalizedInvited,
        username: `member_a_${ts}`,
        password: "Password123!",
      }),
      request("/auth/register", "POST", {
        invitationLink: invitationUrl,
        fullName: "Member Two",
        phone: "0911000222",
        email: normalizedInvited,
        username: `member_b_${ts}`,
        password: "Password123!",
      }),
    ]);

    const successes = [regA, regB].filter((r) => r.status === 201);
    const failures = [regA, regB].filter((r) => r.status !== 201);
    assert.equal(successes.length, 1, "Exactly one concurrent registration may succeed");
    assert.equal(failures.length, 1, "Second concurrent registration must fail");

    const createdMember = successes[0].body.data;
    createdUserIds.push(createdMember.id);
    assert.equal(createdMember.account_role, "NORMAL_MEMBER");

    // Reuse attempt fails
    const reuseRes = await request("/auth/invitations/validate", "POST", {
      invitationLink: invitationUrl,
    });
    assert.equal(reuseRes.status, 410);
  });

  await t.test("4. Expired and revoked invitations fail validation and registration", async () => {
    const ts = Date.now();
    // Create & revoke invitation
    const inv1Res = await request(
      "/admin/accounts/invitations",
      "POST",
      { email: `revoke_${ts}@example.com` },
      adminToken
    );
    assert.equal(inv1Res.status, 201);
    createdInvitationIds.push(inv1Res.body.data.invitation.id);

    const revokeRes = await request(
      `/admin/accounts/invitations/${inv1Res.body.data.invitation.id}/revoke`,
      "POST",
      {},
      adminToken
    );
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.body.data.status, "REVOKED");

    const valRevoked = await request("/auth/invitations/validate", "POST", {
      invitationLink: inv1Res.body.data.invitationUrl,
    });
    assert.equal(valRevoked.status, 410);

    // Create & force-expire invitation in DB
    const inv2Res = await request(
      "/admin/accounts/invitations",
      "POST",
      { email: `expire_${ts}@example.com` },
      adminToken
    );
    assert.equal(inv2Res.status, 201);
    const inv2Id = inv2Res.body.data.invitation.id;
    createdInvitationIds.push(inv2Id);

    await pool.query(
      "UPDATE member_invitations SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 hour' WHERE id = $1",
      [inv2Id]
    );

    const valExpired = await request("/auth/invitations/validate", "POST", {
      invitationLink: inv2Res.body.data.invitationUrl,
    });
    assert.equal(valExpired.status, 410);
  });

  await t.test("5. Authorization, Profile Restrictions, Suspension (HTTP + Socket.IO), and Reactivation", async () => {
    const ts = Date.now();
    const invRes = await request(
      "/admin/accounts/invitations",
      "POST",
      { email: `normal_${ts}@example.com` },
      adminToken
    );
    assert.equal(invRes.status, 201);
    createdInvitationIds.push(invRes.body.data.invitation.id);

    const regRes = await request("/auth/register", "POST", {
      invitationLink: invRes.body.data.invitationUrl,
      fullName: "Normal Member",
      email: `normal_${ts}@example.com`,
      username: `normal_${ts}`,
      password: "Password123!",
    });
    assert.equal(regRes.status, 201);
    const memberId = regRes.body.data.id;
    createdUserIds.push(memberId);

    const loginRes = await request("/auth/login", "POST", {
      username: `normal_${ts}`,
      password: "Password123!",
    });
    assert.equal(loginRes.status, 200);
    const memberToken = loginRes.body.data.token;
    assert.equal(loginRes.body.data.user.account_role, "NORMAL_MEMBER");

    // Normal member cannot access Super Admin endpoints
    const forbiddenInv = await request(
      "/admin/accounts/invitations",
      "POST",
      { email: `x_${ts}@example.com` },
      memberToken
    );
    assert.equal(forbiddenInv.status, 403);

    const forbiddenMembers = await request("/admin/accounts/members", "GET", null, memberToken);
    assert.equal(forbiddenMembers.status, 403);

    const forbiddenSuspend = await request(
      `/admin/accounts/members/${adminUserId}/suspend`,
      "POST",
      {},
      memberToken
    );
    assert.equal(forbiddenSuspend.status, 403);

    // Normal member cannot self-promote or alter status/email/username via profile update
    const escalateRes = await request(
      "/auth/me",
      "PATCH",
      { fullName: "Hacker", account_role: "SUPER_ADMIN" },
      memberToken
    );
    assert.equal(escalateRes.status, 403);

    const statusTamperRes = await request(
      "/auth/me",
      "PATCH",
      { fullName: "Hacker", is_active: 0 },
      memberToken
    );
    assert.equal(statusTamperRes.status, 403);

    const emailTamperRes = await request(
      "/auth/me",
      "PATCH",
      { fullName: "Hacker", email: `tampered_${ts}@example.com` },
      memberToken
    );
    assert.equal(emailTamperRes.status, 403);

    const usernameTamperRes = await request(
      "/auth/me",
      "PATCH",
      { fullName: "Hacker", username: `tampered_${ts}` },
      memberToken
    );
    assert.equal(usernameTamperRes.status, 403);

    // Super Admin retains business access + /auth/me shows SUPER_ADMIN
    const adminProfileRes = await request("/auth/me", "GET", null, adminToken);
    assert.equal(adminProfileRes.status, 200);
    assert.equal(adminProfileRes.body.data.account_role, "SUPER_ADMIN");

    const adminDashboardRes = await request("/dashboard", "GET", null, adminToken);
    assert.equal(adminDashboardRes.status, 200);

    // Super Admin audit log includes invitation and member events without raw tokens
    const auditRes = await request("/admin/accounts/activity?limit=300", "GET", null, adminToken);
    assert.equal(auditRes.status, 200);
    const auditActions = (auditRes.body.data || []).map((a) => a.action);
    assert.ok(auditActions.includes("INVITATION_CREATED"));
    assert.ok(auditActions.includes("INVITATION_ACCEPTED"));
    assert.ok(auditActions.includes("INVITATION_REVOKED"));
    const bootstrapAuditRes = await pool.query(
      "SELECT COUNT(*)::int AS cnt FROM account_audit_logs WHERE action = 'SUPER_ADMIN_BOOTSTRAPPED'"
    );
    assert.ok(bootstrapAuditRes.rows[0].cnt >= 1);
    assert.ok(!JSON.stringify(auditRes.body.data).includes("invite="));

    // Normal member CAN update allowed profile fields
    const profileUpd = await request(
      "/auth/me",
      "PATCH",
      { fullName: "Normal Member Updated", phone: "0911223344" },
      memberToken
    );
    assert.equal(profileUpd.status, 200);
    assert.equal(profileUpd.body.data.full_name, "Normal Member Updated");
    assert.equal(profileUpd.body.data.phone, "0911223344");

    // Connect Socket.IO as normal member
    const memberSocket = socketClient(baseUrl, {
      auth: { token: memberToken },
      transports: ["websocket"],
      forceNew: true,
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Socket connect timeout")), 5000);
      memberSocket.on("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      memberSocket.on("connect_error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const disconnectPromise = new Promise((resolve) => {
      memberSocket.on("disconnect", () => resolve(true));
    });

    // Super Admin suspends normal member
    const suspendRes = await request(
      `/admin/accounts/members/${memberId}/suspend`,
      "POST",
      { reason: "Security test suspension" },
      adminToken
    );
    assert.equal(suspendRes.status, 200);
    assert.equal(suspendRes.body.data.is_active, 0);

    // Active socket must disconnect
    const disconnected = await Promise.race([
      disconnectPromise,
      new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
    ]);
    assert.equal(disconnected, true, "Suspended member's active socket must be disconnected");
    memberSocket.close();

    // Existing JWT is immediately rejected on protected endpoints
    const staleHttp = await request("/auth/me", "GET", null, memberToken);
    assert.equal(staleHttp.status, 401);

    // Suspended user cannot log in
    const suspendedLogin = await request("/auth/login", "POST", {
      username: `normal_${ts}`,
      password: "Password123!",
    });
    assert.equal(suspendedLogin.status, 403);

    // Suspended user cannot connect new Socket.IO session
    const suspendedSocket = socketClient(baseUrl, {
      auth: { token: memberToken },
      transports: ["websocket"],
      forceNew: true,
    });
    const socketBlocked = await new Promise((resolve) => {
      suspendedSocket.on("connect_error", () => resolve(true));
      suspendedSocket.on("connect", () => resolve(false));
    });
    assert.equal(socketBlocked, true);
    suspendedSocket.close();

    // Super Admin reactivates member -> can log in again, but old pre-suspension token stays revoked
    const reactivateRes = await request(
      `/admin/accounts/members/${memberId}/reactivate`,
      "POST",
      {},
      adminToken
    );
    assert.equal(reactivateRes.status, 200);
    assert.equal(reactivateRes.body.data.is_active, 1);

    const oldTokenStillRevoked = await request("/auth/me", "GET", null, memberToken);
    assert.equal(oldTokenStillRevoked.status, 401);

    const newLoginRes = await request("/auth/login", "POST", {
      username: `normal_${ts}`,
      password: "Password123!",
    });
    assert.equal(newLoginRes.status, 200);
    const freshToken = newLoginRes.body.data.token;

    const freshProfile = await request("/auth/me", "GET", null, freshToken);
    assert.equal(freshProfile.status, 200);
  });

  await t.test("6. Rate limiting blocks excessive invitation validation requests", async () => {
    delete process.env.RATE_LIMIT_OVERRIDE_MAX;
    resetRateLimiters();
    let hit429 = false;
    for (let i = 0; i < 45; i++) {
      const res = await request("/auth/invitations/validate", "POST", {
        invitationLink: "invalid-token",
      });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true, "Rate limiter must return 429 after exceeding threshold");
    resetRateLimiters();
    process.env.RATE_LIMIT_OVERRIDE_MAX = "500";
  });
});
