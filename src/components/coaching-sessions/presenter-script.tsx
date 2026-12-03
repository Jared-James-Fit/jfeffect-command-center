/**
 * The coach's presenter script (Nov 25 2026; deck notes since Dec 2 2026):
 * what to say for the slide on the shared screen, in the coach's own window
 * only. The shared screen says which slide is up over a BroadcastChannel (same
 * browser) by its id and stage, and ‹ › here move the shared screen too.
 *
 * Two kinds of script: a presentation's (deck.ts deckScript: each slide's
 * speaker notes, saved on the meeting through `onNotes`, the same in every
 * window), or, with no presentation on file, the plan's (script.ts: built in
 * code from the agenda; an edit there is kept on this device).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, EyeOff, Pencil, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { presentChannel, slideIndexFor, slideText, type PresentMessage, type ScriptSlide } from "@/lib/coaching-sessions/script";

const editsKey = (id: string) => `jf-script-edits:${id}`;
function readEdits(id: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(editsKey(id)) || "{}") ?? {};
  } catch {
    return {};
  }
}
function writeEdits(id: string, v: Record<string, string>) {
  try {
    localStorage.setItem(editsKey(id), JSON.stringify(v));
  } catch {
    /* private mode: edits last for the visit */
  }
}

export function PresenterScript({
  sessionId,
  slides,
  variant = "card",
  onSlide,
  onNotes,
}: {
  sessionId: string;
  slides: ScriptSlide[];
  /** "window": the script's own full window (large type, ← → move the slides) */
  variant?: "card" | "window";
  /** the slide on screen changed (the command centre follows the stage) */
  onSlide?: (index: number) => void;
  /** a presentation's slide: save its speaker notes on the meeting (deck mode) */
  onNotes?: (slideId: string, notes: string) => void;
}) {
  const big = variant === "window";
  const deckMode = slides.some((s) => s.notes != null && !!s.id);
  const [index, setIndex] = useState(0);
  const [edits, setEdits] = useState<Record<string, string>>(() => readEdits(sessionId));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [since, setSince] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const chan = useRef<BroadcastChannel | null>(null);
  const onSlideRef = useRef(onSlide);
  onSlideRef.current = onSlide;
  const slidesRef = useRef(slides);
  slidesRef.current = slides;
  const indexRef = useRef(index);
  indexRef.current = index;
  // notes being typed when the slide moves are saved on the slide they were typed for
  const commitRef = useRef<() => void>(() => {});
  useEffect(() => {
    onSlideRef.current?.(index);
  }, [index]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const c = new BroadcastChannel(presentChannel(sessionId));
    chan.current = c;
    c.onmessage = (e: MessageEvent<PresentMessage>) => {
      if (e.data?.type !== "slide") return;
      const at = slideIndexFor(slidesRef.current, e.data);
      if (at == null || at === indexRef.current) return;
      commitRef.current();
      setIndex(at);
      setSince(Date.now());
      setEditing(false);
    };
    c.postMessage({ type: "hello" } satisfies PresentMessage);
    return () => {
      c.close();
      chan.current = null;
    };
  }, [sessionId]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const total = slides.length;
  const i = Math.min(Math.max(0, index), Math.max(0, total - 1));
  const slide = slides[i];
  const go = (n: number) => {
    const to = Math.min(total - 1, Math.max(0, n));
    const s = slides[to];
    commitRef.current();
    setIndex(to);
    setSince(Date.now());
    setEditing(false);
    chan.current?.postMessage({ type: "go", index: to, id: s?.id ?? null, stage: s?.stage !== undefined ? s.stage : (s?.key ?? null) } satisfies PresentMessage);
  };

  const goRef = useRef(go);
  goRef.current = go;
  const iNow = useRef(i);
  iNow.current = i;
  useEffect(() => {
    if (!big) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable)) return;
      if (e.key === "ArrowRight") goRef.current(iNow.current + 1);
      if (e.key === "ArrowLeft") goRef.current(iNow.current - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [big]);

  const key = slide ? `${i}:${slide.key}` : "";
  const localEdit = !deckMode && key ? edits[key] : undefined;
  const generated = useMemo(() => (slide && !deckMode ? slideText(slide) : ""), [slide, deckMode]);
  const elapsed = Math.floor((now - since) / 1000);
  const over = slide ? elapsed > Math.max(1, slide.minutes) * 60 : false;

  commitRef.current = () => {
    if (!editing) return;
    if (deckMode) {
      if (slide?.id && draft !== (slide.notes ?? "")) onNotes?.(slide.id, draft);
    } else if (key) {
      const next = { ...edits, [key]: draft };
      setEdits(next);
      writeEdits(sessionId, next);
    }
  };
  if (!slide) return null;
  const startEdit = () => {
    setDraft(deckMode ? (slide.notes ?? "") : (localEdit ?? generated));
    setEditing(true);
  };
  const finish = () => {
    setEditing(false);
    if (deckMode) {
      if (slide.id && (draft ?? "") !== (slide.notes ?? "")) onNotes?.(slide.id, draft);
      return;
    }
    const next = { ...edits, [key]: draft };
    setEdits(next);
    writeEdits(sessionId, next);
  };
  const reset = () => {
    const next = { ...edits };
    delete next[key];
    setEdits(next);
    writeEdits(sessionId, next);
    setEditing(false);
  };
  const canEdit = deckMode ? !!onNotes : true;

  return (
    <section className={cn("space-y-3", big ? "space-y-5" : "rounded-2xl border border-border p-4")} data-presenter-script={variant}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[12px] text-muted-foreground">{deckMode ? "Your notes · only you see this" : "Your script · only you see this"}</p>
          <p className={cn("truncate font-semibold", big ? "text-[22px]" : "text-[16px]")}>
            {i + 1} of {total} · {slide.title}
          </p>
        </div>
        <p className={cn("shrink-0 tabular-nums", big ? "text-[16px]" : "text-[13px]", over ? "text-warning" : "text-muted-foreground")}>
          {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")} / {Math.max(1, slide.minutes)} min
        </p>
      </div>

      {editing ? (
        <Textarea
          rows={big ? 14 : 10}
          autoFocus
          value={draft}
          placeholder="What you want to say on this slide"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={deckMode ? finish : undefined}
          className={big ? "text-[18px]" : "text-[16px] sm:text-[15px]"}
        />
      ) : deckMode ? (
        <div className={cn("space-y-3 leading-relaxed", big ? "space-y-5 text-[19px]" : "text-[15px]")}>
          {slide.notes?.trim() ? (
            <p className="whitespace-pre-wrap" data-presenter-notes>
              {slide.notes}
            </p>
          ) : (
            <p className="text-muted-foreground">No notes on this slide yet.</p>
          )}
          {slide.ask.length ? (
            <div>
              <p className={cn("font-medium text-muted-foreground", big ? "text-[14px]" : "text-[12px]")}>Questions on this slide</p>
              <ul className="mt-1 space-y-1">
                {slide.ask.map((q, n) => (
                  <li key={n} className="font-medium">
                    {q}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {slide.hiddenBullets ? (
            <p className={cn("flex items-center gap-1.5 text-muted-foreground", big ? "text-[15px]" : "text-[13px]")}>
              <EyeOff className="h-4 w-4" /> {slide.hiddenBullets} point{slide.hiddenBullets === 1 ? "" : "s"} on this slide only you see
            </p>
          ) : null}
          {slide.transition ? <p className={cn("text-muted-foreground", big ? "text-[16px]" : "text-[14px]")}>{slide.transition}</p> : null}
        </div>
      ) : localEdit != null ? (
        <p className={cn("whitespace-pre-wrap leading-relaxed", big ? "text-[19px]" : "text-[15px]")}>{localEdit}</p>
      ) : (
        <div className={cn("space-y-3 leading-relaxed", big ? "space-y-5 text-[19px]" : "text-[15px]")}>
          {slide.say.length ? (
            <div className="space-y-1.5">
              {slide.say.map((l, n) => (
                <p key={n}>{l}</p>
              ))}
            </div>
          ) : null}
          {slide.ask.length ? (
            <div>
              <p className={cn("font-medium text-muted-foreground", big ? "text-[14px]" : "text-[12px]")}>Ask</p>
              <ul className="mt-1 space-y-1">
                {slide.ask.map((q, n) => (
                  <li key={n} className="font-medium">
                    {q}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {slide.pause ? (
            <p className={cn("rounded-lg bg-secondary px-3 py-2", big ? "text-[17px]" : "text-[14px]")}>
              <span className="font-semibold">Stop and listen.</span> {slide.pause}
            </p>
          ) : null}
          {slide.transition ? <p className={cn("text-muted-foreground", big ? "text-[16px]" : "text-[14px]")}>Then: {slide.transition}</p> : null}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="h-10" onClick={() => go(i - 1)} disabled={i === 0} aria-label="Previous slide">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="sm" className="h-10" onClick={() => go(i + 1)} disabled={i >= total - 1} aria-label="Next slide">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex gap-1">
          {!deckMode && localEdit != null ? (
            <Button variant="ghost" size="sm" className="h-10" onClick={reset}>
              <RotateCcw className="mr-1.5 h-4 w-4" /> Regenerate
            </Button>
          ) : null}
          {canEdit ? (
            <Button variant="ghost" size="sm" className="h-10" onMouseDown={(e) => editing && e.preventDefault()} onClick={() => (editing ? finish() : startEdit())}>
              <Pencil className="mr-1.5 h-4 w-4" /> {editing ? "Done" : deckMode ? "Edit notes" : "Edit"}
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
