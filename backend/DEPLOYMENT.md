# Chule Digital — Vercel, Supabase & Upstash Production Deployment Guide

This guide documents the production architecture for Chule Digital using:
- **Vercel Functions (Fluid Compute)** for REST APIs and native Socket.IO WebSockets ([backend/index.js](index.js), [backend/api/index.js](api/index.js), [backend/vercel.json](vercel.json))
- **Vercel Static/Vite Hosting** for the React Web client (`web/`)
- **Supabase PostgreSQL** (via pooled connection)
- **Upstash Redis** for distributed rate limiting (`@upstash/ratelimit` + `@upstash/redis`) and cross-instance Socket.IO coordination (`@socket.io/redis-adapter` + `ioredis`)

---

## 1. Vercel Project Architecture & Fluid Compute

1. **Backend Vercel Project (`Root Directory: backend`)**
   - **Entry Point**: `api/index.js` re-exports `index.js`, which exports the `http.Server` (`createRealtimeServer()`) without calling `.listen()`.
   - **Fluid Compute**: Explicitly enabled in `backend/vercel.json` (`"fluid": true`) and must remain enabled in **Vercel Project Settings → Functions → Fluid Compute**.
   - **Routing & Rewrite Normalization**: `backend/vercel.json` rewrites `/(.*)` → `/api/index.js?__vercel_path=/$1`, and `normalizeVercelRequestUrl` restores the original `/api/*` or `/socket.io/*` path before Socket.IO or Express inspects `req.url` (preventing Vercel's `Cannot GET /index.js` rewrite error).
   - **Readiness Enforcement (`/api/health/ready`)**: Distinguishes database readiness from Redis/realtime and Upstash rate-limiting readiness. In `NODE_ENV=production`, Socket.IO refuses silent fallback to local in-memory rooms and returns `503` readiness until Redis (`UPSTASH_REDIS_URL`) and Upstash REST (`UPSTASH_REDIS_REST_*`) are active.
   - **WebSocket Transport**: Both Web (`web/src/services/socket.js`) and Android (`SocketManager.kt`) connect using `transports: ["websocket"]` directly (`upgrade: false`) to avoid multi-request HTTP long-polling across serverless instances.
   - **Connection Lifespan & Recovery**: Fluid Compute pins each WebSocket to the accepting instance until instance lifecycle/execution limits cycle the connection. Both Web and Android use bounded exponential reconnect (`1s`–`15s`, max `10` attempts), refresh JWTs before reconnect attempts, and recover missed notifications via persistent REST (`GET /api/notifications/recipient/:recipientId`).

2. **Web Vercel Project (`Root Directory: web`)**
   - **Framework**: Vite (`npm run build`, output `dist/`).
   - **Routing**: `web/vercel.json` excludes `/api` from SPA fallback rewrites.

3. **Local Development (`backend/src/server.js`)**
   - Runs `npm start` (`node src/server.js`), awaits database connectivity + optional Redis adapter init, and binds HTTP + Socket.IO on `PORT` (default `5000`).

---

## 2. Environment Variable Matrix (Names & Scopes Only)

Never commit `.env` files, database passwords, JWT secrets, or Upstash tokens.

### Backend (`Root Directory: backend`)

| Variable Name | Local Dev | Vercel Preview | Vercel Production | Purpose |
|---|---|---|---|---|
| `NODE_ENV` | `development` | `production` (or Vercel default) | `production` | Enables strict production env checks & fail-closed rate limiting |
| `PORT` | Set (e.g. `5000`) | Managed by Vercel | Managed by Vercel | Local HTTP/Socket listen port only |
| `JWT_SECRET` | Local random secret | Unique preview secret (`>= 32` chars) | High-entropy prod secret (`>= 32` chars) | Signs & verifies REST and Socket.IO JWTs |
| `JWT_EXPIRES_IN` | Optional (`7d`) | Optional (`7d`) | Set (`7d`) | JWT expiration window |
| `DATABASE_URL` | Optional (uses `PG*`) | Staging/non-prod DB URL (never prod data) | Supabase Pooler URL (`:6543`, `?sslmode=require`) | PostgreSQL connection string |
| `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` | Local `127.0.0.1` / `chule_digital_local` | Required only if `DATABASE_URL` omitted | Required only if `DATABASE_URL` omitted | Discrete DB parameters |
| `PGSSLROOTCERT` | Unset locally | Optional (`certs/prod-ca-2021.crt`) | `certs/prod-ca-2021.crt` | Supabase CA verification |
| `PGMAX_CONNECTIONS` | Optional (`10`) | Recommended `1`–`2` | Recommended `1`–`2` | Prevents pool exhaustion across concurrent serverless instances |
| `CORS_ORIGIN` | `http://localhost:5173` | Preview web URL(s) | Exact production web origin(s), comma-separated | Wildcard `*` forbidden in `NODE_ENV=production` |
| `WEB_APP_URL` | `http://localhost:5173` | Preview web URL | Exact production web origin | Base URL used when generating invitation links |
| `TRUST_PROXY_HOPS` | Optional (`0`) | Optional (defaults to `1` on Vercel) | Optional (defaults to `1` on Vercel) | Governs Express `trust proxy` when resolving client IP |
| `UPSTASH_REDIS_REST_URL` | Unset (in-memory fallback) | Preview Upstash REST URL | Production Upstash REST URL (`https://...`) | Used by `@upstash/redis` and `@upstash/ratelimit` |
| `UPSTASH_REDIS_REST_TOKEN` | Unset (in-memory fallback) | Preview Upstash REST token | Production Upstash REST token | Auth token for Upstash REST rate limiting |
| `UPSTASH_REDIS_URL` | Optional local Redis / unset | Preview Upstash TLS URL (`rediss://...`) | Production Upstash TLS URL (`rediss://...`) | Used by `ioredis` + `@socket.io/redis-adapter` for cross-instance room emit & remote disconnect |

### Web (`Root Directory: web`)

| Variable Name | Local Dev | Vercel Preview | Vercel Production | Purpose |
|---|---|---|---|---|
| `VITE_API_URL` | `http://localhost:5000/api` | Preview backend `/api` URL | Production backend `/api` URL | REST API base URL |
| `VITE_SOCKET_URL` | `http://localhost:5000` | Preview backend origin | Production backend origin | Socket.IO server origin (`wss://...` via WebSocket transport) |
| `VITE_DISABLE_SOCKET` | Optional (`false`) | Optional (`false`) | Optional (`false`) | Emergency kill-switch to disable client WebSockets |

### Android (`mobile/`)

| Variable / Property | Local Debug Build | Release Build | Purpose |
|---|---|---|---|
| `PRODUCTION_API_URL` (`app/build.gradle.kts`) | Uses debug LAN/emulator preset | Authoritative HTTPS production backend `/api/` URL | Must match deployed backend origin before Play/release distribution |
| `KEYSTORE_PATH`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` | Unused | Set in release build environment | Dynamic release APK signing (never committed) |

---

## 3. Upstash Redis Setup in Vercel Dashboard

1. Open your **Vercel Dashboard → Storage** (or **Integrations → Upstash Redis**) and provision an Upstash Redis database (keep Preview and Production databases separate).
2. Connect the Upstash database to the **Backend** Vercel project for **Preview** and **Production**.
3. Confirm all three Redis variables are present on the Backend Vercel project:
   - `UPSTASH_REDIS_REST_URL`
   - `UPSTASH_REDIS_REST_TOKEN`
   - `UPSTASH_REDIS_URL` (from Upstash Console **TLS/Redis URL**, `rediss://default:<password>@<host>:6379`; if the integration provides `REDIS_URL` or `KV_URL`, `socketService.js` reads those automatically as fallbacks too).
4. Verify **Fluid Compute** is enabled on the Backend project (**Settings → Functions → Fluid Compute**).

---

## 4. Rate-Limiting Policy Summary

All rate limits use `@upstash/ratelimit` sliding-window counters when Upstash REST credentials are configured, keyed by authenticated `user:<id>` for authenticated routes and trusted edge/proxy IP (`getTrustedClientIp`) for unauthenticated routes.

> **Important:** The initial window quotas below are defensive baseline limits selected for a family business workspace (`<= ~100` concurrent members) and are **not production-tuned via load testing**. Adjust via Upstash analytics after rollout.

| Policy | Route Group | Window / Max | Identifier | Failure Behavior (`NODE_ENV=production`) | Rationale |
|---|---|---|---|---|---|
| `login` | `POST /api/auth/login` | `15 m` / `15` | Trusted IP | Fail-closed (`503`) | Throttles credential stuffing without blocking shared household NATs |
| `invitationValidation` | `POST /api/auth/invitations/validate` | `15 m` / `40` | Trusted IP | Fail-closed (`503`) | Stops token probing while allowing copy-paste retries |
| `registration` | `POST /api/auth/register` | `15 m` / `20` | Trusted IP | Fail-closed (`503`) | Prevents automated account-creation floods |
| `passwordChange` | `PATCH /api/auth/me/password` | `15 m` / `5` | `user:<id>` | Fail-closed (`503`) | Limits rapid password-guessing / lockout abuse |
| `profileUpdate` | `PATCH /api/auth/me` | `15 m` / `20` | `user:<id>` | Fail-closed (`503`) | Caps profile spam per member |
| `invitationAdmin` | `POST /admin/accounts/invitations*` | `15 m` / `30` | `user:<id>` | Fail-closed (`503`) | Protects invitation generation/revocation |
| `accountStatusAdmin` | `POST /admin/accounts/members/:id/(suspend\|reactivate)` | `15 m` / `30` | `user:<id>` | Fail-closed (`503`) | Protects status toggles & socket disconnections |
| `accountDeletion` | `DELETE /account-management/members/:id` | `15 m` / `5` | `user:<id>` | Fail-closed (`503`) | Strictly throttles irreversible tombstone deletions |
| `accountReadAdmin` | `GET /admin/accounts/*` | `1 m` / `120` | `user:<id>` | Fail-closed (`503`) | Protects admin audit/member queries |
| `businessMutation` | Orders, Customers, Financial, Notes, Notifications (`POST`/`PUT`/`PATCH`/`DELETE`) | `1 m` / `60` | `user:<id>` | Degraded tight local cap (`min(max, 10)`) | Prevents write floods without hard-failing business entry on transient Redis latency |

**Local development without Redis**: When `NODE_ENV !== "production"` and `UPSTASH_REDIS_REST_*` variables are unset, `rateLimitMiddleware.js` falls back to an in-memory sliding-window store (`LocalSlidingWindowStore`) so local development and automated test suites run without external Upstash credentials. In `NODE_ENV === "production"`, missing or unreachable Upstash Redis fails closed (`HTTP 503`) on all security-critical policies.

---

## 5. Testing Socket.IO Locally and on Vercel Preview

1. **Local Verification (already automated)**:
   - Run `cd backend && npm test` (runs local Socket.IO handshake auth, suspension/deletion rejection, cross-instance `@socket.io/redis-adapter` coordination tests, and rate-limiter fail-closed tests).
   - Start backend locally (`npm start`) and verify WebSocket-only handshake + `GET /api/health` + `GET /api/health/ready`.
2. **Vercel Preview Verification (before production rollout)**:
   - Deploy a non-production Preview build on Vercel linked to a **staging/preview PostgreSQL DB** (never un-migrated Production Supabase) and **Preview Upstash Redis** credentials.
   - Verify `GET https://<preview-backend>/api/health` (`200`) and `GET https://<preview-backend>/api/health/ready` (`200`).
   - Open two browser sessions (or Web + Android pointed at Preview) using a disposable test account; verify:
     - Network tab shows a direct `wss://<preview-backend>/socket.io/?EIO=4&transport=websocket` (`101 Switching Protocols`) with **no** `transport=polling` requests.
     - Creating a notification/order delivers `notification:new` across sessions.
     - Suspending the test account triggers `account:suspended` + immediate disconnect across instances and rejects reconnection.
     - Triggering `POST /api/auth/login` >15 times in 15m returns `429` with `Retry-After` consistently across concurrent Preview requests.
