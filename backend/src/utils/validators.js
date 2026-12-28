import { badRequest } from './errors.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const VALID_ROLES = ['Manager', 'Safety Officer', 'Dispatcher', 'Financial Analyst'];
export const VEHICLE_TYPES = ['Bus', 'Truck', 'Van', 'Mini Truck', 'Trailer'];
export const FUEL_TYPES = ['Diesel', 'Petrol', 'CNG', 'Electric', 'Hybrid'];
export const RECORD_FUEL_TYPES = ['Diesel', 'Petrol', 'CNG', 'Electric'];
export const VEHICLE_STATUSES = ['Available', 'On Trip', 'In Shop', 'Retired'];
export const DRIVER_STATUSES = ['Available', 'On Trip', 'Off Duty', 'Suspended'];
export const SAFETY_RECORD_TYPES = ['Violation', 'Incident', 'Inspection', 'Commendation', 'Training'];
export const SAFETY_SEVERITIES = ['Low', 'Medium', 'High', 'Critical'];
export const MAINT_CATEGORIES = ['Preventive', 'Repair', 'Inspection', 'Tire & Brake', 'Engine & Transmission', 'Electrical', 'Bodywork', 'Other'];
export const EXPENSE_CATEGORIES = ['Toll', 'Driver Allowance', 'Parking', 'Permit & Tax', 'Insurance', 'Loading/Unloading', 'Other'];

export function assertUuid(val, fieldName = 'id') {
  const s = String(val ?? '').trim();
  if (!UUID_RE.test(s)) {
    throw badRequest(`Invalid ${fieldName}: expected a valid UUID.`);
  }
  return s;
}

export function assertEmail(val) {
  const email = String(val ?? '').trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw badRequest('A valid email address is required.');
  }
  return email;
}

export function assertPassword(val, fieldName = 'password') {
  const pw = String(val ?? '');
  if (pw.length < 8 || pw.length > 128) {
    throw badRequest(`${fieldName} must be between 8 and 128 characters.`);
  }
  return pw;
}

export function assertNonEmptyString(val, fieldName, minLen = 1, maxLen = 300) {
  const s = String(val ?? '').trim();
  if (s.length < minLen || s.length > maxLen) {
    throw badRequest(`${fieldName} must be between ${minLen} and ${maxLen} characters.`);
  }
  return s;
}

export function optionalString(val, maxLen = 1000) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s) return null;
  if (s.length > maxLen) {
    throw badRequest(`Field exceeds maximum length of ${maxLen} characters.`);
  }
  return s;
}

export function assertEnum(val, allowed, fieldName) {
  const s = String(val ?? '').trim();
  if (!allowed.includes(s)) {
    throw badRequest(`Invalid ${fieldName}. Allowed values: ${allowed.join(', ')}.`);
  }
  return s;
}

export function assertNumber(val, fieldName, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(val);
  if (val === '' || val === null || val === undefined || !Number.isFinite(n)) {
    throw badRequest(`${fieldName} must be a valid number.`);
  }
  if (n < min || n > max) {
    throw badRequest(`${fieldName} must be between ${min} and ${max}.`);
  }
  return n;
}

export function optionalNumber(val, fieldName, opts = {}) {
  if (val === undefined || val === null || val === '') return null;
  return assertNumber(val, fieldName, opts);
}

export function assertDateISO(val, fieldName = 'date') {
  const s = String(val ?? '').trim();
  if (!DATE_RE.test(s) || Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())) {
    throw badRequest(`${fieldName} must be a valid YYYY-MM-DD date.`);
  }
  return s;
}

export function optionalDateISO(val, fieldName = 'date') {
  if (val === undefined || val === null || val === '') return null;
  return assertDateISO(val, fieldName);
}
