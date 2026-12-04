import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useMemo, Suspense } from "react";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { PageHeader } from "@/components/app-shell";
import { cn } from "@/lib/utils";

const CoachesPage = lazyWithRetry(() =>
  import("@/route-pages/_authenticated/admin/coaches.index").then((m) => ({ default: m.CoachesPage })),
);
const StaffPage = lazyWithRetry(() =>
  import("@/route-pages/_authenticated/admin/staff").then((m) => ({ default: m.StaffPage })),
);

const TabFallback = () => (
  <div className="p-8 text-sm text-muted-foreground">Loading…</div>
);

type TabKey = "people" | "staff-media";
const TABS: { value: TabKey; label: string }[] = [
  { value: "people", label: "People" },
  { value: "staff-media", label: "Staff access" },
];
const LAST_TAB_KEY = "jf-admin-team-last-tab";
const isTab = (v: unknown): v is TabKey => typeof v === "string" && TABS.some((t) => t.value === v);

export const Route = createFileRoute("/_authenticated/admin/team")({
  validateSearch: (raw: Record<string, unknown>): { tab: TabKey; addCoach?: boolean; staffDraft?: string; teamUserId?: string } => {
    const t = raw?.tab;
    if (isTab(t)) return { tab: t,
      ...(t === "people" && raw.addCoach === true ? { addCoach: true } : {}),
      ...(t === "staff-media" && typeof raw.staffDraft === "string" ? { staffDraft: raw.staffDraft } : {}),
      ...(typeof raw.teamUserId === "string" ? { teamUserId: raw.teamUserId } : {}),
    };
    if (typeof t === "undefined" && typeof window !== "undefined") {
      try { const s = window.localStorage.getItem(LAST_TAB_KEY); if (isTab(s)) return { tab: s }; } catch {}
    }
    return { tab: "people" };
  },
  component: TeamWorkspace,
});

function TeamWorkspace() {
  const { tab, addCoach, staffDraft } = Route.useSearch();
  const navigate = useNavigate();
  useMemo(() => { try { window.localStorage.setItem(LAST_TAB_KEY, tab); } catch {} }, [tab]);
  const setTab = (n: TabKey) => navigate({ to: "/admin/team", search: { tab: n } });
  const clearAddCoach = useCallback(() => { void navigate({ to: "/admin/team", search: { tab: "people" }, replace: true }); }, [navigate]);
  return (
    <>
      <PageHeader title="Team" subtitle="Coaches and staff access." />
      <div className="border-b border-border bg-background/50">
        <div className="-mb-px flex gap-1 overflow-x-auto px-2 md:px-4">
          {TABS.map((t) => {
            const active = t.value === tab;
            return (
              <button key={t.value} type="button" onClick={() => setTab(t.value)}
                className={cn("shrink-0 whitespace-nowrap border-b-2 px-3 py-3 text-sm font-semibold transition-colors",
                  active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>{t.label}</button>
            );
          })}
        </div>
      </div>
      <div>
        <Suspense fallback={<TabFallback />}>
          {tab === "people" && <CoachesPage embedded openAddCoach={addCoach} onAddCoachHandled={clearAddCoach} />}
          {tab === "staff-media" && <StaffPage embedded staffDraft={staffDraft} />}
        </Suspense>
      </div>
    </>
  );
}