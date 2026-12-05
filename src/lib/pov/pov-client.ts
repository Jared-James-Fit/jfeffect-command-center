import { startPovSessionFn, setPovModeFn, type PovServerState } from "@/lib/pov/pov-session.functions";
import { startStatusWords, type PovMode, type PovSession } from "@/lib/pov/pov-rules";

export function toPovSession(s: PovServerState): PovSession | null {
  if (s.status !== "ok" || !s.id || !s.expires_at || !s.max_until) return null;
  return {
    id: s.id,
    mode: s.mode === "edit" ? "edit" : "view",
    expiresAt: s.expires_at,
    maxUntil: s.max_until,
    editUntil: s.edit_until ?? null,
  };
}

/**
 * Open an authorized account view. Logging a session can start with edits on.
 */
export async function beginPov(clientId: string, opts: { mode?: PovMode } = {}): Promise<PovSession | null> {
  const out = await startPovSessionFn({ data: { clientId, mode: opts.mode ?? "view" } });
  if (out.status !== "ok") throw new Error(startStatusWords(out.status) ?? "Couldn't open the account.");
  return toPovSession(out);
}

/** The server rechecks the staff member's access before changing modes. */
export async function changePovMode(session: PovSession, mode: PovMode): Promise<PovSession | null> {
  const out = await setPovModeFn({ data: { sessionId: session.id, mode } });
  if (out.status !== "ok") throw new Error(startStatusWords(out.status) ?? "Couldn't change edit mode.");
  return toPovSession(out);
}
