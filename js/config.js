export function getEnv() {
  const env = (typeof window !== 'undefined' && window.__TRANSITOPS_ENV__) || {};
  const rawBase = String(env.API_BASE_URL || '/api/v1').trim();
  const apiBaseUrl = rawBase.replace(/\/+$/, '') || '/api/v1';
  return { apiBaseUrl };
}

export function getApiBaseUrl() {
  return getEnv().apiBaseUrl;
}

export function isConfigured() {
  const { apiBaseUrl } = getEnv();
  return Boolean(apiBaseUrl);
}
