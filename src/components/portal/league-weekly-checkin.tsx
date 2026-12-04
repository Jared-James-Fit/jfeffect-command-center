import { Suspense, useState } from "react";
import { ChevronRight } from "lucide-react";
import { usePortalUserId, useViewingAsClient } from "@/lib/client-impersonation";
import { useLeagueWeeklyCheckin, useRefreshRecapLeague } from "@/lib/workouts/recap-league.queries";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { LeaguePersonalCheckin } from "./league-personal-checkin";

const CoachCheckin = lazyWithRetry(() => import("@/components/messages/messenger-checkin-card").then((m) => ({ default: m.MessengerCheckinRequestCard })));

export function LeagueWeeklyCheckin({ enabled }: { enabled: boolean }) {
  const viewer = usePortalUserId();
  const viewingAsClient = useViewingAsClient();
  const { data, refetch } = useLeagueWeeklyCheckin(viewer, enabled && !viewingAsClient);
  const refresh = useRefreshRecapLeague();
  const [open, setOpen] = useState(false);
  if (!data || viewingAsClient) return null;

  function submitted() {
    setOpen(false);
    void Promise.all([refetch(), refresh()]);
  }

  return (
    <>
      <button type="button" disabled={data.earned} onClick={() => setOpen(true)} className="flex min-h-11 w-full items-center justify-between px-4 text-left text-[14px] font-medium">
        Weekly check-in <span className="flex items-center gap-2 text-xs text-muted-foreground">
          {data.earned ? "15 pts earned" : "15 pts available"}{!data.earned && <ChevronRight size={15} />}
        </span>
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="dark mx-auto max-w-lg rounded-t-3xl bg-[#17171b] text-white">
          <SheetHeader className="mb-4 text-left"><SheetTitle>Weekly check-in</SheetTitle></SheetHeader>
          {data.checkinId ? <Suspense fallback={<p>Opening check-in…</p>}>
            <CoachCheckin clientId={data.clientId} submissionId={data.checkinId} taskType="weekly_checkin" role="client" onSubmitted={submitted} />
          </Suspense> : <LeaguePersonalCheckin onSaved={submitted} />}
        </SheetContent>
      </Sheet>
    </>
  );
}
