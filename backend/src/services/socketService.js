const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("../config/env");
const authModel = require("../models/authModel");

let io = null;

function initializeSocket(socketIo) {
  io = socketIo;
}

async function authenticateSocketHandshake(socket, next) {
  try {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(new Error("Authentication token is required"));
    }

    const secret = getJwtSecret();
    const decoded = jwt.verify(token, secret);
    const userId = decoded.id ?? decoded.userId;

    if (!userId) {
      return next(new Error("Invalid or expired token"));
    }

    const user = await authModel.findFamilyMemberById(userId);
    if (!user || !user.is_active) {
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
  } catch (error) {
    return next(new Error("Invalid or expired token"));
  }
}

function emitToUser(userId, event, data) {
  if (!io) {
    console.warn("Socket.IO has not been initialized");
    return;
  }

  io.to(`user:${userId}`).emit(event, data);
}

function emitToUsers(userIds, event, data) {
  if (!io) {
    console.warn("Socket.IO has not been initialized");
    return;
  }

  for (const userId of userIds) {
    io.to(`user:${userId}`).emit(event, data);
  }
}

function emitToAll(event, data) {
  if (!io) {
    console.warn("Socket.IO has not been initialized");
    return;
  }

  io.emit(event, data);
}

async function disconnectUserSockets(userId, reason = "Account suspended") {
  if (!io) return;

  const roomName = `user:${userId}`;
  io.to(roomName).emit("account:suspended", {
    userId: Number(userId),
    message: reason,
  });

  try {
    const sockets = await io.in(roomName).fetchSockets();
    for (const sock of sockets) {
      sock.disconnect(true);
    }
  } catch (err) {
    console.warn("[SOCKET SERVICE] Failed to disconnect user sockets:", err.message);
  }
}

module.exports = {
  initializeSocket,
  authenticateSocketHandshake,
  emitToUser,
  emitToUsers,
  emitToAll,
  disconnectUserSockets,
};
