// Primary entry point for Vercel Functions (Fluid Compute + WebSockets + REST)
const { createRealtimeServer } = require("./src/realtime/createRealtimeServer");

const { httpServer } = createRealtimeServer();

module.exports = httpServer;
