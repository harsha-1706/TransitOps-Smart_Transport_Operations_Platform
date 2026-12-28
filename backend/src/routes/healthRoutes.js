import { Router } from 'express';
import { serviceUnavailable } from '../utils/errors.js';

export function createHealthRouter(pool) {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      data: {
        service: 'transitops-api',
        status: 'healthy',
        timestamp: new Date().toISOString(),
      },
    });
  });

  router.get('/health/database', async (_req, res, next) => {
    if (!pool) {
      return next(serviceUnavailable('Database connection pool is not configured.', 'DATABASE_NOT_CONFIGURED'));
    }
    try {
      const result = await pool.query(
        `SELECT 1 AS ok, current_database() AS database, (SELECT count(*)::int FROM public.vehicles) AS vehicles_count`,
      );
      return res.json({
        ok: true,
        data: {
          status: 'connected',
          database: result.rows[0].database,
          vehicles_count: result.rows[0].vehicles_count,
          timestamp: new Date().toISOString(),
        },
      });
    } catch {
      return next(serviceUnavailable('Neon PostgreSQL database is unreachable.', 'DATABASE_UNREACHABLE'));
    }
  });

  return router;
}
