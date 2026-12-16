const { createRealtimeServer } = require("../src/realtime/createRealtimeServer");

let activeServer = null;

async function ensureTestServerRunning(port = 5000) {
  try {
    const res = await fetch(`http://localhost:${port}/api/health`);
    if (res.ok) {
      return { created: false, url: `http://localhost:${port}` };
    }
  } catch (err) {
    // Server not running, spin it up
  }

  if (activeServer) {
    return { created: false, url: `http://localhost:${port}` };
  }

  const { httpServer, ensureReady } = createRealtimeServer();
  await ensureReady();

  await new Promise((resolve, reject) => {
    httpServer.listen(port, "localhost", () => resolve());
    httpServer.on("error", reject);
  });

  activeServer = httpServer;
  return { created: true, url: `http://localhost:${port}` };
}

async function stopTestServer() {
  if (activeServer) {
    await new Promise((resolve) => activeServer.close(resolve));
    activeServer = null;
  }
}

module.exports = {
  ensureTestServerRunning,
  stopTestServer,
};
