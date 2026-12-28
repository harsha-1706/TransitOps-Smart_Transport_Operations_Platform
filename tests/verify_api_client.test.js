import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = {
  __TRANSITOPS_ENV__: { API_BASE_URL: '/api/v1' },
  location: { origin: 'http://127.0.0.1:4173', pathname: '/', search: '', hash: '' },
  history: { replaceState() {} },
};

globalThis.document = {
  cookie: 'transitops_csrf=cookie_csrf_abc123; other=value',
};

const { getApiBaseUrl, isConfigured } = await import('../js/config.js');
const {
  ApiError,
  api,
  buildQueryString,
  clearCsrfToken,
  getActiveCsrfToken,
  readCsrfTokenFromCookie,
  setCsrfToken,
  setUnauthorizedHandler,
} = await import('../js/apiClient.js');
const { toDateInputValue, isExpired, isExpiringSoon } = await import('../js/utils.js');

test('config defaults and reads API_BASE_URL cleanly', () => {
  assert.equal(getApiBaseUrl(), '/api/v1');
  assert.equal(isConfigured(), true);
});

test('apiClient attaches credentials, CSRF headers on mutations, and handles 401/network errors', async () => {
  clearCsrfToken();
  assert.equal(readCsrfTokenFromCookie(), 'cookie_csrf_abc123');
  assert.equal(getActiveCsrfToken(), 'cookie_csrf_abc123');

  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/login')) {
      return new Response(
        JSON.stringify({ ok: true, data: { role: 'Manager', csrfToken: 'fresh_csrf_999' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/vehicles')) {
      return new Response(JSON.stringify({ ok: true, data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/protected')) {
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'SESSION_REVOKED', message: 'Session expired' } }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new TypeError('fetch failed');
  };

  // Login updates in-memory CSRF token
  const loginRes = await api.post('/auth/login', { email: 'a@b.com', password: 'secret' }, { fetchImpl: fakeFetch });
  assert.equal(loginRes.role, 'Manager');
  assert.equal(getActiveCsrfToken(), 'fresh_csrf_999');
  assert.equal(calls[0].init.credentials, 'include');
  assert.equal(calls[0].init.headers['X-CSRF-Token'], 'cookie_csrf_abc123');

  // Subsequent GET sends no X-CSRF-Token
  await api.get('/vehicles', { fetchImpl: fakeFetch });
  assert.equal(calls[1].init.headers['X-CSRF-Token'], undefined);

  // Unauthorized triggers callback unless suppressed
  let unauthCount = 0;
  setUnauthorizedHandler(() => {
    unauthCount += 1;
  });

  await assert.rejects(
    () => api.get('/protected', { fetchImpl: fakeFetch, suppressAuthHandler: true }),
    (err) => err instanceof ApiError && err.status === 401,
  );
  assert.equal(unauthCount, 0);

  await assert.rejects(
    () => api.get('/protected', { fetchImpl: fakeFetch }),
    (err) => err instanceof ApiError && err.code === 'SESSION_REVOKED',
  );
  assert.equal(unauthCount, 1);

  setUnauthorizedHandler(null);
  clearCsrfToken();

  // Network error becomes friendly ApiError
  await assert.rejects(
    () => api.get('/offline', { fetchImpl: fakeFetch }),
    (err) => err instanceof ApiError && err.code === 'NETWORK_ERROR',
  );
});

test('buildQueryString omits empty filters', () => {
  assert.equal(buildQueryString({ region: '', vehicle_type: 'Truck', limit: 25 }), '?vehicle_type=Truck&limit=25');
  assert.equal(buildQueryString({ a: null, b: undefined, c: '' }), '');
});

test('utils date helpers handle both YYYY-MM-DD and ISO timestamps safely', () => {
  assert.equal(toDateInputValue('2027-08-15'), '2027-08-15');
  assert.equal(toDateInputValue('2027-08-15T00:00:00.000Z'), '2027-08-15');
  assert.equal(isExpired('2020-01-01T00:00:00.000Z'), true);
  assert.equal(isExpired('2099-01-01T00:00:00.000Z'), false);
  const inThreeDays = new Date(Date.now() + 3 * 86400000).toISOString();
  assert.equal(isExpiringSoon(inThreeDays, 30), true);
});

test('all frontend ES modules import cleanly without Supabase runtime errors', async () => {
  const modules = [
    '../js/geo.js',
    '../js/permissions.js',
    '../js/charts.js',
    '../js/map.js',
    '../js/modules/auth.js',
    '../js/modules/dashboard.js',
    '../js/modules/vehicles.js',
    '../js/modules/drivers.js',
    '../js/modules/trips.js',
    '../js/modules/maintenance.js',
    '../js/modules/finance.js',
    '../js/modules/reports.js',
    '../js/modules/settings.js',
  ];
  for (const modPath of modules) {
    const loaded = await import(modPath);
    assert.ok(loaded && typeof loaded === 'object', `Expected module object for ${modPath}`);
  }
});
