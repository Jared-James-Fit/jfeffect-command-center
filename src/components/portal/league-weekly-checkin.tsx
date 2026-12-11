import { Suspense, useState } from "react";
import { ChevronRight } from "lucide-react";
import { usePortalUserId, useViewingAsClient } from "@/lib/client-impersonation";
import { useLeagueWeeklyCheckin, useRefreshRecapLeague } from "@/lib/workouts/recap-league.queries";
import { useServiceTier } from "@/lib/service-tier";
import { useActionCentre } from "@/lib/action-centre.queries";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatLeaguePoints, LEAGUE_RULES } from "@/lib/league-points";
import { LeaguePersonalCheckin } from "./league-personal-checkin";

const WeekHook = lazyWithRetry(() => import("@/components/messages/messenger-checkin-card").then((m) => ({ default: m.YourWeekHook })));
const CoachCheckin = lazyWithRetry(() => import("@/components/messages/messenger-checkin-card").then((m) => ({ default: m.CheckinWizard })));

export function LeagueWeeklyCheckin({ enabled }: { enabled: boolean }) {
  const viewer = usePortalUserId();
  const viewingAsClient = useViewingAsClient();
  const { isCoaching, isSelfServe, clientId } = useServiceTier();
  const { data, refetch } = useLeagueWeeklyCheckin(viewer, enabled && !viewingAsClient);
  const { data: occurrences } = useActionCentre(isCoaching && !viewingAsClient ? clientId : null);
  const checkinId = occurrences?.find((occ) => occ.messenger_checkin_id)?.messenger_checkin_id ?? data?.checkinId;
  const refresh = useRefreshRecapLeague();
  const [open, setOpen] = useState(false);
  const [coached, setCoached] = useState<{ id: string; clientId: string } | null>(null);
  if ((!checkinId && !coached && !data) || viewingAsClient) return null;
  const points = formatLeaguePoints(LEAGUE_RULES.find((rule) => rule.key === "checkin")?.points);

  function submitted() {
    setOpen(false);
    void Promise.all([refetch(), refresh()]);
  }

  return (
    <>
      {checkinId && clientId ? (
        <button type="button" onClick={() => setCoached({ id: checkinId, clientId })}
          className="flex min-h-11 w-full items-center justify-between gap-2 px-4 text-left text-sm font-medium">
          <span className="py-2">Your Week <span className="block text-xs text-muted-foreground">
            <Suspense fallback={null}><WeekHook submissionId={checkinId} /></Suspense>
          </span></span>
          {data?.checkinId === checkinId && !data.earned
            ? <span className="shrink-0 text-xs text-muted-foreground">{points} pts available</span> : <ChevronRight size={15} />}
        </button>
      ) : data && (data.earned || isSelfServe) ? (
        <button type="button" disabled={data.earned} onClick={() => setOpen(true)}
          className="flex min-h-11 w-full items-center justify-between px-4 text-left text-sm font-medium">
          Weekly check-in <span className="flex items-center gap-2 text-xs text-muted-foreground">
            {`${points} pts ${data.earned ? "earned" : "available"}`}{!data.earned && <ChevronRight size={15} />}
          </span>
        </button>
      ) : null}
      {coached && <Suspense fallback={null}>
        <CoachCheckin open entry="league" clientId={coached.clientId} submissionId={coached.id} taskType="weekly_checkin"
          onOpenChange={(value) => { if (!value) setCoached(null); }} onSubmitted={submitted} />
      </Suspense>}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="dark mx-auto max-w-lg rounded-t-3xl bg-[#17171b] text-white">
          <SheetHeader className="mb-4 text-left"><SheetTitle>Weekly check-in</SheetTitle></SheetHeader>
          <LeaguePersonalCheckin onSaved={submitted} />
        </SheetContent>
      </Sheet>
    </>
  );
}
