/**
 * The admin's discreet strip while operating as an account (Operate as,
 * src/lib/pov/operate-client.ts): who, view only or editing, Edit, Return to
 * admin. Shown only to the admin's own device (the marker the start left)
 * and only once the server confirms this session is an Operate-as session;
 * the person themselves never sees it. Keeps the session alive with the
 * pages visited and ends back on the admin's own session.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { LogOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { getOperateStateFn, setOperateModeFn, touchOperateFn } from "@/lib/pov/operate.functions";
import { readOperateMarker, returnToAdmin } from "@/lib/pov/operate-client";
import { operateBarWords, type OperateMode } from "@/lib/pov/operate-rules";
import { installPovFetchGuard, recordPovPage, setOperateViewOnly, takePovEvents } from "@/lib/pov/pov-store";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function OperateAsBar() {
  const { user } = useAuth();
  const marker = typeof window === "undefined" ? null : readOperateMarker();
  const mine = !!marker && !!user && marker.targetUserId === user.id;
  const stateFn = useServerFn(getOperateStateFn);
  const modeFn = useServerFn(setOperateModeFn);
  const touchFn = useServerFn(touchOperateFn);
  const [mode, setMode] = useState<OperateMode | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  // confirm with the server; anything else (ended, expired) goes back to the admin
  useEffect(() => {
    if (!mine) return;
    let live = true;
    stateFn()
      .then((s) => {
        if (!live) return;
        if (!s) {
          toast("Operate as ended. Back to your account.");
          void returnToAdmin({ ended: true });
          return;
        }
        setMode(s.mode);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine]);

  // view only: direct database writes are refused on the device too
  useEffect(() => {
    if (!mine || !mode) return;
    installPovFetchGuard((import.meta as any).env?.VITE_SUPABASE_URL);
    setOperateViewOnly(mode !== "edit");
    return () => setOperateViewOnly(false);
  }, [mine, mode]);

  useEffect(() => {
    if (mine && mode) recordPovPage(pathname);
  }, [mine, mode, pathname]);

  // keep alive with what happened; an ended session goes back to the admin
  useEffect(() => {
    if (!mine || !mode) return;
    const tick = () =>
      touchFn({ data: { events: takePovEvents(60).map((e) => ({ kind: e.kind, detail: { path: e.path, method: e.method, target: e.target } })) } })
        .then((r) => {
          if (r.status === "ended") {
            toast("Operate as ended. Back to your account.");
            void returnToAdmin({ ended: true });
          }
        })
        .catch(() => undefined);
    const id = window.setInterval(tick, 60_000);
    const onHide = () => document.visibilityState === "hidden" && tick();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine, mode]);

  // the minted session was ended elsewhere (the sweep): back to the admin's own
  useEffect(() => {
    if (!marker) return;
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT" && readOperateMarker()) void returnToAdmin({ ended: true });
    });
    return () => data.subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!marker]);

  // top bars start under the strip (the same variables the client view's banner sets)
  const shown = mine && !!mode;
  useIsomorphicLayoutEffect(() => {
    const el = ref.current;
    const root = document.documentElement;
    if (!shown || !el) return;
    const set = () => root.style.setProperty("--pov-banner-h", `${el.getBoundingClientRect().height}px`);
    set();
    root.setAttribute("data-pov-banner-on", "");
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(set) : null;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.removeAttribute("data-pov-banner-on");
      root.style.removeProperty("--pov-banner-h");
    };
  }, [shown]);

  if (!shown || !marker || !mode) return null;
  const toggle = async (on: boolean) => {
    setBusy(true);
    try {
      const r = await modeFn({ data: { mode: on ? "edit" : "view" } });
      if (r.status === "confirm") toast("Edits on a real account need a fresh two-step: return to admin and start again.");
      else if (r.status === "ended") void returnToAdmin({ ended: true });
      else setMode(on ? "edit" : "view");
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't change that");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      ref={ref}
      data-pov-banner
      data-operate-bar
      data-pov-mode={mode}
      className="sticky top-0 z-50 w-full border-b border-border bg-muted text-foreground"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <div className="flex min-h-9 items-center gap-2 px-3 py-1 text-[12px] sm:px-4">
        <span className="min-w-0 flex-1 truncate font-medium">{operateBarWords(marker, mode)}</span>
        <label className="flex h-8 shrink-0 items-center gap-1.5 text-[12px] font-medium">
          Edit
          <Switch checked={mode === "edit"} disabled={busy} onCheckedChange={(v) => void toggle(v)} aria-label="Edit this account" />
        </label>
        <Button size="sm" variant="ghost" className="h-8 gap-1 px-2 text-[12px]" onClick={() => void returnToAdmin()} data-operate-exit>
          <LogOut className="h-3.5 w-3.5" aria-hidden /> Return to admin
        </Button>
      </div>
    </div>
  );
}
