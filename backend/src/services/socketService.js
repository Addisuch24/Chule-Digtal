const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { createClient } = require("@supabase/supabase-js");
const { getJwtSecret, getSupabaseConfig } = require("../config/env");
const authModel = require("../models/authModel");

const REALTIME_BUS_TOPIC = "chule:realtime:bus";
const MAX_RECONNECT_ATTEMPTS = 6;
const BASE_RECONNECT_DELAY_MS = 200;
const MAX_RECONNECT_DELAY_MS = 5000;
const DEFAULT_CONNECT_TIMEOUT_MS = 8000;
const RECOVERY_COOLDOWN_MS = 15000;
const DEDUP_TTL_MS = 60 * 1000;
const MAX_DEDUP_ENTRIES = 2000;

function sanitizeRealtimeError(err) {
  const raw = err?.message ? String(err.message) : "Supabase Realtime connection failed";
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/apikey[=:]\s*[A-Za-z0-9\-._~+/]+=*/gi, "apikey=[REDACTED]")
    .replace(/eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*/g, "[REDACTED_JWT]")
    .replace(/https?:\/\/[^@\s]+@/gi, "https://[REDACTED]@");
}

function validateSupabaseUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_err) {
    throw new Error("Invalid SUPABASE_URL format.");
  }

  const isProd = process.env.NODE_ENV === "production";
  if (isProd && parsed.protocol !== "https:") {
    throw new Error("SUPABASE_URL must use https:// in production.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported SUPABASE_URL protocol: ${parsed.protocol}`);
  }
  if (!parsed.hostname) {
    throw new Error("SUPABASE_URL is missing a hostname.");
  }
}

/**
 * Bounded exponential backoff with jitter.
 * Fails promptly on initial connection attempts and caps transient retries once established.
 */
