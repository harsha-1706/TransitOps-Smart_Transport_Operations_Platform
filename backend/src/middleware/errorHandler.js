import { AppError, mapPgError } from '../utils/errors.js';

export function notFoundHandler(req, res) {
  res.status(404).json({
    ok: false,
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} not found.`,
    },
  });
}

export function errorHandler(err, _req, res, _next) {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      ok: false,
      error: { code: 'INVALID_JSON', message: 'Malformed JSON request payload.' },
    });
  }

  if (err?.message === 'Not allowed by CORS') {
    return res.status(403).json({
      ok: false,
      error: { code: 'CORS_FORBIDDEN', message: 'Origin is not allowed by CORS policy.' },
    });
  }

  const mapped = err instanceof AppError ? err : mapPgError(err);
  if (mapped) {
    return res.status(mapped.statusCode).json({
      ok: false,
      error: {
        code: mapped.code,
        message: mapped.message,
        ...(mapped.details ? { details: mapped.details } : {}),
      },
    });
  }

  // Log safe summary without leaking credentials or full SQL
  console.error('[transitops-api] Unhandled error:', err?.code || err?.name || 'Error');
  return res.status(500).json({
    ok: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected internal error occurred.',
    },
  });
}
