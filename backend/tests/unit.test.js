import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { loadEnv } from '../src/config/env.js';
import { normalizePoolConnectionString, closeDbPool } from '../src/config/db.js';
import { withActorTransaction } from '../src/db/tx.js';
import { mapPgError } from '../src/utils/errors.js';
import { assertEmail, assertPassword, assertUuid } from '../src/utils/validators.js';
import { calculateEstimatedRoute, geocodeIndia } from '../src/services/geoService.js';
import { createApp } from '../src/app.js';

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test('loadEnv validates ports, URLs, and production JWT length', () => {
  const cfg = loadEnv({
    NODE_ENV: 'development',
    PORT: '5050',
    DATABASE_URL: 'postgresql://user:pass@ep-test-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
    JWT_SECRET: 'dev-secret-1234567890',
  }, { requireDatabase: true, requireJwtSecret: true });
  assert.equal(cfg.port, 5050);
  assert.equal(cfg.databaseConfigured, true);

  assert.throws(() => loadEnv({ PORT: '99999' }), /Invalid PORT/);
  assert.throws(() => loadEnv({ DATABASE_URL: 'http://invalid' }), /protocol must be postgres/i);
  assert.throws(
    () => loadEnv({ NODE_ENV: 'production', JWT_SECRET: 'too-short-for-prod' }, { requireJwtSecret: true }),
    /at least 32 characters/,
  );
});

test('normalizePoolConnectionString upgrades neon.tech sslmode=require to verify-full', () => {
  const out = normalizePoolConnectionString(
    'postgresql://neondb_owner:secret@ep-demo-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
  );
  assert.ok(out.includes('sslmode=verify-full'));
  const nonNeon = normalizePoolConnectionString('postgresql://user:pass@localhost:5432/transitops');
  assert.equal(nonNeon, 'postgresql://user:pass@localhost:5432/transitops');
});

test('withActorTransaction binds transaction-local actor ID and rolls back on error', async () => {
  const queries = [];
  let released = false;
  const fakePool = {
    async connect() {
      return {
        async query(sql, params) {
          queries.push({ sql, params });
          return { rows: [] };
        },
        release() {
          released = true;
        },
      };
    },
  };

  await assert.rejects(
    () =>
      withActorTransaction(fakePool, '11111111-1111-4111-8111-000000000001', async () => {
        throw new Error('boom');
      }),
    /boom/,
  );

  assert.equal(queries[0].sql, 'BEGIN');
  assert.ok(queries[1].sql.includes(`set_config('app.current_user_id'`));
  assert.equal(queries[1].params[0], '11111111-1111-4111-8111-000000000001');
  assert.equal(queries[2].sql, 'ROLLBACK');
  assert.equal(released, true);
  await closeDbPool(null);
});

test('mapPgError translates Postgres constraints and PL/pgSQL P0001 safely', () => {
  assert.equal(mapPgError({ code: '23505', message: 'uq_trip_assignments_active_vehicle' }).statusCode, 409);
  assert.equal(mapPgError({ code: '23505', message: 'registration_number' }).code, 'DUPLICATE_REGISTRATION');
  assert.equal(mapPgError({ code: 'P0001', message: 'Forbidden: only Managers can assign roles' }).statusCode, 403);
  assert.equal(mapPgError({ code: 'P0001', message: 'Cargo weight exceeds capacity' }).statusCode, 400);
});

test('validators enforce UUID, email, and password length', () => {
  assert.equal(assertEmail(' Manager@TransitOps.com '), 'manager@transitops.com');
  assert.throws(() => assertEmail('not-an-email'));
  assert.throws(() => assertUuid('invalid-uuid'));
  assert.throws(() => assertPassword('12345'));
});

test('geoService prevents open-proxy URLs and falls back cleanly on offline upstream', async () => {
  await assert.rejects(() => geocodeIndia('https://evil.example.com/ssrf'), /not a URL/);

  const offlineFetch = async () => {
    throw new Error('network down');
  };
  const geo = await geocodeIndia('Hyderabad', offlineFetch);
  assert.ok(geo.results.length >= 1);
  assert.equal(geo.results[0].short_name, 'Hyderabad');

  const route = await calculateEstimatedRoute(
    { lat: 17.385044, lng: 78.486671 },
    { lat: 16.506174, lng: 80.648015 },
    offlineFetch,
  );
  assert.equal(route.is_estimated, true);
  assert.equal(route.fallback, true);
  assert.ok(route.distance_km > 200);
});

test('HTTP security: CORS, 503 missing DB, 404, malformed JSON, and rate limiting', async () => {
  const cfg = loadEnv({
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://allowed.transitops.local',
    JWT_SECRET: 'unit-test-secret-0123456789abcdef',
  });
  const app = createApp(cfg, { pool: null, rateLimits: { authMax: 2 } });
  const { server, baseUrl } = await startTestServer(app);

  try {
    const health = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(health.status, 200);
    assert.ok(health.headers.get('x-content-type-options') === 'nosniff');

    const dbHealth = await fetch(`${baseUrl}/api/v1/health/database`);
    assert.equal(dbHealth.status, 503);

    const missing = await fetch(`${baseUrl}/nonexistent`);
    assert.equal(missing.status, 404);

    const badJson = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);

    const corsBlocked = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { Origin: 'http://evil.attacker.local' },
    });
    assert.equal(corsBlocked.status, 403);

    // Trigger rate limiter (authMax = 2)
    await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const limited = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(limited.status, 429);
  } finally {
    server.close();
  }
});
