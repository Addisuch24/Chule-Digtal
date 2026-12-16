const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const EventEmitter = require("events");
const express = require("express");
const jwt = require("jsonwebtoken");
const { Server } = require("socket.io");
const socketClient = require("socket.io-client");

const { getJwtSecret } = require("../src/config/env");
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

    return {
      status: "ready",
      on: emitter.on.bind(emitter),
      once: emitter.once.bind(emitter),
      off: emitter.off.bind(emitter),
      removeListener: emitter.removeListener.bind(emitter),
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
        subscriptions.clear();
        patternSubscriptions.clear();
      },
      disconnect() {
        subscriptions.clear();
        patternSubscriptions.clear();
      },
    };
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
});
