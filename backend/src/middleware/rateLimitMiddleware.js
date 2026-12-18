const pool = require("../config/db");
const { isDatabaseConfigured } = require("../config/env");
const { getTrustedClientIp } = require("../utils/clientIp");

const DEFAULT_DB_TIMEOUT_MS = 3000;
const localStores = [];
let customRateLimitStore = null;
let lastStoreHealthy = true;
let lastStoreError = null;

function parseWindowToMs(windowValue) {
  if (typeof windowValue === "number" && Number.isFinite(windowValue)) {
    return Math.max(1000, windowValue);
  }
  const str = String(windowValue || "15 m").trim().toLowerCase();
  const match = str.match(/^(\d+)\s*(ms|s|m|h|d)$/);
  if (!match) return 15 * 60 * 1000;
  const amount = Number(match[1]);
  const unit = match[2];
  const multipliers = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return Math.max(1000, amount * (multipliers[unit] || 60 * 1000));
}

/**
 * Bounded per-instance sliding window used ONLY as an emergency degraded cap
 * for secondary `failMode: "degraded"` business routes if PostgreSQL transiently fails.
 * Security-critical routes (`failMode: "closed"`) never use this fallback.
 */
class DegradedLocalSlidingWindowStore {
  constructor() {
    this.buckets = new Map();
    localStores.push(this.buckets);

    const cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of this.buckets.entries()) {
        if (entry.expiresAt <= now) {
          this.buckets.delete(key);
        }
      }
    }, 60 * 1000);
    cleanupTimer.unref();
  }

  limit(key, maxRequests, windowMs) {
    const now = Date.now();
    const cutoff = now - windowMs;
    let entry = this.buckets.get(key);
    if (!entry) {
      entry = { timestamps: [], expiresAt: now + windowMs };
      this.buckets.set(key, entry);
    }

    entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);
    const oldest = entry.timestamps[0] || now;
    const reset = entry.timestamps.length > 0 ? oldest + windowMs : now + windowMs;
    entry.expiresAt = now + windowMs;

    if (entry.timestamps.length >= maxRequests) {
      return {
        success: false,
        limit: maxRequests,
        remaining: 0,
        reset,
      };
    }

    entry.timestamps.push(now);
    return {
      success: true,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - entry.timestamps.length),
      reset,
    };
  }
}

const degradedLocalStore = new DegradedLocalSlidingWindowStore();

function sanitizeStoreError(err) {
  const msg = err?.message ? String(err.message) : "Rate limit database unavailable";
  return msg.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[REDACTED_DB_URL]");
}

