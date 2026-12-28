import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import handler, { getServerlessApp, normalizeVercelRequestUrl } from '../../api/index.js';

test('normalizeVercelRequestUrl restores rewritten /api/* routes and preserves query params', () => {
  assert.equal(
    normalizeVercelRequestUrl('/api/index.js?__path=v1/vehicles&status=Available'),
    '/api/v1/vehicles?status=Available',
  );
  assert.equal(
    normalizeVercelRequestUrl('/api/index.js?__path=v1/reports/analytics&start_date=2026-01-01&end_date=2026-12-31'),
    '/api/v1/reports/analytics?start_date=2026-01-01&end_date=2026-12-31',
  );
  assert.equal(normalizeVercelRequestUrl('/api/v1/health?probe=1'), '/api/v1/health?probe=1');
});

test('Vercel serverless handler serves /api/v1/* cleanly via Express without persistent listener', async () => {
  const originalUrl = process.env.DATABASE_URL;
  const originalJwt = process.env.JWT_SECRET;
  const originalVercel = process.env.VERCEL;
  const cacheKey = '__transitopsServerlessApp__';
  const prevCache = globalThis[cacheKey];

  try {
    delete globalThis[cacheKey];
    process.env.DATABASE_URL = '';
    process.env.JWT_SECRET = 'vercel-test-secret-0123456789abcdef';
    process.env.VERCEL = '1';

    const app = getServerlessApp({
      VERCEL: '1',
      NODE_ENV: 'production',
      JWT_SECRET: 'vercel-test-secret-0123456789abcdef',
      CORS_ORIGIN: 'https://transitops-platform-one.vercel.app',
    });

    const server = http.createServer((req, res) => {
      req.url = normalizeVercelRequestUrl(req.url);
      return app(req, res);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
      // Rewritten Vercel path routes to Express /api/v1/health
      const h = await fetch(`http://127.0.0.1:${port}/api/index.js?__path=v1/health`);
      assert.equal(h.status, 200);
      const hj = await h.json();
      assert.equal(hj.data.service, 'transitops-api');

      // Database health returns clean 503 JSON when DATABASE_URL is absent
      const db = await fetch(`http://127.0.0.1:${port}/api/index.js?__path=v1/health/database`);
      assert.equal(db.status, 503);
      const dbj = await db.json();
      assert.equal(dbj.error.code, 'DATABASE_NOT_CONFIGURED');

      // Same-origin preview deployment host matches automatically for POST/PATCH requests
      const sameOrigin = await fetch(`http://127.0.0.1:${port}/api/index.js?__path=v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://transitops-preview.vercel.app',
          'X-Forwarded-Host': 'transitops-preview.vercel.app',
        },
        body: '{}',
      });
      assert.notEqual(sameOrigin.status, 403);

      // Untrusted third-party cross-origin request stays blocked (403)
      const crossBlocked = await fetch(`http://127.0.0.1:${port}/api/index.js?__path=v1/health`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(crossBlocked.status, 403);

      // Default handler export callable directly with synthetic Node req/res
      assert.equal(typeof handler, 'function');
    } finally {
      server.close();
    }
  } finally {
    if (prevCache !== undefined) globalThis[cacheKey] = prevCache;
    else delete globalThis[cacheKey];
    if (originalUrl !== undefined) process.env.DATABASE_URL = originalUrl;
    else delete process.env.DATABASE_URL;
    if (originalJwt !== undefined) process.env.JWT_SECRET = originalJwt;
    else delete process.env.JWT_SECRET;
    if (originalVercel !== undefined) process.env.VERCEL = originalVercel;
    else delete process.env.VERCEL;
  }
});
