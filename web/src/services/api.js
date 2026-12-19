import axios from "axios";

const PROD_API_URL = "https://chule-digita-backend.vercel.app/api";

export function normalizeApiUrl(url) {
  if (!url) return "";
  const trimmed = url.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/api") ? trimmed : `${trimmed}/api`;
}

export function getApiBaseUrl() {
  if (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.PROD) {
    const prodEnvUrl = (import.meta.env.VITE_API_URL || "").trim();
    if (prodEnvUrl && !/^(https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?/i.test(prodEnvUrl)) {
      return normalizeApiUrl(prodEnvUrl);
    }
    return PROD_API_URL;
  }

  const metaEnv = (typeof import.meta !== "undefined" && import.meta.env) || {};
  const envUrl = (metaEnv.VITE_API_URL || "").trim();

  const isBrowser = typeof window !== "undefined" && Boolean(window.location?.hostname);
  const isRemoteHost =
    isBrowser &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1";

  if (envUrl) {
    if (isRemoteHost && /^(https?:\/\/)?(localhost|127\.0\.0\.1)(:\d+)?/i.test(envUrl)) {
      console.warn("[API] Localhost URL configured in remote environment; falling back to production backend.");
      return PROD_API_URL;
    }
    return normalizeApiUrl(envUrl);
  }

  return "http://localhost:5000/api";
}

const api = axios.create({
  baseURL: getApiBaseUrl(),
  headers: {
    "Content-Type": "application/json",
  },
});

api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem("token");

    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    return config;
  },
  (error) => Promise.reject(error)
);

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const requestUrl = error.config?.url || "";
    const isPublicAuthRequest =
      requestUrl.includes("/auth/login") ||
      requestUrl.includes("/auth/register") ||
      requestUrl.includes("/auth/invitations/validate");

    if (error.response?.status === 401 && !isPublicAuthRequest) {
      localStorage.removeItem("token");
      localStorage.removeItem("user");

      if (
        typeof window !== "undefined" &&
        window.location.pathname !== "/login" &&
        window.location.pathname !== "/register"
      ) {
        window.location.href = "/login";
      }
    }

    return Promise.reject(error);
  }
);

export default api;