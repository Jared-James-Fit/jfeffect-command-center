import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
  type ReactNode,
} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Settings2,
  Share2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  appSoundsEnabled,
  appSoundVolume,
  subscribeAppSounds,
  subscribeAppSoundVolume,
} from "@/lib/app-sounds";
import { createRecapMusic, type RecapMusic } from "@/lib/recap-music";
import {
  backgroundMusicHeld,
  holdBackgroundMusic,
  installMediaMusicHold,
  onBackgroundMusicHold,
} from "@/lib/music-hold";
import { setRankingsMusic } from "@/lib/rankings-music";
import {
  finishSlides,
  finishStoryGesture,
  nearbyLeagueRows,
  readFinishStoryPreferences,
  saveFinishStoryPreferences,
  workoutRecapSound,
  type FinishStoryInput,
  type RecapPreferences,
} from "@/lib/workouts/finish-story";
import { resumeSlideClock } from "@/lib/workouts/finish-story-clock";
import { usePerformanceLeague } from "@/lib/use-performance-league";
import { useRankingsAudience } from "@/lib/use-rankings-audience";
import { leagueToday } from "@/lib/league-boost";
import { formatLeaguePoints } from "@/lib/league-points";
import { boostLine, standingOf, standingText } from "@/lib/league-standing";
import type { RankingsAudience } from "@/lib/rankings-audience";

export type LeagueBefore = {
  audience: RankingsAudience;
  month: string;
  rank: number | null;
  fetchedAt: number;
};
type Props = FinishStoryInput & {
  viewer: string;
  league: boolean;
  leagueBefore?: LeagueBefore | null;
  onClose: () => void;
  onDetails: () => void;
  onShare: () => void;
  onEdit?: () => void;
  onLogCardio?: () => void;
  onAskCleo?: () => void;
};

const iconButton =
  "grid size-11 shrink-0 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2";
const secondaryButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-white/10 px-3 text-sm font-semibold hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2";

const DISMISS_MS = 190;
const IGNORED_TARGET =
  "button, a, input, select, textarea, [contenteditable], [role='button'], [role='slider']";
type StoryPress = {
  id: number;
  time: number;
  x: number;
  y: number;
  lastY: number;
  lastTime: number;
  velocity: number;
  intent: "pending" | "dismiss" | "move";
  canPull: boolean;
};

