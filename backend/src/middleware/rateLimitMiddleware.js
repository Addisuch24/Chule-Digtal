const { Ratelimit } = require("@upstash/ratelimit");
const { Redis } = require("@upstash/redis");
const { getTrustedClientIp } = require("../utils/clientIp");

const localStores = [];
let customUpstashLimiterFactory = null;
let cachedUpstashRedisClient = null;
let cachedUpstashConfigKey = null;

/**
 * Resolves Upstash Redis REST credentials from standard Upstash or Vercel KV env vars.
 * Never logs secrets or tokens.
 */
function getUpstashRestConfig(env = process.env) {
  const url = (
    env.UPSTASH_REDIS_REST_URL ||
    env.KV_REST_API_URL ||
    ""
  ).trim();
  const token = (
    env.UPSTASH_REDIS_REST_TOKEN ||
    env.KV_REST_API_TOKEN ||
    ""
  ).trim();

  if (!url || !token) {
    return null;
  }

  return { url, token };
}

function getOrCreateUpstashRedisClient() {
  const config = getUpstashRestConfig();
  if (!config) return null;

  const configKey = `${config.url}|${config.token.length}`;
  if (!cachedUpstashRedisClient || cachedUpstashConfigKey !== configKey) {
    cachedUpstashRedisClient = new Redis({
      url: config.url,
      token: config.token,
    });
    cachedUpstashConfigKey = configKey;
  }

  return cachedUpstashRedisClient;
}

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
  return amount * (multipliers[unit] || 60 * 1000);
}

function formatUpstashDuration(windowMs) {
  const seconds = Math.max(1, Math.ceil(windowMs / 1000));
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds % 60 === 0) return `${seconds / 60} m`;
  return `${seconds} s`;
}

/**
 * Local in-memory sliding-window store used ONLY in local dev/test when
 * Upstash REST credentials are unset, or as a strictly bounded degraded fallback
 * for non-auth business mutations when `failMode === "degraded"`.
 */
class LocalSlidingWindowStore {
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

const sharedLocalStore = new LocalSlidingWindowStore();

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
 * Builds a distributed Upstash rate-limit middleware with explicit local development
 * fallback and fail-closed security protection in production.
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
  const effectiveWindowMs = window ? parseWindowToMs(window) : parseWindowToMs(windowMs || 15 * 60 * 1000);
  const upstashDuration = window || formatUpstashDuration(effectiveWindowMs);

  let upstashLimiter = null;
  let upstashLimiterConfigKey = null;

  function getUpstashLimiter(effectiveMax) {
    if (customUpstashLimiterFactory) {
      return customUpstashLimiterFactory({
        prefix: `chule:${keyPrefix}`,
        max: effectiveMax,
        window: upstashDuration,
        windowMs: effectiveWindowMs,
      });
    }

    const redis = getOrCreateUpstashRedisClient();
    if (!redis) return null;

    const configKey = `${cachedUpstashConfigKey}|${effectiveMax}|${upstashDuration}`;
    if (!upstashLimiter || upstashLimiterConfigKey !== configKey) {
      upstashLimiter = new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(effectiveMax, upstashDuration),
        prefix: `chule:${keyPrefix}`,
        analytics: false,
        timeout: 2500,
      });
      upstashLimiterConfigKey = configKey;
    }

    return upstashLimiter;
  }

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
    const limiter = getUpstashLimiter(effectiveMax);

    if (limiter) {
      try {
        const result = await limiter.limit(scopedKey);
        const resetMs = Number(result.reset) > 1e12 ? Number(result.reset) : Number(result.reset) * 1000;
        res.setHeader("X-RateLimit-Limit", String(result.limit));
        res.setHeader("X-RateLimit-Remaining", String(Math.max(0, result.remaining)));
        res.setHeader("X-RateLimit-Reset", String(Math.ceil(resetMs / 1000)));

        if (!result.success) {
          return sendRateLimitExceeded(res, message, result);
        }
        return next();
      } catch (err) {
        console.error(
          `[RATE LIMIT] Upstash error on policy '${keyPrefix}': ${err.message}`
        );

        if (failMode === "closed") {
          res.setHeader("Retry-After", "30");
          return res.status(503).json({
            success: false,
            code: "RATE_LIMIT_UNAVAILABLE",
            message:
              "Security rate limiter is temporarily unavailable. Please try again shortly.",
          });
        }

        // Degraded fallback for secondary business routes: enforce tight per-instance cap
        const degradedMax = Math.max(1, Math.min(effectiveMax, 10));
        const localResult = sharedLocalStore.limit(
          `degraded:${scopedKey}`,
          degradedMax,
          effectiveWindowMs
        );
        if (!localResult.success) {
          return sendRateLimitExceeded(res, message, localResult);
        }
        return next();
      }
    }

    // Upstash Redis is not configured
    if (isProduction && failMode === "closed") {
      console.error(
        `[RATE LIMIT] Upstash REST credentials missing in production for fail-closed policy '${keyPrefix}'.`
      );
      res.setHeader("Retry-After", "30");
      return res.status(503).json({
        success: false,
        code: "RATE_LIMIT_UNAVAILABLE",
        message:
          "Security rate limiter is not configured. Please contact the administrator.",
      });
    }

    // Documented local dev/test fallback (or degraded fallback when unconfigured)
    const fallbackCap =
      isProduction && failMode === "degraded"
        ? Math.max(1, Math.min(effectiveMax, 10))
        : effectiveMax;
    const localResult = sharedLocalStore.limit(
      scopedKey,
      fallbackCap,
      effectiveWindowMs
    );
    const resetEpoch = Math.ceil(localResult.reset / 1000);
    res.setHeader("X-RateLimit-Limit", String(localResult.limit));
    res.setHeader("X-RateLimit-Remaining", String(localResult.remaining));
    res.setHeader("X-RateLimit-Reset", String(resetEpoch));

    if (!localResult.success) {
      return sendRateLimitExceeded(res, message, localResult);
    }

    return next();
  };
}

function resetRateLimiters() {
  for (const store of localStores) {
    store.clear();
  }
}

function setRateLimitClientFactoryForTests(factory) {
  customUpstashLimiterFactory = factory;
}

function resetUpstashClientCache() {
  cachedUpstashRedisClient = null;
  cachedUpstashConfigKey = null;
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

function getRateLimitReadiness(env = process.env) {
  const isProduction = env.NODE_ENV === "production";
  const configured = Boolean(getUpstashRestConfig(env));
  const status = configured
    ? "upstash"
    : isProduction
      ? "unconfigured"
      : "local";

  return {
    status,
    configured,
    ready: configured || !isProduction,
    failClosedInProd: true,
  };
}

module.exports = {
  createRateLimiter,
  resetRateLimiters,
  getUpstashRestConfig,
  getRateLimitReadiness,
  setRateLimitClientFactoryForTests,
  resetUpstashClientCache,
  RATE_LIMIT_POLICIES,
};
