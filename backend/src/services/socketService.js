const jwt = require("jsonwebtoken");
const IoRedis = require("ioredis");
const { createAdapter } = require("@socket.io/redis-adapter");
const { getJwtSecret } = require("../config/env");
const authModel = require("../models/authModel");

const MAX_RECONNECT_ATTEMPTS = 6;
const BASE_RECONNECT_DELAY_MS = 200;
const MAX_RECONNECT_DELAY_MS = 5000;

let io = null;
let pubClient = null;
let subClient = null;
const activeClientPairs = new Map();
let adapterReadyPromise = null;
let adapterMode = "uninitialized";
let adapterError = null;
let pubReady = false;
let subReady = false;
let hasConnectedOnce = false;
let lifecycleGeneration = 0;

function sanitizeRedisError(err) {
  const raw = err?.message ? String(err.message) : "Redis connection failed";
  return raw.replace(/rediss?:\/\/[^\s]+/gi, "[REDACTED_REDIS_URL]");
}

/**
 * Bounded exponential backoff with jitter.
 * Fails promptly on initial connection attempt (before the adapter has connected),
 * and caps transient reconnect retries once an established session disconnects.
 */
function createBoundedRetryStrategy(
  isEstablishedFn,
  maxAttempts = MAX_RECONNECT_ATTEMPTS,
  randomFn = Math.random
) {
  return function retryStrategy(times) {
    if (!isEstablishedFn()) {
      return null;
    }
    if (times > maxAttempts) {
      return null;
    }
    const exponential = Math.min(
      BASE_RECONNECT_DELAY_MS * Math.pow(2, times - 1),
      MAX_RECONNECT_DELAY_MS
    );
    const jitter = Math.floor(randomFn() * Math.min(250, exponential * 0.25));
    return exponential + jitter;
  };
}

function getSocketRedisUrl(env = process.env) {
  const url = (
    env.UPSTASH_REDIS_URL ||
    env.REDIS_URL ||
    env.KV_URL ||
    ""
  ).trim();
  return url || null;
}

function validateRedisUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_err) {
    throw new Error("Invalid Redis URL format.");
  }

  if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
    throw new Error(`Unsupported Redis URL protocol: ${parsed.protocol}`);
  }

  if (!parsed.hostname) {
    throw new Error("Redis URL is missing a hostname.");
  }
}

function getSocketAdapterMode() {
  return adapterMode;
}

/**
 * Returns explicit Socket.IO / Redis coordination readiness without secrets.
 * In production, readiness is true ONLY when both Pub/Sub Redis clients are healthy.
 */
function getSocketReadiness(env = process.env) {
  const isProduction = env.NODE_ENV === "production";
  const distributed = adapterMode === "redis" && pubReady && subReady;
  const ready = isProduction
    ? distributed
    : distributed || adapterMode === "local";

  return {
    status: ready ? (distributed ? "ready" : "local") : adapterMode,
    mode: adapterMode,
    distributed,
    pubReady,
    subReady,
    required: isProduction,
    ready,
    error: adapterError,
  };
}

function initializeSocket(socketIo) {
  io = socketIo;
}

async function cleanupRedisClients(clients) {
  for (const client of clients) {
    if (!client) continue;
    try {
      if (typeof client.removeAllListeners === "function") {
        client.removeAllListeners();
      }
      if (typeof client.disconnect === "function") {
        client.disconnect();
      } else if (typeof client.quit === "function") {
        await client.quit();
      }
    } catch (_err) {
      // Ignore cleanup failures
    }
  }
}

