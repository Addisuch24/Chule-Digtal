/**
 * Restores the original client request path when Vercel rewrites traffic
 * to `/index.js`, `/api/index`, or `/api/index.js`, preserving query params.
 */
function normalizeVercelRequestUrl(req) {
  if (!req || typeof req.url !== "string") {
    return;
  }

  let parsed;
  try {
    parsed = new URL(req.url, "http://localhost");
  } catch (_err) {
    return;
  }

  const cleanPathname = parsed.pathname.replace(/\/+$/, "") || "/";
  const isInternalEntryPath =
    cleanPathname === "/index.js" ||
    cleanPathname === "/api/index.js" ||
    cleanPathname === "/api/index";

  const vercelPath = parsed.searchParams.get("__vercel_path");
  if (vercelPath !== null) {
    parsed.searchParams.delete("__vercel_path");
  }

  let targetPath = parsed.pathname;

  if (isInternalEntryPath) {
    if (vercelPath && vercelPath.trim()) {
      const normalized = vercelPath.trim().startsWith("/")
        ? vercelPath.trim()
        : `/${vercelPath.trim()}`;
      targetPath = normalized.replace(/^\/+/, "/");
    } else {
      const routeMatchesHeader = req.headers?.["x-now-route-matches"];
      const matchedPathHeader = req.headers?.["x-matched-path"];
      let recovered = null;

      if (typeof routeMatchesHeader === "string" && routeMatchesHeader.trim()) {
        const params = new URLSearchParams(routeMatchesHeader);
        const captured = params.get("1");
        if (captured !== null) {
          const decoded = decodeURIComponent(captured);
          recovered = decoded.startsWith("/") ? decoded : `/${decoded}`;
        }
      } else if (
        typeof matchedPathHeader === "string" &&
        matchedPathHeader.trim() &&
        matchedPathHeader !== "/index.js" &&
        matchedPathHeader !== "/api/index.js" &&
        matchedPathHeader !== "/api/index"
      ) {
        recovered = matchedPathHeader.startsWith("/")
          ? matchedPathHeader
          : `/${matchedPathHeader}`;
      }

      targetPath = (recovered || "/").replace(/^\/+/, "/");
    }
  }

  const queryString = parsed.searchParams.toString();
  req.url = `${targetPath}${queryString ? `?${queryString}` : ""}`;
}

module.exports = {
  normalizeVercelRequestUrl,
};
