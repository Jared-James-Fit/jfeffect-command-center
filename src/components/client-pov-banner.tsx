import { useEffect, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { ArrowRightLeft, PenLine } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { changePovMode, toPovSession } from "@/lib/pov/pov-client";
import { endPovFn, touchPovFn } from "@/lib/pov/pov-session.functions";
import { endedWords, POV_TOUCH_MS, timeLeft } from "@/lib/pov/pov-rules";
import { installPovFetchGuard, povEditing, putBackPovEvents, recordPovPage, takePovEvents } from "@/lib/pov/pov-store";
import { purgeClientData } from "@/lib/pov/purge-client-cache";
import { AccountPovBanner, AccountPovFrame } from "@/components/pov/account-pov-chrome";

/**
 * A thin red frame around the whole screen while a coach/admin is viewing as a client, so
 * it's obvious at a glance you are NOT in your own account. Pure overlay: it never blocks taps
 * or changes layout.
 */
export function PovFrame() {
  const { isImpersonating, client } = useClientImpersonation();
  if (!isImpersonating || !client) return null;
  return <AccountPovFrame />;
}

export function ClientPovBanner() {
  const { client, isImpersonating, stop, returnTo, updatePov } = useClientImpersonation();
  const navigate = useNavigate();
  const shown = isImpersonating && !!client;

  const back = returnTo ?? (client ? `/admin/clients/${client.id}` : "/admin/clients");
  const pov = client?.pov ?? null;
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const [now, setNow] = useState(() => Date.now());
  const [switching, setSwitching] = useState(false);
  const qc = useQueryClient();
  // Private viewer-relative results cannot outlive the authorized session.
  useEffect(() => {
    const id = pov?.id;
    if (!id) return;
    return () => {
      qc.removeQueries({ queryKey: ["pov-crew", id] });
      for (const prefix of ["membership-agreement", "legal-status", "legal-history"]) qc.removeQueries({ queryKey: [prefix, "pov", id] });
    };
  }, [qc, pov?.id]);

  const exit = (why: string = "exit") => {
    const target = back;
    if (pov) void endPovFn({ data: { sessionId: pov.id, why } }).catch(() => {});
    stop();
    navigate({ to: target });
  };

  // Direct database writes are checked before they leave while the view is view-only.
  useEffect(() => {
    if (shown) installPovFetchGuard((import.meta as any).env?.VITE_SUPABASE_URL);
  }, [shown]);

  // Every page opened is on the record.
  useEffect(() => {
    if (pov) recordPovPage(pathname);
  }, [pathname, pov?.id]);

  // Report in once a minute (and when leaving the tab): extends the view, sends what was opened
  // and changed, and learns if it ended (30 minutes idle, 4 hours at most).
  useEffect(() => {
    if (!pov) return;
    let alive = true;
    const touch = async () => {
      const events = takePovEvents();
      try {
        const out = await touchPovFn({ data: { sessionId: pov.id, events } });
        if (!alive) return;
        if (out.status !== "ok") {
          // Ended on the server: timed out, replaced, or access taken away (then nothing loaded
          // about the account stays on this device).
          const why = endedWords(out.end_reason);
          toast.message("This account view ended.", why ? { description: why } : undefined);
          if (out.end_reason === "revoked" && client) purgeClientData(qc, [client.id, client.user_id]);
          stop();
          navigate({ to: back });
          return;
        }
        const next = toPovSession(out);
        if (next && (next.mode !== pov.mode || next.expiresAt !== pov.expiresAt || next.editUntil !== pov.editUntil)) updatePov(next);
      } catch {
        putBackPovEvents(events);
      }
    };
    const t = window.setInterval(() => void touch(), POV_TOUCH_MS);
    const tick = window.setInterval(() => setNow(Date.now()), 15_000);
    const onHide = () => {
      if (document.visibilityState === "hidden") void touch();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      alive = false;
      window.clearInterval(t);
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", onHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pov?.id, pov?.mode, pov?.expiresAt, pov?.editUntil]);

  if (!isImpersonating || !client) return null;

  const editing = povEditing(pov, now);
  const switchClient = () => {
    window.dispatchEvent(new CustomEvent("open-client-pov-picker"));
  };
  const toggleEdits = async () => {
    if (!pov || switching) return;
    setSwitching(true);
    try {
      const next = await changePovMode(pov, editing ? "view" : "edit");
      if (next) updatePov(next);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't change that");
    } finally {
      setSwitching(false);
    }
  };

  const first = (client.full_name ?? "").trim().split(/\s+/)[0] || "client";
  return (
    <AccountPovBanner
      name={client.full_name ?? first}
      status={!pov ? "Opening…" : editing ? `Editing · ${timeLeft(pov.editUntil, now)} left` : "View only"}
      mode={editing ? "edit" : "view"}
      onExit={() => exit()}
    >
    {pov && (
      <label
        className="flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-1.5 text-xs font-semibold hover:bg-destructive/10"
        data-pov-edit-toggle
      >
        <PenLine className="h-3.5 w-3.5" aria-hidden />
        <span>Edit</span>
        <Switch
          checked={editing}
          disabled={switching}
          onCheckedChange={() => void toggleEdits()}
          aria-label={editing ? `Stop editing ${first}'s account` : `Edit ${first}'s account`}
        />
      </label>
    )}
    <Button size="sm" variant="ghost" className="hidden h-9 shrink-0 gap-1 px-2 text-xs sm:inline-flex" onClick={switchClient}>
      <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden />
      <span>Switch</span>
    </Button>
    </AccountPovBanner>
  );
}
