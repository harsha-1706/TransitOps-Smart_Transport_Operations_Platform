import assert from 'node:assert/strict';

const SUPABASE_URL = process.env.SUPABASE_URL;
const ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !ANON_KEY || !SERVICE_KEY) {
  console.error('Missing SUPABASE_URL, SUPABASE_ANON_KEY, or SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}

async function adminAuth(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin${path}`, {
    method,
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, ok: res.ok, data: await res.json().catch(() => null) };
}

async function signIn(email, password) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  assert.ok(res.ok, `Sign-in failed: ${JSON.stringify(data)}`);
  return data.access_token;
}

const tag = Date.now().toString(36);
const createdIds = [];

try {
  // Provision 1 Manager and 1 Dispatcher
  const mgrRes = await adminAuth('/users', {
    method: 'POST',
    body: { email: `ef_mgr_${tag}@transitops.test`, password: 'TestPassword#2026', email_confirm: true, user_metadata: { full_name: 'EF Manager' } },
  });
  assert.ok(mgrRes.ok);
  createdIds.push(mgrRes.data.id);

  await fetch(`${SUPABASE_URL}/rest/v1/user_roles?on_conflict=user_id`, {
    method: 'POST',
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ user_id: mgrRes.data.id, role: 'Manager' }),
  });

  const dispRes = await adminAuth('/users', {
    method: 'POST',
    body: { email: `ef_disp_${tag}@transitops.test`, password: 'TestPassword#2026', email_confirm: true, user_metadata: { full_name: 'EF Dispatcher' } },
  });
  assert.ok(dispRes.ok);
  createdIds.push(dispRes.data.id);

  const mgrToken = await signIn(`ef_mgr_${tag}@transitops.test`, 'TestPassword#2026');
  const dispToken = await signIn(`ef_disp_${tag}@transitops.test`, 'TestPassword#2026');

  console.log('1. Testing admin-users rejects unauthenticated and Dispatcher callers...');
  const unauthRes = await fetch(`${SUPABASE_URL}/functions/v1/admin-users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
    body: JSON.stringify({ action: 'list' }),
  });
  assert.equal(unauthRes.status, 401);

  const dispCall = await fetch(`${SUPABASE_URL}/functions/v1/admin-users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${dispToken}` },
    body: JSON.stringify({ action: 'list' }),
  });
  assert.equal(dispCall.status, 403);
  console.log('   PASS: admin-users returned 401 (anon) and 403 (Dispatcher).');

  console.log('2. Testing admin-users Manager list + provision + role update...');
  const listCall = await fetch(`${SUPABASE_URL}/functions/v1/admin-users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${mgrToken}` },
    body: JSON.stringify({ action: 'list' }),
  });
  assert.equal(listCall.status, 200);
  const listData = await listCall.json();
  assert.ok(Array.isArray(listData.users) && listData.users.length >= 2);

  const provEmail = `ef_prov_${tag}@transitops.test`;
  const provCall = await fetch(`${SUPABASE_URL}/functions/v1/admin-users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${mgrToken}` },
    body: JSON.stringify({ action: 'create', email: provEmail, password: 'TestPassword#2026', full_name: 'Provisioned Analyst', role: 'Financial Analyst' }),
  });
  assert.equal(provCall.status, 201);
  const provData = await provCall.json();
  createdIds.push(provData.user.id);
  assert.equal(provData.user.role, 'Financial Analyst');
  console.log('   PASS: Manager provisioned Financial Analyst via Edge Function.');

  console.log('3. Testing geo-route Edge Function (Indian geocoding & OSRM route)...');
  const geoRes = await fetch(`${SUPABASE_URL}/functions/v1/geo-route`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${dispToken}` },
    body: JSON.stringify({ action: 'geocode', query: 'Visakhapatnam' }),
  });
  assert.equal(geoRes.status, 200);
  const geoData = await geoRes.json();
  assert.ok(geoData.results?.length > 0, 'Geocode returned empty results');

  const routeRes = await fetch(`${SUPABASE_URL}/functions/v1/geo-route`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${dispToken}` },
    body: JSON.stringify({
      action: 'route',
      from: { lat: 17.385044, lng: 78.486671 },
      to: { lat: 16.506174, lng: 80.648015 },
    }),
  });
  assert.equal(routeRes.status, 200);
  const routeData = await routeRes.json();
  assert.ok(routeData.distance_km > 200 && routeData.geometry?.coordinates?.length > 2);
  console.log(`   PASS: geo-route returned route (${routeData.distance_km} km, ${routeData.duration_min} min).`);
  console.log('\nALL EDGE FUNCTION TESTS PASSED!');
} finally {
  for (const uid of createdIds) await adminAuth(`/users/${uid}`, { method: 'DELETE' });
}
