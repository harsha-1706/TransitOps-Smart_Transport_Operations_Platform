import crypto from 'node:crypto';
import { forbidden } from '../utils/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Double-submit cookie CSRF guard for cookie-authenticated state-changing requests.
 * Requests using explicit Authorization: Bearer tokens are exempt (not sent automatically by browsers).
 */
export function createCsrfGuard(config) {
  return function csrfGuard(req, _res, next) {
    if (SAFE_METHODS.has(req.method)) return next();
    if (!req.auth || req.auth.authType === 'bearer') return next();

    const cookieVal = req.cookies?.[config.csrfCookieName];
    const headerVal = req.headers['x-csrf-token'];

    if (!safeEqual(cookieVal, headerVal)) {
      return next(forbidden('Invalid or missing CSRF token.', 'CSRF_VALIDATION_FAILED'));
    }
    return next();
  };
}
