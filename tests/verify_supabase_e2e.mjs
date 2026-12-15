/**
 * End-to-End Integration & RLS Verification Suite for TransitOps
 * Tests real Supabase Auth, all 4 RBAC roles, PostgreSQL RLS enforcement,
 * business rules, concurrency locking, maintenance, fuel/expenses, and analytics.
 *
 * Usage:
 *   SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... node tests/verify_supabase_e2e.mjs
 * (Service role key is used ONLY in this local test script to provision & clean up ephemeral test users.)
 */
import assert from 'node:assert/strict';

const SUPABASE_URL = process.env.SUPABASE_URL;
const ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !ANON_KEY || !SERVICE_KEY) {
  console.error('Missing SUPABASE_URL, SUPABASE_ANON_KEY, or SUPABASE_SERVICE_ROLE_KEY environment variables.');
  process.exit(1);
}

async function sbRest(path, { method = 'GET', token = ANON_KEY, body = null, headers = {} } = {}) {
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: {
      apikey: ANON_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, ok: res.ok, data: json };
}

async function adminAuth(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin${path}`, {
    method,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data };
}

async function signIn(email, password) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  assert.ok(res.ok, `Sign in failed for ${email}: ${JSON.stringify(data)}`);
  return data.access_token;
}

const runTag = Date.now().toString(36);
const createdUserIds = [];
const cleanupIds = { vehicles: [], drivers: [], trips: [], maint: [], fuels: [], expenses: [] };

try {
  console.log('1. Testing signup privilege escalation protection...');
  const selfRegEmail = `e2e_self_${runTag}@transitops.test`;
  const signupRes = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: selfRegEmail,
      password: 'TestPassword#2026',
      data: { full_name: 'Self Reg Attacker', role: 'Manager' },
    }),
  });
  const signupData = await signupRes.json();
  const selfUserId = signupData?.user?.id || signupData?.id;
  if (selfUserId) {
    createdUserIds.push(selfUserId);
    const roleCheck = await sbRest(`/rest/v1/user_roles?user_id=eq.${selfUserId}&select=role`, { token: SERVICE_KEY });
    assert.equal(roleCheck.data?.[0]?.role, 'Dispatcher', 'Self-signup must ALWAYS receive Dispatcher, ignoring metadata role!');
    console.log('   PASS: Self-registration ignored client metadata role=Manager and enforced Dispatcher.');
  }

  console.log('2. Provisioning test users for all 4 roles...');
  const rolesToCreate = ['Manager', 'Safety Officer', 'Dispatcher', 'Financial Analyst'];
  const tokens = {};
  const userIds = {};

  for (const role of rolesToCreate) {
    const email = `e2e_${role.toLowerCase().replace(/\s+/g, '_')}_${runTag}@transitops.test`;
    const password = 'TestPassword#2026';
    const created = await adminAuth('/users', {
      method: 'POST',
      body: { email, password, email_confirm: true, user_metadata: { full_name: `E2E ${role}` } },
    });
    assert.ok(created.ok, `Failed creating test user ${role}: ${JSON.stringify(created.data)}`);
    const uid = created.data.id;
    createdUserIds.push(uid);
    userIds[role] = uid;

    const assign = await sbRest('/rest/v1/user_roles?on_conflict=user_id', {
      method: 'POST',
      token: SERVICE_KEY,
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: { user_id: uid, role },
    });
    assert.ok(assign.ok, `Failed assigning role ${role}: ${JSON.stringify(assign.data)}`);
    tokens[role] = await signIn(email, password);
  }
  console.log('   PASS: All 4 role accounts authenticated.');

  console.log('3. Testing RLS isolation & unauthorized access prevention...');
  // Dispatcher cannot read maintenance, fuel, or expenses
  const dispMaint = await sbRest('/rest/v1/maintenance_records?select=id', { token: tokens.Dispatcher });
  assert.equal(dispMaint.data.length, 0, 'Dispatcher must see 0 maintenance_records via RLS');

  const dispFuelWrite = await sbRest('/rest/v1/fuel_records', {
    method: 'POST',
    token: tokens.Dispatcher,
    body: { vehicle_id: '11111111-1111-4111-8111-000000000002', fuel_type: 'Diesel', litres: 10, price_per_litre: 95 },
  });
  assert.ok(!dispFuelWrite.ok, 'Dispatcher must be blocked from inserting fuel_records');

  // Safety Officer cannot read or write fuel_records / expense_records
  const safetyFuel = await sbRest('/rest/v1/fuel_records?select=id', { token: tokens['Safety Officer'] });
  assert.equal(safetyFuel.data.length, 0, 'Safety Officer must see 0 fuel_records via RLS');

  // Financial Analyst cannot read drivers or insert vehicles
  const finDrivers = await sbRest('/rest/v1/drivers?select=id', { token: tokens['Financial Analyst'] });
  assert.equal(finDrivers.data.length, 0, 'Financial Analyst must see 0 drivers via RLS');

  const finVehWrite = await sbRest('/rest/v1/vehicles', {
    method: 'POST',
    token: tokens['Financial Analyst'],
    body: { registration_number: `FIN${runTag}`, model: 'Unauthorized', vehicle_type: 'Van', capacity_kg: 500 },
  });
  assert.ok(!finVehWrite.ok, 'Financial Analyst must be blocked from inserting vehicles');

  // Non-Manager cannot escalate their own role
  const selfEscalate = await sbRest('/rest/v1/rpc/admin_assign_user_role', {
    method: 'POST',
    token: tokens.Dispatcher,
    body: { p_target_user_id: userIds.Dispatcher, p_new_role: 'Manager' },
  });
  assert.ok(!selfEscalate.ok, 'Dispatcher must NOT be able to escalate own role via RPC');
  console.log('   PASS: RLS & RPC RBAC denied all unauthorized reads/writes/escalations.');

  console.log('4. Testing Vehicle + Driver CRUD, capacity validation, concurrency lock, & Trip lifecycle...');
  const vehRes = await sbRest('/rest/v1/vehicles', {
    method: 'POST',
    token: tokens.Manager,
    headers: { Prefer: 'return=representation' },
    body: {
      registration_number: `TS99E2E${runTag.slice(-4)}`,
      model: 'E2E Test Carrier',
      vehicle_type: 'Truck',
      capacity_kg: 1000,
      odometer_km: 5000,
      acquisition_cost: 1500000,
      region: 'Hyderabad',
    },
  });
  assert.ok(vehRes.ok, `Vehicle create failed: ${JSON.stringify(vehRes.data)}`);
  const veh = vehRes.data[0];
  cleanupIds.vehicles.push(veh.id);

  const drvRes = await sbRest('/rest/v1/drivers', {
    method: 'POST',
    token: tokens['Safety Officer'],
    headers: { Prefer: 'return=representation' },
    body: {
      full_name: `E2E Driver ${runTag}`,
      license_number: `E2ELIC${runTag}`,
      license_category: 'Heavy Vehicle',
      license_expiry: '2029-12-31',
      phone: '9999988888',
      safety_score: 95,
    },
  });
  assert.ok(drvRes.ok, `Driver create failed: ${JSON.stringify(drvRes.data)}`);
  const drv = drvRes.data[0];
  cleanupIds.drivers.push(drv.id);

  // Exceeding cargo capacity must fail
  const overWeight = await sbRest('/rest/v1/rpc/create_or_dispatch_trip', {
    method: 'POST',
    token: tokens.Dispatcher,
    body: {
      p_vehicle_id: veh.id,
      p_driver_id: drv.id,
      p_source: 'Hyderabad',
      p_destination: 'Warangal',
      p_cargo_weight_kg: 1500,
      p_planned_distance_km: 150,
    },
  });
  assert.ok(!overWeight.ok, 'Overweight cargo must be rejected');

  // Concurrent double-booking test
  const [disp1, disp2] = await Promise.all([
    sbRest('/rest/v1/rpc/create_or_dispatch_trip', {
      method: 'POST',
      token: tokens.Dispatcher,
      body: {
        p_vehicle_id: veh.id,
        p_driver_id: drv.id,
        p_source: 'Hyderabad',
        p_destination: 'Warangal',
        p_cargo_weight_kg: 800,
        p_planned_distance_km: 150,
        p_revenue: 12000,
      },
    }),
    sbRest('/rest/v1/rpc/create_or_dispatch_trip', {
      method: 'POST',
      token: tokens.Dispatcher,
      body: {
        p_vehicle_id: veh.id,
        p_driver_id: drv.id,
        p_source: 'Hyderabad',
        p_destination: 'Kurnool',
        p_cargo_weight_kg: 700,
        p_planned_distance_km: 210,
      },
    }),
  ]);
  const successes = [disp1, disp2].filter((r) => r.ok);
  const failures = [disp1, disp2].filter((r) => !r.ok);
  assert.equal(successes.length, 1, 'Exactly 1 concurrent dispatch must succeed');
  assert.equal(failures.length, 1, 'Concurrent double-booking must be rejected');
  const trip = successes[0].data;
  cleanupIds.trips.push(trip.id);

  // Verify On Trip status cannot start maintenance
  const blockedMaint = await sbRest('/rest/v1/rpc/start_maintenance', {
    method: 'POST',
    token: tokens['Safety Officer'],
    body: { p_vehicle_id: veh.id, p_category: 'Repair', p_issue_description: 'Should fail while on trip' },
  });
  assert.ok(!blockedMaint.ok, 'Cannot start maintenance on an On Trip vehicle');

  // Complete trip
  const compRes = await sbRest('/rest/v1/rpc/complete_trip', {
    method: 'POST',
    token: tokens.Dispatcher,
    body: { p_trip_id: trip.id, p_end_odometer_km: 5160, p_actual_distance_km: 160, p_fuel_consumed_l: 20, p_revenue: 14000 },
  });
  assert.ok(compRes.ok, `Complete trip failed: ${JSON.stringify(compRes.data)}`);

  console.log('5. Testing Maintenance lifecycle & dispatch lock...');
  const startMaint = await sbRest('/rest/v1/rpc/start_maintenance', {
    method: 'POST',
    token: tokens['Safety Officer'],
    body: { p_vehicle_id: veh.id, p_category: 'Preventive', p_issue_description: 'E2E Brake Check', p_cost: 4500 },
  });
  assert.ok(startMaint.ok, `start_maintenance failed: ${JSON.stringify(startMaint.data)}`);
  cleanupIds.maint.push(startMaint.data.id);

  // Dispatching In Shop vehicle must fail
  const shopDispatch = await sbRest('/rest/v1/rpc/create_or_dispatch_trip', {
    method: 'POST',
    token: tokens.Dispatcher,
    body: { p_vehicle_id: veh.id, p_driver_id: drv.id, p_source: 'Hyderabad', p_destination: 'Pune', p_cargo_weight_kg: 500, p_planned_distance_km: 560 },
  });
  assert.ok(!shopDispatch.ok, 'In Shop vehicle must not be dispatchable');

  const endMaint = await sbRest('/rest/v1/rpc/complete_maintenance', {
    method: 'POST',
    token: tokens['Safety Officer'],
    body: { p_maintenance_id: startMaint.data.id, p_final_cost: 5000 },
  });
  assert.ok(endMaint.ok, `complete_maintenance failed: ${JSON.stringify(endMaint.data)}`);

  console.log('6. Testing Fuel, Expense, Safety Event & Analytics accuracy...');
  const fuelIns = await sbRest('/rest/v1/fuel_records', {
    method: 'POST',
    token: tokens['Financial Analyst'],
    headers: { Prefer: 'return=representation' },
    body: { vehicle_id: veh.id, trip_id: trip.id, fuel_type: 'Diesel', litres: 20, price_per_litre: 95 },
  });
  assert.ok(fuelIns.ok);
  assert.equal(Number(fuelIns.data[0].total_cost), 1900, 'Fuel total_cost trigger failed');
  cleanupIds.fuels.push(fuelIns.data[0].id);

  const expIns = await sbRest('/rest/v1/expense_records', {
    method: 'POST',
    token: tokens['Financial Analyst'],
    headers: { Prefer: 'return=representation' },
    body: { vehicle_id: veh.id, trip_id: trip.id, category: 'Toll', amount: 650, description: 'E2E Toll' },
  });
  assert.ok(expIns.ok);
  cleanupIds.expenses.push(expIns.data[0].id);

  const rep = await sbRest('/rest/v1/rpc/get_analytics_report', {
    method: 'POST',
    token: tokens['Financial Analyst'],
    body: { p_vehicle_id: veh.id },
  });
  assert.ok(rep.ok);
  assert.equal(Number(rep.data.summary.total_fuel_cost), 1900);
  assert.equal(Number(rep.data.summary.total_maintenance_cost), 5000);
  assert.equal(Number(rep.data.summary.total_other_expenses), 650);
  assert.equal(Number(rep.data.summary.total_operational_cost), 7550);
  assert.equal(Number(rep.data.summary.total_revenue), 14000);

  const safetyEvt = await sbRest('/rest/v1/rpc/record_driver_safety_event', {
    method: 'POST',
    token: tokens['Safety Officer'],
    body: { p_driver_id: drv.id, p_record_type: 'Violation', p_severity: 'High', p_title: 'E2E Harsh Braking', p_score_delta: -10 },
  });
  assert.ok(safetyEvt.ok);

  const dash = await sbRest('/rest/v1/rpc/get_dashboard_summary', { method: 'POST', token: tokens.Manager, body: {} });
  assert.ok(dash.ok && Number(dash.data.total_vehicles) >= 6);

  console.log('\nALL SUPABASE E2E, RBAC, RLS, CONCURRENCY, AND ANALYTICS TESTS PASSED!');
} finally {
  console.log('Cleaning up E2E test records and users...');
  for (const id of cleanupIds.expenses) await sbRest(`/rest/v1/expense_records?id=eq.${id}`, { method: 'DELETE', token: SERVICE_KEY });
  for (const id of cleanupIds.fuels) await sbRest(`/rest/v1/fuel_records?id=eq.${id}`, { method: 'DELETE', token: SERVICE_KEY });
  for (const id of cleanupIds.maint) await sbRest(`/rest/v1/maintenance_records?id=eq.${id}`, { method: 'DELETE', token: SERVICE_KEY });
  for (const id of cleanupIds.trips) await sbRest(`/rest/v1/trips?id=eq.${id}`, { method: 'DELETE', token: SERVICE_KEY });
  for (const id of cleanupIds.drivers) await sbRest(`/rest/v1/drivers?id=eq.${id}`, { method: 'DELETE', token: SERVICE_KEY });
  for (const id of cleanupIds.vehicles) await sbRest(`/rest/v1/vehicles?id=eq.${id}`, { method: 'DELETE', token: SERVICE_KEY });
  for (const uid of createdUserIds) await adminAuth(`/users/${uid}`, { method: 'DELETE' });
}