function QuickView({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[109] bg-black/70" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-x-0 bottom-0 z-[110] mx-auto max-h-[85dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-3xl border border-white/15 bg-[#17171b] px-5 pt-4 text-white outline-none pb-[max(1.25rem,env(safe-area-inset-bottom))]"
        >
          <div className="mb-4 flex items-center justify-between gap-3">
            <Dialog.Title className="text-lg font-bold">{title}</Dialog.Title>
            <Dialog.Close className={iconButton} aria-label={`Close ${title}`}>
              <X size={19} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function LeagueQuickView({
  points,
  before,
  onClose,
}: {
  points: Props["points"];
  before: Props["leagueBefore"];
  onClose: () => void;
}) {
  const { audience } = useRankingsAudience();
  const standings = usePerformanceLeague("current", audience, true, true);
  const all = standings.data ?? [];
  const { rows, me, gap } = nearbyLeagueRows(all);
  const successfulRefresh = !standings.isFetching && !standings.isError && !standings.isPaused;
  const month = leagueToday().slice(0, 7);
  const comparable =
    successfulRefresh &&
    before?.audience === audience &&
    before.month === month &&
    standings.dataUpdatedAt > before.fetchedAt;
  const movement =
    comparable && me?.rank != null && before.rank != null ? before.rank - me.rank : 0;
  const boost = successfulRefresh ? boostLine(me) : null;
  return (
    <QuickView title="Performance League" onClose={onClose}>
      {points && points.league.total > 0 && (
        <div className="mb-4 flex items-baseline justify-between rounded-xl bg-white/10 px-4 py-3">
          <span className="text-sm text-white/75">Earned this workout</span>
          <strong className="text-xl tabular-nums">
            +{formatLeaguePoints(points.league.total)} pts
          </strong>
        </div>
      )}
      {movement !== 0 && (
        <p className="pb-3 text-sm font-semibold">
          {movement > 0 ? "Up" : "Down"} {Math.abs(movement)}{" "}
          {Math.abs(movement) === 1 ? "place" : "places"} since your last standings.
        </p>
      )}
      {comparable && me?.rank != null && before.rank == null && (
        <p className="pb-3 text-sm font-semibold">You joined the rankings at #{me.rank}.</p>
      )}
      {comparable && me?.rank != null && me.rank <= 3 && before.rank != null && before.rank > 3 && (
        <p className="pb-3 text-sm font-semibold text-amber-200">You reached the top three.</p>
      )}
      {boost && <p className="pb-3 text-sm text-amber-200">{boost.text}</p>}
      {rows.length > 0 ? (
        <ol className="space-y-1.5" aria-label="Nearby competitors">
          {rows.map((row) => (
            <li
              key={row.client_id}
              aria-current={row.is_me ? "true" : undefined}
              className={`grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-2 rounded-xl px-3 py-2.5 text-sm ${row.is_me ? "bg-red-500/20 font-bold ring-1 ring-inset ring-red-400/65" : "bg-white/5"}`}
            >
              <span className="tabular-nums">{row.rank == null ? "–" : `#${row.rank}`}</span>
              <span className="truncate">{row.is_me ? "You" : row.display_name}</span>
              <span className="tabular-nums">{formatLeaguePoints(row.total_points)} pts</span>
            </li>
          ))}
        </ol>
      ) : (
        <p role="status" className="py-3 text-sm text-white/75">
          {standings.isFetching
            ? "Loading standings…"
            : standings.isError || standings.isPaused
              ? "Standings are unavailable right now."
              : "There are no standings for your account yet."}
        </p>
      )}
      {rows.length > 0 && (standings.isError || standings.isPaused) && (
        <p className="mt-3 text-sm text-white/70">Showing your last available standings.</p>
      )}
      {successfulRefresh && me && (
        <p className="mt-3 text-sm text-white/80">{gap ?? standingText(standingOf(all, me))}</p>
      )}
    </QuickView>
  );
}

export function WorkoutFinishStory({
  viewer,
  league,
  leagueBefore,
  onClose,
  onDetails,
  onShare,
  onEdit,
  onLogCardio,
  onAskCleo,
  ...input
}: Props) {
  const { summary, title, athlete, minutes, record, trend, volumeRecord, cardio, points, offline } =
    input;
  const candidates = useMemo(
    () =>
      finishSlides({
        summary,
        title,
        athlete,
        minutes,
        record,
        trend,
        volumeRecord,
        cardio,
        points,
        offline,
      }),
    [summary, title, athlete, minutes, record, trend, volumeRecord, cardio, points, offline],
  );
  const candidateSound = useMemo(
    () => workoutRecapSound({ summary, title, record }),
    [summary, title, record],
  );
  const [sequence, setSequence] = useState<{
    slides: typeof candidates;
    sound: typeof candidateSound;
  } | null>(null);
  const slides = sequence?.slides ?? candidates;
  const [index, setIndex] = useState(0);
  const [replay, setReplay] = useState(0);
  const [prefs, setPrefs] = useState(() => readFinishStoryPreferences(viewer));
  const [systemStill, setSystemStill] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [hidden, setHidden] = useState(() => document.hidden);
  const [held, setHeld] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [sheet, setSheet] = useState<"league" | "settings" | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [otherMedia, setOtherMedia] = useState(false);
  const [scrollable, setScrollable] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const activeBar = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<number | undefined>(undefined);
  const music = useRef<RecapMusic | null>(null);
  const musicStyle = useRef<string | undefined>(undefined);
  const elapsed = useRef(0);
  const activeClock = useRef("");
  const press = useRef<StoryPress | null>(null);
  const slide = slides[index];
  const last = slide.id === "finish";
  const still = prefs.still || systemStill;
  const paused = held || userPaused || !!sheet || hidden || leaving;
  const playbackKey = `${slide.id}:${replay}`;
  const { style: scoreStyle, volume: scoreVolume, bpm } = sequence?.sound ?? candidateSound;
  const accent = slide.cue === "fanfare";
  const [revealAt, setRevealAt] = useState(320);

  // The first chapter can pick up freshly settled reads. Navigation then locks
  // the order, so late records can't move the chapter under the athlete.
  const go = useCallback(
    (offset: number) => {
      setSequence((current) => current ?? { slides: candidates, sound: candidateSound });
      setIndex((current) => Math.max(0, Math.min(current + offset, slides.length - 1)));
      setUserPaused(false);
    },
    [candidates, candidateSound, slides.length],
  );
  const restart = () => {
    stopMusic();
    if (soundsOn && audibleVolume && !prefs.muted && !hidden && !otherMedia) startMusic();
    setSequence({ slides: candidates, sound: candidateSound });
    setIndex(0);
    setReplay((n) => n + 1);
    setUserPaused(false);
  };
  const update = (value: Partial<RecapPreferences>) => {
    const next = { ...prefs, ...value };
    setPrefs(next);
    saveFinishStoryPreferences(viewer, next);
  };
  const soundsOn = useSyncExternalStore(subscribeAppSounds, appSoundsEnabled, () => true);
  const audibleVolume = useSyncExternalStore(
    subscribeAppSoundVolume,
    () => appSoundVolume() > 0,
    () => true,
  );
  const audioOn =
    soundsOn && audibleVolume && !prefs.muted && !hidden && !last && !leaving && !otherMedia;

  const stopMusic = () => {
    music.current?.stop(true);
    music.current = null;
  };
  const startMusic = useCallback(() => {
    if (musicStyle.current !== scoreStyle) {
      music.current?.stop(true);
      music.current = null;
      musicStyle.current = scoreStyle;
    }
    music.current ??= createRecapMusic(scoreVolume * appSoundVolume(), bpm, scoreStyle, {
      backgroundHeld: true,
    });
    void music.current?.start();
  }, [scoreStyle, scoreVolume, bpm]);

  const close = () => {
    window.clearTimeout(leaveTimer.current);
    stopMusic();
    onClose();
  };

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const motion = () => setSystemStill(media.matches);
    const away = () => {
      music.current?.pause();
      setHidden(true);
    };
    const visibility = () => {
      if (document.hidden) away();
      else setHidden(false);
    };
    media.addEventListener("change", motion);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", away);
    window.addEventListener("pageshow", visibility);
    return () => {
      media.removeEventListener("change", motion);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", away);
      window.removeEventListener("pageshow", visibility);
      window.clearTimeout(leaveTimer.current);
      music.current?.stop(true);
      music.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    // The screen owns playback even when its own score is muted or paused.
    installMediaMusicHold();
    const release = holdBackgroundMusic();
    setRankingsMusic(false, 0);
    const sync = () => setOtherMedia(backgroundMusicHeld(true));
    sync();
    const unsubscribe = onBackgroundMusicHold(sync);
    return () => {
      unsubscribe();
      release();
    };
  }, []);

  useLayoutEffect(() => {
    if (audioOn && !paused) startMusic();
    else music.current?.pause();
  }, [audioOn, paused, startMusic]);

  useLayoutEffect(() => {
    if (!stage) return;
    if (activeClock.current !== playbackKey) {
      activeClock.current = playbackKey;
      elapsed.current = 0;
      music.current?.clearSfx();
      // Leave the title time to set up a personal best before the accent hits.
      const lead = accent ? 560 : 240;
      setRevealAt(audioOn ? (music.current?.timeToBeat(lead) ?? lead) : lead);
    }
  }, [stage, playbackKey, accent, audioOn]);

  useLayoutEffect(() => {
    if (!stage || last) return;
    const from = Math.min(elapsed.current, slide.duration);
    const startScale = still ? 1 : from / slide.duration;
    const bar = activeBar.current;
    if (bar) bar.style.transform = `scaleX(${startScale})`;
    if (paused || still) return;
    const progress = bar?.animate?.(
      [{ transform: `scaleX(${startScale})` }, { transform: "scaleX(1)" }],
      { duration: slide.duration - from, fill: "forwards" },
    );
    const stop = resumeSlideClock(
      from,
      slide.duration,
      slide.cue ? revealAt : null,
      () => {
        if (audioOn && slide.cue) music.current?.sfx(slide.cue, { gain: accent ? 0.45 : 0.27 });
      },
      () => go(1),
    );
    return () => {
      elapsed.current = stop();
      progress?.cancel();
    };
  }, [
    stage,
    playbackKey,
    last,
    paused,
    still,
    slide.duration,
    slide.cue,
    revealAt,
    accent,
    audioOn,
    go,
  ]);

  useLayoutEffect(() => {
    const area = stage;
    if (!area) return;
    const measure = () => setScrollable(area.scrollHeight > area.clientHeight + 1);
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(area);
    if (area.firstElementChild) observer?.observe(area.firstElementChild);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [stage, playbackKey]);

  const drawPull = (distance: number, tracking: boolean) => {
    const fraction = Math.min(1, distance / 320);
    panel.current?.toggleAttribute("data-dragging", tracking);
    overlay.current?.toggleAttribute("data-dragging", tracking);
    panel.current?.style.setProperty("--recap-offset", `${distance}px`);
    panel.current?.style.setProperty("--recap-scale", String(1 - fraction * 0.08));
    panel.current?.style.setProperty("--recap-radius", `${Math.min(28, distance / 4)}px`);
    overlay.current?.style.setProperty("--recap-opacity", String(1 - fraction * 0.85));
  };
  const beginPress = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0 || leaving || sheet || press.current) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest(IGNORED_TARGET)) return;
    const surface = target.closest<HTMLElement>("[data-recap-swipe]");
    if (!surface || !event.currentTarget.contains(surface)) return;
    const time = performance.now();
    press.current = {
      id: event.pointerId,
      time,
      x: event.clientX,
      y: event.clientY,
      lastY: event.clientY,
      lastTime: time,
      velocity: 0,
      intent: "pending",
      canPull: surface.scrollHeight <= surface.clientHeight + 1,
    };
    setHeld(true);
  };
  const movePress = (event: PointerEvent<HTMLDivElement>) => {
    const start = press.current;
    if (!start || start.id !== event.pointerId || start.intent === "move") return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (start.intent === "pending") {
      if (start.canPull && dy > 12 && dy > Math.abs(dx) * 1.2) {
        start.intent = "dismiss";
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          /* pointer ended */
        }
      } else {
        if (Math.hypot(dx, dy) > 14) start.intent = "move";
        return;
      }
    }
    const now = performance.now();
    start.velocity = (event.clientY - start.lastY) / Math.max(1, now - start.lastTime);
    start.lastY = event.clientY;
    start.lastTime = now;
    if (!still) drawPull(Math.max(0, dy), true);
  };
  const endPress = (event: PointerEvent<HTMLDivElement>, released: boolean) => {
    const start = press.current;
    if (!start || start.id !== event.pointerId) return;
    press.current = null;
    if (start.intent === "dismiss") {
      const velocity = performance.now() - start.lastTime < 90 ? start.velocity : 0;
      const dy = event.clientY - start.y;
      if (released && (dy > 120 || (dy > 40 && velocity > 0.5))) {
        stopMusic();
        if (still) return close();
        setLeaving(true);
        drawPull(window.innerHeight, false);
        leaveTimer.current = window.setTimeout(close, DISMISS_MS);
        return;
      }
      drawPull(0, false);
    }
    setHeld(false);
    if (released && audioOn && !userPaused) startMusic();
    const gesture = finishStoryGesture(
      event.clientX - start.x,
      event.clientY - start.y,
      performance.now() - start.time,
      false,
    );
    if (!released || start.intent !== "pending" || gesture !== "tap") return;
    if (!stage?.contains(event.target as Node)) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (event.clientX - box.left < box.width * 0.33) {
      if (index > 0) go(-1);
    } else if (!last) go(1);
  };
  const warm = slide.id === "record" || slide.id === "volume";
  const cool = slide.id === "league" || slide.id === "cardio";
  const animation = still ? "" : "jf-rc-rise";
  const tone = warm ? "#3b271d" : cool ? "#172c3e" : "#341b28";

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          ref={overlay}
          className="jf-workout-recap-overlay fixed inset-0 z-[95] bg-black"
        />
        <Dialog.Content
          ref={panel}
          data-workout-finish-story
          aria-describedby={undefined}
          className="jf-workout-recap-panel fixed inset-0 z-[96] flex flex-col overflow-hidden bg-[#0d0d12] text-white outline-none selection:bg-white/20"
          onPointerDown={beginPress}
          onPointerMove={movePress}
          onPointerUp={(event) => endPress(event, true)}
          onPointerCancel={(event) => endPress(event, false)}
          onLostPointerCapture={(event) => {
            // A touch starts captured by the element under the finger. When
            // the panel takes over a drag, that child's loss is expected.
            if (event.target === event.currentTarget) endPress(event, false);
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse" && press.current?.intent !== "dismiss")
              endPress(event, false);
          }}
          onKeyDown={(event) => {
            if (sheet || leaving || !event.currentTarget.contains(event.target as Node)) return;
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              if (event.key === "ArrowLeft" ? index > 0 : !last)
                go(event.key === "ArrowLeft" ? -1 : 1);
            }
          }}
        >
          <div
            aria-hidden
            className={`pointer-events-none absolute inset-0 bg-gradient-to-b from-transparent via-[#15141c] to-[#0d0d12] ${still ? "" : "transition-colors duration-300"}`}
            style={{ backgroundColor: tone }}
          />
          <Dialog.Title className="sr-only">Workout recap</Dialog.Title>
          <header
            data-recap-swipe
            className="relative mx-auto w-full max-w-xl shrink-0 px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)] sm:px-6"
            style={{ touchAction: "pinch-zoom" }}
          >
            <div
              className="flex gap-1.5"
              role="group"
              aria-label={`Slide ${index + 1} of ${slides.length}`}
            >
              {slides.map((step, i) => (
                <div key={step.id} className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
                  {i <= index && (
                    <div
                      key={i === index ? playbackKey : step.id}
                      ref={i === index ? activeBar : undefined}
                      className={`h-full origin-left rounded-full ${i === index ? "bg-white" : "bg-white/75"}`}
                      style={
                        i === index && !last && !still ? { transform: "scaleX(0)" } : undefined
                      }
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <img
                src="/logo.png"
                alt="JF Effect"
                width="36"
                height="36"
                className="size-9 object-contain"
              />
              <div className="flex gap-1.5">
                {!still && !last && (
                  <button
                    type="button"
                    className={iconButton}
                    onClick={() => {
                      if (userPaused && audioOn) startMusic();
                      setUserPaused(!userPaused);
                    }}
                    aria-label={userPaused ? "Resume recap" : "Pause recap"}
                  >
                    {userPaused ? <Play size={18} /> : <Pause size={18} />}
                  </button>
                )}
                <button
                  type="button"
                  className={iconButton}
                  onClick={() => {
                    if (prefs.muted && soundsOn && audibleVolume && !paused && !last && !otherMedia)
                      startMusic();
                    else music.current?.pause();
                    update({ muted: !prefs.muted });
                  }}
                  disabled={!soundsOn}
                  aria-label={
                    !soundsOn ? "App sounds are off" : prefs.muted ? "Unmute recap" : "Mute recap"
                  }
                >
                  {prefs.muted || !soundsOn ? <VolumeX size={19} /> : <Volume2 size={19} />}
                </button>
                {onEdit && (
                  <button
                    type="button"
                    className={iconButton}
                    aria-label="Edit workout"
                    onClick={onEdit}
                  >
                    <Pencil size={17} />
                  </button>
                )}
                <button
                  type="button"
                  className={iconButton}
                  aria-label="Recap settings"
                  onClick={() => {
                    music.current?.pause();
                    setSheet("settings");
                  }}
                >
                  <Settings2 size={18} />
                </button>
                <Dialog.Close autoFocus className={iconButton} aria-label="Exit recap">
                  <X size={21} />
                </Dialog.Close>
              </div>
            </div>
          </header>

          <div
            ref={setStage}
            data-recap-swipe
            className="relative flex min-h-0 flex-1 select-none overflow-y-auto overscroll-contain px-6 py-4 sm:px-12"
            style={{ touchAction: scrollable ? "pan-y pinch-zoom" : "pinch-zoom" }}
            onContextMenu={(event) => event.preventDefault()}
          >
            <div
              key={playbackKey}
              className="m-auto w-full max-w-lg text-center"
              aria-live="polite"
              aria-atomic="true"
              style={{ "--recap-play": paused ? "paused" : "running" } as React.CSSProperties}
            >
              <p
                className={`${animation} text-xs font-bold uppercase tracking-[.22em] ${warm ? "text-amber-200" : cool ? "text-sky-200" : "text-rose-200"}`}
                style={{ animationDuration: "320ms", animationPlayState: "var(--recap-play)" }}
              >
                {slide.label}
              </p>
              <h2
                className={`${animation} mt-4 break-words text-[clamp(1.75rem,7.5vw,3.65rem)] font-black leading-[1.05] tracking-tight`}
                style={{
                  animationDelay: slide.value ? "90ms" : `${revealAt}ms`,
                  animationDuration: "380ms",
                  animationPlayState: "var(--recap-play)",
                }}
              >
                {slide.title}
              </h2>
              {slide.value && (
                <p
                  className={`${accent && !still ? "jf-rc-pop" : animation} mt-3 break-words text-[clamp(2rem,11vw,5.25rem)] font-black leading-none tracking-tight tabular-nums`}
                  style={{
                    animationDelay: last ? "180ms" : `${revealAt}ms`,
                    animationPlayState: "var(--recap-play)",
                  }}
                >
                  {slide.value}
                </p>
              )}
              {slide.detail && (
                <p
                  className={`${animation} mx-auto mt-4 max-w-sm break-words text-sm leading-relaxed text-white/80 sm:text-base`}
                  style={{
                    animationDelay: last ? "270ms" : `${revealAt + 140}ms`,
                    animationPlayState: "var(--recap-play)",
                  }}
                >
                  {slide.detail}
                </p>
              )}
            </div>
          </div>

          <footer className="relative mx-auto w-full max-w-xl shrink-0 space-y-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                className={`${iconButton} disabled:invisible`}
                onClick={() => go(-1)}
                disabled={index === 0}
                aria-label="Previous slide"
              >
                <ArrowLeft size={18} />
              </button>
              {league && (slide.id === "league" || last) && (
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => setSheet("league")}
                >
                  View League
                </button>
              )}
              {slide.id === "plan" && onAskCleo && (
                <button type="button" className={secondaryButton} onClick={onAskCleo}>
                  Ask Cleo
                </button>
              )}
              {last ? (
                <button type="button" className={secondaryButton} onClick={restart}>
                  <RotateCcw size={16} />
                  Replay
                </button>
              ) : (
                <button
                  type="button"
                  className={iconButton}
                  onClick={() => go(1)}
                  aria-label="Next slide"
                >
                  <ArrowRight size={18} />
                </button>
              )}
            </div>
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <button
                type="button"
                className="flex min-h-12 items-center justify-center gap-1 rounded-xl bg-white px-3 text-sm font-bold text-[#131318] focus-visible:outline-2 focus-visible:outline-offset-2"
                onClick={onDetails}
              >
                {last ? "Workout details" : "Skip to details"}
                <ChevronRight size={16} />
              </button>
              <button type="button" className={secondaryButton} onClick={onShare}>
                <Share2 size={16} />
                Share
              </button>
            </div>
            {onLogCardio && (
              <button type="button" className={`${secondaryButton} w-full`} onClick={onLogCardio}>
                Log cardio
              </button>
            )}
          </footer>

          {sheet === "league" && (
            <LeagueQuickView points={points} before={leagueBefore} onClose={() => setSheet(null)} />
          )}
          {sheet === "settings" && (
            <QuickView title="Recap settings" onClose={() => setSheet(null)}>
              <label className="flex min-h-12 items-center justify-between gap-4 text-sm">
                Play automatically after workouts
                <input
                  className="size-5 accent-red-500"
                  type="checkbox"
                  checked={prefs.auto}
                  onChange={(e) => update({ auto: e.target.checked })}
                />
              </label>
              <label className="flex min-h-12 items-center justify-between gap-4 text-sm">
                Reduce motion and advance manually
                <input
                  className="size-5 accent-red-500"
                  type="checkbox"
                  checked={still}
                  disabled={systemStill}
                  onChange={(e) => update({ still: e.target.checked })}
                />
              </label>
            </QuickView>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