async function queryWithTimeout(sql, params, timeoutMs = DEFAULT_DB_TIMEOUT_MS) {
  let timer = null;
  try {
    return await Promise.race([
      pool.query(sql, params),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("PostgreSQL rate-limit query timed out"));
        }, timeoutMs);
        if (typeof timer.unref === "function") {
          timer.unref();
        }
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

async function consumePostgresRateLimit(scopedKey, maxRequests, windowMs) {
  const res = await queryWithTimeout(
    `SELECT allowed, current_count, limit_max, remaining, reset_at
     FROM public.consume_rate_limit($1, $2, $3)`,
    [scopedKey, maxRequests, windowMs]
  );

  const row = res.rows?.[0];
  if (!row) {
    throw new Error("Empty result from public.consume_rate_limit");
  }

  lastStoreHealthy = true;
  lastStoreError = null;

  return {
    success: Boolean(row.allowed),
    limit: Number(row.limit_max),
    remaining: Number(row.remaining),
    reset: new Date(row.reset_at).getTime(),
  };
}

function resolveIdentifier(req, keyType) {
  if (keyType === "user") {
    const userId = Number(req.user?.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      return null;
    }
    return `user:${userId}`;
  }

  if (keyType === "ip_or_user") {
    const userId = Number(req.user?.id);
    if (Number.isInteger(userId) && userId > 0) {
      return `user:${userId}`;
    }
    return `ip:${getTrustedClientIp(req)}`;
  }

  return `ip:${getTrustedClientIp(req)}`;
}

function sendRateLimitExceeded(res, message, { limit, remaining, reset }) {
  const now = Date.now();
  const resetMs = Number(reset) > 1e12 ? Number(reset) : Number(reset || 0) * 1000;
  const retryAfterSeconds = Math.max(1, Math.ceil((resetMs - now) / 1000));
  const resetEpochSeconds = Math.ceil(resetMs / 1000);

  res.setHeader("X-RateLimit-Limit", String(limit));
  res.setHeader("X-RateLimit-Remaining", String(Math.max(0, remaining)));
  res.setHeader("X-RateLimit-Reset", String(resetEpochSeconds));
  res.setHeader("Retry-After", String(retryAfterSeconds));

  return res.status(429).json({
    success: false,
    code: "RATE_LIMIT_EXCEEDED",
    message,
    retryAfterSeconds,
  });
}

/**
 * Builds a distributed PostgreSQL-backed rate-limit middleware using atomic DB upserts.
 * Security-critical routes (`failMode: "closed"`) always fail closed with HTTP 503 if DB
 * rate-limit storage is unavailable—never silently falling back to unlimited requests.
 *
 * @param {Object} options
 * @param {number} [options.windowMs] - Window in ms (default 15m).
 * @param {string} [options.window] - Duration string e.g. "15 m", "1 m".
 * @param {number} [options.max] - Maximum requests per window.
 * @param {string} [options.keyPrefix] - Distinct namespace prefix per route policy.
 * @param {string} [options.keyType] - "ip" | "user" | "ip_or_user".
 * @param {"closed"|"degraded"} [options.failMode] - Security-critical routes must use "closed".
 * @param {string} [options.message] - Error message returned on HTTP 429.
 */
function createRateLimiter({
  windowMs,
  window,
  max = 30,
  keyPrefix = "rl",
  keyType = "ip",
  failMode = "closed",
  message = "Too many requests. Please try again later.",
} = {}) {
  const effectiveWindowMs = window
    ? parseWindowToMs(window)
    : parseWindowToMs(windowMs || 15 * 60 * 1000);

  return async function rateLimitMiddleware(req, res, next) {
    const isProduction = process.env.NODE_ENV === "production";
    const devOverride =
      !isProduction && Number(process.env.RATE_LIMIT_OVERRIDE_MAX) > 0
        ? Number(process.env.RATE_LIMIT_OVERRIDE_MAX)
        : null;
    const effectiveMax = devOverride || max;

    const identifier = resolveIdentifier(req, keyType);
    if (!identifier) {
      return res.status(401).json({
        success: false,
        message: "Authentication is required",
      });
    }

    const scopedKey = `${keyPrefix}:${identifier}`;

    try {
      const result = customRateLimitStore
        ? await customRateLimitStore.limit(scopedKey, effectiveMax, effectiveWindowMs)
        : await consumePostgresRateLimit(scopedKey, effectiveMax, effectiveWindowMs);

      const resetMs =
        Number(result.reset) > 1e12
          ? Number(result.reset)
          : Number(result.reset || 0) * 1000;

      res.setHeader("X-RateLimit-Limit", String(result.limit));
      res.setHeader("X-RateLimit-Remaining", String(Math.max(0, result.remaining)));
      res.setHeader("X-RateLimit-Reset", String(Math.ceil(resetMs / 1000)));

      if (!result.success) {
        return sendRateLimitExceeded(res, message, result);
      }
      return next();
    } catch (err) {
      const safeErr = sanitizeStoreError(err);
      lastStoreHealthy = false;
      lastStoreError = safeErr;
      console.error(`[RATE LIMIT] Storage error on policy '${keyPrefix}': ${safeErr}`);

      if (failMode === "closed") {
        res.setHeader("Retry-After", "30");
        return res.status(503).json({
          success: false,
          code: "RATE_LIMIT_UNAVAILABLE",
          message:
            "Security rate limiter is temporarily unavailable. Please try again shortly.",
        });
      }

      // Secondary business mutations (`failMode: "degraded"`) enforce a strict local cap
      const degradedMax = Math.max(1, Math.min(effectiveMax, 10));
      const degradedResult = degradedLocalStore.limit(
        `degraded:${scopedKey}`,
        degradedMax,
        effectiveWindowMs
      );
      if (!degradedResult.success) {
        return sendRateLimitExceeded(res, message, degradedResult);
      }
      return next();
    }
  };
}

function resetRateLimiters() {
  for (const store of localStores) {
    store.clear();
  }
  lastStoreHealthy = true;
  lastStoreError = null;
}

function setRateLimitStoreForTests(store) {
  customRateLimitStore = store;
}

async function cleanupExpiredRateLimits(batchLimit = 1000) {
  const res = await queryWithTimeout(
    "SELECT public.cleanup_expired_rate_limits($1) AS deleted",
    [batchLimit]
  );
  return Number(res.rows?.[0]?.deleted || 0);
}

function getRateLimitReadiness(env = process.env) {
  const configured = isDatabaseConfigured(env);
  const ready = configured && lastStoreHealthy;
  const status = !configured
    ? "unconfigured"
    : lastStoreHealthy
      ? "postgres"
      : "unavailable";

  return {
    status,
    backend: "postgresql",
    configured,
    ready,
    error: lastStoreHealthy ? null : lastStoreError,
    failClosedOnSecurityRoutes: true,
  };
}

/**
 * Independent rate-limiting policies across authentication, account-management,
 * and sensitive business mutation endpoints.
 */
const RATE_LIMIT_POLICIES = {
  login: {
    window: "15 m",
    max: 15,
    keyPrefix: "auth_login",
    keyType: "ip",
    failMode: "closed",
    message: "Too many login attempts. Please wait and try again.",
  },
  invitationValidation: {
    window: "15 m",
    max: 40,
    keyPrefix: "invite_validate",
    keyType: "ip",
    failMode: "closed",
    message: "Too many invitation validation attempts. Please wait and try again.",
  },
  registration: {
    window: "15 m",
    max: 20,
    keyPrefix: "auth_register",
    keyType: "ip",
    failMode: "closed",
    message: "Too many registration attempts. Please wait and try again.",
  },
  passwordChange: {
    window: "15 m",
    max: 5,
    keyPrefix: "auth_password",
    keyType: "user",
    failMode: "closed",
    message: "Too many password change attempts. Please wait and try again.",
  },
  profileUpdate: {
    window: "15 m",
    max: 20,
    keyPrefix: "auth_profile",
    keyType: "user",
    failMode: "closed",
    message: "Too many profile update requests. Please wait and try again.",
  },
  invitationAdmin: {
    window: "15 m",
    max: 30,
    keyPrefix: "admin_invitations",
    keyType: "user",
    failMode: "closed",
    message: "Too many invitation management requests. Please wait and try again.",
  },
  accountStatusAdmin: {
    window: "15 m",
    max: 30,
    keyPrefix: "admin_account_status",
    keyType: "user",
    failMode: "closed",
    message: "Too many account status requests. Please wait and try again.",
  },
  accountDeletion: {
    window: "15 m",
    max: 5,
    keyPrefix: "admin_account_delete",
    keyType: "user",
    failMode: "closed",
    message: "Too many permanent deletion requests. Please wait and try again.",
  },
  accountReadAdmin: {
    window: "1 m",
    max: 120,
    keyPrefix: "admin_account_read",
    keyType: "user",
    failMode: "closed",
    message: "Too many account management read requests. Please wait and try again.",
  },
  businessMutation: {
    window: "1 m",
    max: 60,
    keyPrefix: "business_mutation",
    keyType: "user",
    failMode: "degraded",
    message: "Too many write requests. Please slow down and try again.",
  },
};

module.exports = {
  createRateLimiter,
  resetRateLimiters,
  setRateLimitStoreForTests,
  cleanupExpiredRateLimits,
  getRateLimitReadiness,
  RATE_LIMIT_POLICIES,
};
