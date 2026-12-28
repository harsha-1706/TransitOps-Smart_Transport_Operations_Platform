import { getApiBaseUrl } from './config.js';

const CSRF_COOKIE_NAME = 'transitops_csrf';
const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

let inMemoryCsrfToken = '';
let onUnauthorizedCallback = null;

export class ApiError extends Error {
  constructor(message, { status = 500, code = 'API_ERROR', payload = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export function setCsrfToken(token) {
  inMemoryCsrfToken = String(token || '').trim();
}

export function clearCsrfToken() {
  inMemoryCsrfToken = '';
}

export function readCsrfTokenFromCookie() {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') return '';
  const pairs = document.cookie.split(';');
  for (const part of pairs) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (name === CSRF_COOKIE_NAME) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return '';
}

export function getActiveCsrfToken() {
  return inMemoryCsrfToken || readCsrfTokenFromCookie();
}

export function setUnauthorizedHandler(fn) {
  onUnauthorizedCallback = typeof fn === 'function' ? fn : null;
}

export function buildQueryString(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      qs.set(k, String(v).trim());
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export async function apiRequest(path, options = {}) {
  const {
    method = 'GET',
    body,
    headers = {},
    signal,
    suppressAuthHandler = false,
    fetchImpl = globalThis.fetch,
    baseUrl = getApiBaseUrl(),
  } = options;

  const upperMethod = String(method).toUpperCase();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${baseUrl.replace(/\/+$/, '')}${normalizedPath}`;

  const reqHeaders = {
    Accept: 'application/json',
    ...headers,
  };

  let serializedBody;
  if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
    serializedBody = typeof body === 'string' ? body : JSON.stringify(body);
  }

  if (MUTATING_METHODS.has(upperMethod)) {
    const csrf = getActiveCsrfToken();
    if (csrf) {
      reqHeaders['X-CSRF-Token'] = csrf;
    }
  }

  let res;
  try {
    res = await fetchImpl(url, {
      method: upperMethod,
      headers: reqHeaders,
      body: serializedBody,
      credentials: 'include',
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new ApiError('Request timed out or was cancelled.', { status: 408, code: 'REQUEST_ABORTED' });
    }
    throw new ApiError('Network error: unable to reach the TransitOps API server.', {
      status: 0,
      code: 'NETWORK_ERROR',
    });
  }

  const contentType = res.headers?.get?.('content-type') || '';
  let parsed = null;
  if (contentType.includes('application/json')) {
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
  } else {
    try {
      const txt = await res.text();
      parsed = txt ? { message: txt } : null;
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const code = parsed?.error?.code || (res.status === 401 ? 'UNAUTHORIZED' : 'API_ERROR');
    const msg = parsed?.error?.message || parsed?.message || `Request failed with status ${res.status}.`;
    const apiErr = new ApiError(msg, { status: res.status, code, payload: parsed });

    if (
      !suppressAuthHandler &&
      onUnauthorizedCallback &&
      (res.status === 401 || code === 'ACCOUNT_DEACTIVATED')
    ) {
      onUnauthorizedCallback(apiErr);
    }

    throw apiErr;
  }

  if (parsed && typeof parsed === 'object' && 'ok' in parsed && 'data' in parsed) {
    if (parsed.data && typeof parsed.data === 'object' && typeof parsed.data.csrfToken === 'string') {
      setCsrfToken(parsed.data.csrfToken);
    }
    return parsed.data;
  }

  return parsed;
}

export const api = {
  get: (path, opts) => apiRequest(path, { ...opts, method: 'GET' }),
  post: (path, body, opts) => apiRequest(path, { ...opts, method: 'POST', body }),
  patch: (path, body, opts) => apiRequest(path, { ...opts, method: 'PATCH', body }),
  put: (path, body, opts) => apiRequest(path, { ...opts, method: 'PUT', body }),
  delete: (path, opts) => apiRequest(path, { ...opts, method: 'DELETE' }),
};
