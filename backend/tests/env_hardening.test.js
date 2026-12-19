const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateEnv,
  getJwtSecret,
  getCorsOrigin,
  getSupabaseEnvSummary,
  KNOWN_PLACEHOLDER_SECRET,
} = require("../src/config/env");

test("Environment & Production Hardening Suite", async (t) => {
  const originalEnv = { ...process.env };

  t.afterEach(() => {
    process.env = { ...originalEnv };
  });

  await t.test("1. Development mode allows fallback JWT secret without requiring cloud Supabase creds", () => {
    delete process.env.NODE_ENV;
    delete process.env.JWT_SECRET;
    delete process.env.CORS_ORIGIN;
    delete process.env.DATABASE_URL;
    delete process.env.SUPABASE_DB_URL;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    assert.doesNotThrow(() => validateEnv());
    assert.equal(getJwtSecret(), KNOWN_PLACEHOLDER_SECRET);
    assert.equal(getCorsOrigin(), "*");
  });

  await t.test("2. Production mode fails startup when JWT_SECRET is missing", () => {
    process.env.NODE_ENV = "production";
    delete process.env.JWT_SECRET;
    process.env.DB_HOST = "localhost";
    process.env.DB_USER = "root";
    process.env.DB_NAME = "chule_db";
    process.env.CORS_ORIGIN = "https://app.chuledigital.com";
    process.env.SUPABASE_URL = "https://exampleproj.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_example_service_role_key_valid";

    assert.throws(
      () => validateEnv(),
      /JWT_SECRET is missing or empty in production/
    );
  });

  await t.test("3. Production mode fails startup when JWT_SECRET is the default placeholder", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = KNOWN_PLACEHOLDER_SECRET;
    process.env.DB_HOST = "localhost";
    process.env.DB_USER = "root";
    process.env.DB_NAME = "chule_db";
    process.env.CORS_ORIGIN = "https://app.chuledigital.com";
    process.env.SUPABASE_URL = "https://exampleproj.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_example_service_role_key_valid";

    assert.throws(
      () => validateEnv(),
      /JWT_SECRET must not use the default placeholder secret in production/
    );
  });

  await t.test("4. Production mode fails startup when JWT_SECRET is shorter than 32 chars", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "short_secret_under_32_chars";
    process.env.DB_HOST = "localhost";
    process.env.DB_USER = "root";
    process.env.DB_NAME = "chule_db";
    process.env.CORS_ORIGIN = "https://app.chuledigital.com";
    process.env.SUPABASE_URL = "https://exampleproj.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_example_service_role_key_valid";

    assert.throws(
      () => validateEnv(),
      /JWT_SECRET must be at least 32 characters long in production/
    );
  });

  await t.test("5. Production mode fails startup when CORS_ORIGIN is wildcard or missing", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "a_very_secure_cryptographic_secret_key_32_bytes!";
    process.env.DB_HOST = "localhost";
    process.env.DB_USER = "root";
    process.env.DB_NAME = "chule_db";
    process.env.CORS_ORIGIN = "*";
    process.env.SUPABASE_URL = "https://exampleproj.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_example_service_role_key_valid";

    assert.throws(
      () => validateEnv(),
      /CORS_ORIGIN must be explicitly set to trusted domain\(s\) in production/
    );
  });

  await t.test("6. Production mode passes validation with secure DB + Supabase configuration", () => {
    process.env.NODE_ENV = "production";
    const secureSecret = "c5a939f88d2f0d927a3c3e80f948f73e0a2948bb8f2910d65a839d09c2a8b9e1";
    process.env.JWT_SECRET = secureSecret;
    process.env.DB_HOST = "10.0.0.5";
    process.env.DB_USER = "chule_prod";
    process.env.DB_NAME = "chule_digita_db";
    process.env.CORS_ORIGIN = "https://app.chuledigital.com, https://admin.chuledigital.com";
    process.env.SUPABASE_URL = "https://exampleproj.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_example_service_role_key_valid";

    assert.doesNotThrow(() => validateEnv());
    assert.equal(getJwtSecret(), secureSecret);

    const origins = getCorsOrigin();
    assert.deepEqual(origins, ["https://app.chuledigital.com", "https://admin.chuledigital.com"]);
    const summary = getSupabaseEnvSummary();
    assert.equal(summary.databaseConfigured, true);
    assert.equal(summary.supabaseRealtimeConfigured, true);
  });

  await t.test("7. Production mode passes validation with DATABASE_URL and Supabase Realtime credentials", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "c5a939f88d2f0d927a3c3e80f948f73e0a2948bb8f2910d65a839d09c2a8b9e1";
    delete process.env.PGHOST;
    delete process.env.DB_HOST;
    delete process.env.PGUSER;
    delete process.env.DB_USER;
    delete process.env.PGDATABASE;
    delete process.env.DB_NAME;
    process.env.DATABASE_URL = "postgresql://postgres:secret@aws-0-eu-west-2.pooler.supabase.com:6543/postgres";
    process.env.CORS_ORIGIN = "https://app.chuledigital.com";
    process.env.SUPABASE_URL = "https://exampleproj.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_example_service_role_key_valid";

    assert.doesNotThrow(() => validateEnv());
  });

  await t.test("8. Production mode passes validation with SUPABASE_DB_URL and Supabase Realtime credentials", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "c5a939f88d2f0d927a3c3e80f948f73e0a2948bb8f2910d65a839d09c2a8b9e1";
    delete process.env.PGHOST;
    delete process.env.DB_HOST;
    delete process.env.PGUSER;
    delete process.env.DB_USER;
    delete process.env.PGDATABASE;
    delete process.env.DB_NAME;
    delete process.env.DATABASE_URL;
    process.env.SUPABASE_DB_URL = "postgresql://postgres:secret@aws-0-eu-west-2.pooler.supabase.com:6543/postgres";
    process.env.CORS_ORIGIN = "https://app.chuledigital.com";
    process.env.SUPABASE_URL = "https://exampleproj.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_example_service_role_key_valid";

    assert.doesNotThrow(() => validateEnv());
  });

  await t.test("9. Production mode rejects missing, non-HTTPS, or placeholder SUPABASE_URL", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "c5a939f88d2f0d927a3c3e80f948f73e0a2948bb8f2910d65a839d09c2a8b9e1";
    process.env.DATABASE_URL = "postgresql://postgres:secret@aws-0-eu-west-2.pooler.supabase.com:6543/postgres";
    process.env.CORS_ORIGIN = "https://app.chuledigital.com";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_example_service_role_key_valid";

    delete process.env.SUPABASE_URL;
    assert.throws(() => validateEnv(), /SUPABASE_URL is required in production/);

    process.env.SUPABASE_URL = "http://insecure.supabase.co";
    assert.throws(() => validateEnv(), /SUPABASE_URL must use https:\/\//);

    process.env.SUPABASE_URL = "https://your-project-ref.supabase.co";
    assert.throws(() => validateEnv(), /SUPABASE_URL is required in production/);
  });

  await t.test("10. Production mode rejects missing or placeholder SUPABASE_SERVICE_ROLE_KEY", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "c5a939f88d2f0d927a3c3e80f948f73e0a2948bb8f2910d65a839d09c2a8b9e1";
    process.env.DATABASE_URL = "postgresql://postgres:secret@aws-0-eu-west-2.pooler.supabase.com:6543/postgres";
    process.env.CORS_ORIGIN = "https://app.chuledigital.com";
    process.env.SUPABASE_URL = "https://exampleproj.supabase.co";

    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.throws(() => validateEnv(), /SUPABASE_SERVICE_ROLE_KEY is required in production/);

    process.env.SUPABASE_SERVICE_ROLE_KEY = "replace_with_your_supabase_service_role_key";
    assert.throws(() => validateEnv(), /SUPABASE_SERVICE_ROLE_KEY is required in production/);
  });
});