function attachClientLifecycle(nextPubClient, nextSubClient, generation) {
  const updateClientState = (role, isHealthy, reason = null) => {
    if (generation !== lifecycleGeneration) {
      return;
    }

    if (role === "pub") {
      pubReady = isHealthy;
    } else {
      subReady = isHealthy;
    }

    if (pubReady && subReady) {
      hasConnectedOnce = true;
      adapterMode = "redis";
      adapterError = null;
      return;
    }

    if (adapterMode !== "failed") {
      adapterMode = "reconnecting";
      adapterError = reason || "Redis Pub/Sub connection interrupted; reconnecting";
    }
  };

  const handleTerminalDisconnect = async (role, reason) => {
    if (generation !== lifecycleGeneration) {
      return;
    }

    lifecycleGeneration += 1;
    pubReady = false;
    subReady = false;
    adapterMode = "failed";
    adapterError = reason || `Redis ${role} connection exhausted reconnect retries`;

    const oldPub = pubClient;
    const oldSub = subClient;
    pubClient = null;
    subClient = null;
    for (const [keyIo, pair] of activeClientPairs.entries()) {
      if (pair.pubClient === oldPub || pair.subClient === oldSub) {
        activeClientPairs.delete(keyIo);
      }
    }
    await cleanupRedisClients([oldSub, oldPub]);
  };

  const bindClient = (client, role) => {
    if (!client || typeof client.on !== "function") {
      return;
    }

    client.on("error", (err) => {
      if (generation !== lifecycleGeneration) return;
      console.warn(`[SOCKET REDIS ${role.toUpperCase()} ERROR]`, sanitizeRedisError(err));
    });

    client.on("ready", () => {
      updateClientState(role, true);
    });

    client.on("reconnecting", () => {
      updateClientState(role, false, "Redis Pub/Sub connection interrupted; reconnecting");
    });

    client.on("close", () => {
      updateClientState(role, false, "Redis Pub/Sub connection closed; awaiting reconnect");
    });

    client.on("end", () => {
      handleTerminalDisconnect(
        role,
        `Redis ${role} client closed after exhausting reconnect retries`
      ).catch(() => {});
    });
  };

  bindClient(nextPubClient, "pub");
  bindClient(nextSubClient, "sub");
}

async function initRedisAdapter(socketIo, { redisUrl, clients, maxReconnectAttempts } = {}) {
  const targetIo = socketIo || io;
  if (!targetIo) {
    adapterMode = "uninitialized";
    adapterError = "Socket.IO server is not initialized";
    pubReady = false;
    subReady = false;
    hasConnectedOnce = false;
    return false;
  }

  // Clean up any existing clients attached to this targetIo (or any prior internal IoRedis sockets)
  lifecycleGeneration += 1;
  const activeGeneration = lifecycleGeneration;
  const toCleanup = [];
  const sameIoPair = activeClientPairs.get(targetIo);
  if (sameIoPair) {
    activeClientPairs.delete(targetIo);
    toCleanup.push(sameIoPair.subClient, sameIoPair.pubClient);
  }
  for (const [otherIo, pair] of activeClientPairs.entries()) {
    if (!pair.isInjected) {
      activeClientPairs.delete(otherIo);
      toCleanup.push(pair.subClient, pair.pubClient);
    }
  }
  subClient = null;
  pubClient = null;
  pubReady = false;
  subReady = false;
  hasConnectedOnce = false;
  await cleanupRedisClients(toCleanup);

  adapterMode = "initializing";
  adapterError = null;

  if (clients && clients.pubClient && clients.subClient) {
    pubClient = clients.pubClient;
    subClient = clients.subClient;
    activeClientPairs.set(targetIo, { pubClient, subClient, isInjected: true });
    attachClientLifecycle(pubClient, subClient, activeGeneration);
    if (typeof pubClient.connect === "function" && pubClient.status !== "ready") {
      await pubClient.connect();
    }
    if (typeof subClient.connect === "function" && subClient.status !== "ready") {
      await subClient.connect();
    }
    targetIo.adapter(createAdapter(pubClient, subClient, { key: "chule-sio" }));
    pubReady = true;
    subReady = true;
    hasConnectedOnce = true;
    adapterMode = "redis";
    adapterError = null;
    return true;
  }

  const rawUrl = redisUrl !== undefined ? redisUrl : getSocketRedisUrl();
  const url = typeof rawUrl === "string" ? rawUrl.trim() : rawUrl;
  if (!url) {
    if (process.env.NODE_ENV === "production") {
      adapterMode = "unconfigured";
      adapterError = "UPSTASH_REDIS_URL is not configured in production";
    } else {
      adapterMode = "local";
      adapterError = null;
    }
    return false;
  }

  validateRedisUrl(url);

  const usesTls = url.startsWith("rediss://");
  const retryStrategy = createBoundedRetryStrategy(
    () => hasConnectedOnce && lifecycleGeneration === activeGeneration,
    maxReconnectAttempts
  );

  const baseOptions = {
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    retryStrategy,
    enableReadyCheck: false,
    lazyConnect: true,
    ...(usesTls ? { tls: { rejectUnauthorized: true } } : {}),
  };

  const nextPubClient = new IoRedis(url, baseOptions);
  const nextSubClient = nextPubClient.duplicate();

  nextPubClient.on("error", (err) => {
    if (activeGeneration !== lifecycleGeneration) return;
    console.warn("[SOCKET REDIS PUB ERROR]", sanitizeRedisError(err));
  });
  nextSubClient.on("error", (err) => {
    if (activeGeneration !== lifecycleGeneration) return;
    console.warn("[SOCKET REDIS SUB ERROR]", sanitizeRedisError(err));
  });

  try {
    await Promise.all([nextPubClient.connect(), nextSubClient.connect()]);
    if (activeGeneration !== lifecycleGeneration) {
      await cleanupRedisClients([nextSubClient, nextPubClient]);
      return false;
    }

    pubClient = nextPubClient;
    subClient = nextSubClient;
    activeClientPairs.set(targetIo, { pubClient, subClient, isInjected: false });
    attachClientLifecycle(pubClient, subClient, activeGeneration);
    targetIo.adapter(createAdapter(pubClient, subClient, { key: "chule-sio" }));
    pubReady = true;
    subReady = true;
    hasConnectedOnce = true;
    adapterMode = "redis";
    adapterError = null;
    return true;
  } catch (err) {
    await cleanupRedisClients([nextSubClient, nextPubClient]);
    pubClient = null;
    subClient = null;
    pubReady = false;
    subReady = false;
    hasConnectedOnce = false;
    throw err;
  }
}