function createBoundedRetryStrategy(
  isEstablishedFn,
  maxAttempts = MAX_RECONNECT_ATTEMPTS,
  randomFn = Math.random
) {
  return function retryStrategy(attemptNumber) {
    if (!isEstablishedFn()) {
      return null;
    }
    if (attemptNumber > maxAttempts) {
      return null;
    }
    const exponential = Math.min(
      BASE_RECONNECT_DELAY_MS * Math.pow(2, attemptNumber - 1),
      MAX_RECONNECT_DELAY_MS
    );
    const jitter = Math.floor(randomFn() * Math.min(250, exponential * 0.25));
    return exponential + jitter;
  };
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

function isAuthorizedUserRoom(userId, requestedRoom) {
  const expectedRoom = `user:${Number(userId)}`;
  return String(requestedRoom || "").trim() === expectedRoom;
}

function emitLocalToRoom(socketIo, roomName, event, data) {
  if (!socketIo) return;
  const target = socketIo.to(roomName);
  if (target && target.local && typeof target.local.emit === "function") {
    target.local.emit(event, data);
  } else {
    target.emit(event, data);
  }
}

function emitLocalToAll(socketIo, event, data) {
  if (!socketIo) return;
  if (socketIo.local && typeof socketIo.local.emit === "function") {
    socketIo.local.emit(event, data);
  } else {
    socketIo.emit(event, data);
  }
}

async function disconnectLocalUserSockets(socketIo, userId, reason = "Account suspended") {
  if (!socketIo) return;
  const roomName = `user:${Number(userId)}`;
  emitLocalToRoom(socketIo, roomName, "account:suspended", {
    userId: Number(userId),
    message: reason,
  });

  try {
    const localFetch = socketIo.in(roomName)?.local?.fetchSockets;
    if (typeof localFetch === "function") {
      const sockets = await socketIo.in(roomName).local.fetchSockets();
      for (const sock of sockets) {
        sock.disconnect(true);
      }
    } else if (typeof socketIo.in(roomName)?.disconnectSockets === "function") {
      socketIo.in(roomName).disconnectSockets(true);
    }
  } catch (err) {
    console.warn("[SOCKET SERVICE] Failed to disconnect local user sockets:", err.message);
  }
}

/**
 * Creates a self-contained Socket.IO + Supabase Realtime cross-instance coordinator.
 * Keeps client Socket.IO connections intact while using Supabase Realtime private
 * broadcast channels (`chule:realtime:bus`) as the cross-instance event bus.
 */
function createSocketCoordinator({ instanceId } = {}) {
  const coordinatorId = instanceId || crypto.randomUUID();
  let io = null;
  let supabaseClient = null;
  let busChannel = null;
  let httpSendChannel = null;
  let customTransport = null;
  let adapterReadyPromise = null;
  let mode = "uninitialized";
  let lastError = null;
  let hasConnectedOnce = false;
  let reconnectAttempts = 0;
  let reconnectTimer = null;
  let lifecycleGeneration = 0;
  let activeChannelToken = 0;
  let lastInitOptions = null;
  let lastFailureAt = 0;
  const seenEvents = new Map();

  function recordAndCheckDuplicate(eventId) {
    if (!eventId) return false;
    const now = Date.now();

    if (seenEvents.has(eventId)) {
      const expiresAt = seenEvents.get(eventId);
      if (expiresAt > now) {
        return true;
      }
    }

    if (seenEvents.size >= MAX_DEDUP_ENTRIES) {
      for (const [key, exp] of seenEvents.entries()) {
        if (exp <= now || seenEvents.size >= MAX_DEDUP_ENTRIES) {
          seenEvents.delete(key);
        }
        if (seenEvents.size < MAX_DEDUP_ENTRIES) break;
      }
    }

    seenEvents.set(eventId, now + DEDUP_TTL_MS);
    return false;
  }

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  async function cleanupTransportResources() {
    clearReconnectTimer();
    activeChannelToken += 1;

    const activeBusChannel = busChannel;
    const activeHttpChannel = httpSendChannel;
    const activeClient = supabaseClient;
    const activeCustom = customTransport;

    busChannel = null;
    httpSendChannel = null;
    supabaseClient = null;
    customTransport = null;

    if (activeCustom && typeof activeCustom.close === "function") {
      try {
        await activeCustom.close();
      } catch (_err) {
        // Ignore test transport cleanup error
      }
    }

    if (activeClient) {
      try {
        if (activeBusChannel && typeof activeClient.removeChannel === "function") {
          await activeClient.removeChannel(activeBusChannel);
        }
        if (activeHttpChannel && typeof activeClient.removeChannel === "function") {
          await activeClient.removeChannel(activeHttpChannel);
        }
        if (typeof activeClient.realtime?.disconnect === "function") {
          activeClient.realtime.disconnect();
        }
      } catch (_err) {
        // Ignore cleanup failures
      }
    }
  }

  function handleInboundEnvelope(envelope) {
    if (!envelope || typeof envelope !== "object") {
      return;
    }
    if (envelope.originInstanceId === coordinatorId) {
      return;
    }
    if (recordAndCheckDuplicate(envelope.eventId)) {
      return;
    }
    if (!io) {
      return;
    }

    const { kind, targetUserId, targetUserIds, event, data, reason } = envelope;

    if (kind === "user") {
      const uid = Number(targetUserId);
      if (Number.isInteger(uid) && uid > 0 && event) {
        emitLocalToRoom(io, `user:${uid}`, event, data);
      }
    } else if (kind === "users") {
      if (Array.isArray(targetUserIds) && event) {
        for (const rawId of targetUserIds) {
          const uid = Number(rawId);
          if (Number.isInteger(uid) && uid > 0) {
            emitLocalToRoom(io, `user:${uid}`, event, data);
          }
        }
      }
    } else if (kind === "all") {
      if (event) {
        emitLocalToAll(io, event, data);
      }
    } else if (kind === "disconnect") {
      const uid = Number(targetUserId);
      if (Number.isInteger(uid) && uid > 0) {
        disconnectLocalUserSockets(io, uid, reason || "Account suspended").catch(() => {});
      }
    }
  }

  function buildEnvelope(kind, fields = {}) {
    const eventId = crypto.randomUUID();
    recordAndCheckDuplicate(eventId);
    return {
      eventId,
      originInstanceId: coordinatorId,
      kind,
      sentAt: new Date().toISOString(),
      ...fields,
    };
  }

  async function publishEnvelope(envelope) {
    if (customTransport && typeof customTransport.publish === "function") {
      await customTransport.publish(envelope);
      return true;
    }

    if (busChannel && typeof busChannel.httpSend === "function") {
      const res = await busChannel.httpSend("relay", envelope);
      if (res && res.success === false) {
        throw new Error(res.error || "Supabase Realtime broadcast failed");
      }
      return true;
    }

    if (httpSendChannel && typeof httpSendChannel.httpSend === "function") {
      const res = await httpSendChannel.httpSend("relay", envelope);
      if (res && res.success === false) {
        throw new Error(res.error || "Supabase Realtime broadcast failed");
      }
      return true;
    }

    // Stateless serverless fallback: if configured via env, instantiate a REST-only publisher
    const { url, serviceRoleKey } = getSupabaseConfig();
    if (url && serviceRoleKey) {
      validateSupabaseUrl(url);
      if (!supabaseClient) {
        supabaseClient = createClient(url, serviceRoleKey, {
          auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
          },
        });
      }
      httpSendChannel = supabaseClient.channel(REALTIME_BUS_TOPIC, {
        config: { private: true, broadcast: { self: false, ack: true } },
      });
      const res = await httpSendChannel.httpSend("relay", envelope);
      if (res && res.success === false) {
        throw new Error(res.error || "Supabase Realtime HTTP broadcast failed");
      }
      return true;
    }

    return false;
  }

  function scheduleBoundedReconnect(startChannelFn, activeGeneration, maxReconnectAttempts) {
    if (reconnectTimer) {
      return;
    }
    reconnectAttempts += 1;
    const retryFn = createBoundedRetryStrategy(
      () => hasConnectedOnce && activeGeneration === lifecycleGeneration,
      maxReconnectAttempts
    );
    const delayMs = retryFn(reconnectAttempts);

    if (delayMs === null) {
      lifecycleGeneration += 1;
      mode = "failed";
      lastError = "Supabase Realtime private channel exhausted reconnect retries";
      lastFailureAt = Date.now();
      cleanupTransportResources().catch(() => {});
      return;
    }

    mode = "reconnecting";
    lastError = "Supabase Realtime connection interrupted; reconnecting";
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (activeGeneration !== lifecycleGeneration) return;
      startChannelFn().catch((err) => {
        if (activeGeneration !== lifecycleGeneration) return;
        const safeMsg = sanitizeRealtimeError(err);
        mode = "failed";
        lastError = safeMsg;
        lastFailureAt = Date.now();
        cleanupTransportResources().catch(() => {});
      });
    }, delayMs);
    if (typeof reconnectTimer.unref === "function") {
      reconnectTimer.unref();
    }
  }

  async function initSupabaseRealtime(socketIo, options = {}) {
    const targetIo = socketIo || io;
    if (!targetIo) {
      mode = "uninitialized";
      lastError = "Socket.IO server is not initialized";
      return false;
    }

    lifecycleGeneration += 1;
    const activeGeneration = lifecycleGeneration;
    hasConnectedOnce = false;
    reconnectAttempts = 0;
    await cleanupTransportResources();

    mode = "initializing";
    lastError = null;

    if (options.transport) {
      customTransport = options.transport;

      const subscribeToCustomTransport = () =>
        new Promise((resolve, reject) => {
          let settled = false;
          const finishResolve = (val) => {
            if (!settled) {
              settled = true;
              resolve(val);
            }
          };
          const finishReject = (err) => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          };

          const handleStatus = (status, err) => {
            if (activeGeneration !== lifecycleGeneration) return;

            if (status === "SUBSCRIBED") {
              hasConnectedOnce = true;
              reconnectAttempts = 0;
              lastFailureAt = 0;
              mode = "supabase-realtime";
              lastError = null;
              finishResolve(true);
              return;
            }

            if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
              const safeMsg = sanitizeRealtimeError(
                err || new Error(`Supabase Realtime channel status: ${status}`)
              );
              if (!hasConnectedOnce) {
                mode = "failed";
                lastError = safeMsg;
                lastFailureAt = Date.now();
                finishReject(new Error(safeMsg));
              } else {
                scheduleBoundedReconnect(
                  subscribeToCustomTransport,
                  activeGeneration,
                  options.maxReconnectAttempts
                );
              }
            }
          };

          Promise.resolve(
            customTransport.subscribe(REALTIME_BUS_TOPIC, handleInboundEnvelope, handleStatus)
          ).catch(finishReject);
        });

      return await subscribeToCustomTransport();
    }

    const config = getSupabaseConfig();
    const supabaseUrl = options.supabaseUrl !== undefined ? options.supabaseUrl : config.url;
    const serviceRoleKey =
      options.serviceRoleKey !== undefined ? options.serviceRoleKey : config.serviceRoleKey;

    if (!supabaseUrl || !serviceRoleKey) {
      if (process.env.NODE_ENV === "production") {
        mode = "unconfigured";
        lastError = "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not configured in production";
      } else {
        mode = "local";
        lastError = null;
      }
      return false;
    }

    validateSupabaseUrl(supabaseUrl);

    const activeClient =
      options.client ||
      createClient(supabaseUrl, serviceRoleKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
        realtime: {
          params: {
            eventsPerSecond: 20,
          },
        },
      });

    supabaseClient = activeClient;

    const subscribePrivateBusChannel = async () => {
      if (activeGeneration !== lifecycleGeneration) return false;

      const prevChannel = busChannel;
      busChannel = null;
      activeChannelToken += 1;
      if (prevChannel && typeof activeClient.removeChannel === "function") {
        await activeClient.removeChannel(prevChannel).catch(() => {});
      }

      const channelToken = ++activeChannelToken;

      return await new Promise((resolve, reject) => {
        let settled = false;
        const connectTimeoutMs = options.connectTimeoutMs || DEFAULT_CONNECT_TIMEOUT_MS;
        const nextChannel = activeClient.channel(REALTIME_BUS_TOPIC, {
          config: {
            private: true,
            broadcast: { self: false, ack: true },
          },
        });

        busChannel = nextChannel;

        const timeoutHandle = setTimeout(() => {
          if (!settled) {
            settled = true;
            if (busChannel === nextChannel) {
              busChannel = null;
              activeChannelToken += 1;
              if (typeof activeClient.removeChannel === "function") {
                activeClient.removeChannel(nextChannel).catch(() => {});
              }
            }
            reject(new Error("Supabase Realtime subscription timed out"));
          }
        }, connectTimeoutMs);
        if (typeof timeoutHandle.unref === "function") {
          timeoutHandle.unref();
        }

        nextChannel
          .on("broadcast", { event: "relay" }, (message) => {
            handleInboundEnvelope(message?.payload ?? message);
          })
          .subscribe((status, err) => {
            if (activeGeneration !== lifecycleGeneration || channelToken !== activeChannelToken) {
              clearTimeout(timeoutHandle);
              return;
            }

            if (status === "SUBSCRIBED") {
              clearTimeout(timeoutHandle);
              hasConnectedOnce = true;
              reconnectAttempts = 0;
              lastFailureAt = 0;
              mode = "supabase-realtime";
              lastError = null;
              if (!settled) {
                settled = true;
                resolve(true);
              }
              return;
            }

            if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
              clearTimeout(timeoutHandle);
              const safeMsg = sanitizeRealtimeError(
                err || new Error(`Supabase Realtime channel status: ${status}`)
              );

              // Detach failed channel immediately so Phoenix internal rejoin does not collide with bounded reconnect
              if (busChannel === nextChannel) {
                busChannel = null;
                activeChannelToken += 1;
                if (typeof activeClient.removeChannel === "function") {
                  activeClient.removeChannel(nextChannel).catch(() => {});
                }
              }

              if (!hasConnectedOnce) {
                mode = "failed";
                lastError = safeMsg;
                lastFailureAt = Date.now();
                if (!settled) {
                  settled = true;
                  reject(new Error(safeMsg));
                }
              } else {
                scheduleBoundedReconnect(
                  subscribePrivateBusChannel,
                  activeGeneration,
                  options.maxReconnectAttempts
                );
              }
            }
          });
      });
    };

    try {
      return await subscribePrivateBusChannel();
    } catch (err) {
      await cleanupTransportResources();
      throw err;
    }
  }

  function setupRealtimeBus(socketIo, options = {}) {
    lastInitOptions = options && typeof options === "object" ? { ...options } : {};
    adapterReadyPromise = initSupabaseRealtime(socketIo, options).catch((err) => {
      const safeMsg = sanitizeRealtimeError(err);
      console.error("[SOCKET SERVICE] Supabase Realtime bus initialization failed:", safeMsg);
      mode = "failed";
      lastError = safeMsg;
      lastFailureAt = Date.now();
      return false;
    });
    return adapterReadyPromise;
  }

  async function ensureAdapterReady() {
    if (!adapterReadyPromise) return false;
    const cooldownMs =
      typeof lastInitOptions?.recoveryCooldownMs === "number"
        ? lastInitOptions.recoveryCooldownMs
        : RECOVERY_COOLDOWN_MS;
    if (
      mode === "failed" &&
      io &&
      lastFailureAt > 0 &&
      Date.now() - lastFailureAt >= cooldownMs
    ) {
      return await setupRealtimeBus(io, lastInitOptions || {});
    }
    try {
      return await adapterReadyPromise;
    } catch {
      return false;
    }
  }

  async function closeSocketAdapter() {
    lifecycleGeneration += 1;
    activeChannelToken += 1;
    adapterReadyPromise = null;
    mode = "uninitialized";
    lastError = null;
    hasConnectedOnce = false;
    reconnectAttempts = 0;
    lastInitOptions = null;
    lastFailureAt = 0;
    seenEvents.clear();
    await cleanupTransportResources();
  }

  function getSocketAdapterMode() {
    return mode;
  }

  function getSocketReadiness(env = process.env) {
    const isProduction = env.NODE_ENV === "production";
    const distributed = mode === "supabase-realtime";
    const ready = isProduction
      ? distributed
      : distributed || mode === "local";

    return {
      status: ready ? (distributed ? "ready" : "local") : mode,
      mode,
      transport: "supabase-realtime",
      channel: REALTIME_BUS_TOPIC,
      privateChannel: true,
      distributed,
      required: isProduction,
      ready,
      error: lastError,
    };
  }

  function initializeSocket(socketIo) {
    io = socketIo;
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

  function attachSocketServer(socketIo, options = {}) {
    initializeSocket(socketIo);

    const shouldEnableBus =
      options.enableSupabaseRealtime !== false && options.enableRealtime !== false;

    if (shouldEnableBus) {
      setupRealtimeBus(socketIo, options);
    } else {
      adapterReadyPromise = Promise.resolve(false);
      mode = process.env.NODE_ENV === "production" ? "unconfigured" : "local";
      lastError = null;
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
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) return;

    if (io) {
      emitLocalToRoom(io, `user:${uid}`, event, data);
    }

    const envelope = buildEnvelope("user", { targetUserId: uid, event, data });
    publishEnvelope(envelope).catch((err) => {
      console.warn("[SOCKET SERVICE] Cross-instance emitToUser failed:", sanitizeRealtimeError(err));
    });
  }

  function emitToUsers(userIds, event, data) {
    if (!Array.isArray(userIds) || userIds.length === 0) return;

    const validIds = userIds.map(Number).filter((id) => Number.isInteger(id) && id > 0);
    if (validIds.length === 0) return;

    if (io) {
      for (const uid of validIds) {
        emitLocalToRoom(io, `user:${uid}`, event, data);
      }
    }

    const envelope = buildEnvelope("users", { targetUserIds: validIds, event, data });
    publishEnvelope(envelope).catch((err) => {
      console.warn("[SOCKET SERVICE] Cross-instance emitToUsers failed:", sanitizeRealtimeError(err));
    });
  }

  function emitToAll(event, data) {
    if (io) {
      emitLocalToAll(io, event, data);
    }

    const envelope = buildEnvelope("all", { event, data });
    publishEnvelope(envelope).catch((err) => {
      console.warn("[SOCKET SERVICE] Cross-instance emitToAll failed:", sanitizeRealtimeError(err));
    });
  }

  async function disconnectUserSockets(userId, reason = "Account suspended") {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 0) return;

    await ensureAdapterReady();

    if (io) {
      await disconnectLocalUserSockets(io, uid, reason);
    }

    try {
      const envelope = buildEnvelope("disconnect", { targetUserId: uid, reason });
      await publishEnvelope(envelope);
    } catch (err) {
      console.warn(
        "[SOCKET SERVICE] Cross-instance disconnect relay failed:",
        sanitizeRealtimeError(err)
      );
    }
  }

  return {
    instanceId: coordinatorId,
    initializeSocket,
    attachSocketServer,
    setupRealtimeBus,
    setupSocketAdapter: setupRealtimeBus,
    ensureAdapterReady,
    closeSocketAdapter,
    authenticateSocketHandshake,
    emitToUser,
    emitToUsers,
    emitToAll,
    disconnectUserSockets,
    getSocketAdapterMode,
    getSocketReadiness,
    handleInboundEnvelope,
  };
}

