import { AppError } from '../utils/errors.js';

/**
 * Executes a callback inside an explicit PostgreSQL transaction.
 * Releases the connection back to the pool in all cases.
 *
 * @template T
 * @param {import('pg').Pool | null | undefined} pool
 * @param {(client: import('pg').PoolClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTransaction(pool, fn) {
  if (!pool) {
    throw new AppError(503, 'DATABASE_NOT_CONFIGURED', 'Database connection pool is not configured.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes a callback inside an explicit transaction with transaction-local
 * `app.current_user_id` bound via `set_config(..., true)`.
 * Prevents actor identity leaks across pooled connections.
 *
 * @template T
 * @param {import('pg').Pool | null | undefined} pool
 * @param {string} actorUserId
 * @param {(client: import('pg').PoolClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withActorTransaction(pool, actorUserId, fn) {
  if (!actorUserId) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Authenticated actor ID is required.');
  }
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [String(actorUserId)]);
    return fn(client);
  });
}
