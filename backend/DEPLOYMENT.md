# Chule Digital — Vercel & Supabase Production Deployment Guide

This guide documents the production architecture for Chule Digital using:
- **Vercel Functions (Fluid Compute)** for REST APIs and native Socket.IO WebSockets ([backend/index.js](index.js), [backend/api/index.js](api/index.js), [backend/vercel.json](vercel.json))
- **Vercel Static/Vite Hosting** for the React Web client (`web/`)
- **Supabase PostgreSQL** (via pooled connection) for business data, invitation/account state, and **atomic distributed rate limiting** (`public.rate_limit_entries` + `public.consume_rate_limit`)
- **Supabase Realtime** (private Broadcast channel `chule:realtime:bus` via `@supabase/supabase-js`) for cross-instance Socket.IO coordination

---

## 1. Vercel Project Architecture, Realtime & Honest Platform Limits

1. **Backend Vercel Project (`Root Directory: backend`)**
   - **Entry Point**: `api/index.js` re-exports `index.js`, which exports the `http.Server` (`createRealtimeServer()`) without calling `.listen()`.
   - **Fluid Compute**: Explicitly enabled in `backend/vercel.json` (`"fluid": true`) and must remain enabled in **Vercel Project Settings → Functions → Fluid Compute**.
   - **Routing & Rewrite Normalization**: `backend/vercel.json` rewrites `/(.*)` → `/api/index.js?__vercel_path=/$1`, and `normalizeVercelRequestUrl` restores the original `/api/*` or `/socket.io/*` path before Socket.IO or Express inspects `req.url` (preventing Vercel's `Cannot GET /index.js` rewrite error).
   - **Cross-Instance Realtime (`socketService.js`)**: Keeps existing Web (`socket.io-client`) and Android (`io.socket:socket.io-client`) Socket.IO clients unchanged, while replacing Redis Pub/Sub with an authenticated **Supabase Realtime private broadcast bus** (`chule:realtime:bus`, `config: { private: true }`) backed by `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`. Every relayed payload includes a unique `eventId` and `originInstanceId` for bounded TTL deduplication.
   - **Readiness Enforcement (`/api/health/ready`)**: Distinguishes database connectivity, PostgreSQL rate-limit schema readiness (`public.consume_rate_limit`), and Supabase Realtime private-channel readiness. In `NODE_ENV=production`, `/api/health/ready` returns `503` and Socket.IO handshakes reject unless `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` are configured and the private bus channel reaches `SUBSCRIBED`.
   - **WebSocket Lifespan & Serverless Limitations**: Vercel Functions with Fluid Compute still recycle long-lived WebSocket connections when an instance hits its `maxDuration` execution limit or scales down. Both Web (`web/src/services/socket.js`) and Android (`SocketManager.kt`) mitigate this with direct WebSocket transport (`transports: ["websocket"]`, `upgrade: false`), bounded exponential reconnect (`1s`–`15s`, max `10` attempts), fresh JWT re-authentication on every reconnect, and immediate REST notification recovery (`GET /api/notifications/recipient/:recipientId`). Account suspension/deletion is enforced authoritatively in PostgreSQL on every HTTP request and Socket.IO handshake.

2. **Web Vercel Project (`Root Directory: web`)**
   - **Framework**: Vite (`npm run build`, output `dist/`).
   - **Routing**: `web/vercel.json` excludes `/api` from SPA fallback rewrites.

3. **Local Development (`backend/src/server.js`)**
   - Runs `npm start` (`node src/server.js`) against local PostgreSQL 18 (`chule_digital_local`) and runs Socket.IO in explicit `"local"` mode when `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` are unset.

---

## 2. Environment Variable Matrix (Names & Scopes Only)

Never commit `.env` files, database passwords, JWT secrets, or Supabase service-role keys.

### Backend (`Root Directory: backend`)

| Variable Name | Local Dev | Vercel Preview | Vercel Production | Purpose |
|---|---|---|---|---|
| `NODE_ENV` | `development` | `production` | `production` | Enables strict production env validation & Realtime enforcement |
| `PORT` | Set (e.g. `5000`) | Managed by Vercel | Managed by Vercel | Local HTTP/Socket listen port only |
| `JWT_SECRET` | Local random secret | Unique preview secret (`>= 32` chars) | High-entropy prod secret (`>= 32` chars) | Signs & verifies REST and Socket.IO JWTs |
| `JWT_EXPIRES_IN` | Optional (`7d`) | Optional (`7d`) | Set (`7d`) | JWT expiration window |
| `DATABASE_URL` | Optional (uses `PG*`) | **Preview** Supabase Pooler URL (`:6543`, `?sslmode=require`) | **Production** Supabase Pooler URL (`:6543`, `?sslmode=require`) | PostgreSQL business + rate-limiting storage |
| `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` | Local `127.0.0.1` / `chule_digital_local` | Required only if `DATABASE_URL` omitted | Required only if `DATABASE_URL` omitted | Discrete DB parameters |
| `PGSSLROOTCERT` | Unset locally | Optional (`certs/prod-ca-2021.crt`) | `certs/prod-ca-2021.crt` | Supabase CA verification |
| `PGMAX_CONNECTIONS` | Optional (`10`) | Recommended `1`–`2` | Recommended `1`–`2` | Prevents pool exhaustion across serverless instances |
| `SUPABASE_URL` | Optional / unset locally | **Preview** Supabase Project URL (`https://<preview-ref>.supabase.co`) | **Production** Supabase Project URL (`https://<prod-ref>.supabase.co`) | Server-side Supabase Realtime private bus URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Optional / unset locally | **Preview** Service Role Key | **Production** Service Role Key | Server-only authorization for private broadcast bus (`schule:realtime:bus`) |
| `CORS_ORIGIN` | `http://localhost:5173` | Preview web URL(s) | Exact production web origin(s), comma-separated | Wildcard `*` forbidden in `NODE_ENV=production` |
| `WEB_APP_URL` | `http://localhost:5173` | Preview web URL | Exact production web origin | Base URL used when generating invitation links |
| `TRUST_PROXY_HOPS` | Optional (`0`) | Optional (defaults to `1` on Vercel) | Optional (defaults to `1` on Vercel) | Express `trust proxy` depth for trusted IP rate limits |

### Web (`Root Directory: web`)

| Variable Name | Local Dev | Vercel Preview | Vercel Production | Purpose |
|---|---|---|---|---|
| `VITE_API_URL` | `http://localhost:5000/api` | Preview backend `/api` URL | Production backend `/api` URL | REST API base URL |
| `VITE_SOCKET_URL` | `http://localhost:5000` | Preview backend origin | Production backend origin | Socket.IO server origin (`wss://...`) |
| `VITE_DISABLE_SOCKET` | Optional (`false`) | Optional (`false`) | Optional (`false`) | Emergency kill-switch to disable client WebSockets |

### Android (`mobile/`)

| Variable / Property | Local Debug Build | Release Build | Purpose |
|---|---|---|---|
| `PRODUCTION_API_URL` (`app/build.gradle.kts`) | Uses debug LAN/emulator preset | Authoritative HTTPS backend `/api/` URL | Can be overridden for Preview QA via `-PCHULE_PRODUCTION_API_URL=...` |
| `KEYSTORE_PATH`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` | Unused | Set in release build environment | Dynamic release APK/AAB signing (never committed) |

---

## 3. Supabase & Vercel Preview Setup Checklist

1. Ensure the Preview Supabase project is completely separate from Production (`cygayxvlclhsjamomkoi`).
2. Apply `database/postgresql/migrations/supabase_preview_or_prod/20261218_01_add_postgres_rate_limiting.sql` to the **Preview** Supabase database after running the read-only precheck (`20261218_00_precheck_rate_limit_and_realtime.sql`).
3. Confirm all **Preview** backend variables (`NODE_ENV`, `JWT_SECRET`, `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `CORS_ORIGIN`, `WEB_APP_URL`, `PGMAX_CONNECTIONS=2`) are configured under **Vercel → `chule-digita-backend` → Settings → Environment Variables → Preview**.
4. Verify **Fluid Compute** is enabled on **Vercel → `chule-digita-backend` → Settings → Functions**.
5. Set `VITE_API_URL` and `VITE_SOCKET_URL` to the Preview backend URL under **Vercel → `chule-digtal` (Web) → Settings → Environment Variables → Preview**.

