import { createClient } from '@supabase/supabase-js';

// Fallback to hardcoded string to avoid breaking Vercel immediately, but prioritize ENV
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://klapeabwtphxqdspiggv.supabase.co';
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_WJgO75r7N5OQ82XBmrvjsA_r3YCPENt';

/**
 * Purga cualquier rastro residual de sesiones/tokens/usuarios recientes en localStorage y sessionStorage
 * para garantizar 0 persistencia de credenciales o sesiones en el equipo.
 */
export const purgeBrowserAuthArtifacts = () => {
  if (typeof window === 'undefined') return;
  const stores = [window.localStorage, window.sessionStorage];
  for (const store of stores) {
    if (!store) continue;
    try {
      const keysToRemove = [];
      for (let i = 0; i < store.length; i += 1) {
        const k = store.key(i);
        if (!k) continue;
        if (
          k === 'cdi_supervisor_session' ||
          k === 'cdi_recent_logins' ||
          k === 'supabase.auth.token' ||
          /^sb-.*-auth-token/i.test(k)
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => store.removeItem(k));
    } catch (_) {
      // Ignorar si el almacenamiento está restringido por el navegador
    }
  }
};

// Limpiar de inmediato cualquier sesión heredada en disco antes de inicializar el cliente
purgeBrowserAuthArtifacts();

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
  realtime: {
    params: { eventsPerSecond: 5 },
    reconnectAfterMs: (tries) => Math.min(30000, 1000 * Math.pow(2, Math.min(tries, 5))),
  },
});

/**
 * Desconecta de forma segura todos los canales y el socket Realtime activo (ej. al cerrar sesión o quedar offline).
 */
export const disconnectAllSupabaseRealtime = () => {
  try {
    supabase.removeAllChannels();
    if (supabase.realtime && typeof supabase.realtime.disconnect === 'function') {
      supabase.realtime.disconnect();
    }
  } catch (_) {}
};

/**
 * Clasifica errores de PostgREST / red / RLS para aplicar el fallback o backoff adecuado sin saturar la consola.
 * @returns {'NETWORK' | 'AUTH_RLS' | 'MISSING_COLUMN' | 'OTHER'}
 */
export const classifySupabaseError = (err) => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'NETWORK';
  }
  if (!err) return 'OTHER';
  const status = Number(err.status || err.statusCode || 0);
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err.details || err.hint || err || '').toLowerCase();

  if (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('err_name_not_resolved') ||
    msg.includes('network request failed') ||
    msg.includes('aborterror')
  ) {
    return 'NETWORK';
  }

  if (
    status === 401 ||
    status === 403 ||
    code === '42501' ||
    code === 'PGRST301' ||
    code === 'PGRST302' ||
    msg.includes('row-level security') ||
    msg.includes('permission denied') ||
    msg.includes('jwt') ||
    msg.includes('unauthorized')
  ) {
    return 'AUTH_RLS';
  }

  if (
    code === '42703' ||
    code === 'PGRST204' ||
    code === 'PGRST100' ||
    (status === 400 &&
      (msg.includes('column') ||
        msg.includes('does not exist') ||
        msg.includes('schema cache') ||
        msg.includes('updated_at')))
  ) {
    return 'MISSING_COLUMN';
  }

  return 'OTHER';
};
