import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { loadDotenvFiles, loadEnv } from '../src/config/env.js';
import { closeDbPool, createDbPool } from '../src/config/db.js';
import { createApp } from '../src/app.js';

loadDotenvFiles();
const rawDbUrl = process.env.DATABASE_URL;
const skipReason = !rawDbUrl ? 'DATABASE_URL not configured' : false;

const tag = Date.now().toString(36);
let pool = null;
let server = null;
let baseUrl = '';
let sentMail = [];

const createdUserIds = [];
const cleanup = { vehicles: [], drivers: [], trips: [], maint: [], fuels: [], expenses: [] };

let baselineCounts = {};

async function captureCounts() {
  const tables = ['vehicles', 'drivers', 'trips', 'maintenance_records', 'fuel_records', 'expense_records', 'notifications'];
  const out = {};
  for (const t of tables) {
    const r = await pool.query(`SELECT count(*)::int AS cnt FROM public.${t}`);
    out[t] = r.rows[0].cnt;
  }
  return out;
}

async function api(path, { method = 'GET', token = null, cookie = null, csrf = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;

  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, data: json };
}

before(async () => {
  if (skipReason) return;
  const config = loadEnv(
    {
      ...process.env,
      NODE_ENV: 'test',
      JWT_SECRET: process.env.JWT_SECRET || 'neon-integration-test-secret-key-2026',
      CORS_ORIGIN: 'http://127.0.0.1:4173',
    },
    { requireDatabase: true, requireJwtSecret: true },
  );
  pool = createDbPool(config);
  baselineCounts = await captureCounts();

  const app = createApp(config, {
    pool,
    mailerHook: async (info) => {
      sentMail.push(info);
    },
    rateLimits: { authMax: 200, resetMax: 50, geoMax: 100 },
  });

  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

after(async () => {
  if (skipReason) return;
  try {
    for (const id of cleanup.expenses) await pool.query('DELETE FROM public.expense_records WHERE id = $1', [id]);
    for (const id of cleanup.fuels) await pool.query('DELETE FROM public.fuel_records WHERE id = $1', [id]);
    for (const id of cleanup.maint) await pool.query('DELETE FROM public.maintenance_records WHERE id = $1', [id]);
    for (const id of cleanup.trips) await pool.query('DELETE FROM public.trips WHERE id = $1', [id]);
    for (const id of cleanup.drivers) await pool.query('DELETE FROM public.drivers WHERE id = $1', [id]);
    for (const id of cleanup.vehicles) await pool.query('DELETE FROM public.vehicles WHERE id = $1', [id]);
    if (createdUserIds.length) {
      await pool.query('DELETE FROM public.activity_logs WHERE actor_id = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM public.notifications WHERE entity_id = ANY($1::uuid[])', [
        [...cleanup.maint, ...cleanup.drivers],
      ]);
      await pool.query('DELETE FROM public.users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    // Restore trip_code_seq if test trips incremented it
    await pool.query(`SELECT setval('public.trip_code_seq', 1002, true)`);

    const finalCounts = await captureCounts();
    assert.deepEqual(finalCounts, baselineCounts, 'Migrated historical database counts must remain intact!');
  } finally {
    if (server) server.close();
    await closeDbPool(pool);
  }
});

test('Migrated Neon users retain valid bcrypt hashes & roles without modification', { skip: skipReason }, async () => {
  const { rows } = await pool.query(`
    SELECT u.id, u.password_hash, ur.role, p.is_active
    FROM public.users u
    JOIN public.profiles p ON p.id = u.id
    JOIN public.user_roles ur ON ur.user_id = u.id
  `);
  assert.ok(rows.length >= 2);
  for (const r of rows) {
    assert.ok(r.password_hash.startsWith('$2a$') || r.password_hash.startsWith('$2b$'));
    // Verify bcryptjs can evaluate migrated Supabase hashes natively
    const check = await bcrypt.compare('definitely-wrong-password', r.password_hash);
    assert.equal(check, false);
  }
  const roles = rows.map((r) => r.role);
  assert.ok(roles.includes('Manager'));
  assert.ok(roles.includes('Dispatcher'));
});

test('Health endpoints report healthy Neon connection', { skip: skipReason }, async () => {
  const h = await api('/health');
  assert.equal(h.status, 200);
  assert.equal(h.data.ok, true);

  const db = await api('/health/database');
  assert.equal(db.status, 200);
  assert.equal(db.data.data.database, 'neondb');
  assert.ok(db.data.data.vehicles_count >= 6);
});

test('Full Auth, CSRF, Password Reset, RBAC, Concurrency & Business Rules E2E on Neon', { skip: skipReason }, async () => {
  // 1. Self-signup enforces Dispatcher regardless of injected role
  const selfEmail = `e2e_disp_${tag}@transitops.test`;
  const signup = await api('/auth/signup', {
    method: 'POST',
    body: { email: selfEmail, password: 'Password#2026', full_name: 'E2E Self Signup', role: 'Manager' },
  });
  assert.equal(signup.status, 201);
  assert.equal(signup.data.data.role, 'Dispatcher');
  assert.equal(signup.data.data.user.password_hash, undefined);
  const dispId = signup.data.data.user.id;
  createdUserIds.push(dispId);

  // Extract HttpOnly session cookie & CSRF cookie
  const rawSetCookie = signup.headers.get('set-cookie') || '';
  const sessMatch = rawSetCookie.match(/transitops_session=([^;]+)/);
  const csrfMatch = rawSetCookie.match(/transitops_csrf=([^;]+)/);
  assert.ok(sessMatch && csrfMatch, 'Auth cookies must be set');
  const cookieHeader = `transitops_session=${sessMatch[1]}; transitops_csrf=${csrfMatch[1]}`;

  // Cookie mutation without CSRF header must fail 403
  const csrfFail = await api('/settings/profile', {
    method: 'PATCH',
    cookie: cookieHeader,
    body: { full_name: 'CSRF Blocked' },
  });
  assert.equal(csrfFail.status, 403);
  assert.equal(csrfFail.data.error.code, 'CSRF_VALIDATION_FAILED');

  // Cookie mutation WITH CSRF header succeeds
  const csrfOk = await api('/settings/profile', {
    method: 'PATCH',
    cookie: cookieHeader,
    csrf: csrfMatch[1],
    body: { full_name: 'Updated Dispatcher Name' },
  });
  assert.equal(csrfOk.status, 200);

  // Logout invalidates token
  const dispToken = signup.data.data.token;
  const outRes = await api('/auth/logout', { method: 'POST', token: dispToken });
  assert.equal(outRes.status, 200);

  const replayAfterLogout = await api('/auth/me', { token: dispToken });
  assert.equal(replayAfterLogout.status, 401);

  // Invalid password login rejected
  const badLogin = await api('/auth/login', {
    method: 'POST',
    body: { email: selfEmail, password: 'WrongPassword#1' },
  });
  assert.equal(badLogin.status, 401);

  // Re-login as Dispatcher
  const dispLogin = await api('/auth/login', {
    method: 'POST',
    body: { email: selfEmail, password: 'Password#2026' },
  });
  assert.equal(dispLogin.status, 200);
  const dispBearer = dispLogin.data.data.token;

  // Password reset flow (token hashed, single-use, invalidates active sessions)
  const forgot = await api('/auth/forgot-password', { method: 'POST', body: { email: selfEmail } });
  assert.equal(forgot.status, 200);
  assert.equal(sentMail.length, 1);
  const resetToken = sentMail[0].rawToken;

  const badReset = await api('/auth/reset-password', {
    method: 'POST',
    body: { token: 'invalid-token-0000000000000000', new_password: 'NewPassword#2026' },
  });
  assert.equal(badReset.status, 400);

  const goodReset = await api('/auth/reset-password', {
    method: 'POST',
    body: { token: resetToken, new_password: 'NewPassword#2026' },
  });
  assert.equal(goodReset.status, 200);

  // Replaying used token fails
  const replayReset = await api('/auth/reset-password', {
    method: 'POST',
    body: { token: resetToken, new_password: 'AnotherPassword#2026' },
  });
  assert.equal(replayReset.status, 400);

  // Old session was revoked on password reset
  assert.equal((await api('/auth/me', { token: dispBearer })).status, 401);

  // Login with new password
  const dispRelogin = await api('/auth/login', {
    method: 'POST',
    body: { email: selfEmail, password: 'NewPassword#2026' },
  });
  assert.equal(dispRelogin.status, 200);
  const activeDispToken = dispRelogin.data.data.token;

  // 2. Provision Manager, Safety Officer, Financial Analyst for full 4-role RBAC tests
  const mgrEmail = `e2e_mgr_${tag}@transitops.test`;
  const mgrHash = await bcrypt.hash('ManagerPass#2026', 10);
  const mgrInsert = await pool.query(
    `INSERT INTO public.users (email, password_hash, email_verified, email_confirmed_at, raw_user_meta_data)
     VALUES ($1, $2, true, now(), '{"full_name":"E2E Manager"}'::jsonb) RETURNING id`,
    [mgrEmail, mgrHash],
  );
  const mgrId = mgrInsert.rows[0].id;
  createdUserIds.push(mgrId);
  await pool.query(`UPDATE public.user_roles SET role = 'Manager' WHERE user_id = $1`, [mgrId]);

  const mgrLogin = await api('/auth/login', { method: 'POST', body: { email: mgrEmail, password: 'ManagerPass#2026' } });
  assert.equal(mgrLogin.status, 200);
  const mgrToken = mgrLogin.data.data.token;

  const safetyProv = await api('/users', {
    method: 'POST',
    token: mgrToken,
    body: { email: `e2e_safety_${tag}@transitops.test`, password: 'SafetyPass#2026', full_name: 'E2E Safety', role: 'Safety Officer' },
  });
  assert.equal(safetyProv.status, 201);
  createdUserIds.push(safetyProv.data.data.id);

  const finProv = await api('/users', {
    method: 'POST',
    token: mgrToken,
    body: { email: `e2e_fin_${tag}@transitops.test`, password: 'FinPass#2026', full_name: 'E2E Finance', role: 'Financial Analyst' },
  });
  assert.equal(finProv.status, 201);
  createdUserIds.push(finProv.data.data.id);

  const safetyToken = (await api('/auth/login', { method: 'POST', body: { email: `e2e_safety_${tag}@transitops.test`, password: 'SafetyPass#2026' } })).data.data.token;
  const finToken = (await api('/auth/login', { method: 'POST', body: { email: `e2e_fin_${tag}@transitops.test`, password: 'FinPass#2026' } })).data.data.token;

  // 3. RBAC enforcement checks
  assert.equal((await api('/users')).status, 401);
  assert.equal((await api('/users', { token: activeDispToken })).status, 403);
  assert.equal((await api('/maintenance', { token: activeDispToken })).status, 403);
  assert.equal((await api('/finance/fuel', { token: activeDispToken })).status, 403);
  assert.equal((await api('/finance/fuel', { token: safetyToken })).status, 403);
  assert.equal((await api('/drivers', { token: finToken })).status, 403);
  assert.equal((await api('/vehicles', { method: 'POST', token: finToken, body: {} })).status, 403);

  // Dispatcher cannot escalate self via /users/:id/role
  assert.equal(
    (await api(`/users/${dispId}/role`, { method: 'PATCH', token: activeDispToken, body: { role: 'Manager' } })).status,
    403,
  );

  // 4. Vehicle CRUD, Driver CRUD, Capacity check, Concurrent Dispatch Lock, Trip Complete
  const vehRes = await api('/vehicles', {
    method: 'POST',
    token: mgrToken,
    body: {
      registration_number: `TS88NEON${tag.slice(-4)}`,
      model: 'Neon Test Truck',
      vehicle_type: 'Truck',
      capacity_kg: 1000,
      odometer_km: 5000,
      acquisition_cost: 1200000,
      region: 'Hyderabad',
    },
  });
  assert.equal(vehRes.status, 201);
  const veh = vehRes.data.data;
  cleanup.vehicles.push(veh.id);

  // SQL injection string in search query handled safely as literal
  const sqliSearch = await api(`/vehicles?search=${encodeURIComponent("' OR '1'='1")}`, { token: activeDispToken });
  assert.equal(sqliSearch.status, 200);
  assert.equal(sqliSearch.data.data.length, 0);

  const drvRes = await api('/drivers', {
    method: 'POST',
    token: safetyToken,
    body: {
      full_name: `Neon Driver ${tag}`,
      license_number: `NEONLIC${tag}`,
      license_category: 'Heavy Vehicle',
      license_expiry: '2029-12-31',
      phone: '9888877777',
    },
  });
  assert.equal(drvRes.status, 201);
  const drv = drvRes.data.data;
  cleanup.drivers.push(drv.id);

  // Overweight cargo rejected 400
  const overweight = await api('/trips', {
    method: 'POST',
    token: activeDispToken,
    body: {
      vehicle_id: veh.id,
      driver_id: drv.id,
      source: 'Hyderabad',
      destination: 'Warangal',
      cargo_weight_kg: 1500,
      planned_distance_km: 150,
    },
  });
  assert.equal(overweight.status, 400);

  // Concurrent double-booking: exactly 1 succeeds (201), 1 conflicts (409)
  const [d1, d2] = await Promise.all([
    api('/trips', {
      method: 'POST',
      token: activeDispToken,
      body: { vehicle_id: veh.id, driver_id: drv.id, source: 'Hyderabad', destination: 'Warangal', cargo_weight_kg: 800, planned_distance_km: 150, revenue: 15000 },
    }),
    api('/trips', {
      method: 'POST',
      token: activeDispToken,
      body: { vehicle_id: veh.id, driver_id: drv.id, source: 'Hyderabad', destination: 'Kurnool', cargo_weight_kg: 700, planned_distance_km: 200 },
    }),
  ]);
  const okTrips = [d1, d2].filter((r) => r.status === 201);
  const conflictTrips = [d1, d2].filter((r) => r.status === 409);
  assert.equal(okTrips.length, 1);
  assert.equal(conflictTrips.length, 1);
  const trip = okTrips[0].data.data;
  cleanup.trips.push(trip.id);

  // Complete trip
  const comp = await api(`/trips/${trip.id}/complete`, {
    method: 'POST',
    token: activeDispToken,
    body: { end_odometer_km: 5160, actual_distance_km: 160, fuel_consumed_l: 20, revenue: 16000 },
  });
  assert.equal(comp.status, 200);
  assert.equal(comp.data.data.status, 'Completed');

  // 5. Maintenance workflow locks & restores vehicle
  const mStart = await api('/maintenance/start', {
    method: 'POST',
    token: safetyToken,
    body: { vehicle_id: veh.id, category: 'Preventive', issue_description: 'Neon E2E Inspection', cost: 4000 },
  });
  assert.equal(mStart.status, 201);
  cleanup.maint.push(mStart.data.data.id);

  const blockedDispatch = await api('/trips', {
    method: 'POST',
    token: activeDispToken,
    body: { vehicle_id: veh.id, driver_id: drv.id, source: 'Hyderabad', destination: 'Pune', cargo_weight_kg: 500, planned_distance_km: 560 },
  });
  assert.equal(blockedDispatch.status, 409);

  const mComp = await api(`/maintenance/${mStart.data.data.id}/complete`, {
    method: 'POST',
    token: safetyToken,
    body: { cost: 4500 },
  });
  assert.equal(mComp.status, 200);

  // 6. Fuel, Expense, Safety Event, Dashboard, Analytics & CSV Export
  const fuelRes = await api('/finance/fuel', {
    method: 'POST',
    token: finToken,
    body: { vehicle_id: veh.id, trip_id: trip.id, fuel_type: 'Diesel', litres: 20, price_per_litre: 95 },
  });
  assert.equal(fuelRes.status, 201);
  assert.equal(Number(fuelRes.data.data.total_cost), 1900);
  cleanup.fuels.push(fuelRes.data.data.id);

  const expRes = await api('/finance/expenses', {
    method: 'POST',
    token: finToken,
    body: { vehicle_id: veh.id, trip_id: trip.id, category: 'Toll', amount: 550, description: 'Neon Toll' },
  });
  assert.equal(expRes.status, 201);
  cleanup.expenses.push(expRes.data.data.id);

  const repRes = await api(`/reports/analytics?vehicle_id=${veh.id}`, { token: finToken });
  assert.equal(repRes.status, 200);
  assert.equal(Number(repRes.data.data.summary.total_fuel_cost), 1900);
  assert.equal(Number(repRes.data.data.summary.total_maintenance_cost), 4500);
  assert.equal(Number(repRes.data.data.summary.total_other_expenses), 550);

  const csvRes = await fetch(`${baseUrl}/api/v1/reports/export?vehicle_id=${veh.id}`, {
    headers: { Authorization: `Bearer ${finToken}` },
  });
  assert.equal(csvRes.status, 200);
  assert.ok((await csvRes.text()).includes(veh.registration_number));

  const safetyEvt = await api(`/drivers/${drv.id}/safety-records`, {
    method: 'POST',
    token: safetyToken,
    body: { record_type: 'Violation', severity: 'Medium', title: 'Neon Test Speed Alert', score_delta: -5 },
  });
  assert.equal(safetyEvt.status, 201);

  const dash = await api('/dashboard/summary', { token: mgrToken });
  assert.equal(dash.status, 200);
  assert.ok(dash.data.data.total_vehicles >= 7);

  // Deactivated user cannot access API
  const deact = await api(`/users/${dispId}/role`, {
    method: 'PATCH',
    token: mgrToken,
    body: { role: 'Dispatcher', is_active: false },
  });
  assert.equal(deact.status, 200);
  assert.equal((await api('/auth/me', { token: activeDispToken })).status, 401);
});

test('Forgot-password reports honest 503 when email delivery is unconfigured', { skip: skipReason }, async () => {
  const cfg = loadEnv({
    ...process.env,
    NODE_ENV: 'test',
    JWT_SECRET: 'neon-integration-test-secret-key-2026',
    RESEND_API_KEY: '',
    EMAIL_FROM: '',
  }, { requireDatabase: true, requireJwtSecret: true });
  const app = createApp(cfg, { pool, mailerHook: null });
  const tmpServer = http.createServer(app);
  await new Promise((r) => tmpServer.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${tmpServer.address().port}/api/v1/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nobody@transitops.test' }),
    });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error.code, 'EMAIL_DELIVERY_NOT_CONFIGURED');
  } finally {
    tmpServer.close();
  }
});
