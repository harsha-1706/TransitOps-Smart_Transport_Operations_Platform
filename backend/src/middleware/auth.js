import jwt from 'jsonwebtoken';
import { forbidden, serviceUnavailable, unauthorized } from '../utils/errors.js';

export function extractAuthToken(req, cookieName) {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return { token, authType: 'bearer' };
  }
  const cookieToken = req.cookies?.[cookieName];
  if (cookieToken && typeof cookieToken === 'string') {
    return { token: cookieToken.trim(), authType: 'cookie' };
  }
  return null;
}

/**
 * Authenticates requests via signed JWT + active server-side session in public.auth_sessions.
 */
export function createRequireAuth(config, pool) {
  return async function requireAuth(req, _res, next) {
    try {
      if (!pool) {
        return next(serviceUnavailable('Database connection pool is not configured.', 'DATABASE_NOT_CONFIGURED'));
      }
      if (!config.jwtSecret) {
        return next(serviceUnavailable('Authentication secret is not configured.', 'AUTH_NOT_CONFIGURED'));
      }

      const extracted = extractAuthToken(req, config.sessionCookieName);
      if (!extracted) {
        return next(unauthorized('Authentication required.'));
      }

      let decoded;
      try {
        decoded = jwt.verify(extracted.token, config.jwtSecret, { algorithms: ['HS256'] });
      } catch {
        return next(unauthorized('Invalid or expired session token.', 'INVALID_TOKEN'));
      }

      const userId = decoded?.sub;
      const sessionId = decoded?.jti;
      if (!userId || !sessionId) {
        return next(unauthorized('Malformed session token.', 'INVALID_TOKEN'));
      }

      const { rows } = await pool.query(
        `SELECT
           s.id AS session_id,
           s.expires_at,
           u.id AS user_id,
           u.email,
           u.email_verified,
           p.full_name,
           p.phone,
           p.avatar_url,
           p.notification_prefs,
           p.is_active,
           ur.role
         FROM public.auth_sessions s
         JOIN public.users u ON u.id = s.user_id
         JOIN public.profiles p ON p.id = u.id
         JOIN public.user_roles ur ON ur.user_id = u.id
         WHERE s.id = $1
           AND s.user_id = $2
           AND s.revoked_at IS NULL
           AND s.expires_at > now()
         LIMIT 1`,
        [sessionId, userId],
      );

      if (rows.length === 0) {
        return next(unauthorized('Session has expired or been logged out.', 'SESSION_REVOKED'));
      }

      const row = rows[0];
      if (!row.is_active) {
        return next(forbidden('Your TransitOps account has been deactivated. Contact a Fleet Manager.', 'ACCOUNT_DEACTIVATED'));
      }

      req.auth = {
        userId: row.user_id,
        sessionId: row.session_id,
        email: row.email,
        emailVerified: row.email_verified,
        role: row.role,
        authType: extracted.authType,
        profile: {
          id: row.user_id,
          email: row.email,
          full_name: row.full_name,
          phone: row.phone,
          avatar_url: row.avatar_url,
          notification_prefs: row.notification_prefs,
          is_active: row.is_active,
        },
      };

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * Enforces that req.auth.role belongs to the allowed roles list.
 *
 * @param {string[]} allowedRoles
 */
export function requireRole(allowedRoles) {
  const allowed = new Set(allowedRoles);
  return function roleGuard(req, _res, next) {
    if (!req.auth) {
      return next(unauthorized('Authentication required.'));
    }
    if (!allowed.has(req.auth.role)) {
      return next(forbidden(`Role '${req.auth.role}' is not authorized for this resource.`));
    }
    return next();
  };
}

export const requireManager = requireRole(['Manager']);
