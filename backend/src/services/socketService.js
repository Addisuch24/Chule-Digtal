const jwt = require("jsonwebtoken");
const IoRedis = require("ioredis");
const { createAdapter } = require("@socket.io/redis-adapter");
const { getJwtSecret } = require("../config/env");
const authModel = require("../models/authModel");

let io = null;
let pubClient = null;
let subClient = null;
let adapterReadyPromise = null;
let adapterMode = "local";

function getSocketRedisUrl(env = process.env) {
  const url = (
    env.UPSTASH_REDIS_URL ||
    env.REDIS_URL ||
    env.KV_URL ||
    ""
  ).trim();
  return url || null;
}

function getSocketAdapterMode() {
  return adapterMode;
}

function initializeSocket(socketIo) {
  io = socketIo;
}

async function initRedisAdapter(socketIo, { redisUrl, clients } = {}) {
  const targetIo = socketIo || io;
  if (!targetIo) {
    adapterMode = "uninitialized";
    return false;
  }

  if (clients && clients.pubClient && clients.subClient) {
    pubClient = clients.pubClient;
    subClient = clients.subClient;
    targetIo.adapter(createAdapter(pubClient, subClient, { key: "chule-sio" }));
    adapterMode = "redis";
    return true;
  }

  const url = redisUrl !== undefined ? redisUrl : getSocketRedisUrl();
  if (!url) {
    adapterMode = "local";
    return false;
  }

  const usesTls = url.startsWith("rediss://");
  const baseOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
    ...(usesTls ? { tls: { rejectUnauthorized: true } } : {}),
  };

  pubClient = new IoRedis(url, baseOptions);
  subClient = pubClient.duplicate();

  pubClient.on("error", (err) => {
    console.warn("[SOCKET REDIS PUB ERROR]", err.message);
  });
  subClient.on("error", (err) => {
    console.warn("[SOCKET REDIS SUB ERROR]", err.message);
  });

  await Promise.all([pubClient.connect(), subClient.connect()]);
  targetIo.adapter(createAdapter(pubClient, subClient, { key: "chule-sio" }));
  adapterMode = "redis";
  return true;
}

function setupSocketAdapter(socketIo, options = {}) {
  adapterReadyPromise = initRedisAdapter(socketIo, options).catch((err) => {
    console.error("[SOCKET SERVICE] Redis adapter initialization failed:", err.message);
    adapterMode = "local-fallback";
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
  adapterReadyPromise = null;
  adapterMode = "local";

  const clientsToClose = [subClient, pubClient].filter(Boolean);
  subClient = null;
  pubClient = null;

  for (const client of clientsToClose) {
    try {
      if (typeof client.quit === "function") {
        await client.quit();
      } else if (typeof client.disconnect === "function") {
        client.disconnect();
      }
    } catch (_) {
      try {
        client.disconnect?.();
      } catch (_ignored) {
        // Ignore cleanup errors
      }
    }
  }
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
  isAuthorizedUserRoom,
};
