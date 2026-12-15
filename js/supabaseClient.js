import { getEnv, isConfigured } from './config.js';

let client = null;

export function getSupabase() {
  if (client) return client;
  if (!window.supabase?.createClient) {
    throw new Error('Supabase JS library failed to load.');
  }
  if (!isConfigured()) {
    throw new Error(
      'Supabase environment variables are missing. Run `npm run build` with SUPABASE_URL and SUPABASE_ANON_KEY configured.',
    );
  }
  const { supabaseUrl, supabaseAnonKey } = getEnv();
  client = window.supabase.createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return client;
}

export async function invokeFunction(fnName, body) {
  const sb = getSupabase();
  const { data, error } = await sb.functions.invoke(fnName, { body });
  if (error) {
    let message = error.message || `Function ${fnName} failed`;
    try {
      const ctx = error.context;
      if (ctx && typeof ctx.json === 'function') {
        const parsed = await ctx.json();
        if (parsed?.error) message = parsed.error;
      }
    } catch {
      // keep original error message
    }
    throw new Error(message);
  }
  return data;
}
