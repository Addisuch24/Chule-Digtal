require("dotenv").config();

const KNOWN_PLACEHOLDER_SECRET = "chule_digita_change_this_to_a_long_random_secret";

function isPlaceholderSecret(value) {
  if (!value || !value.trim()) return true;

  const trimmed = value.trim();
  return (
    trimmed === KNOWN_PLACEHOLDER_SECRET ||
    /replace[_ -]?with|change[_ -]?this|your[_ -]|placeholder|example[_ -]?secret|changeme|todo|your-project/i.test(
      trimmed
    )
  );
}

function isDatabaseConfigured(env = process.env) {
  const hasDbUrl = Boolean(
    (env.DATABASE_URL && env.DATABASE_URL.trim()) ||
      (env.SUPABASE_DB_URL && env.SUPABASE_DB_URL.trim())
  );

  if (hasDbUrl) return true;

  return Boolean(
    (env.PGHOST || env.DB_HOST) &&
      (env.PGUSER || env.DB_USER) &&
      (env.PGDATABASE || env.DB_NAME)
  );
}

function getSupabaseConfig(env = process.env) {
  const url = (env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const serviceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const anonKey = (env.SUPABASE_ANON_KEY || "").trim();

  return {
    url: url || null,
    serviceRoleKey: serviceRoleKey || null,
    anonKey: anonKey || null,
  };
}

/**
 * Validates that all critical environment variables are present and secure.
 * In production (NODE_ENV=production), enforces JWT secret quality, DB config,
 * explicit CORS_ORIGIN, and Supabase server credentials (no Redis/Upstash).
 *
 * @throws {Error} If any production requirement is violated.
 */
function validateEnv() {
  const isProduction = process.env.NODE_ENV === "production";
  const errors = [];

  const jwtSecret = process.env.JWT_SECRET;
  if (isProduction) {
    if (!jwtSecret || jwtSecret.trim() === "") {
      errors.push("JWT_SECRET is missing or empty in production.");
    } else if (jwtSecret.trim() === KNOWN_PLACEHOLDER_SECRET) {
      errors.push("JWT_SECRET must not use the default placeholder secret in production.");
    } else if (jwtSecret.trim().length < 32) {
      errors.push("JWT_SECRET must be at least 32 characters long in production.");
    }

    const hasDbUrl = Boolean(
      (process.env.DATABASE_URL && process.env.DATABASE_URL.trim()) ||
        (process.env.SUPABASE_DB_URL && process.env.SUPABASE_DB_URL.trim())
    );

    if (!process.env.PGHOST && !process.env.DB_HOST && !hasDbUrl) {
      errors.push("PGHOST, DB_HOST, DATABASE_URL, or SUPABASE_DB_URL is required in production.");
    }
    if (!process.env.PGUSER && !process.env.DB_USER && !hasDbUrl) {
      errors.push("PGUSER, DB_USER, DATABASE_URL, or SUPABASE_DB_URL is required in production.");
    }
    if (!process.env.PGDATABASE && !process.env.DB_NAME && !hasDbUrl) {
      errors.push("PGDATABASE, DB_NAME, DATABASE_URL, or SUPABASE_DB_URL is required in production.");
    }

    const corsOrigin = process.env.CORS_ORIGIN;
    if (!corsOrigin || corsOrigin.trim() === "" || corsOrigin.trim() === "*") {
      errors.push("CORS_ORIGIN must be explicitly set to trusted domain(s) in production (wildcard '*' is forbidden).");
    }

    const { url: supabaseUrl, serviceRoleKey } = getSupabaseConfig(process.env);
    if (!supabaseUrl || isPlaceholderSecret(supabaseUrl)) {
      errors.push("SUPABASE_URL is required in production for Supabase Realtime.");
    } else {
      try {
        const parsed = new URL(supabaseUrl);
        if (parsed.protocol !== "https:") {
          errors.push("SUPABASE_URL must use https:// in production.");
        }
      } catch (_err) {
        errors.push("SUPABASE_URL must be a valid URL in production.");
      }
    }

    if (!serviceRoleKey || isPlaceholderSecret(serviceRoleKey) || serviceRoleKey.length < 20) {
      errors.push("SUPABASE_SERVICE_ROLE_KEY is required in production for private Realtime broadcast authorization.");
    }
  }

  if (errors.length > 0) {
    const errorMsg = `[FATAL CONFIGURATION ERROR] Production environment validation failed:\n  - ${errors.join("\n  - ")}`;
    console.error(errorMsg);
    throw new Error(errorMsg);
  }
}

/**
 * Returns the active JWT secret.
 * Guarantees no placeholder secret is ever used in production.
 */
function getJwtSecret() {
  const isProduction = process.env.NODE_ENV === "production";
  const secret = process.env.JWT_SECRET;

  if (isProduction) {
    if (!secret || secret.trim() === KNOWN_PLACEHOLDER_SECRET || secret.trim().length < 32) {
      throw new Error("Invalid or unconfigured JWT_SECRET in production environment");
    }
    return secret.trim();
  }

  return secret ? secret.trim() : KNOWN_PLACEHOLDER_SECRET;
}

/**
 * Returns allowed CORS origins.
 * In production, extracts trusted domain list. In development/testing, defaults to permissive local origins.
 */
function getCorsOrigin() {
  const isProduction = process.env.NODE_ENV === "production";
  const origin = process.env.CORS_ORIGIN;

  if (isProduction) {
    if (!origin || origin.trim() === "" || origin.trim() === "*") {
      throw new Error("CORS_ORIGIN must be explicitly set to trusted origin(s) in production.");
    }
    if (origin.includes(",")) {
      return origin.split(",").map((o) => o.trim()).filter(Boolean);
    }
    return origin.trim();
  }

  if (origin && origin.trim()) {
    if (origin.includes(",")) {
      return origin.split(",").map((o) => o.trim()).filter(Boolean);
    }
    return origin.trim();
  }

  return "*";
}

/**
 * Returns the trusted web application base URL for constructing invitation links.
 * Never derives URLs from untrusted HTTP Host or X-Forwarded-Host headers.
 */
function getWebAppUrl() {
  const configured = (process.env.WEB_APP_URL || process.env.FRONTEND_URL || "").trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }

  const corsOrigin = getCorsOrigin();
  if (Array.isArray(corsOrigin)) {
    const firstValid = corsOrigin.find((o) => /^https?:\/\//i.test(o));
    if (firstValid) return firstValid.replace(/\/+$/, "");
  } else if (typeof corsOrigin === "string" && /^https?:\/\//i.test(corsOrigin)) {
    return corsOrigin.replace(/\/+$/, "");
  }

  return "http://localhost:5173";
}

/**
 * Summarizes Supabase PostgreSQL & Realtime configuration readiness without exposing secrets.
 */
function getSupabaseEnvSummary(env = process.env) {
  const { url, serviceRoleKey } = getSupabaseConfig(env);
  return {
    isProduction: env.NODE_ENV === "production",
    databaseConfigured: isDatabaseConfigured(env),
    supabaseRealtimeConfigured: Boolean(
      url &&
        !isPlaceholderSecret(url) &&
        serviceRoleKey &&
        !isPlaceholderSecret(serviceRoleKey)
    ),
  };
}

module.exports = {
  validateEnv,
  getJwtSecret,
  getCorsOrigin,
  getWebAppUrl,
  getSupabaseConfig,
  getSupabaseEnvSummary,
  isDatabaseConfigured,
  KNOWN_PLACEHOLDER_SECRET,
};
