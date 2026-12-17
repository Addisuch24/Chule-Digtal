const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const EventEmitter = require("events");
const express = require("express");
const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const socketClient = require("socket.io-client");

const fs = require("fs");
const path = require("path");
const { getJwtSecret, getRedisEnvSummary } = require("../src/config/env");
const authModel = require("../src/models/authModel");
const socketService = require("../src/services/socketService");
const { getTrustedClientIp } = require("../src/utils/clientIp");
const {
  createRateLimiter,
  resetRateLimiters,
  setRateLimitClientFactoryForTests,
  RATE_LIMIT_POLICIES,
} = require("../src/middleware/rateLimitMiddleware");

/**
 * Minimal in-memory Redis Pub/Sub broker implementing the ioredis surface
 * used by @socket.io/redis-adapter (`publish`, `subscribe`, `psubscribe`, `on`, `duplicate`)
 * so we can test genuine multi-instance Socket.IO adapter coordination locally.
 */
function createInMemoryPubSubPair(bus) {
  function makeClient() {
    const emitter = new EventEmitter();
    const subscriptions = new Set();
    const patternSubscriptions = new Set();

    bus.on("message", (channel, message) => {
      const ch = Buffer.isBuffer(channel) ? channel.toString() : String(channel);
      const chBuf = Buffer.isBuffer(channel) ? channel : Buffer.from(ch);
      const msgBuf = Buffer.isBuffer(message) ? message : Buffer.from(String(message));
      if (subscriptions.has(ch)) {
        emitter.emit("message", ch, msgBuf);
        emitter.emit("messageBuffer", chBuf, msgBuf);
      }
      for (const pat of patternSubscriptions) {
        const regex = new RegExp(
          "^" +
            pat
              .replace(/[.+^${}()|[\]\\]/g, "\\$&")
              .replace(/\*/g, ".*") +
            "$"
        );
        if (regex.test(ch)) {
          emitter.emit("pmessage", pat, ch, msgBuf);
          emitter.emit("pmessageBuffer", Buffer.from(pat), chBuf, msgBuf);
        }
      }
    });

    const client = {
      status: "ready",
      disconnectCount: 0,
      on: emitter.on.bind(emitter),
      once: emitter.once.bind(emitter),
      off: emitter.off.bind(emitter),
      removeListener: emitter.removeListener.bind(emitter),
      removeAllListeners: emitter.removeAllListeners.bind(emitter),
      emit: emitter.emit.bind(emitter),
      duplicate() {
        return makeClient();
      },
      async connect() {
        return this;
      },
      async publish(channel, message) {
        setImmediate(() => bus.emit("message", channel, message));
        return 1;
      },
      async subscribe(...channels) {
        channels.flat().forEach((c) => subscriptions.add(String(c)));
        return subscriptions.size;
      },
      async psubscribe(...patterns) {
        patterns.flat().forEach((p) => patternSubscriptions.add(String(p)));
        return patternSubscriptions.size;
      },
      async unsubscribe(...channels) {
        channels.flat().forEach((c) => subscriptions.delete(String(c)));
        return subscriptions.size;
      },
      async punsubscribe(...patterns) {
        patterns.flat().forEach((p) => patternSubscriptions.delete(String(p)));
        return patternSubscriptions.size;
      },
      async quit() {
        client.disconnectCount += 1;
        subscriptions.clear();
        patternSubscriptions.clear();
      },
      disconnect() {
        client.disconnectCount += 1;
        subscriptions.clear();
        patternSubscriptions.clear();
      },
    };
    return client;
  }

  return {
    pubClient: makeClient(),
    subClient: makeClient(),
  };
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

test("Vercel-Native Socket.IO, Redis Coordination & Upstash Rate Limiting Suite", async (t) => {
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
  ]);

  authModel.findFamilyMemberById = async (id) => {
    const user = mockUsers.get(Number(id));
    if (!user || user.deleted_at !== null) return null;
    return { ...user };
  };

  t.after(() => {
    authModel.findFamilyMemberById = originalFindById;
    setRateLimitClientFactoryForTests(null);
    resetRateLimiters();
  });

  await t.test("1. backend/index.js exports a Vercel-compatible http.Server without listening on a port", async () => {
    const exportedServer = require("../index");
    assert.ok(exportedServer instanceof http.Server, "backend/index.js must export an http.Server");
    assert.strictEqual(exportedServer.listening, false, "Vercel entry point must not call .listen()");
    await socketService.closeSocketAdapter();
  });

  await t.test("2. Socket.IO authenticates valid JWT, enforces private room, rejects invalid/suspended/deleted/revoked sessions & unauthorized rooms", async () => {
    const srv = http.createServer();
    const io = new Server(srv, {
      cors: { origin: "*" },
      transports: ["websocket"],
      allowUpgrades: false,
    });
    socketService.attachSocketServer(io, { enableRedis: false });

    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = srv.address().port;
    const url = `http://127.0.0.1:${port}`;

    try {
      // 2a. Invalid JWT rejected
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

      // 2b. Suspended account rejected
      const suspToken = makeToken(mockUsers.get(102));
      const suspErr = await new Promise((resolve) => {
        const c = socketClient(url, {
          auth: { token: suspToken },
          transports: ["websocket"],
          reconnection: false,
        });
        c.on("connect_error", (err) => {
          c.close();
          resolve(err.message);
        });
      });
      assert.match(suspErr, /suspended/i);

      // 2c. Revoked tokenVersion rejected
      const staleToken = makeToken({ id: 101, username: "member_active", token_version: 1 });
      const staleErr = await new Promise((resolve) => {
        const c = socketClient(url, {
          auth: { token: staleToken },
          transports: ["websocket"],
          reconnection: false,
        });
        c.on("connect_error", (err) => {
          c.close();
          resolve(err.message);
        });
      });
      assert.match(staleErr, /revoked/i);

      // 2d. Valid active user connects with websocket transport & private room enforcement blocks other user's room
      const activeToken = makeToken(mockUsers.get(101));
      const client = socketClient(url, {
        auth: { token: activeToken },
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

      // 2e. Deleted account cannot reconnect
      mockUsers.get(101).deleted_at = new Date().toISOString();
      mockUsers.get(101).is_active = 0;

      const deletedErr = await new Promise((resolve) => {
        const c = socketClient(url, {
          auth: { token: activeToken },
          transports: ["websocket"],
          reconnection: false,
        });
        c.on("connect_error", (err) => {
          c.close();
          resolve(err.message);
        });
      });
      assert.match(deletedErr, /not found|deleted/i);

      // Restore active mock state for subsequent tests
      mockUsers.get(101).deleted_at = null;
      mockUsers.get(101).is_active = 1;
    } finally {
      await new Promise((resolve) => io.close(resolve));
    }
  });

  await t.test("3. Cross-instance Socket.IO coordination: Instance A emits to & remotely disconnects client connected on Instance B via Redis adapter", async () => {
    const sharedBus = new EventEmitter();
    sharedBus.setMaxListeners(50);

    const httpA = http.createServer();
    const httpB = http.createServer();
    const ioA = new Server(httpA, { cors: { origin: "*" }, transports: ["websocket"] });
    const ioB = new Server(httpB, { cors: { origin: "*" }, transports: ["websocket"] });

    socketService.attachSocketServer(ioB, {
      clients: createInMemoryPubSubPair(sharedBus),
    });
    await socketService.ensureAdapterReady();

    socketService.attachSocketServer(ioA, {
      clients: createInMemoryPubSubPair(sharedBus),
    });
    await socketService.ensureAdapterReady();

    await Promise.all([
      new Promise((r) => httpA.listen(0, "127.0.0.1", r)),
      new Promise((r) => httpB.listen(0, "127.0.0.1", r)),
    ]);

    const portB = httpB.address().port;
    const token101 = makeToken(mockUsers.get(101));

    // Client connects ONLY to Instance B
    const clientOnB = socketClient(`http://127.0.0.1:${portB}`, {
      auth: { token: token101 },
      transports: ["websocket"],
      reconnection: false,
    });

    await new Promise((resolve, reject) => {
      clientOnB.on("connect", resolve);
      clientOnB.on("connect_error", reject);
    });

    // Instance A emits user notification across Redis adapter to Instance B
    const receivedNotifPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Cross-instance notification timed out")), 3000);
      clientOnB.on("notification:new", (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

    // socketService currently points to Instance A (attached last)
    socketService.emitToUser(101, "notification:new", {
      id: 777,
      recipientId: 101,
      title: "Cross-instance alert",
    });

    const received = await receivedNotifPromise;
    assert.strictEqual(received.id, 777);
    assert.strictEqual(received.title, "Cross-instance alert");

    // Instance A triggers disconnectUserSockets(101) -> Client on Instance B receives account:suspended & is disconnected
    const suspendedPromise = new Promise((resolve) => {
      clientOnB.on("account:suspended", (payload) => resolve(payload));
    });
    const disconnectedPromise = new Promise((resolve) => {
      clientOnB.on("disconnect", (reason) => resolve(reason));
    });

    await socketService.disconnectUserSockets(101, "Account suspended from Instance A");

    const suspPayload = await suspendedPromise;
    assert.strictEqual(suspPayload.userId, 101);
    const disconnectReason = await disconnectedPromise;
    assert.ok(disconnectReason, "Socket on Instance B must disconnect remotely");
    assert.strictEqual(clientOnB.connected, false);

    clientOnB.close();
    await Promise.all([
      new Promise((resolve) => ioA.close(resolve)),
      new Promise((resolve) => ioB.close(resolve)),
    ]);
    await socketService.closeSocketAdapter();
  });

  await t.test("4. Upstash distributed rate limiter: enforces 429 + Retry-After, authenticates user IDs vs trusted IPs, and fails closed (503) when Redis is unavailable in production", async () => {
    // 4a. Trusted IP extraction avoids naive client spoofed X-Forwarded-For when not on Vercel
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

    // 4b. Distributed Upstash mock store across two separate Express middleware instances
    const sharedCounts = new Map();
    setRateLimitClientFactoryForTests(({ max, windowMs }) => ({
      async limit(identifier) {
        const nextCount = (sharedCounts.get(identifier) || 0) + 1;
        sharedCounts.set(identifier, nextCount);
        const reset = Date.now() + windowMs;
        if (nextCount > max) {
          return { success: false, limit: max, remaining: 0, reset };
        }
        return { success: true, limit: max, remaining: max - nextCount, reset };
      },
    }));

    const limiterA = createRateLimiter({
      window: "15 m",
      max: 2,
      keyPrefix: "test_distributed_login",
      keyType: "ip",
      failMode: "closed",
      message: "Too many login attempts.",
    });
    const limiterB = createRateLimiter({
      window: "15 m",
      max: 2,
      keyPrefix: "test_distributed_login",
      keyType: "ip",
      failMode: "closed",
      message: "Too many login attempts.",
    });

    const app = express();
    app.post("/a", limiterA, (_req, res) => res.json({ ok: true }));
    app.post("/b", limiterB, (_req, res) => res.json({ ok: true }));
    app.post(
      "/user-scoped",
      (req, _res, next) => {
        req.user = { id: 55 };
        next();
      },
      createRateLimiter({
        ...RATE_LIMIT_POLICIES.accountDeletion,
        max: 1,
        keyPrefix: "test_delete_user",
      }),
      (_req, res) => res.json({ deleted: true })
    );

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // Request 1 hits Instance A, Request 2 hits Instance B, Request 3 hits Instance A -> 429
      const r1 = await fetch(`${base}/a`, { method: "POST" });
      const r2 = await fetch(`${base}/b`, { method: "POST" });
      const r3 = await fetch(`${base}/a`, { method: "POST" });
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(r2.status, 200);
      assert.strictEqual(r3.status, 429);
      assert.ok(Number(r3.headers.get("retry-after")) >= 1);
      const body3 = await r3.json();
      assert.strictEqual(body3.code, "RATE_LIMIT_EXCEEDED");

      // User-scoped limit tracks user:55 across Upstash
      const u1 = await fetch(`${base}/user-scoped`, { method: "POST" });
      const u2 = await fetch(`${base}/user-scoped`, { method: "POST" });
      assert.strictEqual(u1.status, 200);
      assert.strictEqual(u2.status, 429);

      // 4c. Redis unavailable on fail-closed security route returns 503 (never silently bypasses)
      setRateLimitClientFactoryForTests(() => ({
        async limit() {
          throw new Error("ECONNRESET Upstash unreachable");
        },
      }));
      const failClosedRes = await fetch(`${base}/a`, { method: "POST" });
      assert.strictEqual(failClosedRes.status, 503);
      const failClosedBody = await failClosedRes.json();
      assert.strictEqual(failClosedBody.code, "RATE_LIMIT_UNAVAILABLE");

      // 4d. Production missing Upstash credentials fails closed (503) on security routes
      setRateLimitClientFactoryForTests(null);
      const prevNodeEnv = process.env.NODE_ENV;
      const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
      const prevToken = process.env.UPSTASH_REDIS_REST_TOKEN;
      process.env.NODE_ENV = "production";
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;

      const prodUnconfiguredRes = await fetch(`${base}/a`, { method: "POST" });
      assert.strictEqual(prodUnconfiguredRes.status, 503);

      process.env.NODE_ENV = prevNodeEnv;
      if (prevUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = prevUrl;
      if (prevToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = prevToken;
    } finally {
      setRateLimitClientFactoryForTests(null);
      await new Promise((r) => server.close(r));
    }
  });

  await t.test("5. Vercel rewrite routing & API 404 boundaries: restores /api/health, preserves query strings & Socket.IO upgrades, and prevents SPA HTML fallback", async () => {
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
      ),
      "backend/vercel.json must forward original path via __vercel_path to /api/index.js"
    );
    assert.ok(
      webVercel.rewrites.some((r) => r.source.includes("(?!api/|api$)")),
      "web/vercel.json must exclude /api routes from SPA index.html fallback"
    );

    const apiEntry = require("../api/index");
    const rootEntry = require("../index");
    assert.strictEqual(apiEntry, rootEntry, "backend/api/index.js must export the same http.Server");
    assert.strictEqual(apiEntry.listening, false);

    // Exercise the actual exported Vercel httpServer via an ephemeral test socket
    await new Promise((resolve) => apiEntry.listen(0, "127.0.0.1", resolve));
    const port = apiEntry.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 5a. Direct /api/health works
      const directHealth = await fetch(`${base}/api/health`);
      assert.strictEqual(directHealth.status, 200);
      const directBody = await directHealth.json();
      assert.strictEqual(directBody.success, true);

      // 5b. Rewritten /api/index.js?__vercel_path=/api/health works cleanly (never Cannot GET /index.js)
      const rewrittenHealth = await fetch(`${base}/api/index.js?__vercel_path=/api/health`);
      assert.strictEqual(rewrittenHealth.status, 200);
      const rewrittenBody = await rewrittenHealth.json();
      assert.strictEqual(rewrittenBody.success, true);

      // 5c. Legacy /index.js with x-now-route-matches header restores original route
      const legacyMatchHealth = await fetch(`${base}/index.js`, {
        headers: { "x-now-route-matches": "1=api%2Fhealth" },
      });
      assert.strictEqual(legacyMatchHealth.status, 200);

      // 5d. Unknown /api route returns JSON 404 (never HTML SPA fallback)
      const unknownApi = await fetch(`${base}/api/index.js?__vercel_path=/api/does-not-exist-check`);
      assert.strictEqual(unknownApi.status, 404);
      assert.match(unknownApi.headers.get("content-type") || "", /application\/json/i);
      const unknownBody = await unknownApi.json();
      assert.strictEqual(unknownBody.success, false);

      // 5e. Rewritten Socket.IO upgrade path works against the exported Vercel server
      const token101 = makeToken(mockUsers.get(101));
      const sock = socketClient(base, {
        path: "/api/index.js",
        query: { __vercel_path: "/socket.io/" },
        auth: { token: token101 },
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

  await t.test("6. Redis & Upstash readiness: distinguishes DB from Redis, refuses silent fallback in production, and tracks invalid/failed adapter states", async () => {
    const prevEnv = { ...process.env };
    const { createRealtimeServer } = require("../src/realtime/createRealtimeServer");

    try {
      // 6a. Non-production missing Redis URL uses explicit local mode (not claimed distributed)
      delete process.env.NODE_ENV;
      delete process.env.UPSTASH_REDIS_URL;
      delete process.env.REDIS_URL;
      delete process.env.KV_URL;
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;

      const devServer = createRealtimeServer({ enableRedis: true });
      await devServer.ensureReady();
      const devReadiness = socketService.getSocketReadiness();
      assert.strictEqual(devReadiness.mode, "local");
      assert.strictEqual(devReadiness.distributed, false);
      assert.strictEqual(devReadiness.ready, true);

      await new Promise((r) => devServer.httpServer.listen(0, "127.0.0.1", r));
      try {
        const readyRes = await fetch(`http://127.0.0.1:${devServer.httpServer.address().port}/api/health/ready`);
        assert.strictEqual(readyRes.status, 200);
        const readyBody = await readyRes.json();
        assert.strictEqual(readyBody.dependencies.database.ready, true);
        assert.strictEqual(readyBody.dependencies.realtime.mode, "local");
        assert.strictEqual(readyBody.dependencies.realtime.distributed, false);
        assert.strictEqual(readyBody.dependencies.rateLimiting.status, "local");
      } finally {
        await new Promise((r) => devServer.io.close(r));
        await socketService.closeSocketAdapter();
      }

      // 6b. Production missing Redis URL sets 'unconfigured', fails health readiness (503) while keeping DB status clear, and rejects Socket.IO connections
      process.env.NODE_ENV = "production";
      const prodMissingServer = createRealtimeServer({ enableRedis: true });
      await prodMissingServer.ensureReady();
      const missingReadiness = socketService.getSocketReadiness();
      assert.strictEqual(missingReadiness.mode, "unconfigured");
      assert.strictEqual(missingReadiness.distributed, false);
      assert.strictEqual(missingReadiness.ready, false);

      await new Promise((r) => prodMissingServer.httpServer.listen(0, "127.0.0.1", r));
      try {
        const port = prodMissingServer.httpServer.address().port;
        const readyRes = await fetch(`http://127.0.0.1:${port}/api/health/ready`);
        assert.strictEqual(readyRes.status, 503);
        const readyBody = await readyRes.json();
        assert.strictEqual(readyBody.success, false);
        assert.strictEqual(readyBody.dependencies.database.ready, true);
        assert.strictEqual(readyBody.dependencies.realtime.status, "unconfigured");
        assert.strictEqual(readyBody.dependencies.realtime.ready, false);
        assert.strictEqual(readyBody.dependencies.rateLimiting.status, "unconfigured");
        assert.strictEqual(readyBody.dependencies.rateLimiting.ready, false);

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
        await new Promise((r) => prodMissingServer.io.close(r));
        await socketService.closeSocketAdapter();
      }

      // 6c. Invalid Redis URL transitions explicitly to 'failed' and never leaks credentials
      const invalidServer = createRealtimeServer({ redisUrl: "invalid-redis-url" });
      await invalidServer.ensureReady();
      const invalidReadiness = socketService.getSocketReadiness();
      assert.strictEqual(invalidReadiness.mode, "failed");
      assert.strictEqual(invalidReadiness.ready, false);
      assert.strictEqual(invalidReadiness.distributed, false);
      assert.match(invalidReadiness.error || "", /invalid redis url/i);
      await new Promise((r) => invalidServer.io.close(r));
      await socketService.closeSocketAdapter();

      // 6d. Unreachable Redis endpoint transitions to 'failed', scrubs URL credentials, and marks /api/health/ready 503
      const unreachableServer = createRealtimeServer({
        redisUrl: "redis://default:secret_token_should_never_leak@127.0.0.1:1",
      });
      await unreachableServer.ensureReady();
      const failedReadiness = socketService.getSocketReadiness();
      assert.strictEqual(failedReadiness.mode, "failed");
      assert.strictEqual(failedReadiness.ready, false);
      assert.ok(!String(failedReadiness.error || "").includes("secret_token_should_never_leak"));

      await new Promise((r) => unreachableServer.httpServer.listen(0, "127.0.0.1", r));
      try {
        const res503 = await fetch(`http://127.0.0.1:${unreachableServer.httpServer.address().port}/api/health/ready`);
        assert.strictEqual(res503.status, 503);
        const body503 = await res503.json();
        assert.strictEqual(body503.dependencies.database.ready, true);
        assert.strictEqual(body503.dependencies.realtime.mode, "failed");
      } finally {
        await new Promise((r) => unreachableServer.io.close(r));
        await socketService.closeSocketAdapter();
      }

      // 6e. Production passes readiness (200) ONLY when DB + Redis adapter + Upstash REST are all configured & ready
      process.env.NODE_ENV = "production";
      process.env.UPSTASH_REDIS_REST_URL = "https://preview-or-prod.upstash.io";
      process.env.UPSTASH_REDIS_REST_TOKEN = "mock_upstash_token_value";
      const summary = getRedisEnvSummary();
      assert.strictEqual(summary.rateLimitConfigured, true);

      const healthyBus = new EventEmitter();
      const healthyServer = createRealtimeServer({ clients: createInMemoryPubSubPair(healthyBus) });
      await healthyServer.ensureReady();
      const healthyReadiness = socketService.getSocketReadiness();
      assert.strictEqual(healthyReadiness.mode, "redis");
      assert.strictEqual(healthyReadiness.distributed, true);
      assert.strictEqual(healthyReadiness.ready, true);

      await new Promise((r) => healthyServer.httpServer.listen(0, "127.0.0.1", r));
      try {
        const res200 = await fetch(`http://127.0.0.1:${healthyServer.httpServer.address().port}/api/health/ready`);
        assert.strictEqual(res200.status, 200);
        const body200 = await res200.json();
        assert.strictEqual(body200.success, true);
        assert.strictEqual(body200.dependencies.database.ready, true);
        assert.strictEqual(body200.dependencies.realtime.mode, "redis");
        assert.strictEqual(body200.dependencies.realtime.distributed, true);
        assert.strictEqual(body200.dependencies.rateLimiting.status, "upstash");
      } finally {
        await new Promise((r) => healthyServer.io.close(r));
        await socketService.closeSocketAdapter();
      }
    } finally {
      process.env = prevEnv;
      await socketService.closeSocketAdapter();
    }
  });

  await t.test("7. Redis reconnection lifecycle: fails fast initially, uses bounded backoff after connect, restores only when both Pub/Sub clients recover, cleans up on exhaustion, and prevents duplicate clients", async () => {
    const prevEnv = { ...process.env };
    const { createRealtimeServer } = require("../src/realtime/createRealtimeServer");

    try {
      // 7a. Retry strategy unit verification: prompt fail initially, capped exponential + jitter after connect, terminates at maxAttempts
      let established = false;
      const strategy = socketService.createBoundedRetryStrategy(() => established, 6, () => 0.5);
      assert.strictEqual(strategy(1), null, "Initial connect failure must fail promptly without retry");

      established = true;
      const d1 = strategy(1);
      const d2 = strategy(2);
      const d6 = strategy(6);
      assert.ok(d1 >= 200 && d1 <= 250, `Expected attempt 1 in [200,250], got ${d1}`);
      assert.ok(d2 >= 400 && d2 <= 450, `Expected attempt 2 in [400,450], got ${d2}`);
      assert.ok(d6 >= 5000 && d6 <= 5250, `Expected capped attempt 6 in [5000,5250], got ${d6}`);
      assert.strictEqual(strategy(7), null, "Retry strategy must terminate after max attempts");

      // 7b. Initial unreachable endpoint fails promptly (< 1500ms) with clean 'failed' state
      const startFail = Date.now();
      const failServer = createRealtimeServer({ redisUrl: "redis://127.0.0.1:1" });
      await failServer.ensureReady();
      const failElapsed = Date.now() - startFail;
      assert.ok(failElapsed < 1500, `Initial Redis connect failure took too long: ${failElapsed}ms`);
      assert.strictEqual(socketService.getSocketReadiness().mode, "failed");
      assert.strictEqual(socketService.getSocketReadiness().ready, false);
      await new Promise((r) => failServer.io.close(r));
      await socketService.closeSocketAdapter();

      // 7c. Transient disconnect keeps readiness unhealthy until BOTH Pub and Sub clients recover
      process.env.NODE_ENV = "production";
      process.env.UPSTASH_REDIS_REST_URL = "https://preview-or-prod.upstash.io";
      process.env.UPSTASH_REDIS_REST_TOKEN = "mock_upstash_token_value";

      const bus = new EventEmitter();
      const pair1 = createInMemoryPubSubPair(bus);
      const server = createRealtimeServer({ clients: pair1 });
      await server.ensureReady();
      assert.strictEqual(socketService.getSocketReadiness().ready, true);
      assert.strictEqual(socketService.getSocketReadiness().distributed, true);

      await new Promise((r) => server.httpServer.listen(0, "127.0.0.1", r));
      const base = `http://127.0.0.1:${server.httpServer.address().port}`;

      try {
        // Drop both pub and sub
        pair1.pubClient.emit("reconnecting");
        pair1.subClient.emit("close");
        let status = socketService.getSocketReadiness();
        assert.strictEqual(status.mode, "reconnecting");
        assert.strictEqual(status.ready, false);
        assert.strictEqual(status.distributed, false);

        const resDuringDrop = await fetch(`${base}/api/health/ready`);
        assert.strictEqual(resDuringDrop.status, 503);

        // Only pub recovers -> still unhealthy until sub ALSO emits ready
        pair1.pubClient.emit("ready");
        status = socketService.getSocketReadiness();
        assert.strictEqual(status.pubReady, true);
        assert.strictEqual(status.subReady, false);
        assert.strictEqual(status.ready, false);
        assert.strictEqual(status.distributed, false);

        const resHalfRecovered = await fetch(`${base}/api/health/ready`);
        assert.strictEqual(resHalfRecovered.status, 503);

        // Sub recovers -> full distributed readiness restored
        pair1.subClient.emit("ready");
        status = socketService.getSocketReadiness();
        assert.strictEqual(status.mode, "redis");
        assert.strictEqual(status.ready, true);
        assert.strictEqual(status.distributed, true);

        const resRestored = await fetch(`${base}/api/health/ready`);
        assert.strictEqual(resRestored.status, 200);

        // 7d. Replacing adapter cleans up previous clients (no duplicate/leaked connections or stale listener interference)
        const pair2 = createInMemoryPubSubPair(bus);
        await socketService.setupSocketAdapter(server.io, { clients: pair2 });
        assert.strictEqual(pair1.pubClient.disconnectCount, 1);
        assert.strictEqual(pair1.subClient.disconnectCount, 1);
        // Late events on pair1 must not corrupt active pair2
        pair1.pubClient.emit("close");
        pair1.pubClient.emit("end");
        assert.strictEqual(socketService.getSocketReadiness().mode, "redis");
        assert.strictEqual(socketService.getSocketReadiness().ready, true);

        // 7e. Terminal exhaustion ('end' event) marks 'failed', cleans up BOTH active clients, and fails closed
        pair2.pubClient.emit("end");
        await new Promise((r) => setImmediate(r));
        status = socketService.getSocketReadiness();
        assert.strictEqual(status.mode, "failed");
        assert.strictEqual(status.ready, false);
        assert.strictEqual(status.distributed, false);
        assert.ok(pair2.pubClient.disconnectCount >= 1);
        assert.ok(pair2.subClient.disconnectCount >= 1);

        const resExhausted = await fetch(`${base}/api/health/ready`);
        assert.strictEqual(resExhausted.status, 503);

        const wsRejected = await new Promise((resolve) => {
          const c = socketClient(base, {
            auth: { token: makeToken(mockUsers.get(101)) },
            transports: ["websocket"],
            reconnection: false,
          });
          c.on("connect_error", (err) => {
            c.close();
            resolve(err.message);
          });
        });
        assert.match(wsRejected, /unavailable/i);
      } finally {
        await new Promise((r) => server.io.close(r));
        await socketService.closeSocketAdapter();
      }
    } finally {
      process.env = prevEnv;
      await socketService.closeSocketAdapter();
    }
  });
});
