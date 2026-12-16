require("dotenv").config();
const pool = require("./config/db");
const { validateEnv } = require("./config/env");
const { createRealtimeServer } = require("./realtime/createRealtimeServer");
const socketService = require("./services/socketService");

// Validate environment on server startup
validateEnv();

const PORT = process.env.PORT || 5000;

async function connectWithRetry(maxRetries = 5, initialDelay = 1000) {
  let attempt = 0;
  let delay = initialDelay;

  while (attempt < maxRetries) {
    attempt++;
    try {
      const res = await pool.query("SELECT current_database(), version()");
      console.log(`Database connected successfully! Connected to '${res.rows[0].current_database}'.`);
      return true;
    } catch (error) {
      console.warn(`[DATABASE CONNECT ATTEMPT ${attempt}/${maxRetries} FAILED]: ${error.message}`);
      if (attempt >= maxRetries) {
        throw new Error(`Database connection failed after ${maxRetries} attempts: ${error.message}`);
      }
      console.log(`Retrying database connection in ${delay}ms...`);
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay *= 2;
    }
  }
  return false;
}

async function startServer() {
  try {
    await connectWithRetry(5, 1000);

    const { httpServer, io, ensureReady } = createRealtimeServer();
    await ensureReady();

    const serverInstance = httpServer.listen(PORT, "0.0.0.0", () => {
      console.log(`Chule Digital API is running on http://localhost:${PORT}`);
      console.log(
        `Socket.IO server running (mode: ${socketService.getSocketAdapterMode()})`
      );
    });

    // Graceful Shutdown
    const shutdownHandler = async (signal) => {
      console.log(`Received ${signal}. Shutting down gracefully...`);
      try {
        await new Promise((resolve) => io.close(resolve));
        await socketService.closeSocketAdapter();
      } catch (socketErr) {
        console.error("Error closing Socket.IO:", socketErr);
      }

      if (typeof serverInstance.closeAllConnections === "function") {
        serverInstance.closeAllConnections();
      }

      serverInstance.close(async () => {
        console.log("HTTP server closed.");
        try {
          await pool.end();
          console.log("Database connection pool closed.");
        } catch (poolErr) {
          console.error("Error closing database pool:", poolErr);
        }
        process.exit(0);
      });
    };

    process.on("SIGINT", () => shutdownHandler("SIGINT"));
    process.on("SIGTERM", () => shutdownHandler("SIGTERM"));
  } catch (error) {
    console.error("Fatal startup error:", error.message);
    console.error("Troubleshooting: Ensure PostgreSQL credentials and network connection are properly configured.");
    process.exit(1);
  }
}

startServer();
