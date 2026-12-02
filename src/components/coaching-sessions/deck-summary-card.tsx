/**
 * The meeting's presentation, on the command centre (Dec 2 2026): how many
 * slides it has (and how many show), whether the plan has updates for slides
 * the coach edited, the first slide as a picture, and the two things to do
 * with it: edit it, or present it (the command centre's own Present when it
 * passes one, which also moves it to Connect; else this card opens the shared
 * screen in its own window and starts the meeting).
 *
 * Presenting stores the deck first when it isn't on file yet (the shared
 * screen reads a stored deck only, else the plan's own slides), so what's
 * shared is always the slides the coach sees here and in the editor.
 */
import { useCallback } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { MonitorPlay, Pencil, Presentation, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getDeckFn, updateDeckFn } from "@/lib/coaching-sessions/deck.functions";
import { updateSessionFn } from "@/lib/coaching-sessions/sessions.functions";
import { DECK_TEMPLATES, type Deck, type MeetingFormSummary } from "@/lib/coaching-sessions/deck";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { announceDeckChange, deckKey } from "./deck-state";
import { SlideThumb, canvasOf } from "./slide-canvas";
import { sessionKey } from "./keys";

/**
 * Store the deck the coach is looking at before anything reads the shared
 * screen: the first edit stores it (an op that changes nothing, so a deck
 * already on file is left exactly as it is). Until it's on file the shared
 * screen and the script window read the plan's own slides, not this deck.
 * True once it's on file.
 */
export function useEnsureDeckStored(sessionId: string) {
  const qc = useQueryClient();
  const save = useServerFn(updateDeckFn);
  return useCallback(async (): Promise<boolean> => {
    if ((qc.getQueryData(deckKey(sessionId)) as { stored?: boolean } | undefined)?.stored) return true;
    try {
      const r = (await save({ data: { sessionId, ops: [{ op: "meta" }] } })) as { deck?: Deck | null } | null;
      qc.setQueryData(deckKey(sessionId), (old: any) => (old ? { ...old, ...(r?.deck ? { deck: r.deck } : {}), stored: true } : old));
      // and read again (a read that started before it was stored would otherwise land with the plan's deck)
      void qc.invalidateQueries({ queryKey: deckKey(sessionId) });
      void qc.invalidateQueries({ queryKey: ["coaching-presentation", sessionId] });
      // an open script window or shared screen reads the deck again (it was reading the plan's slides)
      announceDeckChange(sessionId);
      return true;
    } catch (e) {
      toast.error((e as Error)?.message ? `Couldn't save your slides: ${(e as Error).message}` : "Couldn't save your slides");
      return false;
    }
  }, [qc, save, sessionId]);
}

const SLIDES_BLOCKED = "Your browser blocked the slides window. Allow pop-ups for jfeffect.com and try again.";

/**
 * Open the shared screen in its own window with the slides the coach
 * prepared. The window opens inside the tap (so a pop-up blocker lets it
 * through) and loads the screen only once the deck is on file. `inTab` goes
 * there in this tab when the window was blocked; `onOpen` runs as soon as it
 * opened (starting the meeting doesn't wait on the slides). False when it
 * was blocked and nothing opened.
 */
export function usePresentWindow(sessionId: string) {
  const ensureStored = useEnsureDeckStored(sessionId);
  return useCallback(
    async (opts: { beforeStore?: () => Promise<unknown>; onOpen?: () => void; inTab?: boolean } = {}): Promise<boolean> => {
      const url = `/admin/meetings/${sessionId}/present`;
      const w = window.open("", `jf-present-${sessionId}`);
      if (!w && !opts.inTab) {
        toast.error(SLIDES_BLOCKED);
        return false;
      }
      if (w) w.opener = null;
      opts.onOpen?.();
      await opts.beforeStore?.();
      // a deck that couldn't be saved still opens (the screen then shows the plan's slides): the meeting goes ahead
      await ensureStored();
      if (w) w.location.replace(url);
      else window.location.assign(url);
      return true;
    },
    [ensureStored, sessionId],
  );
}

export function DeckSummaryCard({ sessionId, onPresent }: { sessionId: string; onPresent?: () => Promise<unknown> | void }) {
  const qc = useQueryClient();
  const read = useServerFn(getDeckFn);
  const q = useQuery({ queryKey: deckKey(sessionId), queryFn: () => read({ data: { sessionId } }), staleTime: 60_000 });
  const updateSession = useServerFn(updateSessionFn);
  const openPresent = usePresentWindow(sessionId);
  const present = useSingleFlight(async () => {
    if (onPresent) {
      await onPresent();
      return;
    }
    if (!(await openPresent())) return;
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
