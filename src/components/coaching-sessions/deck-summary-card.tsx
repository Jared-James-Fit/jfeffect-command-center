/**
 * The meeting's presentation, on the command centre (Dec 2 2026): how many
 * slides it has (and how many show), whether the plan has updates for slides
 * the coach edited, the first slide as a picture, and the two things to do
 * with it: edit it, or present it (opens the shared screen in its own window
 * and starts the meeting, like the command centre's own Present).
 */
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { MonitorPlay, Pencil, Presentation, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getDeckFn } from "@/lib/coaching-sessions/deck.functions";
import { updateSessionFn } from "@/lib/coaching-sessions/sessions.functions";
import { DECK_TEMPLATES, type Deck, type MeetingFormSummary } from "@/lib/coaching-sessions/deck";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { deckKey } from "./deck-state";
import { SlideThumb, canvasOf } from "./slide-canvas";
import { sessionKey } from "./keys";

export function DeckSummaryCard({ sessionId }: { sessionId: string }) {
  const qc = useQueryClient();
  const read = useServerFn(getDeckFn);
  const q = useQuery({ queryKey: deckKey(sessionId), queryFn: () => read({ data: { sessionId } }), staleTime: 60_000 });
  const updateSession = useServerFn(updateSessionFn);
  const present = useSingleFlight(async () => {
    const url = `/admin/meetings/${sessionId}/present`;
    const w = window.open(url, `jf-present-${sessionId}`);
    if (w) w.opener = null;
    else {
      toast.error("Your browser blocked the slides window. Allow pop-ups for jfeffect.com and try again.");
      return;
    }
    const status = q.data?.session.status;
    if (status === "ready" || status === "preparing") {
      try {
        await updateSession({ data: { sessionId, status: "live" } });
        void qc.invalidateQueries({ queryKey: sessionKey(sessionId) });
        void qc.invalidateQueries({ queryKey: deckKey(sessionId) });
        void qc.invalidateQueries({ queryKey: ["meetings-board"] });
        void qc.invalidateQueries({ queryKey: ["meetings-workspace"] });
      } catch (e) {
        toast.error((e as Error)?.message ?? "Couldn't start the meeting");
      }
    }
  });

  if (q.isLoading)
    return (
      <section className="rounded-2xl border border-border p-4" data-deck-summary>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="mt-3 aspect-video w-48" />
      </section>
    );
  if (q.error || !q.data)
    return (
      <section className="flex items-center justify-between gap-3 rounded-2xl border border-border p-4" data-deck-summary>
        <p className="text-[14px] text-muted-foreground">Couldn't load the presentation.</p>
        <Button variant="ghost" size="sm" className="h-9" onClick={() => q.refetch()}>
          Try again
        </Button>
      </section>
    );

  const d = q.data;
  const deck = d.deck as Deck;
  const shown = deck.slides.filter((s) => !s.hidden);
  const first = shown[0] ?? deck.slides[0] ?? null;
  const updates = d.updates.length;
  const drafts = deck.slides.filter((s) => s.cleo).length;
  const ctx = { forms: (d.forms ?? []) as MeetingFormSummary[], decisions: d.live.decisions, commitments: d.live.commitments };

  return (
    <section className="rounded-2xl border border-border p-4" data-deck-summary>
      <div className="flex gap-4">
        {first ? (
          <Link to="/admin/meetings/$sessionId/deck" params={{ sessionId }} className="hidden w-40 shrink-0 sm:block" aria-label="Edit the presentation">
            <SlideThumb slide={canvasOf(first, ctx)} event={d.seed.event} />
          </Link>
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-[15px] font-semibold">
            <Presentation className="h-4 w-4 text-muted-foreground" /> Presentation
          </p>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {shown.length} slide{shown.length === 1 ? "" : "s"}
            {deck.slides.length > shown.length ? ` shown, ${deck.slides.length - shown.length} hidden` : ""} · {DECK_TEMPLATES[deck.template].title}
            {d.stored ? "" : " · made from your plan"}
          </p>
          {updates || drafts ? (
            <p className="mt-1.5 flex items-center gap-1.5 text-[13px]" data-deck-summary-updates>
              <RefreshCw className="h-3.5 w-3.5 text-warning" />
              {[updates ? `${updates} update${updates === 1 ? "" : "s"} available` : null, drafts ? `${drafts} rewrite${drafts === 1 ? "" : "s"} from Cleo to review` : null].filter(Boolean).join(" · ")}
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button asChild variant="outline" className="h-10">
              <Link to="/admin/meetings/$sessionId/deck" params={{ sessionId }}>
                <Pencil /> Edit
              </Link>
            </Button>
            <Button variant="outline" className="h-10" onClick={() => void present.run()} loading={present.pending}>
              <MonitorPlay /> Present
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