---

## 4. Rate-Limiting Policy Summary

All rate limits execute atomically in PostgreSQL via `public.consume_rate_limit(key, max, window_ms)` (with `INSERT ... ON CONFLICT DO UPDATE` row locking and bounded expired-row cleanup), keyed by `user:<id>` for authenticated routes and trusted IP (`getTrustedClientIp`) for unauthenticated routes.

| Policy | Route Group | Window / Max | Identifier | Failure Behavior | Rationale |
|---|---|---|---|---|---|
| `login` | `POST /api/auth/login` | `15 m` / `15` | Trusted IP | Fail-closed (`503`) | Throttles credential stuffing without blocking shared NATs |
| `invitationValidation` | `POST /api/auth/invitations/validate` | `15 m` / `40` | Trusted IP | Fail-closed (`503`) | Stops token probing while allowing copy-paste retries |
| `registration` | `POST /api/auth/register` | `15 m` / `20` | Trusted IP | Fail-closed (`503`) | Prevents automated account-creation floods |
| `passwordChange` | `PATCH /api/auth/me/password` | `15 m` / `5` | `user:<id>` | Fail-closed (`503`) | Limits rapid password-guessing / lockout abuse |
| `profileUpdate` | `PATCH /api/auth/me` | `15 m` / `20` | `user:<id>` | Fail-closed (`503`) | Caps profile spam per member |
| `invitationAdmin` | `POST /admin/accounts/invitations*` | `15 m` / `30` | `user:<id>` | Fail-closed (`503`) | Protects invitation generation/revocation |
| `accountStatusAdmin` | `POST /admin/accounts/members/:id/(suspend\|reactivate)` | `15 m` / `30` | `user:<id>` | Fail-closed (`503`) | Protects status toggles & socket disconnections |
| `accountDeletion` | `DELETE /account-management/members/:id` | `15 m` / `5` | `user:<id>` | Fail-closed (`503`) | Strictly throttles irreversible tombstone deletions |
| `accountReadAdmin` | `GET /admin/accounts/*` | `1 m` / `120` | `user:<id>` | Fail-closed (`503`) | Protects admin audit/member queries |
| `businessMutation` | Orders, Customers, Financial, Notes, Notifications (`POST`/`PUT`/`PATCH`/`DELETE`) | `1 m` / `60` | `user:<id>` | Degraded local cap (`min(max, 10)`) | Caps bursts if rate-limit RPC transiently errors |
