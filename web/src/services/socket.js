import { io } from "socket.io-client";

const PROD_SOCKET_URL = "https://chule-digita-backend.vercel.app";

const metaEnv = (typeof import.meta !== "undefined" && import.meta.env) || {};

export function getSocketUrl() {
  if (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.PROD) {
    const prodSocketUrl = (import.meta.env.VITE_SOCKET_URL || "").trim();
    if (prodSocketUrl && !/^(https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?/i.test(prodSocketUrl)) {
      return prodSocketUrl.replace(/\/+$/, "");
    }
    const prodApiUrl = (import.meta.env.VITE_API_URL || "").trim();
    if (prodApiUrl) {
      const derived = prodApiUrl.replace(/\/api\/?$/, "").replace(/\/+$/, "");
      if (derived && !/^(https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?/i.test(derived)) {
        return derived;
      }
    }
    return PROD_SOCKET_URL;
  }

  const envSocketUrl = (metaEnv.VITE_SOCKET_URL || "").trim();
  const envApiUrl = (metaEnv.VITE_API_URL || "").trim();

  const isBrowser = typeof window !== "undefined" && Boolean(window.location?.hostname);
  const isRemoteHost =
    isBrowser &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1";

  if (envSocketUrl) {
    if (isRemoteHost && /^(https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?/i.test(envSocketUrl)) {
      console.warn("[Socket] Localhost socket URL detected on remote host; falling back to production socket URL.");
      return PROD_SOCKET_URL;
    }
    return envSocketUrl.replace(/\/+$/, "");
  }

  if (envApiUrl) {
    const derived = envApiUrl.replace(/\/api\/?$/, "").replace(/\/+$/, "");
    if (isRemoteHost && /^(https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?/i.test(derived)) {
      return PROD_SOCKET_URL;
    }
    return derived;
  }

  return "http://localhost:5000";
}

export function isVercelServerlessUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(
      url,
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "https://chule-digtal.vercel.app"
    );
    return parsed.hostname.endsWith(".vercel.app");
  } catch {
    return false;
  }
}

export function isSocketSupported(envOverride = metaEnv) {
  if (envOverride?.VITE_DISABLE_SOCKET === "true") {
    return false;
  }

  const socketUrl = getSocketUrl();
  return Boolean(socketUrl);
}

export function getSocketConfig(envOverride = metaEnv) {
  const supported = isSocketSupported(envOverride);
  return {
    autoConnect: false,
    transports: ["websocket"],
    upgrade: false,
    reconnection: supported,
    reconnectionAttempts: 10,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 15000,
    randomizationFactor: 0.5,
    timeout: 15000,
  };
}

const socket = io(getSocketUrl(), getSocketConfig());

function isTerminalAuthError(message) {
  const text = String(message || "").toLowerCase();
  return (
    text.includes("suspended") ||
    text.includes("inactive") ||
    text.includes("revoked") ||
    text.includes("deleted") ||
    text.includes("account not found")
  );
}

socket.io?.on?.("reconnect_attempt", () => {
  const token = typeof localStorage !== "undefined" ? localStorage.getItem("token") : null;
  if (!token) {
    socket.disconnect();
    return;
  }
  socket.auth = { token };
});

socket.on("connect_error", (err) => {
  if (isTerminalAuthError(err?.message)) {
    socket.disconnect();
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem("token");
      localStorage.removeItem("user");
    }
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(
        new CustomEvent("chule:auth-invalidated", {
          detail: { message: err?.message || "Session is no longer active." },
        })
      );
    }
  }
});

export function connectSocket() {
  if (!isSocketSupported()) {
    return;
  }

  const token = typeof localStorage !== "undefined" ? localStorage.getItem("token") : null;
  if (token) {
    socket.auth = { token };
    if (!socket.connected) {
      socket.connect();
    }
  }
}

export default socket;
