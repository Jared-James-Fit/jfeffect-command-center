import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Crown, Dumbbell, Pause, Play, Scale, Trophy } from "lucide-react";
import { UserAvatar } from "@/components/user-avatar";
import { cn } from "@/lib/utils";
import { leagueToday } from "@/lib/league-boost";
import { previousLeagueMonth } from "@/lib/league-recap";
import { usePerformanceLeague } from "@/lib/use-performance-league";
import type { RankingsAudience } from "@/lib/rankings-audience";
import { defaultDivision, useStrengthBoard } from "@/components/portal/strength-board";
import { useWeightUnit } from "@/lib/use-weight-unit";
import {
  SPOTLIGHT_HOLD_MS,
  SPOTLIGHT_MS,
  SPOTLIGHT_PAUSED_KEY,
  spotlightSlides,
  strengthSlideKey,
  type SpotlightPerson,
  type SpotlightSlide,
  type StrengthView,
} from "@/lib/rankings-spotlight";

/** Each board's icon, so you know which podium you're on at a glance (the title says it in words). */
function iconOf(slide: SpotlightSlide): typeof Trophy {
  if (slide.board === "monthly") return Trophy;
  if (slide.board === "champions") return Crown;
  // a scale for pound for pound (it's per bodyweight), a dumbbell for the heaviest
  return slide.view?.mode === "p4p" ? Scale : Dumbbell;
}

// gold for the winner only; the medals on the steps say 2nd and 3rd
const RING = ["ring-amber-400", "ring-border", "ring-border"];
const MEDAL = ["🥇", "🥈", "🥉"];