function setupSocketAdapter(socketIo, options = {}) {
  adapterReadyPromise = initRedisAdapter(socketIo, options).catch((err) => {
    const safeMsg = sanitizeRedisError(err);
    console.error("[SOCKET SERVICE] Redis adapter initialization failed:", safeMsg);
    pubReady = false;
    subReady = false;
    hasConnectedOnce = false;
    adapterMode = "failed";
    adapterError = safeMsg;
    return false;
  });
  return adapterReadyPromise;
}

async function ensureAdapterReady() {
  if (!adapterReadyPromise) return false;
  try {
    return await adapterReadyPromise;
  } catch {
    return false;
  }
}

async function closeSocketAdapter() {
  lifecycleGeneration += 1;
  adapterReadyPromise = null;
  adapterMode = "uninitialized";
  adapterError = null;
  pubReady = false;
  subReady = false;
  hasConnectedOnce = false;

  const clientsToClose = [];
  for (const pair of activeClientPairs.values()) {
    clientsToClose.push(pair.subClient, pair.pubClient);
  }
  activeClientPairs.clear();
  if (subClient) clientsToClose.push(subClient);
  if (pubClient) clientsToClose.push(pubClient);
  subClient = null;
  pubClient = null;

  await cleanupRedisClients([...new Set(clientsToClose.filter(Boolean))]);
}

function extractSocketToken(socket) {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === "string" && authToken.trim()) {
    return authToken.trim();
  }

  const header = socket.handshake.headers?.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    const token = header.slice(7).trim();
    if (token) return token;
  }

  return null;
}

async function authenticateSocketHandshake(socket, next) {
  try {
    await ensureAdapterReady();

    if (process.env.NODE_ENV === "production" && !getSocketReadiness().ready) {
      return next(new Error("Realtime coordination service unavailable"));
    }

    const token = extractSocketToken(socket);
    if (!token) {
      return next(new Error("Authentication token is required"));
    }

    const secret = getJwtSecret();
    const decoded = jwt.verify(token, secret);
    const userId = decoded.id ?? decoded.userId;

    if (!userId) {
      return next(new Error("Invalid or expired token"));
    }

    // findFamilyMemberById filters deleted_at IS NULL when deletion migration is present
    const user = await authModel.findFamilyMemberById(userId);
    if (!user) {
      return next(new Error("Account not found or deleted"));
    }

    if (!user.is_active) {
      return next(new Error("Account is suspended or inactive"));
    }

    if (
      decoded.tokenVersion !== undefined &&
      Number(decoded.tokenVersion) !== Number(user.token_version)
    ) {
      return next(new Error("Session has been revoked"));
    }

    socket.user = {
      id: user.id,
      username: user.username,
      accountRole: user.account_role || "NORMAL_MEMBER",
    };

    return next();
  } catch (_error) {
    return next(new Error("Invalid or expired token"));
  }
}

