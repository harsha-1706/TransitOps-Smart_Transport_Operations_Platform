import { loadDotenvFiles, loadEnv } from '../backend/src/config/env.js';
import { createDbPool } from '../backend/src/config/db.js';
import { createApp } from '../backend/src/app.js';

const CACHE_KEY = '__transitopsServerlessApp__';

export function normalizeVercelRequestUrl(rawUrl) {
  const url = new URL(rawUrl || '/', 'http://localhost');
  const rewrittenPath = url.searchParams.get('__path');
  if (rewrittenPath !== null) {
    url.searchParams.delete('__path');
    const cleanSegment = rewrittenPath.replace(/^\/+/, '');
    const qs = url.searchParams.toString();
    return `/api/${cleanSegment}${qs ? `?${qs}` : ''}`;
  }
  return `${url.pathname}${url.search}`;
}

export function getServerlessApp(envSource = process.env) {
  const isCustomEnv = envSource !== process.env;
  if (!isCustomEnv && globalThis[CACHE_KEY]) {
    return globalThis[CACHE_KEY];
  }

  if (!envSource.VERCEL && !isCustomEnv) {
    loadDotenvFiles();
  }

  const effectiveEnv = isCustomEnv
    ? envSource
    : { ...envSource, VERCEL: envSource.VERCEL || '1' };

  const config = loadEnv(effectiveEnv, {
    requireDatabase: false,
    requireJwtSecret: false,
  });

  const pool = config.databaseUrl ? createDbPool(config) : null;
  const app = createApp(config, { pool });

  if (!isCustomEnv) {
    globalThis[CACHE_KEY] = app;
  }
  return app;
}

export default function handler(req, res) {
  req.url = normalizeVercelRequestUrl(req.url);
  if (req.readableEnded && req.body !== undefined && req._body === undefined) {
    req._body = true;
  }
  try {
    const app = getServerlessApp();
    return app(req, res);
  } catch {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        ok: false,
        error: {
          code: 'SERVER_CONFIG_ERROR',
          message: 'Server configuration error. Verify deployment environment variables.',
        },
      }),
    );
  }
}
