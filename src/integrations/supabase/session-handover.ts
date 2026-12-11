/**
 * Backend move (Lovable Cloud → own Supabase project): a returning browser still
 * holds an access token issued by the old project, which the new project
 * rejects until it expires (up to an hour). Its refresh token was carried over
 * with the database, so marking the stored session as expired makes supabase-js
 * exchange it for a fresh one on load instead of sending a token the new backend
 * can't verify. Does nothing while the token's issuer is the current backend.
 */

/** The `iss` claim of a JWT, or null if it can't be read. */
export function tokenIssuer(jwt: unknown): string | null {
  if (typeof jwt !== "string") return null;
  const part = jwt.split(".")[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
    return typeof json?.iss === "string" ? json.iss : null;
  } catch {
    return null;
  }
}

/**
 * The stored session JSON with `expires_at` set to 0 when its access token was
 * issued by another backend than `supabaseUrl`; null when nothing should change.
 */
export function handoverSession(raw: string | null, supabaseUrl: string): string | null {
  if (!raw) return null;
  let session: Record<string, unknown>;
  try {
    session = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!session || typeof session !== "object" || typeof session.refresh_token !== "string")
    return null;
  const iss = tokenIssuer(session.access_token);
  if (!iss) return null;
  let issuerHost: string;
  let currentHost: string;
  try {
    issuerHost = new URL(iss).host;
    currentHost = new URL(supabaseUrl).host;
  } catch {
    return null;
  }
  if (issuerHost === currentHost || session.expires_at === 0) return null;
  return JSON.stringify({ ...session, expires_at: 0 });
}

/** Applies handoverSession to localStorage[key]; never throws. */
export function handOverStoredSession(key: string, supabaseUrl: string): void {
  try {
    if (typeof window === "undefined") return;
    const next = handoverSession(localStorage.getItem(key), supabaseUrl);
    if (next) localStorage.setItem(key, next);
  } catch {
    /* storage blocked: supabase-js keeps the session in memory anyway */
  }
}
