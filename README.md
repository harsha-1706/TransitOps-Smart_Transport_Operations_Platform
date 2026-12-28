# TransitOps – Smart Transport Operations Platform

**Production URL:** [https://transitops-platform-one.vercel.app](https://transitops-platform-one.vercel.app)  
**Active Migration Branch:** `migrate/supabase-to-neon` (Express API + Neon PostgreSQL 17 + Vercel Serverless)

TransitOps is a full-stack, role-based fleet and transport operations platform built with **HTML5, CSS3, Vanilla JavaScript (ES Modules)**, **Node.js + Express**, **Neon PostgreSQL**, **Leaflet.js + OpenStreetMap**, **Chart.js**, and **Vercel**.

---

## 1. Project Overview

Logistics and fleet teams relying on spreadsheets and fragmented logs face scheduling conflicts, double-booked vehicles or drivers, missed preventive maintenance, expired driver licenses, inaccurate fuel/expense attribution, and poor financial visibility. TransitOps centralizes the complete transport operations lifecycle with transactional database constraints, server-side Role-Based Access Control (RBAC), interactive route/fleet visualization, and financial analytics.

> [!NOTE]
> The Express + Neon architecture documented here is currently implemented on the `migrate/supabase-to-neon` branch. Production cutover on `main` / `https://transitops-platform-one.vercel.app` remains pending final browser visual verification, environment variable configuration, and release approval.

---

## 2. Features

1. **Authentication & Session Security**
   - Email/password login, self-registration (enforced least-privilege `Dispatcher` role), logout with server-side session revocation, password change, token-based password reset completion (`#reset-token=...`), inactive account enforcement, and session restoration across page reloads.
2. **Operations Dashboard**
   - Database-driven KPIs (`Total`, `Available`, `On Trip`, `Under Maintenance`, `Drivers`, `Active/Completed Trips`, `Fleet Utilization %`), region and vehicle-type filters, Chart.js fleet distribution, live activity feed, and interactive Leaflet fleet map.
3. **Vehicle Fleet Management**
   - Registration, editing, unique registration validation, capacity/odometer/acquisition tracking, maintenance & telemetry history modal, retire/reactivate lifecycle controls, and Manager-only delete (protected by referential integrity).
4. **Driver Management & Safety Records**
   - Driver registration and editing, unique license enforcement, automatic license expiry warnings (`Expired` / `Expiring Soon`), safety scorecards, violation/incident/training event logging (`record_driver_safety_event`), and driver trip history.
5. **Trip Dispatcher**
   - `Draft` scheduling and immediate `Dispatched` execution with cargo-weight-vs-capacity validation, expired-license checks, PostgreSQL row locks (`FOR UPDATE`), and partial unique active assignment indexes preventing concurrent double-booking.
6. **Simulated GPS Tracking & Route Services**
   - Server-proxied Indian city/hub geocoding (Nominatim, Photon, Open-Meteo, plus curated `INDIAN_HUBS` fallback) and OSRM / Haversine estimated routing, paired with explicitly labelled **Simulated GPS Mode** checkpoints and trails.
7. **Maintenance Workshop**
   - Preventive/repair workflow that atomically moves vehicles to `In Shop` (blocking dispatch) and restores `Available` status upon completion when no active repairs remain.
8. **Fuel & Operational Expenses**
   - Fuel entries (type, litres, rate/L, server-calculated total cost, odometer, trip association) and operational expenses (tolls, driver allowances, permits, parking) with per-vehicle mileage and expenditure summaries.
9. **Reports & Analytics**
   - Date-range and vehicle-filtered analytics (`get_analytics_report`), Monthly Revenue vs Operational Expenses, Cost Composition, Vehicle Distance charts, driver safety/distance performance, Vehicle ROI ledger, and CSV / Excel (`.xls`) export.
10. **Notifications, Activity Logs & Settings**
    - Role-scoped notification popover with mark-all-read, audit trail logs, personal profile & notification preference updates, live RBAC permission matrix, and Manager-only user provisioning, role assignment, and account activation/deactivation.

---

## 3. Technology Stack

| Layer | Technology |
| --- | --- |
| Frontend | HTML5, CSS3, Vanilla JavaScript (ES Modules) |
| Maps & Visualization | Leaflet.js 1.9.4, OpenStreetMap tiles, Chart.js 4.4.6 |
| Backend API | Node.js (>= 18), Express 4.21, `helmet`, `cors`, `cookie-parser`, `express-rate-limit` |
| Auth & Crypto | `bcryptjs` (`$2a$` / `$2b$` password verification & hashing), `jsonwebtoken` (HS256), double-submit CSRF |
| Database | Neon PostgreSQL 17 (`pg` 8.23 pooler + direct migrations, PL/pgSQL triggers & functions) |
| Hosting & Serverless | Vercel Static Output (`dist/`) + Node Serverless Function (`api/index.js`) |
| Testing | Node built-in test runner (`node --test`), `node --check`, custom lint & Neon integration/proxy E2E scripts |

---

## 4. Architecture

Active execution on `migrate/supabase-to-neon` follows a strict three-tier model:

**Browser Frontend → Express REST API (`/api/v1/*`) → Neon PostgreSQL**

```mermaid
flowchart LR
    Browser["Browser Frontend (HTML5 / CSS3 / ES Modules + Leaflet + Chart.js)"]
    Proxy["Same-Origin Router (scripts/dev-server.mjs locally | vercel.json rewrites on Vercel)"]
    API["Express API (backend/src/server.js locally | api/index.js on Vercel)"]
    AuthMW["Auth, HttpOnly Cookie + Double-Submit CSRF + RBAC Middleware"]
    Neon["Neon PostgreSQL 17 (Pooled DATABASE_URL + app.current_user_id tx context)"]
    Legacy["Legacy Supabase Project (Retained read-only recovery source; not used by frontend)"]

    Browser -->|"/api/v1/* + Cookies + X-CSRF-Token"| Proxy
    Proxy --> API
    API --> AuthMW
    AuthMW -->|"BEGIN + set_config('app.current_user_id', uid, true)"| Neon
    Legacy -.->|"Phase 3 snapshot source only"| Neon
```

- **Authentication & Sessions:** Login (`POST /api/v1/auth/login`) and signup (`POST /api/v1/auth/signup`) issue a signed JWT stored in an `HttpOnly` cookie (`transitops_session`) backed by a server-side session row in `public.auth_sessions` so logouts and account deactivations revoke sessions immediately. Browser JavaScript never reads `transitops_session` and stores zero tokens or passwords in `localStorage` or `sessionStorage`.
- **CSRF Protection:** State-changing requests (`POST`, `PATCH`, `PUT`, `DELETE`) using cookie authentication require a matching `X-CSRF-Token` header paired with the `transitops_csrf` double-submit cookie.
- **Actor Context Isolation:** Every mutating database transaction binds `set_config('app.current_user_id', actorId, true)` inside `BEGIN ... COMMIT` via `withActorTransaction`, ensuring transaction-scoped audit logging without connection-pool bleed.
- **Legacy Supabase Infrastructure:** The original `supabase/` folder and Supabase project are retained strictly as an untouched recovery reference while the Neon migration is finalized; active frontend code communicates exclusively with `/api/v1`.

---

## 5. Repository Structure

```text
├── api/
│   └── index.js                       # Vercel serverless handler wrapping Express app without listener
├── backend/
│   ├── scripts/lint.mjs               # Backend syntax & secret/safety linter
│   ├── src/
│   │   ├── config/                    # Env parsing (env.js) and Neon pg.Pool config (db.js)
│   │   ├── db/                        # Transaction actor helper (tx.js) & SQL CLI migrator (migrate.js)
│   │   ├── middleware/                # Session JWT/DB auth, CSRF, rate limits, error handler
│   │   ├── routes/                    # healthRoutes.js, authRoutes.js, fleetRoutes.js
│   │   ├── services/                  # authService.js, fleetService.js, geoService.js
│   │   ├── utils/                     # errors.js, validators.js
│   │   ├── app.js                     # Shared Express app factory (used by local server & api/index.js)
│   │   └── server.js                  # Standalone Node HTTP entrypoint for local development
│   ├── tests/                         # unit.test.js, integration.neon.test.js, vercel_adapter.test.js
│   ├── .env.example
│   ├── package.json
│   └── README.md
├── database/
│   └── migrations/
│       ├── 001_neon_core_schema.sql
│       ├── 002_neon_auth_context_and_functions.sql
│       └── 003_neon_sessions.sql
├── js/
│   ├── modules/                       # auth, dashboard, vehicles, drivers, trips, maintenance, finance, reports, settings
│   ├── apiClient.js                   # Centralized fetch + cookie/CSRF client
│   ├── app.js                         # Navigation shell, auth state, notifications popover
│   ├── charts.js / map.js / geo.js    # Chart.js, Leaflet map, /api/v1/geo wrappers
│   ├── config.js / env.example.js     # API_BASE_URL configuration
│   ├── permissions.js / utils.js      # Frontend RBAC matrix & formatting/modal helpers
├── scripts/
│   ├── build.mjs                      # Generates js/env.js & copies static assets into dist/
│   └── dev-server.mjs                 # Serves dist/ on :4173 and proxies /api/* -> BACKEND_URL
├── tests/
│   ├── verify_frontend_smoke.mjs      # Syntax, dist/ build, secret scan, RBAC, HTTP smoke test
│   ├── verify_api_client.test.js      # API client, CSRF, date utils & ES module import tests
│   ├── verify_supabase_e2e.mjs        # Legacy pre-migration Supabase verification script
│   └── verify_edge_functions.mjs      # Legacy pre-migration Edge Function script
├── supabase/                          # Legacy Supabase migrations & Deno Edge Functions (reference only)
├── backups/                           # Gitignored local database recovery archive (never committed)
├── .env.example
├── index.html
├── Login.html
├── package.json
└── vercel.json
```

---

## 6. Local Setup

### Prerequisites
- **Node.js** `>= 18.0.0` (verified on Node.js 24)
- Access to a **Neon PostgreSQL 17** database (or compatible PostgreSQL instance)

### Steps
1. **Clone the repository**
   ```bash
   git clone https://github.com/harsha-1706/TransitOps-Smart_Transport_Operations_Platform.git
   cd TransitOps-Smart_Transport_Operations_Platform
   git checkout migrate/supabase-to-neon
   ```

2. **Install root and backend dependencies**
   ```bash
   npm install
   npm --prefix backend install
   ```

3. **Configure environment variables**
   Copy `.env.example` to `.env` (and optionally `backend/.env` from `backend/.env.example`) and set real Neon connection URLs plus a strong random `JWT_SECRET` (minimum 16 chars in development, 32+ chars in production):
   ```bash
   cp .env.example .env
   ```

4. **Apply Neon PostgreSQL migrations (if provisioning a fresh database)**
   ```bash
   npm --prefix backend run migrate
   ```
   > If migrating an existing dataset from Supabase, import the preserved dataset before adding incremental migrations.

5. **Start the Express API backend (Terminal 1)**
   ```bash
   npm --prefix backend run dev
   ```
   *(Listens on `http://127.0.0.1:5000` by default.)*

6. **Build the frontend & start the local proxy dev server (Terminal 2)**
   ```bash
   npm run dev
   ```
   Open `http://127.0.0.1:4173`. Requests to `/api/*` are proxied same-origin to `BACKEND_URL` (`http://127.0.0.1:5000`).

---

## 7. Environment Variables

See [`.env.example`](.env.example) and [`backend/.env.example`](backend/.env.example) for templates. Never commit `.env` or real secrets.

| Variable | Scope | Required | Description / Placeholder |
| --- | --- | :---: | --- |
| `DATABASE_URL` | Backend | Yes | Pooled Neon connection URL (`postgresql://neondb_owner:REPLACE_PASSWORD@ep-example-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=verify-full`) |
| `DIRECT_URL` | Migrations | Recommended | Direct non-pooled Neon URL for `npm --prefix backend run migrate` |
| `JWT_SECRET` | Backend | Yes | Random HMAC signing secret (>= 16 chars dev, >= 32 chars production) |
| `JWT_EXPIRES_IN` | Backend | No | Session JWT lifetime (default `12h`) |
| `NODE_ENV` | Backend | No | `development`, `test`, or `production` (default `development`) |
| `PORT` | Local Server | No | Standalone Express port (default `5000`) |
| `CORS_ORIGIN` | Backend | No | Comma-separated trusted cross-origins (default local ports; same-origin requests also permitted via host check) |
| `COOKIE_NAME` | Backend | No | HttpOnly session cookie name (default `transitops_session`) |
| `CSRF_COOKIE_NAME` | Backend | No | Readable CSRF cookie name (default `transitops_csrf`) |
| `COOKIE_SECURE` | Backend | No | `true` in HTTPS production, `false` for local HTTP (`127.0.0.1`) |
| `COOKIE_SAME_SITE` | Backend | No | Cookie `SameSite` policy (`lax`, `strict`, or `none`; default `lax`) |
| `API_BASE_URL` | Frontend Build | No | Injected into `js/env.js` by `scripts/build.mjs` (default `/api/v1`) |
| `BACKEND_URL` | Local Dev Proxy | No | Upstream backend URL for `scripts/dev-server.mjs` (default `http://127.0.0.1:5000`) |
| `PASSWORD_RESET_BASE_URL` | Backend | No | Base URL for reset links (defaults to Vercel host on Vercel or `http://127.0.0.1:4173` locally) |
| `RESEND_API_KEY` | Backend | Optional | Resend API key for password reset emails; when omitted, `/api/v1/auth/forgot-password` returns `503` |
| `EMAIL_FROM` | Backend | Optional | Verified sender address required alongside `RESEND_API_KEY` |

---

## 8. Authentication and Roles

TransitOps enforces permissions both in backend Express route middleware (`requireAuth`, `requireRole`, `requireManager`) and in UI navigation/controls:

| Module / Action Group | Manager | Safety Officer | Dispatcher | Financial Analyst |
| --- | :---: | :---: | :---: | :---: |
| Operations Dashboard (`GET /dashboard/summary`, `/activity-logs`) | Full | Full | Full | Full |
| Vehicle Registry (`GET /vehicles*` / `POST`, `PATCH`, retire/reactivate) | Full + Delete | Read / Write | Read / Write | Read-Only |
| Drivers & Safety (`GET`, `POST`, `PATCH /drivers*`, `/safety-records`) | Full | Full + Safety Events | Driver CRUD (No Safety Logs) | Denied (`403`) |
| Trip Dispatcher & Telemetry (`/trips*`, `/locations*`) | Full | Full | Full | Denied (`403`) |
| Maintenance Workshop (`/maintenance*`) | Full | Full | Denied (`403`) | Read-Only |
| Fuel & Operational Expenses (`/finance/*`) | Full | Denied (`403`) | Denied (`403`) | Full |
| Reports & Analytics (`/reports/analytics`, `/reports/export`) | Full | Denied (`403`) | Denied (`403`) | Full |
| Profile Settings & Password (`/settings/profile`, `/auth/change-password`) | Own Profile | Own Profile | Own Profile | Own Profile |
| User Provisioning & Role Assignment (`/users`, `/users/:id/role`) | Full | Denied (`403`) | Denied (`403`) | Denied (`403`) |

- Self-registration (`POST /api/v1/auth/signup`) always assigns the `Dispatcher` role and ignores any client-supplied role parameter.
- Existing migrated **Manager** and **Dispatcher** accounts preserve their original UUIDs, roles, and `$2a$` bcrypt password hashes.
- A database safeguard prevents demoting or deactivating the last active `Manager`.

---

## 9. API Documentation (`/api/v1`)

All protected routes require an active `transitops_session` cookie (or `Authorization: Bearer` token) plus `X-CSRF-Token` on cookie-authenticated mutations.

- **Health:** `GET /api/v1/health`, `GET /api/v1/health/database`
- **Auth:** `POST /api/v1/auth/signup`, `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me`, `POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/reset-password`, `POST /api/v1/auth/change-password`
- **Dashboard, Logs & Notifications:** `GET /api/v1/dashboard/summary`, `GET /api/v1/activity-logs`, `GET /api/v1/notifications`, `PATCH /api/v1/notifications/read-all`
- **Vehicles:** `GET /api/v1/vehicles`, `GET /api/v1/vehicles/:id`, `POST /api/v1/vehicles`, `PATCH /api/v1/vehicles/:id`, `POST /api/v1/vehicles/:id/retire`, `POST /api/v1/vehicles/:id/reactivate`, `DELETE /api/v1/vehicles/:id`
- **Drivers & Safety:** `GET /api/v1/drivers`, `GET /api/v1/drivers/:id`, `POST /api/v1/drivers`, `PATCH /api/v1/drivers/:id`, `POST /api/v1/drivers/:id/safety-records`
- **Trips & Simulated Telemetry:** `GET /api/v1/trips`, `GET /api/v1/trips/:id`, `POST /api/v1/trips`, `POST /api/v1/trips/:id/dispatch`, `POST /api/v1/trips/:id/complete`, `POST /api/v1/trips/:id/cancel`, `GET /api/v1/locations`, `POST /api/v1/locations/simulate`
- **Maintenance:** `GET /api/v1/maintenance`, `POST /api/v1/maintenance/start`, `POST /api/v1/maintenance/:id/complete`
- **Finance:** `GET /api/v1/finance/overview`, `GET /api/v1/finance/trip-options`, `GET /api/v1/finance/fuel`, `POST /api/v1/finance/fuel`, `DELETE /api/v1/finance/fuel/:id`, `GET /api/v1/finance/expenses`, `POST /api/v1/finance/expenses`, `DELETE /api/v1/finance/expenses/:id`
- **Reports:** `GET /api/v1/reports/analytics`, `GET /api/v1/reports/export`
- **Settings & Users:** `GET /api/v1/settings/profile`, `PATCH /api/v1/settings/profile`, `GET /api/v1/users`, `POST /api/v1/users`, `PATCH /api/v1/users/:id/role`
- **Geo Proxy:** `POST /api/v1/geo/geocode`, `POST /api/v1/geo/route`

---

## 10. Testing

| Check | Command | Purpose |
| --- | --- | --- |
| Frontend smoke & API client tests | `npm run test:ui` | Checks syntax (`api/`, `js/`, `scripts/`), builds `dist/`, scans for secrets/legacy SDK removal, validates RBAC matrix, serves static HTTP, runs API client/date/import unit tests |
| API client unit tests only | `npm run test:client` | Runs `tests/verify_api_client.test.js` |
| Backend lint | `npm --prefix backend run lint` | Checks syntax and static safety across `backend/` |
| Backend unit, Neon & Vercel adapter suite | `npm --prefix backend test` | Runs `unit.test.js`, `integration.neon.test.js`, and `vercel_adapter.test.js` (requires `DATABASE_URL` in `.env` for live Neon tests) |
| Production build | `npm run build` | Generates `js/env.js` and compiles static output to `dist/` |

*(Legacy pre-migration scripts `npm run test:db` and `npm run test:functions` target the legacy Supabase reference project and remain archived for reference.)*

---

## 11. Deployment

- **Local Development:** `npm --prefix backend run dev` (Express on `:5000`) + `npm run dev` (static `dist/` + `/api/*` reverse proxy on `:4173`).
- **Vercel Preview Deployment:** Vercel runs `npm install` at repo root, builds static frontend assets to `dist/` via `npm run build`, bundles [`api/index.js`](api/index.js) (plus `backend/src/**`) as a Node serverless function, and rewrites `/api/(.*)` requests via [`vercel.json`](vercel.json) with `Cache-Control: no-store`. Preview deployments require Neon and auth env vars configured in Vercel Preview settings (`DATABASE_URL`, `JWT_SECRET`, `COOKIE_SECURE=true`, etc.).
- **Production Deployment ([https://transitops-platform-one.vercel.app](https://transitops-platform-one.vercel.app)):** Production has **not** yet been cut over to Neon/Express; cutover requires configuring production environment variables in Vercel without disrupting existing settings, completing live browser QA on a preview deployment, approving merge to `main`, and deploying.

---

## 12. Migration and Branch Workflow

- **`main`:** Synchronized pre-migration project baseline (`origin/main`) corresponding to the existing production baseline.
- **`migrate/supabase-to-neon`:** Active migration branch containing Phase 1–6 Neon schema migrations (`database/migrations/`), Express backend (`backend/`), frontend API refactoring (`js/`), and Vercel serverless integration (`api/index.js`, `vercel.json`).
- **Release Gate:** Changes on `migrate/supabase-to-neon` remain unreleased to production until live browser verification, environment setup, and explicit maintainer approval for PR/merge to `main` and Vercel deployment.
- **Database Sources:** The original Supabase project remains preserved as an intact recovery reference while Neon PostgreSQL (`neondb`) is the target database for the migrated stack.

---

## 13. Known Limitations

- **Password Reset Email Delivery:** `POST /api/v1/auth/forgot-password` returns HTTP `503` (`EMAIL_DELIVERY_NOT_CONFIGURED`) until `RESEND_API_KEY` and `EMAIL_FROM` are configured with a verified sender domain. Token completion via `POST /api/v1/auth/reset-password` works end-to-end when supplied a valid reset token.
- **Live Browser Visual QA:** Automated HTTP/proxy/serverless E2E suites passed, but interactive Chrome visual verification (rendered Leaflet tiles, Chart.js canvas painting, responsive layout, and live modal clicks) remains pending on an environment with Chrome DevTools enabled.
- **Simulated GPS Telemetry & Routing:** Vehicle map positions use clearly labelled simulated GPS checkpoints stored in `public.vehicle_locations`, and route estimates use OSRM public routing or Haversine approximation (no live traffic or hardware telematics stream).

---

## 14. Project Credits, Screenshots & Acknowledgements

- **Author:** Harsha ([harsha-1706](https://github.com/harsha-1706)) — Originally built during Odoo Hackathon 2026 and modernized into a production-grade full-stack portfolio platform.
- **License:** [MIT License](LICENSE)
- **Open-Source Ecosystem:** Built with [Express](https://expressjs.com/), [node-postgres (`pg`)](https://node-postgres.com/), [Neon](https://neon.tech/), [Leaflet](https://leafletjs.com/), [OpenStreetMap](https://www.openstreetmap.org/), [OSRM](https://project-osrm.org/), [Chart.js](https://www.chartjs.org/), and [Vercel](https://vercel.com/).

### Screenshots
1. **Login**
   <img width="1920" height="1080" alt="Login" src="https://github.com/user-attachments/assets/0169ba97-6019-41d4-9349-99ced21ea4c" />
2. **Dashboard**
   <img width="1920" height="1080" alt="Dashboard" src="https://github.com/user-attachments/assets/51a0a6f3-29f6-4f63-a8d9-fbdad387b3ab" />
3. **Vehicle Registry**
   <img width="1920" height="1080" alt="Vehicle_Registry" src="https://github.com/user-attachments/assets/be1327dc-1280-4539-9ce1-2ff67db3d7c9" />
4. **Drivers Profile**
   <img width="1920" height="1080" alt="Drivers_profiles" src="https://github.com/user-attachments/assets/45eac5cd-45a8-420e-a825-a4040b0b70b9" />
