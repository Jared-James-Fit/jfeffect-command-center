import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { feedback } from "@/lib/feedback";
import { FLICK_PX_PER_MS, NO_SIDE_SWIPE, SWIPE_PAGE_EVENT, flickSpeed, focusAxis } from "@/components/workout-day/workout-story";

/**
 * iOS-style swipe-to-reveal for workout exercise cards, and (variant "row")
 * for the set and warm-up rows inside them.
 *
 *  - Touch slop: nothing moves until the finger travels SLOP px.
 *  - Direction lock: the gesture becomes a swipe only if it is clearly
 *    horizontal (|dx| >= LOCK_RATIO * |dy|); a vertical/diagonal start locks
 *    into "scroll" for the rest of the gesture and the card never moves.
 *  - Resistance: the card tracks the finger, rubber-banding past the action.
 *  - Release: snaps open (deliberate distance or a real flick past MIN_FLICK)
 *    or closed. It never stays half-open and never deletes on its own —
 *    the Delete button must still be tapped.
 *  - One open card at a time; tapping elsewhere or scrolling closes it.
 *  - Gestures that start on inputs or [data-no-swipe] controls are ignored,
 *    and so are ones that start inside another swipe (a set row's swipe in a
 *    card is the row's, never the card's).
 *  - In Focus (one exercise per screen, a list marked data-swipe-pager)
 *    swiping also moves between exercises, so the card takes only a swipe
 *    left (pagerGesture), keeps Delete hidden while the finger moves fast,
 *    and on release asks Focus first (SWIPE_PAGE_EVENT): a quick swipe moves
 *    on, only a slow drag opens Delete.
 */

export const SWIPE_SLOP = 24;
export const SWIPE_LOCK_RATIO = 1.6;
export const SWIPE_ACTION_WIDTH = 80;
const OPEN_DISTANCE = SWIPE_ACTION_WIDTH * 0.55;
const MIN_FLICK_DISTANCE = SWIPE_ACTION_WIDTH * 0.3;
const FLICK_VELOCITY = 0.45; // px per ms
const OPEN_EVENT = "jf:swipe-reveal-open";
/**
 * In Focus: Delete shows only while letting go would open it. It hides while
 * the finger moves fast enough to move on (FLICK_PX_PER_MS, read over its
 * last moments like the flick itself), and shows again once it's clearly
 * slower (this share of it), so a drag near the line doesn't flicker.
 */
export function revealHidden(wasHidden: boolean, speed: number): boolean {
  return speed >= (wasHidden ? 0.8 : 1) * FLICK_PX_PER_MS;
}

export type GestureMode = "pending" | "swipe" | "scroll";

/** In Focus: up / down and right are Focus's (moving between exercises), left is this card's (Focus still takes a quick one on release). */
export function pagerGesture(dx: number, dy: number): GestureMode {
  const axis = focusAxis(dx, dy);
  if (!axis) return "pending";
  return axis === "x" && dx < 0 ? "swipe" : "scroll";
}

/** Decide what a gesture is once it has moved (dx, dy) from its start. */
export function classifyGesture(dx: number, dy: number): GestureMode {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ay > 10 && ay >= ax) return "scroll";
  if (ax >= SWIPE_SLOP) return ax >= SWIPE_LOCK_RATIO * ay ? "swipe" : "scroll";
  return "pending";
}

/** Card offset while dragging (negative = revealing the action on the right). */
export function dragOffset(baseOffset: number, dx: number): number {
  // Discount the slop so the card doesn't jump when the swipe locks in.
  const effective = dx < 0 ? Math.min(0, dx + SWIPE_SLOP) : Math.max(0, dx - SWIPE_SLOP);
  const raw = baseOffset + effective;
  if (raw > 0) return Math.min(12, raw * 0.2); // resist opening the wrong way
  if (raw < -SWIPE_ACTION_WIDTH) {
    const over = -raw - SWIPE_ACTION_WIDTH;
    return -(SWIPE_ACTION_WIDTH + Math.min(24, over * 0.25)); // rubber band
  }
  return raw;
}

/** Where the card settles on release. */
export function releaseOpen(offset: number, velocity: number): boolean {
  const pulled = -offset;
  if (pulled >= OPEN_DISTANCE) return velocity < FLICK_VELOCITY; // unless flicked back closed
  if (pulled >= MIN_FLICK_DISTANCE && velocity <= -FLICK_VELOCITY) return true;
  return false;
}

