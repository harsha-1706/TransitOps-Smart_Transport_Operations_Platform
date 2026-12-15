# TransitOps – Smart Transport Operations Platform

**Live Production App:** [https://transitops-platform-one.vercel.app](https://transitops-platform-one.vercel.app)

TransitOps is a full-stack, role-based fleet and transport operations platform built with **HTML5, CSS3, Vanilla JavaScript (ES Modules)**, **Supabase PostgreSQL & Auth**, **Row Level Security (RLS)**, **Supabase Edge Functions**, **Leaflet.js + OpenStreetMap**, **Chart.js**, and **Vercel**.

---

## Problem Statement

Logistics and fleet teams relying on spreadsheets and fragmented logs face scheduling conflicts, double-booked vehicles/drivers, missed preventive maintenance, expired driver licenses, inaccurate fuel/expense attribution, and poor financial visibility. TransitOps centralizes the complete transport lifecycle with database-enforced business rules, atomic status transitions, interactive route/fleet maps, and live analytics.

---

## Key Capabilities & Nine Core Modules

1. **Authentication & RBAC (`Manager`, `Safety Officer`, `Dispatcher`, `Financial Analyst`)**
   - Email/password login, self-registration (server-enforced least-privileged `Dispatcher` role), password reset & recovery, persistent sessions, and strict PostgreSQL RLS isolation.
2. **Operations Dashboard**
   - Live database KPIs (`Total`, `Available`, `On Trip`, `In Maintenance`, `Drivers`, `Active/Completed Trips`, `Fleet Utilization %`), region/vehicle-type filters, Chart.js fleet distribution, live activity feed, and interactive Leaflet fleet map.
3. **Vehicle Registry**
   - Full CRUD, unique registration enforcement, capacity/odometer/acquisition tracking, maintenance & telemetry inspection modal, and safe retirement/reactivation.
4. **Drivers & Safety Profiles**
   - Driver registration, unique license validation, automatic license expiry checks, safety scorecard tracking, violation/training event logging (`record_driver_safety_event`), and trip history.
5. **Trip Dispatcher**
   - `Draft` scheduling and immediate `Dispatched` execution with cargo weight validation, expired-license blocking, and PostgreSQL row-level locking (`FOR UPDATE`) + partial unique indexes preventing concurrent double-booking.
   - Interactive Leaflet route preview with Indian city/hub lookup (Nominatim + OSRM estimated routing with offline hub fallback) and clearly labelled simulated GPS pings.
6. **Maintenance Workshop**
   - Category/vendor/cost tracking that atomically moves vehicles to `In Shop` (blocking dispatch) and restores `Available` status upon completion.
7. **Fuel & Expense Management**
   - Fuel logs (type, litres, price/L, auto-calculated total cost, odometer, trip link), operational expenses (tolls, driver allowances, permits, parking), per-vehicle cost & mileage summary.
8. **Reports & Analytics**
   - Date-range and vehicle-scoped analytics via `get_analytics_report`, interactive Chart.js charts (Monthly Revenue vs Operating Expenses, Cost Composition, Vehicle Distance), driver performance, Vehicle ROI, and CSV / Excel (`.xls`) exports.
9. **Settings & User Administration**
   - Profile updates, password change, notification preferences, live RBAC matrix, and Manager-only user provisioning & role management via the `admin-users` Edge Function.

---

## Technology Stack

| Layer | Technology |
| --- | --- |
| Frontend | HTML5, CSS3, Vanilla JavaScript (ES Modules) |
| Maps & Geo | Leaflet.js 1.9.4, OpenStreetMap, Nominatim & OSRM (`geo-route` Edge Function) |
| Charts | Chart.js 4.4.6 |
| Database | Supabase PostgreSQL 17 with RLS, Triggers, Partial Unique Indexes & RPCs |
| Auth & Backend | Supabase Auth + Supabase Edge Functions (`admin-users`, `geo-route`) |
| Hosting | Vercel (Static build via `scripts/build.mjs`) |

---

## Role-Based Access Control (RBAC)

| Module / Capability | Manager | Safety Officer | Dispatcher | Financial Analyst |
| --- | :---: | :---: | :---: | :---: |
| Dashboard | Full | Full | Full | Full |
| Vehicle Registry | Full + Delete | Read / Write | Read / Write | Read-Only |
| Drivers & Safety Profiles | Full | Full + Safety Logs | Read / Write | Denied (RLS) |
| Trip Dispatcher & Telemetry | Full | Full | Full | Denied (RLS) |
| Maintenance Workshop | Full | Full | Denied (RLS) | Read-Only |
| Fuel & Expenses | Full | Denied (RLS) | Denied (RLS) | Full |
| Reports & Analytics | Full | Denied (RLS) | Denied (RLS) | Full |
| Settings & User Management | Full + Provisioning | Personal Settings | Personal Settings | Personal Settings |

---

## Database Schema & Migrations

Version-controlled SQL migrations live in [`supabase/migrations/`](supabase/migrations/):

1. `20261215000100_init_schema.sql` — 13 normalized tables (`profiles`, `user_roles`, `vehicles`, `drivers`, `driver_safety_records`, `trips`, `trip_assignments`, `vehicle_locations`, `maintenance_records`, `fuel_records`, `expense_records`, `notifications`, `activity_logs`), constraints, indexes, and triggers.
2. `20261215000200_auth_rbac_rls.sql` — `handle_new_user()` trigger, `current_user_role()` / `is_manager()` helpers, profile escalation guards, and RLS policies.
3. `20261215000300_business_logic_rpcs.sql` — Transactional RPCs (`create_or_dispatch_trip`, `dispatch_draft_trip`, `complete_trip`, `cancel_trip`, `start_maintenance`, `complete_maintenance`, `record_driver_safety_event`, `record_simulated_location`, `admin_assign_user_role`, `get_dashboard_summary`, `get_finance_trip_options`, `get_analytics_report`).
4. `20261215000400_seed_initial_data.sql` — Idempotent fleet seed data across Indian corridors.

---

## Local Setup & Development

1. **Clone the repository**
   ```bash
   git clone https://github.com/harsha-1706/TransitOps-Smart_Transport_Operations_Platform.git
   cd TransitOps-Smart_Transport_Operations_Platform
   ```

2. **Configure environment variables**
   Copy `.env.example` to `.env` and fill in your Supabase public credentials (never put `SUPABASE_SERVICE_ROLE_KEY` in `.env` for frontend builds):
   ```env
   SUPABASE_URL=https://your-project-ref.supabase.co
   SUPABASE_ANON_KEY=your-supabase-anon-key
   ```

3. **Apply migrations & deploy Edge Functions (Supabase CLI)**
   ```bash
   npx supabase db query --remote=<PROJECT_REF> --file supabase/migrations/20261215000100_init_schema.sql
   npx supabase db query --remote=<PROJECT_REF> --file supabase/migrations/20261215000200_auth_rbac_rls.sql
   npx supabase db query --remote=<PROJECT_REF> --file supabase/migrations/20261215000300_business_logic_rpcs.sql
   npx supabase db query --remote=<PROJECT_REF> --file supabase/migrations/20261215000400_seed_initial_data.sql
   npx supabase functions deploy admin-users --project-ref <PROJECT_REF>
   npx supabase functions deploy geo-route --project-ref <PROJECT_REF>
   ```

4. **Build & run locally**
   ```bash
   npm run dev
   ```
   Open `http://127.0.0.1:4173`.

5. **Run Verification Tests**
   ```bash
   npm run test:ui
   SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... npm run test:db
   ```

---

## Vercel Deployment

1. Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in Vercel Project Environment Variables.
2. Deploy with `vercel.json` (`npm run build` outputs the static bundle to `dist/`).
3. Add your Vercel production URL to **Supabase Authentication → URL Configuration → Site URL & Redirect URLs**.

---

## Screenshots
1. **Login**
   <img width="1920" height="1080" alt="Login" src="https://github.com/user-attachments/assets/0169ba97-6019-41d4-9349-499ced21ea4c" />
2. **Dashboard**
   <img width="1920" height="1080" alt="Dashboard" src="https://github.com/user-attachments/assets/51a0a6f3-29f6-4f63-a8d9-fbdad387b3ab" />
3. **Vehicle Registry**
   <img width="1920" height="1080" alt="Vehicle_Registry" src="https://github.com/user-attachments/assets/be1327dc-1280-4539-9ce1-2ff67db3d7c9" />
4. **Drivers Profile**
   <img width="1920" height="1080" alt="Drivers_profiles" src="https://github.com/user-attachments/assets/45eac5cd-45a8-4723-8825-a4040b0b70b9" />


