/**
 * The meeting on a shared screen (Nov 25 2026; slides from the coach's deck
 * since Dec 2 2026): full screen, one slide at a time, large type, nothing
 * private. It reads getPresentationFn, which returns only what the slides show
 * (athleteDeck when there's a deck on file, else the plan's athlete view), so
 * the coach's notes, private points and Cleo's drafts are never in this window
 * at all. ← → (space, page keys, a swipe or the dots) move between slides; F
 * goes full screen; S opens the coach's script in a window of its own.
 *
 * The script window and the command centre follow this screen by slide id
 * over a BroadcastChannel (only where the slides are, never their words), and
 * the deck editor says when the deck changed, so an edit shows here at once.
 * `preview`: the coach's own look from the editor (no channel, never live).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ChevronLeft, ChevronRight, Maximize2, Minimize2, X } from "lucide-react";
import { getPresentationFn, getPresentationVisualsFn } from "@/lib/coaching-sessions/sessions.functions";
import { cn } from "@/lib/utils";
import { openScriptWindow, presentChannel, slideIndexFor, type PresentMessage } from "@/lib/coaching-sessions/script";
import { slideVisuals, type PresentationVisuals } from "@/lib/coaching-sessions/visuals";
import { slidesFromSections, type AthleteSlide } from "@/lib/coaching-sessions/deck";
import { ErrorState } from "@/components/loading";
import { SlideCanvas, SlideFrame, type CanvasSlide } from "./slide-canvas";

export const presentationKey = (sessionId: string) => ["coaching-presentation", sessionId] as const;
export const presentationVisualsKey = (sessionId: string) => ["coaching-presentation-visuals", sessionId] as const;

/** The shared screen's slides: the deck's when there's one on file, else the plan's (title, then each stage). */
export function presentationSlides(d: any, v: PresentationVisuals | null): AthleteSlide[] {
  if (!d) return [];
  if (Array.isArray(d.slides)) return d.slides as AthleteSlide[];
  const sections = (d.sections ?? []) as Array<{ key: string; title: string; minutes: number; points: string[]; prompt?: string }>;
  const pictures = v ? slideVisuals(sections as any, v) : {};
  return slidesFromSections({ firstName: d.firstName ?? null, event: d.event ?? null, minutes: d.minutes ?? null, objective: d.objective ?? null, sections, agreed: d.agreed ?? [] }, pictures);
}