function isAuthorizedUserRoom(userId, requestedRoom) {
  const expectedRoom = `user:${Number(userId)}`;
  return String(requestedRoom || "").trim() === expectedRoom;
}

function attachSocketServer(socketIo, options = {}) {
  initializeSocket(socketIo);

  if (options.enableRedis !== false) {
    setupSocketAdapter(socketIo, options);
  } else {
    adapterReadyPromise = Promise.resolve(false);
    adapterMode = process.env.NODE_ENV === "production" ? "unconfigured" : "local";
    adapterError = null;
  }

  socketIo.use(authenticateSocketHandshake);

  socketIo.on("connection", (socket) => {
    const userId = Number(socket.user?.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      socket.disconnect(true);
      return;
    }

    const privateRoom = `user:${userId}`;
    socket.join(privateRoom);

    // Explicitly block clients attempting to subscribe to unauthorized or other-member rooms
    const handleRoomRequest = (payload, ack) => {
      const requestedRoom =
        typeof payload === "string"
          ? payload
          : payload?.room || (payload?.userId ? `user:${payload.userId}` : "");

      if (isAuthorizedUserRoom(userId, requestedRoom)) {
        socket.join(privateRoom);
        if (typeof ack === "function") {
          ack({ success: true, room: privateRoom });
        }
        return;
      }

      if (typeof ack === "function") {
        ack({ success: false, message: "Forbidden: unauthorized room subscription" });
      }
      socket.emit("socket:error", {
        code: "FORBIDDEN_ROOM",
        message: "Forbidden: unauthorized room subscription",
      });
    };

    socket.on("subscribe", handleRoomRequest);
    socket.on("join", handleRoomRequest);
    socket.on("join:room", handleRoomRequest);
    socket.on("room:join", handleRoomRequest);
  });

  return socketIo;
}

function emitToUser(userId, event, data) {
  if (!io) {
    return;
  }

  io.to(`user:${userId}`).emit(event, data);
}

function emitToUsers(userIds, event, data) {
  if (!io) {
    return;
  }

  for (const userId of userIds) {
    io.to(`user:${userId}`).emit(event, data);
  }
}

function emitToAll(event, data) {
  if (!io) {
    return;
  }

  io.emit(event, data);
}

async function disconnectUserSockets(userId, reason = "Account suspended") {
  if (!io) return;

  await ensureAdapterReady();

  const roomName = `user:${userId}`;
  io.to(roomName).emit("account:suspended", {
    userId: Number(userId),
    message: reason,
  });

  try {
    // Propagates disconnection across all Vercel/Node instances via Redis adapter
    if (typeof io.in(roomName).disconnectSockets === "function") {
      io.in(roomName).disconnectSockets(true);
    }

    // Also disconnect any sockets local to this instance without a blocking cluster-wide NUMSUB query
    const localFetch = io.in(roomName)?.local?.fetchSockets;
    if (typeof localFetch === "function") {
      const sockets = await io.in(roomName).local.fetchSockets();
      for (const sock of sockets) {
        sock.disconnect(true);
      }
    }
  } catch (err) {
    console.warn("[SOCKET SERVICE] Failed to disconnect user sockets:", err.message);
  }
}

module.exports = {
  initializeSocket,
  attachSocketServer,
  setupSocketAdapter,
  ensureAdapterReady,
  closeSocketAdapter,
  authenticateSocketHandshake,
  emitToUser,
  emitToUsers,
  emitToAll,
  disconnectUserSockets,
  getSocketRedisUrl,
  getSocketAdapterMode,
  getSocketReadiness,
  sanitizeRedisError,
  createBoundedRetryStrategy,
  isAuthorizedUserRoom,
  MAX_RECONNECT_ATTEMPTS,
};
