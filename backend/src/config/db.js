import pg from 'pg';

const DATE_OID = 1082;
const TIMESTAMPTZ_OID = 1184;
const TIMESTAMP_OID = 1114;

pg.types.setTypeParser(DATE_OID, (val) => (val === null ? null : String(val)));
pg.types.setTypeParser(TIMESTAMPTZ_OID, (val) => (val === null ? null : new Date(val).toISOString()));
pg.types.setTypeParser(TIMESTAMP_OID, (val) => (val === null ? null : new Date(`${val}Z`).toISOString()));

/**
 * Ensures Neon hosts enforce strict TLS verification (`sslmode=verify-full`)
 * without triggering legacy pg SSL alias warnings.
 *
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizePoolConnectionString(rawUrl) {
  const parsed = new URL(rawUrl);
  const sslMode = parsed.searchParams.get('sslmode');
  if (parsed.hostname.endsWith('.neon.tech') && (!sslMode || sslMode === 'require')) {
    parsed.searchParams.set('sslmode', 'verify-full');
  }
  return parsed.toString();
}

/**
 * Creates a pg.Pool backed by Neon's pooled DATABASE_URL.
 *
 * @param {{ databaseUrl?: string | null, isServerless?: boolean, nodeEnv?: string }} config
 */
export function createDbPool(config) {
  const rawUrl = config?.databaseUrl ? String(config.databaseUrl).trim() : '';
  if (!rawUrl) {
    throw new Error('PostgreSQL pool requires DATABASE_URL to be configured.');
  }

  const connectionString = normalizePoolConnectionString(rawUrl);
  const maxConnections = config?.isServerless ? 5 : 10;

  const pool = new pg.Pool({
    connectionString,
    max: maxConnections,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 15000,
    allowExitOnIdle: Boolean(config?.isServerless || config?.nodeEnv === 'test'),
  });

  pool.on('error', (err) => {
    console.error(`[transitops-db] Idle client error (${err?.code || 'UNKNOWN'}).`);
  });

  return pool;
}

/**
 * Gracefully drains and closes an active PostgreSQL pool.
 *
 * @param {import('pg').Pool | null | undefined} pool
 */
export async function closeDbPool(pool) {
  if (pool && typeof pool.end === 'function') {
    await pool.end();
  }
}
