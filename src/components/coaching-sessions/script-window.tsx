/**
 * The coach's script in a window of its own (Nov 25 2026; a presentation's
 * notes since Dec 2 2026): opened from the meeting's Script window button, the
 * deck editor or S on the shared screen, so the coach can share only the
 * slides window. It follows the shared screen's slide over the same
 * BroadcastChannel (by slide id), ← → (or ‹ ›) here move the slides, and it
 * shows the slide on screen now and the next one exactly as the client sees
 * them (getPresentationFn, the athlete-safe read), with the meeting's clock.
 *
 * With a presentation on file the script is its speaker notes (saved on the
 * meeting, so every window has them); else the plan's script, built in code
 * from the same session read as the meeting sheet.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { MonitorPlay, RotateCcw, X } from "lucide-react";
import { getPresentationFn, getPresentationVisualsFn, getSessionFn } from "@/lib/coaching-sessions/sessions.functions";
import { getDeckFn, updateDeckFn } from "@/lib/coaching-sessions/deck.functions";
import { buildPresenterScript, presentChannel, scriptInputFrom, type PresentMessage, type ScriptSlide } from "@/lib/coaching-sessions/script";
import { deckScript, type Deck } from "@/lib/coaching-sessions/deck";
import type { PresentationVisuals } from "@/lib/coaching-sessions/visuals";
import { ErrorState } from "@/components/loading";
import { Skeleton } from "@/components/ui/skeleton";
import { PresenterScript } from "./presenter-script";
import { presentationKey, presentationSlides, presentationVisualsKey } from "./presentation-screen";
import { SlideThumb, type CanvasSlide } from "./slide-canvas";
import { deckKey } from "./deck-state";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function ScriptWindow({ sessionId }: { sessionId: string }) {
  const qc = useQueryClient();
  const readDeck = useServerFn(getDeckFn);
  const dq = useQuery({ queryKey: deckKey(sessionId), queryFn: () => readDeck({ data: { sessionId } }), staleTime: 60_000 });
  const stored = !!dq.data?.stored;
  const read = useServerFn(getSessionFn);
  const q = useQuery({
    queryKey: ["coaching-script", sessionId],
    queryFn: () => read({ data: { sessionId, refresh: false } }),
    staleTime: 60_000,
    enabled: dq.isSuccess && !stored,
  });
  const readPresentation = useServerFn(getPresentationFn);
  const pq = useQuery({ queryKey: presentationKey(sessionId), queryFn: () => readPresentation({ data: { sessionId } }), refetchInterval: 30_000 });
  const readVisuals = useServerFn(getPresentationVisualsFn);
  const vq = useQuery({
    queryKey: presentationVisualsKey(sessionId),
    queryFn: () => readVisuals({ data: { sessionId } }) as Promise<PresentationVisuals>,
    staleTime: 10 * 60_000,
    retry: 1,
  });
  const v = vq.data ?? null;
  const shared = useMemo(() => presentationSlides(pq.data, v), [pq.data, v]);

  const slides: ScriptSlide[] = useMemo(() => {
    if (stored && dq.data?.deck) return deckScript(dq.data.deck as Deck);
    return q.data ? buildPresenterScript(scriptInputFrom(q.data)) : [];
  }, [stored, dq.data, q.data]);

  // notes are saved one at a time, in order (the editor and this window write the same deck)
  const update = useServerFn(updateDeckFn);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const onNotes = (slideId: string, notes: string) => {
    qc.setQueryData(deckKey(sessionId), (d: any) =>
      d?.deck ? { ...d, deck: { ...d.deck, slides: d.deck.slides.map((s: any) => (s.id === slideId ? { ...s, notes, edited: [...new Set([...(s.edited ?? []), "notes"])] } : s)) } } : d,
    );
    queue.current = queue.current
      .then(() => update({ data: { sessionId, ops: [{ op: "notes", id: slideId, notes }] } }))
      .then(() => toast.success("Notes saved"))
      .catch((e: any) => {
        toast.error(e?.message ?? "Couldn't save your notes");
        void qc.invalidateQueries({ queryKey: deckKey(sessionId) });
      });
  };

  // where the shared screen is (its slide id), for the previews
  const [at, setAt] = useState<number>(0);
  const current = slides[at];
  const sharedIndex = (() => {
    if (!current) return -1;
    const byId = current.id ? shared.findIndex((s) => s.id === current.id) : -1;
    if (byId >= 0) return byId;
    const stage = current.key === "title" ? "title" : current.key;
    return shared.findIndex((s) => s.stage === stage);
  })();
  const now = sharedIndex >= 0 ? shared[sharedIndex] : null;
  const next = sharedIndex >= 0 ? shared[sharedIndex + 1] : null;

  // the meeting's clock, from when this window opened
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const elapsed = Math.max(0, Math.floor((tick - startedAt) / 1000));

  // the shared screen reads the deck again when the notes window changes it (nothing else crosses)
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const c = new BroadcastChannel(presentChannel(sessionId));
    c.onmessage = (e: MessageEvent<PresentMessage>) => {
      if (e.data?.type === "deck") {
        void qc.invalidateQueries({ queryKey: deckKey(sessionId) });
        void qc.invalidateQueries({ queryKey: presentationKey(sessionId) });
      }
    };
    return () => c.close();
  }, [sessionId, qc]);

  const present = () => {
    const url = `/admin/meetings/${sessionId}/present`;
    const w = window.open(url, `jf-present-${sessionId}`);
    if (w) w.opener = null;
  };
  const title = stored ? (dq.data?.deck as Deck | undefined)?.title : (q.data as any)?.session?.event?.title;
  const loading = dq.isLoading || (!stored && q.isLoading);
  const error = dq.error || (!stored ? q.error : null);
  const event = (pq.data as any)?.event ?? null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-background text-foreground" data-script-window>
      <div className="mx-auto w-full max-w-5xl px-5 pb-10 pt-[max(1rem,env(safe-area-inset-top))] sm:px-8">
        <header className="mb-5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[13px] text-muted-foreground">Private · keep this window off the shared screen</p>
            <p className="truncate text-[17px] font-semibold">{title || "Meeting script"}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setStartedAt(Date.now())}
              title="Restart the meeting clock"
              className="flex h-10 items-center gap-1.5 rounded-lg px-2 text-[15px] tabular-nums text-muted-foreground hover:bg-secondary"
              data-script-clock
            >
              {clock(elapsed)} <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={present} className="flex h-10 items-center gap-1.5 rounded-lg border border-border px-3 text-[14px] hover:bg-secondary">
              <MonitorPlay className="h-4 w-4" /> Slides
            </button>
            <button
              type="button"
              onClick={() => window.close()}
              aria-label="Close"
              className="flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </header>
        {loading ? (
          <div className="space-y-3">
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-64" />
          </div>
        ) : error || (!stored && !q.data) ? (
          <ErrorState error={error} what="the script" onRetry={() => (dq.error ? dq.refetch() : q.refetch())} retrying={dq.isFetching || q.isFetching} />
        ) : !slides.length ? (
          <p className="text-[16px] text-muted-foreground">This meeting has no plan or slides yet, so there's no script to follow.</p>
        ) : (
          <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
            <div className="md:order-2">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-1">
                <div>
                  <p className="mb-1.5 text-[12px] font-medium text-muted-foreground">On screen now</p>
                  {now ? <SlideThumb slide={now as CanvasSlide} visuals={v} event={event} /> : <div className="aspect-video rounded-md border border-dashed border-border" />}
                </div>
                <div>
                  <p className="mb-1.5 text-[12px] font-medium text-muted-foreground">Next</p>
                  {next ? (
                    <SlideThumb slide={next as CanvasSlide} visuals={v} event={event} className="opacity-80" />
                  ) : (
                    <div className="flex aspect-video items-center justify-center rounded-md border border-dashed border-border text-[12px] text-muted-foreground">The end</div>
                  )}
                </div>
              </div>
            </div>
            <div className="min-w-0 md:order-1">
              <PresenterScript sessionId={sessionId} slides={slides} variant="window" onSlide={setAt} onNotes={stored ? onNotes : undefined} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
