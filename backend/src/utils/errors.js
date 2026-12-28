export class AppError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} code
   * @param {string} message
   * @param {unknown} [details]
   */
  constructor(statusCode, code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message, code = 'VALIDATION_ERROR', details) =>
  new AppError(400, code, message, details);

export const unauthorized = (message = 'Authentication required.', code = 'UNAUTHENTICATED') =>
  new AppError(401, code, message);

export const forbidden = (message = 'You do not have permission to perform this action.', code = 'FORBIDDEN') =>
  new AppError(403, code, message);

export const notFound = (message = 'Requested resource was not found.', code = 'NOT_FOUND') =>
  new AppError(404, code, message);

export const conflict = (message, code = 'CONFLICT') =>
  new AppError(409, code, message);

export const serviceUnavailable = (message, code = 'SERVICE_UNAVAILABLE') =>
  new AppError(503, code, message);

/**
 * Translates PostgreSQL / PL/pgSQL driver errors into safe HTTP AppErrors
 * without leaking internal SQL statements, stack traces, or credentials.
 *
 * @param {unknown} err
 * @returns {AppError | null}
 */
export function mapPgError(err) {
  if (!err || typeof err !== 'object') return null;
  const code = err.code;
  const msg = String(err.message || '');

  if (code === '23505') {
    if (msg.includes('uq_trip_assignments_active_vehicle')) {
      return conflict('Vehicle is already assigned to an active trip.', 'VEHICLE_DOUBLE_BOOKED');
    }
    if (msg.includes('uq_trip_assignments_active_driver')) {
      return conflict('Driver is already assigned to an active trip.', 'DRIVER_DOUBLE_BOOKED');
    }
    if (msg.includes('registration_number')) {
      return conflict('A vehicle with this registration number already exists.', 'DUPLICATE_REGISTRATION');
    }
    if (msg.includes('license_number')) {
      return conflict('A driver with this license number already exists.', 'DUPLICATE_LICENSE');
    }
    if (msg.includes('email')) {
      return conflict('An account with this email already exists.', 'DUPLICATE_EMAIL');
    }
    return conflict('A conflicting record already exists.', 'DUPLICATE_RECORD');
  }

  if (code === '23503') {
    return conflict('Operation violates a relational reference or linked record exists.', 'FOREIGN_KEY_CONFLICT');
  }

  if (code === '23514' || code === '22P02' || code === '23502') {
    return badRequest('Invalid or out-of-range field value.', 'INVALID_INPUT');
  }

  // PL/pgSQL RAISE EXCEPTION from business-logic functions
  if (code === 'P0001') {
    const lower = msg.toLowerCase();
    if (lower.startsWith('forbidden')) return forbidden(msg);
    if (lower.startsWith('unauthorized')) return forbidden(msg);
    if (lower.includes('not found')) return notFound(msg);
    if (
      lower.includes('already') ||
      lower.includes('unavailable') ||
      lower.includes('currently') ||
      lower.includes('cannot be assigned') ||
      lower.includes('in shop') ||
      lower.includes('retired')
    ) {
      return conflict(msg, 'BUSINESS_RULE_CONFLICT');
    }
    return badRequest(msg, 'BUSINESS_RULE_VIOLATION');
  }

  return null;
}
