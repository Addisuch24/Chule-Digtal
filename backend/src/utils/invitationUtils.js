const crypto = require("crypto");

function normalizeEmail(email) {
  if (typeof email !== "string") return "";
  return email.trim().toLowerCase();
}

function isValidEmail(email) {
  const normalized = normalizeEmail(email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
}

function generateInvitationToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function hashInvitationToken(rawToken) {
  return crypto
    .createHash("sha256")
    .update(String(rawToken || ""))
    .digest("hex");
}

function isValidTokenFormat(token) {
  return typeof token === "string" && /^[A-Za-z0-9_-]{24,128}$/.test(token);
}

/**
 * Extracts a raw invitation token from either a complete invitation URL
 * or a raw token string. Never logs the extracted token.
 */
function extractInvitationToken(input) {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (isValidTokenFormat(trimmed)) {
    return trimmed;
  }

  const candidateUrl = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.includes("://")
    ? trimmed
    : `https://placeholder.local/${trimmed.replace(/^\/+/, "")}`;

  try {
    const parsed = new URL(candidateUrl);
    const fromQuery =
      parsed.searchParams.get("invite") ||
      parsed.searchParams.get("token") ||
      parsed.searchParams.get("invitationToken");
    if (fromQuery && isValidTokenFormat(fromQuery.trim())) {
      return fromQuery.trim();
    }

    if (parsed.hash) {
      const hashParams = new URLSearchParams(parsed.hash.replace(/^#/, ""));
      const fromHash =
        hashParams.get("invite") ||
        hashParams.get("token") ||
        hashParams.get("invitationToken");
      if (fromHash && isValidTokenFormat(fromHash.trim())) {
        return fromHash.trim();
      }
    }

    const segments = parsed.pathname.split("/").filter(Boolean);
    const lastSegment = segments[segments.length - 1];
    if (
      segments.length >= 2 &&
      ["register", "invite", "invitations"].includes(segments[segments.length - 2]) &&
      isValidTokenFormat(lastSegment)
    ) {
      return lastSegment;
    }
  } catch {
    return null;
  }

  return null;
}

function maskEmail(email) {
  const normalized = normalizeEmail(email);
  const parts = normalized.split("@");
  if (parts.length !== 2) return "***";
  const [local, domain] = parts;
  if (local.length <= 2) {
    return `${local[0] || "*"}*@${domain}`;
  }
  return `${local[0]}${"*".repeat(Math.min(local.length - 2, 5))}${local[local.length - 1]}@${domain}`;
}

function redactUrlTokens(urlString) {
  if (typeof urlString !== "string") return urlString;
  return urlString.replace(/([?&#](?:invite|token|invitationToken)=)[^&\s#]+/gi, "$1[REDACTED]");
}

module.exports = {
  normalizeEmail,
  isValidEmail,
  generateInvitationToken,
  hashInvitationToken,
  isValidTokenFormat,
  extractInvitationToken,
  maskEmail,
  redactUrlTokens,
};
