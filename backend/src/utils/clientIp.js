/**
 * Extracts a trusted client IP address from an Express request without
 * blindly trusting arbitrary client-supplied X-Forwarded-For values.
 *
 * - On Vercel, prefers `x-vercel-forwarded-for` (overwritten at Vercel's edge).
 * - Otherwise relies on Express `req.ip` (governed by `app.set('trust proxy', ...)`)
 *   and socket remoteAddress fallback.
 */
function normalizeIp(rawIp) {
  if (!rawIp || typeof rawIp !== "string") return null;
  let value = rawIp.trim();
  if (!value) return null;
  if (value.startsWith("::ffff:")) {
    value = value.slice(7);
  }
  return value || null;
}

function getTrustedClientIp(req) {
  if (!req) return "unknown";

  if (process.env.VERCEL === "1") {
    const vercelForwarded = req.headers?.["x-vercel-forwarded-for"];
    if (typeof vercelForwarded === "string" && vercelForwarded.trim()) {
      const parts = vercelForwarded
        .split(",")
        .map((p) => normalizeIp(p))
        .filter(Boolean);
      if (parts.length > 0) {
        return parts[parts.length - 1];
      }
    }

    const realIp = normalizeIp(req.headers?.["x-real-ip"]);
    if (realIp) return realIp;
  }

  const expressIp = normalizeIp(req.ip);
  if (expressIp) return expressIp;

  const socketIp = normalizeIp(
    req.socket?.remoteAddress || req.connection?.remoteAddress
  );
  return socketIp || "unknown";
}

module.exports = {
  getTrustedClientIp,
  normalizeIp,
};
