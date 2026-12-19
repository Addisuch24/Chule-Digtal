const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const fs = require("fs");
const path = require("path");
const EventEmitter = require("events");
const express = require("express");
const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const socketClient = require("socket.io-client");

const pool = require("../src/config/db");
const { getJwtSecret, getSupabaseEnvSummary } = require("../src/config/env");
const authModel = require("../src/models/authModel");
const socketService = require("../src/services/socketService");
const { getTrustedClientIp } = require("../src/utils/clientIp");
const {
  createRateLimiter,
  resetRateLimiters,
  setRateLimitStoreForTests,
  cleanupExpiredRateLimits,
  RATE_LIMIT_POLICIES,
} = require("../src/middleware/rateLimitMiddleware");

/**
 * In-memory private Supabase Realtime broadcast bus implementing the private
 * `chule:realtime:bus` publish/subscribe contract for cross-instance tests.
 */
function createInMemorySupabaseBus() {
  const emitter = new EventEmitter();
  const subscribers = new Set();

  function makeTransport({ failInitial = false } = {}) {
    let closed = false;
    let statusCb = null;
    let msgHandler = null;

    const listener = (envelope) => {
      if (!closed && msgHandler) {
        msgHandler(envelope);
      }
    };

    const transport = {
      publishedCount: 0,
      closeCount: 0,
      async subscribe(topic, onMessage, onStatus) {
        assert.strictEqual(topic, socketService.REALTIME_BUS_TOPIC);
        msgHandler = onMessage;
        statusCb = onStatus;
        if (failInitial) {
          onStatus("CHANNEL_ERROR", new Error("Authorization failed for private channel"));
          return;
        }
        subscribers.add(listener);
        emitter.on("relay", listener);
        onStatus("SUBSCRIBED");
      },
      async publish(envelope) {
        transport.publishedCount += 1;
        setImmediate(() => emitter.emit("relay", envelope));
      },
      emitDuplicate(envelope) {
        setImmediate(() => emitter.emit("relay", envelope));
      },
      triggerStatus(status, err) {
        statusCb?.(status, err);
      },
      async close() {
        closed = true;
        transport.closeCount += 1;
        if (subscribers.delete(listener)) {
          emitter.off("relay", listener);
        }
      },
    };

    return transport;
  }

  return { makeTransport, subscriberCount: () => subscribers.size };
}

function makeToken(user) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      tokenVersion: user.token_version,
    },
    getJwtSecret(),
    { expiresIn: "1h" }
  );
}

