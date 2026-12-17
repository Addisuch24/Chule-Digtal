const http = require("http");
const { Server } = require("socket.io");
const app = require("../app");
const socketService = require("../services/socketService");
const { getCorsOrigin } = require("../config/env");
const { normalizeVercelRequestUrl } = require("../utils/vercelRequest");

/**
 * Creates the HTTP server and attaches Socket.IO configured for both
 * Vercel Functions (Fluid Compute WebSockets, no `.listen()`) and local/VM Node hosting.
 */
function createRealtimeServer(options = {}) {
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: getCorsOrigin(),
      credentials: true,
    },
    transports: ["websocket"],
    allowUpgrades: false,
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  socketService.attachSocketServer(io, options);

  // Normalize Vercel rewrite paths before Socket.IO or Express inspects req.url
  httpServer.prependListener("request", normalizeVercelRequestUrl);
  httpServer.prependListener("upgrade", normalizeVercelRequestUrl);

  return {
    app,
    httpServer,
    io,
    ensureReady: () => socketService.ensureAdapterReady(),
  };
}

module.exports = {
  createRealtimeServer,
  normalizeVercelRequestUrl,
};
