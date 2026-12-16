import { describe, it } from "node:test";
import assert from "node:assert";
import socket, {
  isVercelServerlessUrl,
  isSocketSupported,
  getSocketConfig,
  connectSocket,
  getSocketUrl,
} from "../src/services/socket.js";
import { normalizeApiUrl } from "../src/services/api.js";

describe("Socket Service Configuration & Vercel Fluid Compute Support", () => {
  it("supports WebSocket-first Socket.IO on Vercel Fluid Compute URLs unless explicitly disabled", () => {
    assert.strictEqual(
      isVercelServerlessUrl("https://chule-digita-backend.vercel.app"),
      true
    );
    assert.strictEqual(isSocketSupported({}), true);
    assert.strictEqual(
      isSocketSupported({ VITE_DISABLE_SOCKET: "true" }),
      false
    );
    assert.ok(getSocketUrl().length > 0);
  });

  it("enforces websocket-only transport and bounded exponential reconnection", () => {
    const config = getSocketConfig({});
    assert.deepStrictEqual(config.transports, ["websocket"]);
    assert.strictEqual(config.upgrade, false);
    assert.strictEqual(config.autoConnect, false);
    assert.strictEqual(config.reconnection, true);
    assert.strictEqual(config.reconnectionAttempts, 10);
    assert.strictEqual(config.reconnectionDelay, 1000);
    assert.strictEqual(config.reconnectionDelayMax, 15000);
  });

  it("ensures socket instance is safely initialized without autoConnect", () => {
    assert.strictEqual(socket.connected, false, "Socket must not auto-connect on import");
    connectSocket();
    assert.strictEqual(socket.connected, false, "No connection without auth token");
  });

  it("normalizes API URLs to ensure /api suffix is present exactly once", () => {
    assert.strictEqual(normalizeApiUrl("https://chule-digita-backend.vercel.app"), "https://chule-digita-backend.vercel.app/api");
    assert.strictEqual(normalizeApiUrl("https://chule-digita-backend.vercel.app/"), "https://chule-digita-backend.vercel.app/api");
    assert.strictEqual(normalizeApiUrl("https://chule-digita-backend.vercel.app/api"), "https://chule-digita-backend.vercel.app/api");
    assert.strictEqual(normalizeApiUrl("https://chule-digita-backend.vercel.app/api/"), "https://chule-digita-backend.vercel.app/api");
    assert.strictEqual(normalizeApiUrl("http://localhost:5000"), "http://localhost:5000/api");
    assert.strictEqual(normalizeApiUrl(""), "");
  });
});
