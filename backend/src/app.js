import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { createRequireAuth } from './middleware/auth.js';
import { createCsrfGuard } from './middleware/csrf.js';
import {
  createAuthRateLimiter,
  createGeoRateLimiter,
  createPasswordResetRateLimiter,
} from './middleware/rateLimit.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createHealthRouter } from './routes/healthRoutes.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createFleetRouter } from './routes/fleetRoutes.js';

/**
 * Builds and configures the Express application without opening a listening socket.
 *
 * @param {ReturnType<import('./config/env.js').loadEnv>} config
 * @param {{
 *   pool?: import('pg').Pool | null,
 *   mailerHook?: Function | null,
 *   fetchFn?: typeof fetch,
 *   rateLimits?: { authMax?: number, resetMax?: number, geoMax?: number }
 * }} [deps]
 */
export function createApp(config, deps = {}) {
  const { pool = null, mailerHook = null, fetchFn = fetch, rateLimits = {} } = deps;
  const app = express();

  app.disable('x-powered-by');
  if (config.isServerless) {
    app.set('trust proxy', 1);
  }

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );

  const allowedOrigins = new Set(config.corsOrigins);
  app.use(
    cors((req, callback) => {
      const origin = req.headers.origin;
      if (!origin) {
        return callback(null, { origin: true, credentials: true });
      }
      let sameOrigin = false;
      try {
        const originUrl = new URL(origin);
        const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
        if (reqHost && originUrl.host === reqHost) {
          sameOrigin = true;
        }
      } catch {
        sameOrigin = false;
      }

      if (sameOrigin || allowedOrigins.has(origin)) {
        return callback(null, {
          origin: true,
          credentials: true,
          methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
          allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
        });
      }
      return callback(new Error('Not allowed by CORS'));
    }),
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const requireAuth = createRequireAuth(config, pool);
  const csrfGuard = createCsrfGuard(config);
  const authLimiter = createAuthRateLimiter(rateLimits.authMax);
  const resetLimiter = createPasswordResetRateLimiter(rateLimits.resetMax);
  const geoLimiter = createGeoRateLimiter(rateLimits.geoMax);

  app.use('/api/v1', createHealthRouter(pool));
  app.use(
    '/api/v1/auth',
    createAuthRouter({ config, pool, requireAuth, csrfGuard, authLimiter, resetLimiter, mailerHook }),
  );
  app.use('/api/v1', createFleetRouter({ pool, requireAuth, csrfGuard, geoLimiter, fetchFn }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