test("Supabase-Native Realtime, Private Channels & PostgreSQL Rate Limiting Suite", async (t) => {
  const originalFindById = authModel.findFamilyMemberById;

  const mockUsers = new Map([
    [
      101,
      {
        id: 101,
        username: "member_active",
        full_name: "Active Member",
        account_role: "NORMAL_MEMBER",
        is_active: 1,
        token_version: 2,
        deleted_at: null,
      },
    ],
    [
      102,
      {
        id: 102,
        username: "member_suspended",
        full_name: "Suspended Member",
        account_role: "NORMAL_MEMBER",
        is_active: 0,
        token_version: 3,
        deleted_at: null,
      },
    ],
    [
      103,
      {
        id: 103,
        username: "member_other",
        full_name: "Other Member",
        account_role: "NORMAL_MEMBER",
        is_active: 1,
        token_version: 1,
        deleted_at: null,
      },
    ],
  ]);

  authModel.findFamilyMemberById = async (id) => {
    const user = mockUsers.get(Number(id));
    if (!user || user.deleted_at !== null) return null;
    return { ...user };
  };

  t.after(() => {
    authModel.findFamilyMemberById = originalFindById;
    setRateLimitStoreForTests(null);
    resetRateLimiters();
  });

  await t.test("1. No Redis/Upstash dependencies remain in package.json or backend exports", async () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../package.json"), "utf8")
    );
    const deps = Object.keys(pkg.dependencies || {});
    for (const forbidden of [
      "@upstash/ratelimit",
      "@upstash/redis",
      "ioredis",
      "@socket.io/redis-adapter",
    ]) {
      assert.strictEqual(deps.includes(forbidden), false, `Forbidden Redis dep present: ${forbidden}`);
    }
    assert.ok(deps.includes("@supabase/supabase-js"), "@supabase/supabase-js must be installed");

    const exportedServer = require("../index");
    assert.ok(exportedServer instanceof http.Server, "backend/index.js must export an http.Server");
    assert.strictEqual(exportedServer.listening, false, "Vercel entry point must not call .listen()");
    await socketService.closeSocketAdapter();
  });

  await t.test("2. Socket.IO authenticates valid JWT, enforces private rooms, and rejects invalid/suspended/deleted/revoked sessions", async () => {
    const srv = http.createServer();
    const io = new Server(srv, {
      cors: { origin: "*" },
      transports: ["websocket"],
      allowUpgrades: false,
    });
    socketService.attachSocketServer(io, { enableSupabaseRealtime: false });

    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${srv.address().port}`;

    try {
      const badErr = await new Promise((resolve) => {
        const c = socketClient(url, {
          auth: { token: "invalid.jwt.token" },
          transports: ["websocket"],
          reconnection: false,
        });
        c.on("connect_error", (err) => {
          c.close();
          resolve(err.message);
        });
      });
      assert.match(badErr, /invalid or expired/i);

      const suspErr = await new Promise((resolve) => {
        const c = socketClient(url, {
          auth: { token: makeToken(mockUsers.get(102)) },
          transports: ["websocket"],
          reconnection: false,
        });
        c.on("connect_error", (err) => {
          c.close();
          resolve(err.message);
        });
      });
      assert.match(suspErr, /suspended/i);

      const staleErr = await new Promise((resolve) => {
        const c = socketClient(url, {
          auth: { token: makeToken({ id: 101, username: "member_active", token_version: 1 }) },
          transports: ["websocket"],
          reconnection: false,
        });
        c.on("connect_error", (err) => {
          c.close();
          resolve(err.message);
        });
      });
      assert.match(staleErr, /revoked/i);

      const client = socketClient(url, {
        auth: { token: makeToken(mockUsers.get(101)) },
        transports: ["websocket"],
        reconnection: false,
      });

      await new Promise((resolve, reject) => {
        client.on("connect", resolve);
        client.on("connect_error", reject);
      });

      const joinAck = await new Promise((resolve) => {
        client.emit("subscribe", { room: "user:999" }, (ack) => resolve(ack));
      });
      assert.strictEqual(joinAck.success, false);
      assert.match(joinAck.message, /forbidden/i);

      const ownAck = await new Promise((resolve) => {
        client.emit("subscribe", { room: "user:101" }, (ack) => resolve(ack));
      });
      assert.strictEqual(ownAck.success, true);

      client.close();

      mockUsers.get(101).deleted_at = new Date().toISOString();
      mockUsers.get(101).is_active = 0;

      const deletedErr = await new Promise((resolve) => {
        const c = socketClient(url, {
          auth: { token: makeToken(mockUsers.get(101)) },
          transports: ["websocket"],
          reconnection: false,
        });
        c.on("connect_error", (err) => {
          c.close();
          resolve(err.message);
        });
      });
      assert.match(deletedErr, /not found|deleted/i);

      mockUsers.get(101).deleted_at = null;
      mockUsers.get(101).is_active = 1;
    } finally {
      await new Promise((resolve) => io.close(resolve));
      await socketService.closeSocketAdapter();
    }
  });

  await t.test("3. Cross-instance Supabase Realtime private bus: delivers across instances, prevents user leakage, deduplicates events, and remotely disconnects suspended users", async () => {
    const bus = createInMemorySupabaseBus();
    const coordA = socketService.createSocketCoordinator({ instanceId: "vercel-instance-a" });
    const coordB = socketService.createSocketCoordinator({ instanceId: "vercel-instance-b" });

    const httpA = http.createServer();
    const httpB = http.createServer();
    const ioA = new Server(httpA, { cors: { origin: "*" }, transports: ["websocket"] });
    const ioB = new Server(httpB, { cors: { origin: "*" }, transports: ["websocket"] });

    const transportA = bus.makeTransport();
    const transportB = bus.makeTransport();

    coordA.attachSocketServer(ioA, { transport: transportA });
    coordB.attachSocketServer(ioB, { transport: transportB });
    await Promise.all([coordA.ensureAdapterReady(), coordB.ensureAdapterReady()]);

    await Promise.all([
      new Promise((r) => httpA.listen(0, "127.0.0.1", r)),
      new Promise((r) => httpB.listen(0, "127.0.0.1", r)),
    ]);

    const baseB = `http://127.0.0.1:${httpB.address().port}`;
    const client101OnB = socketClient(baseB, {
      auth: { token: makeToken(mockUsers.get(101)) },
      transports: ["websocket"],
      reconnection: false,
    });
    const client103OnB = socketClient(baseB, {
      auth: { token: makeToken(mockUsers.get(103)) },
      transports: ["websocket"],
      reconnection: false,
    });

    await Promise.all([
      new Promise((res, rej) => {
        client101OnB.on("connect", res);
        client101OnB.on("connect_error", rej);
      }),
      new Promise((res, rej) => {
        client103OnB.on("connect", res);
        client103OnB.on("connect_error", rej);
      }),
    ]);

    let received101Count = 0;
    let leakedTo103Count = 0;
    let lastReceivedPayload = null;
    let forbiddenRoomAck = null;
    let forbiddenRoomErr = null;

    client101OnB.on("notification:new", (payload) => {
      received101Count += 1;
      lastReceivedPayload = payload;
    });
    client101OnB.on("socket:error", (err) => {
      forbiddenRoomErr = err;
    });
    client103OnB.on("notification:new", () => {
      leakedTo103Count += 1;
    });

    // Room authorization: authenticated user 101 cannot subscribe to another user's room or arbitrary rooms
    forbiddenRoomAck = await new Promise((resolve) => {
      client101OnB.emit("subscribe", { room: "user:103" }, resolve);
    });
    assert.strictEqual(forbiddenRoomAck.success, false);
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(forbiddenRoomErr?.code, "FORBIDDEN_ROOM");

    // Origin-instance echo prevention: echoing an envelope from vercel-instance-a back to coordA must be ignored
    const client101OnA = socketClient(`http://127.0.0.1:${httpA.address().port}`, {
      auth: { token: makeToken(mockUsers.get(101)) },
      transports: ["websocket"],
      reconnection: false,
    });
    await new Promise((res, rej) => {
      client101OnA.on("connect", res);
      client101OnA.on("connect_error", rej);
    });
    let receivedOnA = 0;
    client101OnA.on("notification:new", () => {
      receivedOnA += 1;
    });

    // Instance A emits user 101 notification -> delivered across private bus ONLY to user 101 on Instance B
    coordA.emitToUser(101, "notification:new", {
      id: 901,
      recipientId: 101,
      title: "Private Supabase relay alert",
    });

    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(receivedOnA, 1, "Origin instance must receive local emit once");
    assert.strictEqual(received101Count, 1);
    assert.strictEqual(lastReceivedPayload.id, 901);
    assert.strictEqual(leakedTo103Count, 0, "Private notification must never leak to another user");

    // Origin-instance echo: even if transport reflects an envelope with originInstanceId === coordinatorId,
    // Instance A must ignore it while Instance B relays it cleanly as expected.
    transportA.emitDuplicate({
      eventId: "origin-echo-evt-1",
      originInstanceId: "vercel-instance-a",
      kind: "user",
      targetUserId: 101,
      event: "notification:new",
      data: { id: 901, recipientId: 101 },
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(receivedOnA, 1, "Origin-instance echo must be suppressed");
    client101OnA.close();

    // Duplicate eventId delivered twice across Supabase Realtime must be deduplicated cleanly
    const dupEnvelope = {
      eventId: "dup-evt-12345",
      originInstanceId: "vercel-instance-c",
      kind: "user",
      targetUserId: 101,
      event: "notification:new",
      data: { id: 902, recipientId: 101, title: "Dedup check" },
    };
    const countBeforeDedup = received101Count;
    transportB.emitDuplicate(dupEnvelope);
    transportB.emitDuplicate(dupEnvelope);
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(
      received101Count,
      countBeforeDedup + 1,
      "Duplicate eventId must only be delivered once"
    );

    // Cross-instance account suspension disconnects client101OnB remotely while leaving client103OnB connected
    const suspPromise = new Promise((resolve) => {
      client101OnB.on("account:suspended", resolve);
    });
    const discPromise = new Promise((resolve) => {
      client101OnB.on("disconnect", resolve);
    });

    await coordA.disconnectUserSockets(101, "Account suspended from Instance A");
    const suspPayload = await suspPromise;
    assert.strictEqual(suspPayload.userId, 101);
    await discPromise;
    assert.strictEqual(client101OnB.connected, false);
    assert.strictEqual(client103OnB.connected, true);

    client101OnB.close();
    client103OnB.close();
    await Promise.all([
      new Promise((resolve) => ioA.close(resolve)),
      new Promise((resolve) => ioB.close(resolve)),
    ]);
    await Promise.all([coordA.closeSocketAdapter(), coordB.closeSocketAdapter()]);
  });

  await t.test("4. Rate-limiter middleware: enforces 429 + Retry-After, fails closed (503) on storage outage, and bounds degraded business mutations", async () => {
    const prevVercel = process.env.VERCEL;
    delete process.env.VERCEL;
    assert.strictEqual(
      getTrustedClientIp({
        ip: "198.51.100.22",
        headers: { "x-forwarded-for": "1.2.3.4, 198.51.100.22" },
      }),
      "198.51.100.22"
    );

    process.env.VERCEL = "1";
    assert.strictEqual(
      getTrustedClientIp({
        ip: "10.0.0.1",
        headers: {
          "x-forwarded-for": "1.2.3.4",
          "x-vercel-forwarded-for": "203.0.113.9",
        },
      }),
      "203.0.113.9"
    );
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;

    const counts = new Map();
    setRateLimitStoreForTests({
      async limit(key, max, windowMs) {
        const nextCount = (counts.get(key) || 0) + 1;
        counts.set(key, nextCount);
        return {
          success: nextCount <= max,
          limit: max,
          remaining: Math.max(0, max - nextCount),
          reset: Date.now() + windowMs,
        };
      },
    });

    const app = express();
    app.post(
      "/login-sim",
      createRateLimiter({ ...RATE_LIMIT_POLICIES.login, max: 3, keyPrefix: "test_sim_login" }),
      (_req, res) => res.json({ ok: true })
    );
    app.post(
      "/mutation-sim",
      (req, _res, next) => {
        req.user = { id: 88 };
        next();
      },
      createRateLimiter({ ...RATE_LIMIT_POLICIES.businessMutation, max: 2, keyPrefix: "test_sim_mut" }),
      (_req, res) => res.json({ ok: true })
    );

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // Concurrent burst against max=3 -> exactly 3 allow, 7 reject with 429
      const burst = await Promise.all(
        Array.from({ length: 10 }, () => fetch(`${base}/login-sim`, { method: "POST" }))
      );
      const statuses = burst.map((r) => r.status);
      assert.strictEqual(statuses.filter((s) => s === 200).length, 3);
      assert.strictEqual(statuses.filter((s) => s === 429).length, 7);
      const limitedRes = burst.find((r) => r.status === 429);
      assert.ok(Number(limitedRes.headers.get("retry-after")) >= 1);
      const limitedBody = await limitedRes.json();
      assert.strictEqual(limitedBody.code, "RATE_LIMIT_EXCEEDED");

      // DB outage on fail-closed login returns 503 RATE_LIMIT_UNAVAILABLE
      setRateLimitStoreForTests({
        async limit() {
          throw new Error("Connection terminated unexpectedly");
        },
      });
      const failClosedRes = await fetch(`${base}/login-sim`, { method: "POST" });
      assert.strictEqual(failClosedRes.status, 503);
      const failClosedBody = await failClosedRes.json();
      assert.strictEqual(failClosedBody.code, "RATE_LIMIT_UNAVAILABLE");

      // Verify EVERY real fail-closed endpoint mounted in app.js returns HTTP 503 when PG rate-limit storage is unavailable
      const fullApp = require("../src/app");
      const fullServer = http.createServer(fullApp);
      await new Promise((r) => fullServer.listen(0, "127.0.0.1", r));
      const fullBase = `http://127.0.0.1:${fullServer.address().port}`;
      const adminUser = mockUsers.get(101);
      const prevRole = adminUser.account_role;
      adminUser.account_role = "SUPER_ADMIN";
      const adminToken = makeToken(adminUser);

      try {
        const failClosedEndpoints = [
          { method: "POST", path: "/api/auth/login", auth: false },
          { method: "POST", path: "/api/auth/invitations/validate", auth: false },
          { method: "POST", path: "/api/auth/register", auth: false },
          { method: "PATCH", path: "/api/auth/me", auth: true },
          { method: "PATCH", path: "/api/auth/me/password", auth: true },
          { method: "POST", path: "/api/account-management/invitations", auth: true },
          { method: "GET", path: "/api/account-management/invitations", auth: true },
          { method: "POST", path: "/api/account-management/invitations/1/revoke", auth: true },
          { method: "GET", path: "/api/account-management/members", auth: true },
          { method: "GET", path: "/api/account-management/members/101", auth: true },
          { method: "POST", path: "/api/account-management/members/101/suspend", auth: true },
          { method: "POST", path: "/api/account-management/members/101/reactivate", auth: true },
          { method: "DELETE", path: "/api/account-management/members/101", auth: true },
          { method: "GET", path: "/api/account-management/activity", auth: true },
        ];

        for (const ep of failClosedEndpoints) {
          const headers = { "Content-Type": "application/json" };
          if (ep.auth) {
            headers.Authorization = `Bearer ${adminToken}`;
          }
          const res = await fetch(`${fullBase}${ep.path}`, {
            method: ep.method,
            headers,
            body: ep.method === "GET" ? undefined : JSON.stringify({}),
          });
          assert.strictEqual(
            res.status,
            503,
            `Expected HTTP 503 RATE_LIMIT_UNAVAILABLE for ${ep.method} ${ep.path}, got ${res.status}`
          );
          const body = await res.json();
          assert.strictEqual(body.code, "RATE_LIMIT_UNAVAILABLE");
        }
      } finally {
        adminUser.account_role = prevRole;
        await new Promise((r) => fullServer.close(r));
      }

      // DB outage on failMode:'degraded' business mutation falls back strictly to capped local window
      const mut1 = await fetch(`${base}/mutation-sim`, { method: "POST" });
      const mut2 = await fetch(`${base}/mutation-sim`, { method: "POST" });
      const mut3 = await fetch(`${base}/mutation-sim`, { method: "POST" });
      assert.strictEqual(mut1.status, 200);
      assert.strictEqual(mut2.status, 200);
      assert.strictEqual(mut3.status, 429);
      // Verify distinct user & IP buckets are isolated and header spoofing cannot bypass IP rate limits
      counts.clear();
      setRateLimitStoreForTests({
        async limit(key, max, windowMs) {
          const nextCount = (counts.get(key) || 0) + 1;
          counts.set(key, nextCount);
          return {
            success: nextCount <= max,
            limit: max,
            remaining: Math.max(0, max - nextCount),
            reset: Date.now() + windowMs,
          };
        },
      });
      const prevVercelForIsolation = process.env.VERCEL;
      process.env.VERCEL = "1";
      try {
        const ipIsoApp = express();
        let activeUserId = 101;
        ipIsoApp.post(
          "/ip-iso",
          createRateLimiter({ ...RATE_LIMIT_POLICIES.login, max: 1, keyPrefix: "test_ip_iso" }),
          (_req, res) => res.json({ ok: true })
        );
        ipIsoApp.post(
          "/user-iso",
          (req, _res, next) => {
            req.user = { id: activeUserId };
            next();
          },
          createRateLimiter({ ...RATE_LIMIT_POLICIES.passwordChange, max: 1, keyPrefix: "test_user_iso" }),
          (_req, res) => res.json({ ok: true })
        );
        const isoServer = http.createServer(ipIsoApp);
        await new Promise((r) => isoServer.listen(0, "127.0.0.1", r));
        const isoBase = `http://127.0.0.1:${isoServer.address().port}`;
        try {
          // Same trusted Vercel IP with spoofed X-Forwarded-For hits the exact same bucket -> 200 then 429
          const ip1 = await fetch(`${isoBase}/ip-iso`, {
            method: "POST",
            headers: { "x-vercel-forwarded-for": "203.0.113.10", "x-forwarded-for": "1.1.1.1" },
          });
          const ip1Spoof = await fetch(`${isoBase}/ip-iso`, {
            method: "POST",
            headers: { "x-vercel-forwarded-for": "203.0.113.10", "x-forwarded-for": "8.8.8.8" },
          });
          const ip2 = await fetch(`${isoBase}/ip-iso`, {
            method: "POST",
            headers: { "x-vercel-forwarded-for": "203.0.113.11" },
          });
          assert.strictEqual(ip1.status, 200);
          assert.strictEqual(ip1Spoof.status, 429, "Spoofed X-Forwarded-For must not bypass IP bucket");
          assert.strictEqual(ip2.status, 200, "Distinct trusted IP must have independent bucket");

          // Distinct user IDs have independent buckets
          activeUserId = 101;
          const u101a = await fetch(`${isoBase}/user-iso`, { method: "POST" });
          const u101b = await fetch(`${isoBase}/user-iso`, { method: "POST" });
          activeUserId = 103;
          const u103a = await fetch(`${isoBase}/user-iso`, { method: "POST" });
          assert.strictEqual(u101a.status, 200);
          assert.strictEqual(u101b.status, 429);
          assert.strictEqual(u103a.status, 200, "Distinct user ID must have independent bucket");
        } finally {
          await new Promise((r) => isoServer.close(r));
        }
      } finally {
        if (prevVercelForIsolation === undefined) delete process.env.VERCEL;
        else process.env.VERCEL = prevVercelForIsolation;
      }

      // Real DB query timeout (> DEFAULT_DB_TIMEOUT_MS) triggers fail-closed HTTP 503 RATE_LIMIT_UNAVAILABLE
      setRateLimitStoreForTests(null);
      const originalPoolQuery = pool.query;
      pool.query = () => new Promise(() => {});
      try {
        const timeoutRes = await fetch(`${base}/login-sim`, { method: "POST" });
        assert.strictEqual(timeoutRes.status, 503);
        const timeoutBody = await timeoutRes.json();
        assert.strictEqual(timeoutBody.code, "RATE_LIMIT_UNAVAILABLE");
      } finally {
        pool.query = originalPoolQuery;
        resetRateLimiters();
      }
    } finally {
      setRateLimitStoreForTests(null);
      resetRateLimiters();
      await new Promise((r) => server.close(r));
    }
  });

  await t.test("5. PostgreSQL rate-limit atomicity: real DB consume_rate_limit enforces exact concurrency limits & cleans up expired entries", async () => {
    setRateLimitStoreForTests(null);
    const fnCheck = await pool.query(
      "SELECT to_regprocedure('public.consume_rate_limit(text, integer, integer)') IS NOT NULL AS exists"
    );
    assert.strictEqual(
      Boolean(fnCheck.rows[0]?.exists),
      true,
      "Missing PostgreSQL function public.consume_rate_limit. Apply database/postgresql/migrations/20261218_add_postgres_rate_limiting.sql locally first."
    );

    const testKey = `test_pg_atomic_${Date.now()}`;
    const expiredKey = `test_pg_expired_${Date.now()}`;

    try {
      // Launch 10 truly concurrent PostgreSQL consume_rate_limit calls with max=4
      const concurrentResults = await Promise.all(
        Array.from({ length: 10 }, () =>
          pool.query(
            "SELECT allowed, current_count, remaining FROM public.consume_rate_limit($1, $2, $3)",
            [testKey, 4, 60000]
          )
        )
      );

      const allowedCount = concurrentResults.filter((r) => r.rows[0]?.allowed === true).length;
      const blockedCount = concurrentResults.filter((r) => r.rows[0]?.allowed === false).length;
      assert.strictEqual(allowedCount, 4, "Concurrent PostgreSQL calls must allow exactly 4 requests");
      assert.strictEqual(blockedCount, 6, "Concurrent PostgreSQL calls must block exactly 6 requests");

      // Insert an already-expired row and verify both consume reset + cleanup_expired_rate_limits
      await pool.query(
        `INSERT INTO public.rate_limit_entries (key, count, window_ms, reset_at)
         VALUES ($1, 99, 60000, CURRENT_TIMESTAMP - interval '10 minutes')
         ON CONFLICT (key) DO UPDATE SET count = 99, reset_at = CURRENT_TIMESTAMP - interval '10 minutes'`,
        [expiredKey]
      );

      const resetRes = await pool.query(
        "SELECT allowed, current_count FROM public.consume_rate_limit($1, $2, $3)",
        [expiredKey, 3, 60000]
      );
      assert.strictEqual(resetRes.rows[0].allowed, true);
      assert.strictEqual(Number(resetRes.rows[0].current_count), 1);

      // Force expiration again and verify bounded cleanup removes it
      await pool.query(
        "UPDATE public.rate_limit_entries SET reset_at = CURRENT_TIMESTAMP - interval '1 minute' WHERE key = $1",
        [expiredKey]
      );
      const deletedCount = await cleanupExpiredRateLimits(100);
      assert.ok(deletedCount >= 1);

      // Verify natural time-based window expiration & reset (1000ms window) in real PostgreSQL
      const timedKey = `test_pg_ttl_${Date.now()}`;
      try {
        const t1 = await pool.query(
          "SELECT allowed, current_count FROM public.consume_rate_limit($1, $2, $3)",
          [timedKey, 1, 1000]
        );
        const t2 = await pool.query(
          "SELECT allowed, current_count FROM public.consume_rate_limit($1, $2, $3)",
          [timedKey, 1, 1000]
        );
        assert.strictEqual(t1.rows[0].allowed, true);
        assert.strictEqual(Number(t1.rows[0].current_count), 1);
        assert.strictEqual(t2.rows[0].allowed, false);
        assert.strictEqual(Number(t2.rows[0].current_count), 2);

        await new Promise((r) => setTimeout(r, 1100));
        const t3 = await pool.query(
          "SELECT allowed, current_count FROM public.consume_rate_limit($1, $2, $3)",
          [timedKey, 1, 1000]
        );
        assert.strictEqual(t3.rows[0].allowed, true, "Window must naturally reset after window_ms elapses");
        assert.strictEqual(Number(t3.rows[0].current_count), 1);
      } finally {
        await pool.query("DELETE FROM public.rate_limit_entries WHERE key = $1", [timedKey]);
      }
    } finally {
      await pool.query("DELETE FROM public.rate_limit_entries WHERE key IN ($1, $2)", [
        testKey,
        expiredKey,
      ]);
    }
  });

  await t.test("6. Vercel rewrite routing & API 404 boundaries: restores /api/health, Socket.IO upgrades, and blocks SPA fallback", async () => {
    const backendVercel = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../vercel.json"), "utf8")
    );
    const webVercel = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../../web/vercel.json"), "utf8")
    );

    assert.strictEqual(backendVercel.fluid, true);
    assert.ok(
      backendVercel.rewrites.some(
        (r) => r.source === "/(.*)" && r.destination === "/api/index.js?__vercel_path=/$1"
      )
    );
    assert.ok(webVercel.rewrites.some((r) => r.source.includes("(?!api/|api$)")));

    const apiEntry = require("../api/index");
    const rootEntry = require("../index");
    assert.strictEqual(apiEntry, rootEntry);

    await new Promise((resolve) => apiEntry.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${apiEntry.address().port}`;

    try {
      const h1 = await fetch(`${base}/api/health`);
      assert.strictEqual(h1.status, 200);

      const h2 = await fetch(`${base}/api/index.js?__vercel_path=/api/health`);
      assert.strictEqual(h2.status, 200);

      const h3 = await fetch(`${base}/index.js`, {
        headers: { "x-now-route-matches": "1=api%2Fhealth" },
      });
      assert.strictEqual(h3.status, 200);

      const unknownApi = await fetch(`${base}/api/index.js?__vercel_path=/api/does-not-exist-check`);
      assert.strictEqual(unknownApi.status, 404);
      assert.match(unknownApi.headers.get("content-type") || "", /application\/json/i);

      const sock = socketClient(base, {
        path: "/api/index.js",
        query: { __vercel_path: "/socket.io/" },
        auth: { token: makeToken(mockUsers.get(101)) },
        transports: ["websocket"],
        reconnection: false,
      });

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Rewritten Socket.IO handshake timed out")), 3000);
        sock.on("connect", () => {
          clearTimeout(timer);
          resolve();
        });
        sock.on("connect_error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      sock.close();
    } finally {
      await new Promise((resolve) => apiEntry.close(resolve));
      await socketService.closeSocketAdapter();
    }
  });

  await t.test("7. Supabase Realtime lifecycle & readiness: prompt initial failure, bounded reconnect, credential sanitization, and fail-closed production states", async () => {
    const prevEnv = { ...process.env };
    const { createRealtimeServer } = require("../src/realtime/createRealtimeServer");

    try {
      // 7a. Retry strategy unit checks
      let established = false;
      const strategy = socketService.createBoundedRetryStrategy(() => established, 6, () => 0.5);
      assert.strictEqual(strategy(1), null);
      established = true;
      assert.ok(strategy(1) >= 200 && strategy(1) <= 250);
      assert.ok(strategy(6) >= 5000 && strategy(6) <= 5250);
      assert.strictEqual(strategy(7), null);

      // 7b. Error sanitization strips bearer tokens, apikeys, and JWTs
      const sanitized = socketService.sanitizeRealtimeError(
        new Error("Auth failed Bearer secret_abc apikey=key_123 jwt=eyJhbGciOi.payload.sig")
      );
      assert.ok(!sanitized.includes("secret_abc"));
      assert.ok(!sanitized.includes("key_123"));
      assert.ok(!sanitized.includes("eyJhbGciOi"));

      // 7c. Missing Supabase Realtime creds in production -> unconfigured, 503 readiness, rejects Socket.IO handshake
      process.env.NODE_ENV = "production";
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      const prodUnconfigured = createRealtimeServer({ enableSupabaseRealtime: true });
      await prodUnconfigured.ensureReady();
      assert.strictEqual(socketService.getSocketReadiness().mode, "unconfigured");
      assert.strictEqual(socketService.getSocketReadiness().ready, false);

      await new Promise((r) => prodUnconfigured.httpServer.listen(0, "127.0.0.1", r));
      try {
        const port = prodUnconfigured.httpServer.address().port;
        const r503 = await fetch(`http://127.0.0.1:${port}/api/health/ready`);
        assert.strictEqual(r503.status, 503);
        const body503 = await r503.json();
        assert.strictEqual(body503.dependencies.database.ready, true);
        assert.strictEqual(body503.dependencies.realtime.mode, "unconfigured");

        const wsErr = await new Promise((resolve) => {
          const c = socketClient(`http://127.0.0.1:${port}`, {
            auth: { token: makeToken(mockUsers.get(101)) },
            transports: ["websocket"],
            reconnection: false,
          });
          c.on("connect_error", (err) => {
            c.close();
            resolve(err.message);
          });
        });
        assert.match(wsErr, /unavailable/i);
      } finally {
        await new Promise((r) => prodUnconfigured.io.close(r));
        await socketService.closeSocketAdapter();
      }

      // 7d. Initial private channel failure fails promptly (< 500ms) -> mode 'failed',
      // while normal /api/auth/login remains unaffected by Realtime outage
      const bus = createInMemorySupabaseBus();
      const badTransport = bus.makeTransport({ failInitial: true });
      const failServer = createRealtimeServer({ transport: badTransport });
      await failServer.ensureReady();
      assert.strictEqual(socketService.getSocketReadiness().mode, "failed");
      assert.strictEqual(socketService.getSocketReadiness().ready, false);

      await new Promise((r) => failServer.httpServer.listen(0, "127.0.0.1", r));
      try {
        const failBase = `http://127.0.0.1:${failServer.httpServer.address().port}`;
        const loginDuringRealtimeOutage = await fetch(`${failBase}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "nonexistent_rt_check", password: "wrong_password" }),
        });
        assert.notStrictEqual(
          loginDuringRealtimeOutage.status,
          503,
          "Realtime failure must not prevent /api/auth/login from processing requests"
        );
        assert.strictEqual(loginDuringRealtimeOutage.status, 401);
      } finally {
        await new Promise((r) => failServer.io.close(r));
        await socketService.closeSocketAdapter();
      }

      // 7e. Transient disconnect -> reconnecting (503) -> restored SUBSCRIBED (200) -> bounded exhaustion -> failed (503)
      process.env.NODE_ENV = "production";
      process.env.SUPABASE_URL = "https://previewproj.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_mock_key_value_for_tests";
      const summary = getSupabaseEnvSummary();
      assert.strictEqual(summary.supabaseRealtimeConfigured, true);

      const liveTransport1 = bus.makeTransport();
      const liveServer = createRealtimeServer({
        transport: liveTransport1,
        maxReconnectAttempts: 1,
      });
      await liveServer.ensureReady();
      assert.strictEqual(socketService.getSocketReadiness().mode, "supabase-realtime");
      assert.strictEqual(socketService.getSocketReadiness().distributed, true);

      await new Promise((r) => liveServer.httpServer.listen(0, "127.0.0.1", r));
      const base = `http://127.0.0.1:${liveServer.httpServer.address().port}`;

      try {
        const resOk = await fetch(`${base}/api/health/ready`);
        assert.strictEqual(resOk.status, 200);
        const bodyOk = await resOk.json();
        assert.strictEqual(bodyOk.dependencies.rateLimiting.backend, "postgresql");
        assert.strictEqual(bodyOk.dependencies.realtime.mode, "supabase-realtime");

        // Transient drop -> 'reconnecting' & 503
        liveTransport1.triggerStatus("CLOSED");
        assert.strictEqual(socketService.getSocketReadiness().mode, "reconnecting");
        assert.strictEqual(socketService.getSocketReadiness().ready, false);
        const resReconn = await fetch(`${base}/api/health/ready`);
        assert.strictEqual(resReconn.status, 503);

        // Wait for reconnect retry (200-250ms) and verify restored SUBSCRIBED -> 200
        await new Promise((r) => setTimeout(r, 320));
        assert.strictEqual(socketService.getSocketReadiness().mode, "supabase-realtime");
        assert.strictEqual(socketService.getSocketReadiness().ready, true);
        const resRestored = await fetch(`${base}/api/health/ready`);
        assert.strictEqual(resRestored.status, 200);

        // Replacement closes old transport cleanly without duplicate subscriptions
        const liveTransport2 = bus.makeTransport();
        await socketService.setupRealtimeBus(liveServer.io, {
          transport: liveTransport2,
          maxReconnectAttempts: 1,
        });
        assert.strictEqual(liveTransport1.closeCount >= 1, true);
        assert.strictEqual(socketService.getSocketReadiness().mode, "supabase-realtime");

        // Reconnect exhaustion transitions to 'failed', cleans up transport, and fails closed
        let failSubsequentSubscribes = false;
        const exhaustingTransport = {
          closeCount: 0,
          async subscribe(_topic, _onMessage, onStatus) {
            if (failSubsequentSubscribes) {
              onStatus("CHANNEL_ERROR", new Error("Repeated reconnect failure"));
              return;
            }
            failSubsequentSubscribes = true;
            this._onStatus = onStatus;
            onStatus("SUBSCRIBED");
          },
          async publish() {},
          async close() {
            this.closeCount += 1;
          },
        };
        await socketService.setupRealtimeBus(liveServer.io, {
          transport: exhaustingTransport,
          maxReconnectAttempts: 1,
        });
        assert.strictEqual(socketService.getSocketReadiness().mode, "supabase-realtime");

        // Trigger initial drop -> schedules 1 retry which fails -> second drop exceeds maxReconnectAttempts(1) -> 'failed'
        exhaustingTransport._onStatus("CLOSED");
        assert.strictEqual(socketService.getSocketReadiness().mode, "reconnecting");
        await new Promise((r) => setTimeout(r, 320));
        assert.strictEqual(socketService.getSocketReadiness().mode, "failed");
        assert.strictEqual(socketService.getSocketReadiness().ready, false);
        assert.strictEqual(exhaustingTransport.closeCount >= 1, true);

        const resExhausted = await fetch(`${base}/api/health/ready`);
        assert.strictEqual(resExhausted.status, 503);
      } finally {
        await new Promise((r) => liveServer.io.close(r));
        await socketService.closeSocketAdapter();
      }
    } finally {
      process.env = prevEnv;
      await socketService.closeSocketAdapter();
    }
  });

  await t.test("8. Supabase client channel teardown ignores CLOSED callbacks from removed channels and prevents join storms", async () => {
    const prevEnv = { ...process.env };
    const { createRealtimeServer } = require("../src/realtime/createRealtimeServer");

    try {
      process.env.NODE_ENV = "production";
      process.env.CORS_ORIGIN = "https://chule-digtal.vercel.app";
      process.env.JWT_SECRET = "test_secret_at_least_32_characters_long_1234";
      process.env.SUPABASE_URL = "https://previewproj.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_mock_key_value_for_tests";

      let subscribeCount = 0;
      const channelCallbacks = [];
      const mockClient = {
        channels: [],
        channel(_topic, _opts) {
          const ch = {
            _cb: null,
            on() {
              return ch;
            },
            subscribe(cb) {
              subscribeCount += 1;
              ch._cb = cb;
              channelCallbacks.push(cb);
              queueMicrotask(() => cb("SUBSCRIBED"));
              return ch;
            },
            async httpSend() {
              return { success: true };
            },
          };
          mockClient.channels.push(ch);
          return ch;
        },
        async removeChannel(ch) {
          // Simulate Phoenix emitting CLOSED asynchronously/synchronously when leaving
          ch._cb?.("CLOSED");
          return "ok";
        },
        realtime: { disconnect() {} },
      };

      const server = createRealtimeServer({
        client: mockClient,
        maxReconnectAttempts: 3,
      });
      await server.ensureReady();
      assert.strictEqual(subscribeCount, 1);
      assert.strictEqual(socketService.getSocketReadiness().mode, "supabase-realtime");

      // Simulate single transient disconnect -> removeChannel fires CLOSED on old channel,
      // which must NOT trigger additional overlapping joins
      channelCallbacks[0]("CLOSED");
      await new Promise((r) => setTimeout(r, 320));
      assert.strictEqual(subscribeCount, 2, "Should reconnect exactly once without join storm");
      assert.strictEqual(socketService.getSocketReadiness().mode, "supabase-realtime");

      await new Promise((r) => server.io.close(r));
    } finally {
      process.env = prevEnv;
      await socketService.closeSocketAdapter();
    }
  });

  await t.test("9. Warm serverless coordinator recovers from failed state after recoveryCooldownMs", async () => {
    const prevEnv = { ...process.env };
    const { createRealtimeServer } = require("../src/realtime/createRealtimeServer");

    try {
      process.env.NODE_ENV = "production";
      process.env.CORS_ORIGIN = "https://chule-digtal.vercel.app";
      process.env.JWT_SECRET = "test_secret_at_least_32_characters_long_1234";
      process.env.SUPABASE_URL = "https://previewproj.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_mock_key_value_for_tests";

      let shouldFail = true;
      const flakyTransport = {
        async subscribe(_topic, _onMessage, onStatus) {
          if (shouldFail) {
            onStatus("TIMED_OUT", new Error("Initial cold timeout"));
            return;
          }
          onStatus("SUBSCRIBED");
        },
        async publish() {},
        async close() {},
      };

      const server = createRealtimeServer({
        transport: flakyTransport,
        recoveryCooldownMs: 50,
      });
      await server.ensureReady();
      assert.strictEqual(socketService.getSocketReadiness().mode, "failed");

      // Within cooldown, stays failed/503 even if transport recovers
      shouldFail = false;
      await server.ensureReady();
      assert.strictEqual(socketService.getSocketReadiness().mode, "failed");

      // Once cooldown elapses, next request triggers recovery to supabase-realtime
      await new Promise((r) => setTimeout(r, 70));
      await server.ensureReady();
      assert.strictEqual(socketService.getSocketReadiness().mode, "supabase-realtime");
      assert.strictEqual(socketService.getSocketReadiness().ready, true);

      await new Promise((r) => server.io.close(r));
    } finally {
      process.env = prevEnv;
      await socketService.closeSocketAdapter();
    }
  });
});
