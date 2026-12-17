const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const notificationRoutes = require("./routes/notificationRoutes");
const customerRoutes = require("./routes/customerRoutes");
const customerNoteRoutes = require("./routes/customerNoteRoutes");
const businessNoteRoutes = require("./routes/businessNoteRoutes");
const orderRoutes = require("./routes/orderRoutes");
const financialMovementRoutes = require(
  "./routes/financialMovementRoutes"
);
const activityRoutes = require("./routes/activityRoutes");
const authRoutes = require("./routes/authRoutes");
const accountManagementRoutes = require("./routes/accountManagementRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const deviceRegistrationRoutes = require("./routes/deviceRegistrationRoutes");
const { validateEnv, getCorsOrigin } = require("./config/env");
const { redactUrlTokens } = require("./utils/invitationUtils");
const { normalizeVercelRequestUrl } = require("./utils/vercelRequest");
const socketService = require("./services/socketService");
const { getRateLimitReadiness } = require("./middleware/rateLimitMiddleware");

// Validate environment on application initialization
validateEnv();
const app = express();

// Ensure rewritten Vercel requests recover their original path even if invoked directly
app.use((req, _res, next) => {
  normalizeVercelRequestUrl(req);
  next();
});

const trustProxyHops = process.env.TRUST_PROXY_HOPS
  ? Number(process.env.TRUST_PROXY_HOPS)
  : (process.env.VERCEL === "1" || process.env.NODE_ENV === "production" ? 1 : 0);
app.set("trust proxy", trustProxyHops);

app.use(async (_req, _res, next) => {
  await socketService.ensureAdapterReady();
  next();
});

app.use(helmet({ referrerPolicy: { policy: "no-referrer" } }));
app.use(
  cors({
    origin: getCorsOrigin(),
    credentials: true,
  })
);
app.use(compression());
app.use(express.json());

// Safe development/staging diagnostic logger (redacts all sensitive payloads/headers/tokens)
app.use((req, res, next) => {
  const start = Date.now();
  const { getTrustedClientIp } = require("./utils/clientIp");
  const clientIp = getTrustedClientIp(req);

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (process.env.NODE_ENV !== "test") {
      const safeUrl = redactUrlTokens(req.originalUrl);
      console.log(`[HTTP ${res.statusCode}] ${req.method} ${safeUrl} (${duration}ms) from ${clientIp}`);
    }
  });

  next();
});

// Root endpoint for platform/domain health probes
app.get("/", (_req, res) => {
  res.json({
    success: true,
    service: "chule-digital-api",
    health: "/api/health",
    readiness: "/api/health/ready",
  });
});

// Liveness health check
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "Chule Digital API is running",
  });
});

// Readiness health check (distinguishes database from Redis/realtime & rate-limit readiness)
app.get("/api/health/ready", async (req, res) => {
  const pool = require("./config/db");
  const isProduction = process.env.NODE_ENV === "production";

  let databaseReady = false;
  try {
    await pool.query("SELECT 1");
    databaseReady = true;
  } catch (error) {
    console.error("[DB READINESS ERROR]", { code: error.code, message: error.message, name: error.name });
  }

  const realtime = socketService.getSocketReadiness();
  const rateLimiting = getRateLimitReadiness();

  const realtimeHealthy = isProduction
    ? realtime.ready
    : realtime.mode !== "failed" &&
      realtime.mode !== "unconfigured" &&
      realtime.mode !== "reconnecting";
  const rateLimitHealthy = isProduction ? rateLimiting.ready : true;
  const overallReady = databaseReady && realtimeHealthy && rateLimitHealthy;

  const dependencies = {
    database: {
      status: databaseReady ? "ready" : "unavailable",
      ready: databaseReady,
    },
    realtime: {
      status: realtime.status,
      mode: realtime.mode,
      distributed: realtime.distributed,
      ready: realtime.ready,
    },
    rateLimiting: {
      status: rateLimiting.status,
      configured: rateLimiting.configured,
      ready: rateLimiting.ready,
    },
  };

  if (!overallReady) {
    const failedParts = [];
    if (!databaseReady) failedParts.push("database");
    if (!realtimeHealthy) failedParts.push("realtime");
    if (!rateLimitHealthy) failedParts.push("rateLimiting");

    return res.status(503).json({
      success: false,
      message: `Service dependencies unavailable: ${failedParts.join(", ")}`,
      dependencies,
    });
  }

  return res.status(200).json({
    success: true,
    message: isProduction
      ? "Database and distributed Redis dependencies are ready"
      : "Database connection is ready",
    dependencies,
  });
});

app.use("/api/activities", activityRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/customers", customerNoteRoutes);
app.use("/api/notes", businessNoteRoutes);
app.use("/api/orders", orderRoutes);
app.use(
  "/api/financial-movements",
  financialMovementRoutes
);
app.use("/api/notifications", notificationRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/admin/accounts", accountManagementRoutes);
app.use("/api/account-management", accountManagementRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/device-tokens", deviceRegistrationRoutes);

// Never fall back to HTML on unknown API endpoints
app.use("/api", (_req, res) => {
  res.status(404).json({
    success: false,
    message: "API endpoint not found",
  });
});

module.exports = app;