const defaultCoordinator = createSocketCoordinator();

module.exports = {
  REALTIME_BUS_TOPIC,
  MAX_RECONNECT_ATTEMPTS,
  createBoundedRetryStrategy,
  sanitizeRealtimeError,
  isAuthorizedUserRoom,
  createSocketCoordinator,
  initializeSocket: (...args) => defaultCoordinator.initializeSocket(...args),
  attachSocketServer: (...args) => defaultCoordinator.attachSocketServer(...args),
  setupSocketAdapter: (...args) => defaultCoordinator.setupSocketAdapter(...args),
  setupRealtimeBus: (...args) => defaultCoordinator.setupRealtimeBus(...args),
  ensureAdapterReady: (...args) => defaultCoordinator.ensureAdapterReady(...args),
  closeSocketAdapter: (...args) => defaultCoordinator.closeSocketAdapter(...args),
  authenticateSocketHandshake: (...args) => defaultCoordinator.authenticateSocketHandshake(...args),
  emitToUser: (...args) => defaultCoordinator.emitToUser(...args),
  emitToUsers: (...args) => defaultCoordinator.emitToUsers(...args),
  emitToAll: (...args) => defaultCoordinator.emitToAll(...args),
  disconnectUserSockets: (...args) => defaultCoordinator.disconnectUserSockets(...args),
  getSocketAdapterMode: (...args) => defaultCoordinator.getSocketAdapterMode(...args),
  getSocketReadiness: (...args) => defaultCoordinator.getSocketReadiness(...args),
};
