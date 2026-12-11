// Supabase bootstrap: the real login and the isolated coach read client are deliberately separate.
import { createClient } from '@supabase/supabase-js';
import type { Database } from './types';
import { browserAuthStorage } from './browser-storage';
import { handOverStoredSession } from './session-handover';
import { getCoachPovBoot } from '@/lib/pov/coach-pov-browser';
import { createCoachPovClient } from '@/lib/pov/coach-pov-client';

/** Browser session key; equals supabase-js's default for the original project (ref ojrsinmwkqfuukfmtryx). */
export const AUTH_STORAGE_KEY = 'sb-ojrsinmwkqfuukfmtryx-auth-token';

function createSupabaseClient() {
  // Use import.meta.env for client-side (Vite build-time replacement)
  // Fall back to process.env for SSR (server-side rendering)
  const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;

  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    const missing = [
      ...(!SUPABASE_URL ? ['SUPABASE_URL'] : []),
      ...(!SUPABASE_PUBLISHABLE_KEY ? ['SUPABASE_PUBLISHABLE_KEY'] : []),
    ];
    const message = `Missing Supabase environment variable(s): ${missing.join(', ')}. Set them on the Worker (deploy/cloudflare/worker-settings.json) and in .env.`;
    console.error(`[Supabase] ${message}`);
    throw new Error(message);
  }

  handOverStoredSession(AUTH_STORAGE_KEY, SUPABASE_URL);

  return createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      storage: browserAuthStorage(),
      // Pinned to the name supabase-js derives today from the original project
      // ref, so moving the backend to a new project keeps returning users'
      // stored sessions instead of orphaning them under the old name.
      storageKey: AUTH_STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: true,
    }
  });
}

let _supabase: ReturnType<typeof createSupabaseClient> | undefined;

// Import the supabase client like this:
// import { supabase } from "@/integrations/supabase/client";
export const actorSupabase = new Proxy({} as ReturnType<typeof createSupabaseClient>, {
  get(_, prop, receiver) {
    if (!_supabase) _supabase = createSupabaseClient();
    return Reflect.get(_supabase, prop, receiver);
  },
});


let scoped: ReturnType<typeof createSupabaseClient> | undefined;
export const supabase = new Proxy({} as ReturnType<typeof createSupabaseClient>, {
  get(_, prop, receiver) {
    if (!getCoachPovBoot()) return Reflect.get(actorSupabase, prop, receiver);
    if (!scoped) {
      const url=import.meta.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
      const key=import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
      if (!url || !key) throw new Error("Coach POV configuration unavailable");
      scoped=createCoachPovClient(url,key);
    }
    return Reflect.get(scoped,prop,scoped);
  },
});
