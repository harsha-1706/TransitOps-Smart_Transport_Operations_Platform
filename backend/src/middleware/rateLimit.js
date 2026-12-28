import rateLimit from 'express-rate-limit';

export function createAuthRateLimiter(maxOverride) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: maxOverride ?? 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many authentication attempts. Please try again later.',
      },
    },
  });
}

export function createPasswordResetRateLimiter(maxOverride) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: maxOverride ?? 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many password reset requests. Please try again later.',
      },
    },
  });
}

export function createGeoRateLimiter(maxOverride) {
  return rateLimit({
    windowMs: 60 * 1000,
    max: maxOverride ?? 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Geocoding/routing rate limit exceeded. Please wait a moment.',
      },
    },
  });
}
