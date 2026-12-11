import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { CLIENT_VIEW_HOME } from "@/lib/launch-home";
import { todayLocalISO } from "@/lib/today";
import { beginPov } from "@/lib/pov/pov-client";
import type { PovMode } from "@/lib/pov/pov-rules";
import { purgeClientData } from "@/lib/pov/purge-client-cache";
import { useQueryClient } from "@tanstack/react-query";

/**
 * Client view straight onto a day's workout (today by default): the Workouts
 * page opens it when that day holds exactly one, else shows that day, where a
 * workout can be picked or moved. Logging there saves as the client.
 */
export function clientWorkoutHref(date: string = todayLocalISO()): string {
  return `/portal/workouts?open=${date}`;
}

/**
 * Open the app as a client ("View as client"), landing on `to` (default
 * Crew, where their app opens). Coming back out returns to the page you left from.
 *
 * Uses a full page load instead of navigate(): the portal reads the stored
 * POV on mount, and a client-side navigation can render the portal before the
 * impersonation state has propagated.
 */
export function scheduledWorkoutHref(dayId: string, instanceId: string | null, mode: "view" | "edit"): string {
  const search = new URLSearchParams(mode === "view" ? { readonly: "1" } : { edit: "1" });
  if (instanceId) search.set("instance", instanceId);
  return `/portal/workouts/${encodeURIComponent(dayId)}?${search.toString()}`;
}

export function useEnterClientPov() {
  const { role, viewOnly, coachPov } = useAuth();
  const impersonation = useClientImpersonation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  // Viewing a coach's workspace: client view hands off to the administrator's own
  // client view (the coach view closes first; views never nest).
  const coachHandoff = coachPov?.targetRole === "coach";
  // A view-only login (or a team preview) can't open client view: the server refuses it.
  const canPov = ((role === "admin" || role === "coach") && !viewOnly) || coachHandoff;

  const enter = async (
    clientId: string,
    opts: { to?: string; fallbackName?: string | null; mode?: PovMode } = {},
  ) => {
    if (busy || !canPov) return;
    setBusy(true);
    if (coachHandoff) {
      queueClientViewHandoff({ clientId, to: opts.to, name: opts.fallbackName ?? null, mode: opts.mode });
      const { exitCoachPov } = await import("@/lib/pov/coach-pov-browser");
      await exitCoachPov("/admin/clients");
      return;
    }
    try {
      // One tap, nothing asked: the server decides (an admin any account, a coach only their
      // assigned clients; a refusal is on the access record) and it opens view-only.
      const { data } = await supabase.from("clients").select("user_id, full_name").eq("id", clientId).maybeSingle();
      const name = data?.full_name ?? opts.fallbackName ?? null;
      // Opening today's workout is logging a session: it starts with edits on.
      const logging = !!opts.to?.startsWith("/portal/workouts?open=");
      let pov;
      try {
        pov = await beginPov(clientId, { mode: opts.mode ?? (logging ? "edit" : "view") });
      } catch (e) {
        // no access (reassigned, removed): nothing about the account stays on this device
        purgeClientData(qc, [clientId, data?.user_id]);
        throw e;
      }
      if (!pov) {
        setBusy(false);
        return;
      }
      const returnTo = typeof window !== "undefined" ? window.location.pathname + window.location.search : "/admin/clients";
      impersonation.start({ id: clientId, user_id: data?.user_id ?? null, full_name: name, pov }, returnTo);
      if (!data?.user_id) {
        toast.message("Their account isn't set up yet, so most of it will be empty.");
      }
      window.location.href = opts.to ?? CLIENT_VIEW_HOME;
    } catch (e: any) {
      toast.error(e?.message ?? "Could not enter POV");
      setBusy(false);
    }
  };

  return { enter, busy, canPov };
}

/** A client view asked for from inside a coach view, opened once the administrator's own app is back. */
const HANDOFF_KEY = "jfeffect.clientViewHandoff";
const HANDOFF_MAX_AGE_MS = 2 * 60_000;
type ClientViewHandoff = { clientId: string; to?: string; name: string | null; mode?: PovMode; at: number };

export function queueClientViewHandoff(h: Omit<ClientViewHandoff, "at">) {
  try { sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ ...h, at: Date.now() })); } catch { /* the coach view still closes */ }
}

/** Read once and cleared: only this tab, only fresh, only a well-formed client id. */
export function takeClientViewHandoff(now = Date.now()): ClientViewHandoff | null {
  try {
    const raw = sessionStorage.getItem(HANDOFF_KEY);
    if (raw === null) return null;
    sessionStorage.removeItem(HANDOFF_KEY);
    const h = JSON.parse(raw) as ClientViewHandoff;
    if (!h || typeof h.clientId !== "string" || !/^[0-9a-f-]{36}$/i.test(h.clientId)) return null;
    if (!Number.isFinite(h.at) || now - h.at > HANDOFF_MAX_AGE_MS || h.at > now + 5_000) return null;
    if (h.to !== undefined && (typeof h.to !== "string" || !h.to.startsWith("/portal/"))) return null;
    if (h.mode !== undefined && h.mode !== "view" && h.mode !== "edit") return null;
    return h;
  } catch {
    return null;
  }
}

/** Mounted in the administrator's own staff app: finishes a hand-off from a coach view. */
export function useClientViewHandoff() {
  const { role, viewOnly, coachPov, loading } = useAuth();
  const pov = useEnterClientPov();
  const started = useRef(false);
  useEffect(() => {
    if (started.current || loading || coachPov || viewOnly || role !== "admin") return;
    const h = takeClientViewHandoff();
    if (!h) return;
    started.current = true;
    void pov.enter(h.clientId, { to: h.to, fallbackName: h.name, mode: h.mode });
  }, [loading, coachPov, viewOnly, role, pov]);
}
