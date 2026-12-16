const stores = [];

function createRateLimiter({
  windowMs = 15 * 60 * 1000,
  max = 30,
  message = "Too many requests. Please try again later.",
  keyPrefix = "rl",
} = {}) {
  const hits = new Map();
  stores.push(hits);

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (entry.resetAt <= now) {
        hits.delete(key);
      }
    }
  }, Math.min(windowMs, 60 * 1000));
  cleanupTimer.unref();

  return function rateLimitMiddleware(req, res, next) {
    const effectiveMax = Number(process.env.RATE_LIMIT_OVERRIDE_MAX) || max;
    const ip = req.ip || req.connection?.remoteAddress || "unknown";
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();

    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, effectiveMax - entry.count);
    res.setHeader("X-RateLimit-Limit", String(effectiveMax));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > effectiveMax) {
      return res.status(429).json({
        success: false,
        message,
      });
    }

    next();
  };
}

function resetRateLimiters() {
  for (const store of stores) {
    store.clear();
  }
}

module.exports = {
  createRateLimiter,
  resetRateLimiters,
};