function ignoreTarget(target: EventTarget | null, root: HTMLElement | null): boolean {
  const el = target as HTMLElement | null;
  // A sheet the card opened (its setup, notes, history) is portalled to <body> but
  // still the card's child in React, so its touches bubble here: never the card's.
  // A sideways drag on the setup sheet's chips slid the card behind it toward
  // Delete (in Focus, onto the next exercise) and the click guard then ate the
  // sheet's next tap.
  if (!root || !(el instanceof Node) || !root.contains(el)) return true;
  if (el?.closest?.(NO_SIDE_SWIPE)) return true;
  // a swipe nested in this one (a set row in its card) has the gesture
  const owner = el?.closest?.("[data-swipe-root]");
  return !!owner && owner !== root;
}

export function SwipeToReveal({
  enabled,
  actionLabel,
  onAction,
  children,
  variant = "card",
  actionText = "Delete",
  tone = "destructive",
}: {
  enabled: boolean;
  /** Accessible label, e.g. "Delete Lateral Raise from this workout". */
  actionLabel: string;
  onAction: () => void;
  children: React.ReactNode;
  /** "card": an exercise card (rounded, a big Delete). "row": a set or warm-up row (flat, flush, a small word). */
  variant?: "card" | "row";
  /** The revealed action's word. */
  actionText?: string;
  /** Red only for taking something away; "neutral" for an action that keeps it (Skip). */
  tone?: "destructive" | "neutral";
}) {
  const id = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  // Focus: the finger is moving fast (Delete stays hidden)
  const [quick, setQuick] = useState(false);
  const open = offset <= -SWIPE_ACTION_WIDTH + 1 && !dragging;
  const g = useRef<{
    x: number; y: number; base: number; mode: GestureMode; lastX: number; lastT: number; v: number; pointerId: number | null;
    /** In Focus, from a closed card. */
    pager: boolean;
    /** The finger's x over the last moves (flickSpeed reads them as `y`). */
    samples: Array<{ y: number; t: number }>;
  } | null>(null);
  // Swipes don't emit clicks on touch, so a boolean flag could swallow the
  // next real tap; suppress only clicks that land right after a gesture.
  const suppressClickUntil = useRef(0);

  const close = useCallback(() => setOffset(0), []);

  // Only one card open at a time.
  useEffect(() => {
    const onOther = (e: Event) => { if ((e as CustomEvent<string>).detail !== id) close(); };
    window.addEventListener(OPEN_EVENT, onOther);
    return () => window.removeEventListener(OPEN_EVENT, onOther);
  }, [id, close]);

  // While open: tapping outside or scrolling closes it.
  useEffect(() => {
    if (offset === 0 || dragging) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) close();
    };
    const onScroll = () => close();
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [offset, dragging, close]);

  if (!enabled) return <>{children}</>;

  const begin = (x: number, y: number, target: EventTarget | null, pointerId: number | null) => {
    if (ignoreTarget(target, rootRef.current)) {
      g.current = null;
      if (offset !== 0) close(); // interacting with the card's inputs closes it
      return;
    }
    const now = performance.now();
    const pager = offset === 0 && !!rootRef.current?.closest("[data-swipe-pager]");
    g.current = { x, y, base: offset, mode: "pending", lastX: x, lastT: now, v: 0, pointerId, pager, samples: [{ y: x, t: now }] };
  };
  const move = (x: number, y: number) => {
    const s = g.current;
    if (!s || s.mode === "scroll") return;
    const dx = x - s.x;
    const dy = y - s.y;
    if (s.mode === "pending") {
      s.mode = s.pager ? pagerGesture(dx, dy) : classifyGesture(dx, dy);
      if (s.mode === "scroll") { if (offset !== 0) close(); return; }
      if (s.mode !== "swipe") return;
      setDragging(true);
      window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id }));
    }
    const now = performance.now();
    const dt = Math.max(1, now - s.lastT);
    s.v = 0.7 * s.v + 0.3 * ((x - s.lastX) / dt);
    s.lastX = x;
    s.lastT = now;
    s.samples.push({ y: x, t: now });
    if (s.samples.length > 12) s.samples.shift();
    if (s.pager) {
      const speed = flickSpeed(s.samples, dx, now);
      setQuick((q) => revealHidden(q, speed));
    }
    setOffset(dragOffset(s.base, dx));
  };
  const end = () => {
    const s = g.current;
    g.current = null;
    if (!s) return;
    if (s.mode === "swipe") {
      suppressClickUntil.current = performance.now() + 400; // a swipe is never also a tap
      setDragging(false);
      setQuick(false);
      if (s.pager) {
        // Focus first: a quick swipe moves on and the card closes; a slow one opens Delete
        const dx = s.lastX - s.x;
        const ask = new CustomEvent(SWIPE_PAGE_EVENT, { bubbles: true, cancelable: true, detail: { dx, speed: flickSpeed(s.samples, dx, performance.now()) } });
        rootRef.current?.dispatchEvent(ask);
        if (ask.defaultPrevented) { setOffset(0); return; }
      }
      const next = releaseOpen(dragOffset(s.base, s.lastX - s.x), s.v) ? -SWIPE_ACTION_WIDTH : 0;
      if ((next === 0) !== (s.base === 0)) feedback("swipe");
      setOffset(next);
    } else if (s.mode === "pending" && offset !== 0) {
      // A plain tap on an open card closes it instead of activating content.
      suppressClickUntil.current = performance.now() + 400;
      close();
    }
  };

  const reveal = Math.min(1, -offset / SWIPE_ACTION_WIDTH);
  const row = variant === "row";

  return (
    <div
      ref={rootRef}
      // a row doesn't clip (a cell's message can hang below it): the set table clips sideways
      className={cn("relative", !row && "overflow-hidden rounded-[1.35rem]")}
      data-swipe-root
      data-swipe-variant={variant}
      data-swipe-open={open ? "true" : undefined}
    >
      <div
        className="absolute inset-y-0 right-0 flex items-center justify-center transition-opacity duration-150"
        style={{ width: SWIPE_ACTION_WIDTH, opacity: quick ? 0 : reveal, pointerEvents: open ? "auto" : "none" }}
        aria-hidden={!open}
      >
        {row ? (
          // flush with the row, one small word: present only when swiped to
          <button
            type="button"
            tabIndex={open ? 0 : -1}
            data-swipe-action={actionText.toLowerCase()}
            className={cn(
              "flex h-full w-full items-center justify-center text-[13px] font-semibold active:opacity-80",
              tone === "destructive" ? "bg-destructive text-destructive-foreground" : "bg-secondary text-foreground",
            )}
            aria-label={actionLabel}
            onClick={() => { setOffset(0); onAction(); }}
          >
            {actionText}
          </button>
        ) : (
          <button
            type="button"
            tabIndex={open ? 0 : -1}
            className="m-1.5 flex h-[calc(100%-0.75rem)] max-h-28 w-[calc(100%-0.75rem)] flex-col items-center justify-center gap-1 rounded-2xl bg-destructive text-xs font-bold text-destructive-foreground shadow-sm active:scale-95"
            aria-label={actionLabel}
            onClick={() => { setOffset(0); onAction(); }}
          >
            <Trash2 className="h-5 w-5" />
            {actionText}
          </button>
        )}
      </div>
      <div
        data-swipe-content
        className={cn("relative bg-background touch-pan-y", row && "bg-builder-inset", !dragging && "transition-transform duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]")}
        // at rest no transform at all (a transform would trap anything fixed inside it)
        style={{ transform: offset === 0 && !dragging ? undefined : `translate3d(${offset}px,0,0)` }}
        onTouchStart={(e) => begin(e.touches[0].clientX, e.touches[0].clientY, e.target, null)}
        onTouchMove={(e) => move(e.touches[0].clientX, e.touches[0].clientY)}
        onTouchEnd={end}
        onTouchCancel={() => { g.current = null; setDragging(false); setQuick(false); setOffset((cur) => (cur <= -SWIPE_ACTION_WIDTH + 1 ? cur : 0)); }}
        onPointerDown={(e) => { if (e.pointerType === "mouse") begin(e.clientX, e.clientY, e.target, e.pointerId); }}
        onPointerMove={(e) => { if (e.pointerType === "mouse" && g.current) move(e.clientX, e.clientY); }}
        onPointerUp={(e) => { if (e.pointerType === "mouse") end(); }}
        onClickCapture={(e) => {
          // a click in a sheet the card opened (portalled, not in the card) is never a swipe's
          if (!rootRef.current?.contains(e.target as Node)) return;
          if (performance.now() < suppressClickUntil.current) {
            suppressClickUntil.current = 0;
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