export function PresentationScreen({ sessionId, preview = false, onClose, startAt }: { sessionId: string; preview?: boolean; onClose?: () => void; startAt?: string | null }) {
  const qc = useQueryClient();
  const read = useServerFn(getPresentationFn);
  const q = useQuery({
    queryKey: presentationKey(sessionId),
    queryFn: () => read({ data: { sessionId } }),
    refetchInterval: preview ? false : 20_000,
  });
  const readVisuals = useServerFn(getPresentationVisualsFn);
  const vq = useQuery({
    queryKey: presentationVisualsKey(sessionId),
    queryFn: () => readVisuals({ data: { sessionId } }) as Promise<PresentationVisuals>,
    staleTime: 10 * 60_000,
    retry: 1,
  });
  const v = vq.data ?? null;
  const slides = useMemo(() => presentationSlides(q.data, v), [q.data, v]);
  const [i, setI] = useState(0);
  const total = slides.length;
  const idx = Math.min(Math.max(0, i), Math.max(0, total - 1));
  const slide = slides[idx] ?? null;

  // a refetch that adds or hides a slide keeps the one on screen (by its id)
  const shownId = useRef<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (!total) return;
    if (!started.current) {
      started.current = true;
      const at = startAt ? slides.findIndex((s) => s.id === startAt) : -1;
      if (at >= 0) setI(at);
      return;
    }
    const id = shownId.current;
    if (!id) return;
    const at = slides.findIndex((s) => s.id === id);
    if (at >= 0 && at !== i) setI(at);
  }, [slides]); // eslint-disable-line react-hooks/exhaustive-deps
  shownId.current = slide?.id ?? null;

  const go = (n: number) => setI(Math.min(Math.max(0, n), Math.max(0, total - 1)));
  const close = () => (onClose ? onClose() : window.close());

  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  };

  const iRef = useRef(idx);
  iRef.current = idx;
  const totalRef = useRef(total);
  totalRef.current = total;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const n = iRef.current;
      if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown" || e.key === "ArrowDown") {
        e.preventDefault();
        setI(Math.min(totalRef.current - 1, n + 1));
      } else if (e.key === "ArrowLeft" || e.key === "PageUp" || e.key === "ArrowUp") {
        e.preventDefault();
        setI(Math.max(0, n - 1));
      } else if (e.key === "Home") setI(0);
      else if (e.key === "End") setI(Math.max(0, totalRef.current - 1));
      else if (e.key === "f" || e.key === "F") toggleFull();
      else if ((e.key === "s" || e.key === "S") && !preview) openScriptWindow(sessionId);
      else if (e.key === "Escape" && onClose) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sessionId, preview, onClose]);

  // a swipe moves a slide (a phone or a tablet showing the screen)
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const p = e.touches[0];
    touch.current = p ? { x: p.clientX, y: p.clientY } : null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = touch.current;
    touch.current = null;
    const p = e.changedTouches[0];
    if (!s || !p) return;
    const dx = p.clientX - s.x;
    const dy = p.clientY - s.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) go(dx < 0 ? idx + 1 : idx - 1);
  };

  // the coach's other windows follow this slide (its id), and theirs move it; only where the slides are crosses
  const chan = useRef<BroadcastChannel | null>(null);
  const slidesRef = useRef(slides);
  slidesRef.current = slides;
  useEffect(() => {
    if (preview || typeof BroadcastChannel === "undefined") return;
    const c = new BroadcastChannel(presentChannel(sessionId));
    chan.current = c;
    c.onmessage = (e: MessageEvent<PresentMessage>) => {
      const m = e.data;
      if (m?.type === "go") {
        const at = slideIndexFor(slidesRef.current, m);
        if (at != null) setI(at);
      }
      if (m?.type === "hello") {
        const s = slidesRef.current[iRef.current];
        c.postMessage({ type: "slide", index: iRef.current, id: s?.id ?? null, stage: s?.stage ?? null } satisfies PresentMessage);
      }
      if (m?.type === "deck") void qc.invalidateQueries({ queryKey: presentationKey(sessionId) });
    };
    return () => {
      c.close();
      chan.current = null;
    };
  }, [sessionId, preview, qc]);
  useEffect(() => {
    if (!slide) return;
    chan.current?.postMessage({ type: "slide", index: idx, id: slide.id, stage: slide.stage } satisfies PresentMessage);
  }, [idx, slide?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // the controls step back while the coach talks; a move of the mouse brings them back
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const wake = () => {
      setIdle(false);
      if (t) clearTimeout(t);
      t = setTimeout(() => setIdle(true), 2800);
    };
    wake();
    window.addEventListener("mousemove", wake);
    window.addEventListener("keydown", wake);
    window.addEventListener("touchstart", wake);
    return () => {
      if (t) clearTimeout(t);
      window.removeEventListener("mousemove", wake);
      window.removeEventListener("keydown", wake);
      window.removeEventListener("touchstart", wake);
    };
  }, []);

  if (q.isLoading) return <div className="fixed inset-0 z-50 bg-background" data-presentation-loading />;
  if (q.error || !q.data)
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-background p-6">
        <div className="w-full max-w-md">
          <ErrorState error={q.error} what="the slides" onRetry={() => q.refetch()} retrying={q.isFetching} />
        </div>
      </div>
    );

  const event = (q.data as any).event ?? null;
  const chrome = cn("transition-opacity duration-300", idle && !preview ? "opacity-0 hover:opacity-100 focus-within:opacity-100" : "opacity-100");

  return (
    <div
      className={cn("fixed inset-0 z-50 flex flex-col bg-background text-foreground", idle && !preview && "cursor-none")}
      data-presentation
      data-presentation-preview={preview ? "" : undefined}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <header className={cn("flex items-center justify-between px-5 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-8", chrome)}>
        <p className="text-[14px] font-semibold tracking-tight text-muted-foreground">
          JF Effect{preview ? <span className="ml-2 rounded-full bg-secondary px-2 py-0.5 text-[12px] font-medium text-foreground">Preview</span> : null}
        </p>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={toggleFull}
            aria-label={full ? "Leave full screen" : "Full screen"}
            title={full ? "Leave full screen (F)" : "Full screen (F)"}
            className="hidden h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary sm:flex"
          >
            {full ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </header>

      <main className="min-h-0 flex-1 px-3 sm:px-8" aria-live="polite">
        {slide ? (
          <SlideFrame fit="contain">
            <div key={slide.id} className="h-full w-full animate-in fade-in-0 duration-300 motion-reduce:animate-none">
              <SlideCanvas slide={slide as CanvasSlide} mode="present" visuals={v} event={event} />
            </div>
          </SlideFrame>
        ) : (
          <div className="flex h-full items-center justify-center text-[18px] text-muted-foreground">There's nothing on the slides yet.</div>
        )}
      </main>

      <footer className={cn("px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:px-8", chrome)}>
        <div className="flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => go(idx - 1)}
            disabled={idx === 0}
            aria-label="Previous slide"
            className="flex h-12 w-12 items-center justify-center rounded-full border border-border disabled:opacity-30"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <div className="flex min-w-0 flex-1 flex-col items-center gap-2">
            <div className="hidden max-w-full gap-2 overflow-hidden sm:flex">
              {slides.map((s, n) => (
                <button
                  key={s.id}
                  type="button"
                  aria-label={`Go to ${s.title || `slide ${n + 1}`}`}
                  aria-current={n === idx ? "step" : undefined}
                  onClick={() => go(n)}
                  className={cn("h-2 rounded-full transition-all", n === idx ? "w-8 bg-foreground" : "w-2 bg-foreground/25 hover:bg-foreground/50")}
                />
              ))}
            </div>
            <p className="text-[13px] tabular-nums text-muted-foreground" data-presentation-count>
              {total ? `${idx + 1} of ${total}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={() => go(idx + 1)}
            disabled={idx >= total - 1}
            aria-label="Next slide"
            className="flex h-12 w-12 items-center justify-center rounded-full border border-border disabled:opacity-30"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
        <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-foreground/10" aria-hidden>
          <div className="h-full rounded-full bg-foreground/60 transition-[width] duration-300" style={{ width: total ? `${((idx + 1) / total) * 100}%` : "0%" }} />
        </div>
      </footer>
    </div>
  );
}
