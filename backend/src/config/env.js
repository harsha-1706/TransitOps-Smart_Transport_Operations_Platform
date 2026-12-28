import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const VALID_NODE_ENVS = new Set(['development', 'test', 'production']);
const DEFAULT_PORT = 5000;
const DEFAULT_CORS = 'http://127.0.0.1:4173,http://localhost:4173,http://localhost:3000';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, '..', '..');
const repoRoot = path.resolve(backendRoot, '..');

/**
 * Loads .env from backend/.env and repo root .env without overwriting existing process.env vars.
 */
export function loadDotenvFiles() {
  for (const candidate of [path.join(backendRoot, '.env'), path.join(repoRoot, '.env')]) {
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate, override: false });
    }
  }
}

function parsePostgresUrl(raw, varName) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${varName}: expected a valid postgresql:// or postgres:// URL.`);
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`Invalid ${varName}: protocol must be postgres: or postgresql:.`);
  }
  if (!parsed.hostname) {
    throw new Error(`Invalid ${varName}: missing database hostname.`);
  }
  return trimmed;
}

/**
 * Parses and validates runtime environment configuration.
 *
 * @param {Record<string, string | undefined>} envSource
 * @param {{ requireDatabase?: boolean, requireJwtSecret?: boolean }} [options]
 */
export function loadEnv(envSource = process.env, options = {}) {
  const { requireDatabase = false, requireJwtSecret = false } = options;

  const nodeEnv = String(envSource.NODE_ENV || 'development').trim();
  if (!VALID_NODE_ENVS.has(nodeEnv)) {
    throw new Error(`Invalid NODE_ENV "${nodeEnv}". Expected one of: development, test, production.`);
  }

  let port = DEFAULT_PORT;
  if (envSource.PORT !== undefined && String(envSource.PORT).trim() !== '') {
    const rawPort = String(envSource.PORT).trim();
    if (!/^\d+$/.test(rawPort)) {
      throw new Error(`Invalid PORT "${rawPort}". Expected an integer 1..65535.`);
    }
    port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid PORT "${rawPort}". Expected an integer 1..65535.`);
    }
  }

  const corsOrigins = String(envSource.CORS_ORIGIN || DEFAULT_CORS)
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  if (corsOrigins.length === 0) {
    throw new Error('CORS_ORIGIN must include at least one allowed origin.');
  }

  const databaseUrl = parsePostgresUrl(envSource.DATABASE_URL, 'DATABASE_URL');
  const directUrl = parsePostgresUrl(envSource.DIRECT_URL, 'DIRECT_URL');

  if (requireDatabase && !databaseUrl) {
    throw new Error('Missing required configuration: DATABASE_URL.');
  }

  const jwtSecret = String(envSource.JWT_SECRET || '').trim();
  if (requireJwtSecret && jwtSecret.length < 16) {
    throw new Error('Missing or weak JWT_SECRET (minimum 16 characters required).');
  }
  if (nodeEnv === 'production' && jwtSecret && jwtSecret.length < 32) {
    throw new Error('In production, JWT_SECRET must be at least 32 characters.');
  }

  const isServerless = Boolean(envSource.VERCEL);
  const cookieSecure =
    envSource.COOKIE_SECURE !== undefined
      ? String(envSource.COOKIE_SECURE).toLowerCase() === 'true'
      : nodeEnv === 'production';

  const cookieSameSite = String(envSource.COOKIE_SAME_SITE || 'lax').toLowerCase();
  if (!['lax', 'strict', 'none'].includes(cookieSameSite)) {
    throw new Error('COOKIE_SAME_SITE must be lax, strict, or none.');
  }

  const fallbackResetUrl = envSource.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${envSource.VERCEL_PROJECT_PRODUCTION_URL}`
    : envSource.VERCEL_URL
      ? `https://${envSource.VERCEL_URL}`
      : 'http://127.0.0.1:4173';

  return Object.freeze({
    nodeEnv,
    port,
    corsOrigins,
    databaseUrl,
    directUrl,
    databaseConfigured: Boolean(databaseUrl),
    isServerless,
    jwtSecret: jwtSecret || null,
    jwtExpiresIn: String(envSource.JWT_EXPIRES_IN || '12h').trim(),
    sessionCookieName: String(envSource.COOKIE_NAME || 'transitops_session').trim(),
    csrfCookieName: String(envSource.CSRF_COOKIE_NAME || 'transitops_csrf').trim(),
    cookieSecure,
    cookieSameSite,
    passwordResetBaseUrl: String(envSource.PASSWORD_RESET_BASE_URL || fallbackResetUrl).trim(),
    resendApiKey: String(envSource.RESEND_API_KEY || '').trim() || null,
    emailFrom: String(envSource.EMAIL_FROM || '').trim() || null,
  });
}
