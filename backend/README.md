# TransitOps Express.js Backend (`backend/`)

REST API and Application Authentication server for **TransitOps – Smart Transport Operations Platform**, backed by **Neon PostgreSQL 17**.

---

## Setup & Local Development

1. **Install dependencies**
   ```bash
   cd backend
   npm install
   ```

2. **Configure environment variables**
   Copy `backend/.env.example` to `backend/.env` (or populate the root `.env`) with:
   - `DATABASE_URL` — Neon **pooled** connection string (`-pooler...neon.tech/neondb?sslmode=verify-full`)
   - `DIRECT_URL` — Neon **direct** connection string for `npm run migrate`
   - `JWT_SECRET` — Strong random signing secret (`>=32` characters in production)
   - `CORS_ORIGIN` — Comma-separated allowed frontend origins (e.g. `http://127.0.0.1:4173`)
   - `PORT` — Default `5000`
   - `RESEND_API_KEY`, `EMAIL_FROM`, `PASSWORD_RESET_BASE_URL` — Optional transactional email config for password reset links

3. **Run database migrations (if needed)**
   ```bash
   npm run migrate
   ```

4. **Start the API server**
   ```bash
   npm run dev     # Watch mode for local development
   npm start       # Standard startup
   ```

5. **Run Verification Checks**
   ```bash
   npm run lint
   npm test
   ```

---

## Authentication & Security Flow

- **Password Compatibility:** Preserves existing `$2a$` bcrypt password hashes migrated from Supabase `auth.users` into `public.users.password_hash` via `bcryptjs`.
- **Server-Side Revocable Sessions:** Every login/signup inserts a row into `public.auth_sessions` (`jti` UUID + expiration) and signs an `HS256` JWT stored in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` in production) and returned for `Authorization: Bearer` clients.
- **CSRF Protection:** Cookie-authenticated mutating requests (`POST`, `PATCH`, `PUT`, `DELETE`) require an `X-CSRF-Token` header matching the `transitops_csrf` cookie.
- **Privilege Escalation Prevention:** `POST /api/v1/auth/signup` enforces `Dispatcher` via PostgreSQL `on_public_user_created` trigger and ignores client-supplied role fields.
- **Transaction-Local Actor Context:** Every actor-scoped operation runs inside `withActorTransaction`, executing `SELECT set_config('app.current_user_id', $1, true)` inside `BEGIN...COMMIT/ROLLBACK` so `public.app_current_user_id()` never leaks across pooled connections.

---

## API Route Summary (`/api/v1`)

| Group | Endpoints | Allowed Roles |
| --- | --- | --- |
| **Health** | `GET /health`, `GET /health/database` | Public |
| **Auth** | `POST /auth/signup`, `/auth/login`, `/auth/forgot-password`, `/auth/reset-password`; `GET /auth/me`; `POST /auth/logout`, `/auth/change-password` | Public / Authenticated |
| **Dashboard & Feed** | `GET /dashboard/summary`, `/activity-logs`, `/notifications`; `PATCH /notifications/read-all` | All 4 roles (logs scoped by role) |
| **Vehicles** | `GET /vehicles`, `/vehicles/:id` | All 4 roles |
| **Vehicles (Write)** | `POST /vehicles`, `PATCH /vehicles/:id`, `POST /vehicles/:id/retire`, `/reactivate` | Manager, Safety Officer, Dispatcher |
| **Vehicles (Delete)** | `DELETE /vehicles/:id` | Manager |
| **Drivers & Safety** | `GET /drivers`, `/drivers/:id`, `POST /drivers`, `PATCH /drivers/:id` | Manager, Safety Officer, Dispatcher |
| **Safety Events** | `POST /drivers/:id/safety-records` | Manager, Safety Officer |
| **Trips & Telemetry** | `GET/POST /trips`, `/trips/:id`, `/dispatch`, `/complete`, `/cancel`; `GET /locations`, `POST /locations/simulate` | Manager, Safety Officer, Dispatcher |
| **Maintenance** | `GET /maintenance`; `POST /maintenance/start`, `/maintenance/:id/complete` | Read: Manager, Safety, Finance; Write: Manager, Safety |
| **Fuel & Expenses** | `GET /finance/overview`, `/trip-options`, `GET/POST/DELETE /finance/fuel`, `/finance/expenses` | Manager, Financial Analyst |
| **Reports** | `GET /reports/analytics`, `/reports/export` | Manager, Financial Analyst |
| **Settings & Users** | `GET/PATCH /settings/profile`; `GET/POST /users`, `PATCH /users/:id/role` | Profile: All; Users: Manager |
| **Geo Proxy** | `POST /geo/geocode`, `POST /geo/route` | Any authenticated active user |

---

## Troubleshooting

- **`503 DATABASE_NOT_CONFIGURED` / `DATABASE_UNREACHABLE`:** Verify `DATABASE_URL` in `.env` uses Neon's pooled host with `?sslmode=verify-full`.
- **`503 EMAIL_DELIVERY_NOT_CONFIGURED` on `/auth/forgot-password`:** Set `RESEND_API_KEY` and `EMAIL_FROM` to enable password reset emails; otherwise reset user passwords via Manager provisioning or database migration.
- **`403 CSRF_VALIDATION_FAILED`:** Include `X-CSRF-Token` matching the `transitops_csrf` cookie when calling mutating endpoints using browser cookies.