function readPaused() {
  try {
    return localStorage.getItem(SPOTLIGHT_PAUSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Motion is reduced: nothing moves by itself (the app shortens every animation to ~0ms). */
function useReducedMotion() {
  // read up front: one render with motion on would already skip a podium
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const sync = () => setReduced(mq.matches);
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);
  return reduced;
}

/**
 * Crew → Rankings: every other board's podium in one card under the board you're on, flipping
 * every few seconds: this month's League, the Hall of Strength's top men and
 * women (pound for pound, then heaviest total), last month's champions. Tap a
 * podium to open that board on exactly that view. It only moves while you're looking (on screen, app in
 * front, not touching it, motion not reduced); ⏸ stops it for good on this
 * device, swipe or tap the dots to move yourself. The progress line is the
 * clock: its fill finishing is what moves it on, so pausing pauses exactly.
 */
export function RankingsSpotlight({ onOpen, under, underView, audience = "community" }: {
  onOpen: (slide: SpotlightSlide) => void;
  /** The board open right under it: its podium isn't repeated up here. */
  under: "monthly" | "strength";
  /** The Strength board's view when a podium opened it (else it opens on your division, pound for pound). */
  underView?: StrengthView | null;
  /** Whose podiums: the audience the boards are showing (Rankings' switch). */
  audience?: RankingsAudience;
}) {
  const { data: monthly = [] } = usePerformanceLeague("current", audience);
  const { data: previous = [] } = usePerformanceLeague("previous", audience);
  const { data: strength = [] } = useStrengthBoard(audience);
  const { unit } = useWeightUnit();
  const division = defaultDivision(strength);
  const shownBelow = under === "monthly" ? "monthly" : underView ? strengthSlideKey(underView) : division !== "all" ? strengthSlideKey({ mode: "p4p", division }) : null;
  const slides = useMemo(
    () =>
      spotlightSlides({
        monthly,
        previous,
        strength,
        division,
        unit,
        monthStart: monthly[0]?.month_start ?? `${leagueToday().slice(0, 7)}-01`,
        previousMonthStart: previous[0]?.month_start ?? previousLeagueMonth(),
      }).filter((s) => s.key !== shownBelow).map((s) => audience === "following" && s.board === "champions" ? { ...s, title: s.title.replace("Champions", "Following"), sub: "Last month · your circle" } : s),
    [monthly, previous, strength, division, unit, shownBelow, audience],
  );

  const n = slides.length;
  const [at, setAt] = useState(0);
  const [dir, setDir] = useState<1 | -1>(1);
  const i = n ? at % n : 0;
  const slide = slides[i];

  const root = useRef<HTMLDivElement | null>(null);
  const reduced = useReducedMotion();
  const [stopped, setStopped] = useState(readPaused);
  const [onScreen, setOnScreen] = useState(false);
  const [appVisible, setAppVisible] = useState(true);
  const [touching, setTouching] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [held, setHeld] = useState(false);
  const holdTimer = useRef<number | null>(null);

  const hasSlides = n > 0;
  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === "undefined") return setOnScreen(true);
    const io = new IntersectionObserver(([e]) => setOnScreen(!!e?.isIntersecting && e.intersectionRatio >= 0.6), { threshold: [0, 0.6, 1] });
    io.observe(el);
    return () => io.disconnect();
  }, [hasSlides]);
  useEffect(() => {
    const sync = () => setAppVisible(document.visibilityState !== "hidden");
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  useEffect(() => () => {
    if (holdTimer.current) window.clearTimeout(holdTimer.current);
  }, []);

  const hold = useCallback(() => {
    setHeld(true);
    if (holdTimer.current) window.clearTimeout(holdTimer.current);
    holdTimer.current = window.setTimeout(() => setHeld(false), SPOTLIGHT_HOLD_MS);
  }, []);
  const go = useCallback((d: 1 | -1) => {
    if (n < 2) return;
    setDir(d);
    setAt((x) => ((((x % n) + d) % n) + n) % n);
  }, [n]);
  const jump = (to: number) => {
    if (to !== i) {
      setDir(to > i ? 1 : -1);
      setAt(to);
    }
    hold();
  };
  const toggle = () => {
    const next = !stopped;
    setStopped(next);
    try {
      localStorage.setItem(SPOTLIGHT_PAUSED_KEY, next ? "1" : "0");
    } catch {
      /* private mode: just this visit */
    }
  };

  const cycling = n > 1 && !reduced;
  const playing = cycling && !stopped && onScreen && appVisible && !touching && !hovered && !held;

  // Swipe sideways to move; a tap still opens the board (a swipe never does).
  const start = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const end = (e: React.PointerEvent) => {
    const s = start.current;
    start.current = null;
    setTouching(false);
    if (!s || n < 2) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swiped.current = true;
      go(dx < 0 ? 1 : -1);
      hold();
    }
  };

  if (!slide) return null;
  const Icon = iconOf(slide);
  // 2nd · 1st · 3rd, like a real podium
  const order: [SpotlightPerson | undefined, number][] = [[slide.people[1], 1], [slide.people[0], 0], [slide.people[2], 2]];
  return (
    <section
      ref={root}
      data-rankings-spotlight={slide.key}
      data-playing={playing ? "" : undefined}
      aria-roledescription="carousel"
      aria-label="Podiums"
      className="relative overflow-hidden rounded-2xl border bg-card"
    >
      <div
        // its own sideways swipe: not the page's swipe-back
        data-no-swipe-back
        data-swipe-ignore
        onPointerDown={(e) => {
          start.current = { x: e.clientX, y: e.clientY };
          swiped.current = false;
          setTouching(true);
        }}
        onPointerUp={end}
        onPointerCancel={() => {
          start.current = null;
          setTouching(false);
        }}
        onPointerEnter={(e) => e.pointerType === "mouse" && setHovered(true)}
        onPointerLeave={(e) => {
          if (e.pointerType !== "mouse") return;
          start.current = null;
          setTouching(false);
          setHovered(false);
        }}
        onClickCapture={(e) => {
          if (!swiped.current) return;
          swiped.current = false;
          e.preventDefault();
          e.stopPropagation();
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") go(1);
          else if (e.key === "ArrowLeft") go(-1);
          else return;
          hold();
        }}
        className="select-none [touch-action:pan-y]"
      >
        <button
          key={`${slide.key}:${at}`}
          type="button"
          onClick={() => onOpen(slide)}
          aria-label={`${slide.title}: ${slide.people.map((p, k) => `${k + 1}. ${p.me ? "You" : p.name}, ${p.value}`).join("; ")}. Open the board`}
          className={cn(
            "block w-full px-3.5 pb-2 pt-3 text-left animate-in fade-in duration-300",
            dir === 1 ? "slide-in-from-right-4" : "slide-in-from-left-4",
          )}
        >
          <div className="min-w-0 pr-9">
            <div className="flex min-w-0 items-center gap-1.5">
              <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate text-[15px] font-semibold leading-5">{slide.title}</span>
            </div>
            <div className="truncate pl-[22px] text-[12px] leading-4 text-muted-foreground">{slide.sub}</div>
          </div>
          {/* room for the winner's crown under the title */}
          <div className="mt-4 grid grid-cols-3 items-end gap-2">
            {order.map(([p, place]) => (
              <Step key={place} person={p} place={place} />
            ))}
          </div>
        </button>
      </div>

      {/* stop it (remembered on this device) or let it run */}
      {cycling && (
        <button
          type="button"
          onClick={toggle}
          aria-pressed={stopped}
          aria-label={stopped ? "Play the podiums" : "Pause the podiums"}
          className="absolute right-1.5 top-1.5 grid h-9 w-9 place-items-center rounded-full text-muted-foreground active:bg-muted"
        >
          {stopped ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
        </button>
      )}

      {n > 1 && (
        <div className="flex gap-1 px-3.5 pb-2.5" aria-label={`Podium ${i + 1} of ${n}`}>
          {slides.map((s, k) => (
            <button key={s.key} type="button" onClick={() => jump(k)} aria-label={`Show ${s.title}`} aria-current={k === i ? "true" : undefined} className="flex h-4 flex-1 items-center">
              <span className="relative h-[3px] w-full overflow-hidden rounded-full bg-muted-foreground/20">
                {k < i && <span className="absolute inset-0 rounded-full bg-foreground/40" />}
                {k === i &&
                  (cycling && !stopped ? (
                    <span
                      key={`${s.key}:${at}`}
                      className="jf-spotlight-fill absolute inset-0 origin-left rounded-full bg-foreground/70"
                      style={{ animationDuration: `${SPOTLIGHT_MS}ms`, animationPlayState: playing ? "running" : "paused" }}
                      onAnimationEnd={() => go(1)}
                    />
                  ) : (
                    <span className="absolute inset-0 rounded-full bg-foreground/70" />
                  ))}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/** One place on the podium: the face, the name, the number, on a step as high as the place. */
function Step({ person, place }: { person: SpotlightPerson | undefined; place: number }) {
  const first = place === 0;
  return (
    <div className="flex min-w-0 flex-col items-center">
      {person ? (
        <>
          <span className={cn("relative rounded-full ring-2 ring-offset-2 ring-offset-card", RING[place])}>
            <UserAvatar src={person.avatar_url} name={person.name} size={first ? 52 : 40} expandable={false} />
            {first && <Crown className="absolute -top-3.5 left-1/2 h-4 w-4 -translate-x-1/2 fill-amber-400 text-amber-500" aria-hidden />}
          </span>
          <span className="mt-1.5 w-full truncate text-center text-[12px] font-semibold leading-4">{person.me ? "You" : person.name}</span>
          <span className="w-full truncate text-center text-[11px] font-medium tabular-nums leading-4 text-muted-foreground">{person.value}</span>
        </>
      ) : (
        <span className="h-10" />
      )}
      <span
        className={cn(
          "mt-1.5 grid w-full place-items-center rounded-t-lg text-[12px] leading-none",
          first ? "h-7 bg-muted" : place === 1 ? "h-5 bg-muted/70" : "h-4 bg-muted/50",
        )}
        aria-hidden
      >
        {person ? MEDAL[place] : ""}
      </span>
    </div>
  );
}
