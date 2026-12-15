export function getEnv() {
  const env = window.__TRANSITOPS_ENV__ || {};
  return {
    supabaseUrl: String(env.SUPABASE_URL || '').trim(),
    supabaseAnonKey: String(env.SUPABASE_ANON_KEY || '').trim(),
  };
}

export function isConfigured() {
  const { supabaseUrl, supabaseAnonKey } = getEnv();
  return Boolean(supabaseUrl && supabaseAnonKey && supabaseUrl.startsWith('https://'));
}
