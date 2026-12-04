import { onNativeAudioIdle } from "@/lib/audio-session";
import { holdFeedVideos } from "@/components/community/inline-video";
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
import { createRecapMusic, type RecapMusic } from "@/lib/recap-music";
import { appAudioForeground, appSoundsEnabled, subscribeAppAudioForeground, subscribeAppSounds, wakeAppAudio } from "@/lib/app-sounds";
import {
  finishSlides,
  finishStoryGesture,
  workoutRecapSound,
  nearbyLeagueRows,
  readFinishStoryPreferences,
  saveFinishStoryPreferences,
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
  const [sequence, setSequence] = useState<typeof candidates | null>(null);
  const slides = sequence ?? candidates;
  const [index, setIndex] = useState(0);
  const [replay, setReplay] = useState(0);
  const [prefs, setPrefs] = useState(() => readFinishStoryPreferences(viewer));
  const [systemStill, setSystemStill] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [hidden, setHidden] = useState(() => !appAudioForeground());
  const [held, setHeld] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [sheet, setSheet] = useState<"league" | "settings" | null>(null);
  const music = useRef<RecapMusic | null>(null);
  const elapsed = useRef(0);
  const activeClock = useRef("");
  const press = useRef<{
    id: number; time: number; x: number; y: number; lastY: number; lastT: number;
    velocity: number; drag: boolean; moved: boolean; navigate: boolean; canDismiss: boolean;
  } | null>(null);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [scrollable, setScrollable] = useState(true);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const exitTimer = useRef<number | null>(null);
  const closing = useRef(false);
  const slide = slides[index];
  const last = slide.id === "finish";
  const exceptional = slides.some((step) => step.cue === "fanfare");
  const still = prefs.still || systemStill;
  const paused = held || userPaused || !!sheet || hidden || leaving;
  const playbackKey = `${slide.id}:${replay}`;
  const sound = workoutRecapSound({ ...input, record: exceptional ? record : null, volumeRecord: slides.some((step) => step.id === "volume") ? volumeRecord : null });
  const soundProfile = useRef<typeof sound | null>(null);
  // A record that settled after opening can take over at its reveal.
  const arrangement = slide.cue === "fanfare" && sound.style === "celebration"
    ? sound : soundProfile.current ?? sound;
  const revealAt = useMemo(
    () => (soundProfile.current?.style === arrangement.style ? music.current?.beatDelay?.(280) : undefined)
      ?? Math.round(60_000 / arrangement.bpm),
    [playbackKey, arrangement.style, arrangement.bpm],
  );
  const beatMs = 60_000 / arrangement.bpm;
  const duration = last ? 0 : Math.round(Math.max(1, Math.round(slide.duration / beatMs)) * beatMs);
  const cue = slide.cue ?? (slide.value && !last ? "thud" : undefined);
  const cueAt = cue ? (slide.value ? revealAt : 85) : null;
  const dragProgress = Math.min(dragY, 320) / 320;

  // The first chapter can pick up freshly settled reads. Navigation then locks
  // the order, so late records can't move the chapter under the athlete.
  const go = useCallback(
    (offset: number) => {
      if (closing.current) return;
      setSequence((current) => current ?? candidates);
      setIndex((current) => Math.max(0, Math.min(current + offset, slides.length - 1)));
    },
    [candidates, slides.length],
  );
  const restart = () => {
    if (soundsOn && !prefs.muted) wakeAppAudio();
    music.current?.stop(true);
    music.current = null;
    soundProfile.current = null;
    setSequence(candidates);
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
  const audioEligible = soundsOn && !prefs.muted && !paused && !last;
  const startMusic = (allowed = audioEligible) => {
    if (!allowed || closing.current) return;
    if (soundProfile.current?.style !== arrangement.style || soundProfile.current?.bpm !== arrangement.bpm) {
      music.current?.stop(true);
      music.current = null;
      soundProfile.current = arrangement;
    }
    const profile = arrangement;
    music.current ??= createRecapMusic(profile.volume, profile.bpm, profile.style, 3);
    music.current?.setMuted(false);
    void music.current?.start();
  };

  useLayoutEffect(() => holdFeedVideos(), []);
  useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const motion = () => setSystemStill(media.matches);
    const syncVisibility = (active: boolean) => {
      if (!active) music.current?.setMuted(true);
      setHidden(!active);
    };
    syncVisibility(appAudioForeground());
    const unsubscribe = subscribeAppAudioForeground(syncVisibility);
    media.addEventListener("change", motion);
    return () => {
      media.removeEventListener("change", motion);
      unsubscribe();
      if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
      music.current?.stop(true);
      music.current = null;
    };
  }, []);
  // The dialog portal attaches after its parent renders. Measure once the
  // stage exists, including an oversized first chapter.
  useLayoutEffect(() => {
    const el = stage;
    if (!el) return;
    const measure = () => setScrollable(el.scrollHeight > el.clientHeight + 2);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [stage, playbackKey]);
  useLayoutEffect(() => {
    if (!audioEligible) music.current?.setMuted(true);
    else {
      startMusic();
      return onNativeAudioIdle(() => startMusic());
    }
    // Resume only while the story can make sound.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioEligible, replay, arrangement.style, arrangement.bpm]);
  useEffect(() => {
    if (activeClock.current !== playbackKey) {
      activeClock.current = playbackKey;
      elapsed.current = 0;
    }
    if (last || paused || still) return;
    const stop = resumeSlideClock(
      elapsed.current,
      duration,
      cueAt,
      () => {
        if (cue && !closing.current) music.current?.sfx(cue, { gain: arrangement.style === "celebration" ? 0.7 : 0.42 });
      },
      () => go(1),
    );
    return () => {
      elapsed.current = stop();
    };
  }, [playbackKey, last, paused, still, duration, cue, cueAt, arrangement.style, go]);

  const closeNow = () => {
    if (closing.current) return;
    closing.current = true;
    music.current?.stop(true);
    music.current = null;
    onClose();
  };
  const startPress = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0 || sheet || closing.current || press.current) return;
    if (!(event.target instanceof Element)) return;
    const target = event.target;
    if (!event.currentTarget.contains(target) ||
        target.closest("button, a, input, select, textarea, label, [role='button'], [contenteditable]")) return;
    const navigate = !!stage?.contains(target);
    const nativeScroll = navigate && (scrollable || !!(stage && stage.scrollHeight > stage.clientHeight + 2));
    const canDismiss = !still && !nativeScroll;
    const now = performance.now();
    press.current = {
      id: event.pointerId, time: now, x: event.clientX, y: event.clientY,
      lastY: event.clientY, lastT: now, velocity: 0, drag: false, moved: false, navigate, canDismiss,
    };
    // Touch already captures on the original target. Keep that capture so
    // moving it to the panel can't cancel a drag via lostpointercapture.
    if (!nativeScroll && event.pointerType !== "touch") {
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer ended */ }
    }
    startMusic();
    setHeld(true);
  };
  const movePress = (event: PointerEvent<HTMLDivElement>) => {
    const start = press.current;
    if (!start || start.id !== event.pointerId || closing.current) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.drag) {
      if (start.moved) return;
      if (start.canDismiss && dy > 12 && dy > Math.abs(dx) * 1.2) {
        start.drag = true;
        setDragging(true);
      } else {
        if (Math.hypot(dx, dy) > 14) start.moved = true;
        return;
      }
    }
    const now = performance.now();
    start.velocity = (event.clientY - start.lastY) / Math.max(1, now - start.lastT);
    start.lastY = event.clientY;
    start.lastT = now;
    setDragY(Math.max(0, dy));
  };
  const endPress = (event: PointerEvent<HTMLDivElement>, tap: boolean) => {
    const start = press.current;
    if (!start || start.id !== event.pointerId) return;
    press.current = null;
    if (start.drag) {
      setDragging(false);
      const distance = Math.max(0, event.clientY - start.y);
      const velocity = performance.now() - start.lastT < 100 ? start.velocity : 0;
      if (tap && finishStoryGesture(event.clientX - start.x, distance, performance.now() - start.time, start.canDismiss, velocity) === "dismiss") {
        closing.current = true;
        setLeaving(true);
        music.current?.stop(true);
        music.current = null;
        setDragY(window.innerHeight);
        exitTimer.current = window.setTimeout(onClose, 190);
        return;
      }
      setDragY(0);
    }
    setHeld(false);
    if (!tap || start.drag || start.moved || !start.navigate ||
        performance.now() - start.time >= 220 ||
        Math.hypot(start.x - event.clientX, start.y - event.clientY) > 14) return;
    const box = stage?.getBoundingClientRect();
    if (!box) return;
    const back = event.clientX - box.left < box.width / 2;
    if (back || !last) go(back ? -1 : 1);
  };
  const warm = slide.id === "record" || slide.id === "volume";
  const cool = slide.id === "league" || slide.id === "cardio";
  const animation = still ? "" : "jf-rc-rise";
  const tone = warm ? "from-[#3b271d]" : cool ? "from-[#172c3e]" : "from-[#341b28]";

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) closeNow();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[95] bg-black" style={{ opacity: 1 - dragProgress * 0.85, transition: dragging ? "none" : "opacity 190ms ease" }} />
        <Dialog.Content
          data-workout-finish-story
          aria-describedby={undefined}
          className={`fixed inset-0 z-[96] flex flex-col overflow-hidden bg-gradient-to-b ${tone} via-[#15141c] to-[#0d0d12] text-white outline-none selection:bg-white/20`}
          style={{
            transform: dragY > 0 ? `translate3d(0, ${dragY}px, 0) scale(${1 - dragProgress * 0.08})` : undefined,
            borderRadius: dragY > 0 ? Math.min(28, dragY / 4) : undefined,
            transition: dragging || still ? "none" : "transform 190ms ease, border-radius 190ms ease",
            ...(leaving ? { pointerEvents: "none" as const } : {}),
          }}
          onPointerDown={startPress}
          onPointerMove={movePress}
          onPointerUp={(event) => endPress(event, true)}
          onPointerCancel={(event) => endPress(event, false)}
          onLostPointerCapture={(event) => {
            if (event.target === event.currentTarget) endPress(event, false);
          }}
          onKeyDown={(event) => {
            if (sheet || closing.current || !event.currentTarget.contains(event.target as Node)) return;
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              go(event.key === "ArrowLeft" ? -1 : 1);
            }
          }}
        >
          <Dialog.Title className="sr-only">Workout recap</Dialog.Title>
          <header className="mx-auto w-full max-w-xl touch-none px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)] sm:px-6">
            <div className="flex gap-1.5" aria-label={`Slide ${index + 1} of ${slides.length}`}>
              {slides.map((step, i) => (
                <div key={step.id} className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
                  {i <= index && (
                    <div
                      key={i === index ? playbackKey : step.id}
                      className={`h-full bg-white ${i === index && !last && !still ? "jf-rc-bar" : ""}`}
                      style={
                        i === index && !last && !still
                          ? {
                              animationDuration: `${duration}ms`,
                              animationTimingFunction: "linear",
                              animationPlayState: paused ? "paused" : "running",
                            }
                          : undefined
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
                    onClick={() => setUserPaused(!userPaused)}
                    aria-label={userPaused ? "Resume recap" : "Pause recap"}
                  >
                    {userPaused ? <Play size={18} /> : <Pause size={18} />}
                  </button>
                )}
                <button
                  type="button"
                  className={iconButton}
                  onClick={() => {
                    if (soundsOn && prefs.muted && !paused && !last) {
                      wakeAppAudio();
                      startMusic(true);
                    }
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
                  onClick={() => setSheet("settings")}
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
            className={`relative flex min-h-0 flex-1 select-none justify-center overflow-y-auto overscroll-contain px-6 py-4 sm:px-12 ${scrollable || still ? "touch-pan-y" : "touch-none"}`}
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
                style={{ animationPlayState: "var(--recap-play)" }}
              >
                {slide.label}
              </p>
              <h2
                className={`${animation} mt-4 break-words text-[clamp(1.75rem,7.5vw,3.65rem)] font-black leading-[1.05] tracking-tight`}
                style={{ animationDelay: "85ms", animationPlayState: "var(--recap-play)" }}
              >
                {slide.title}
              </h2>
              {slide.value && (
                <p
                  className={`${exceptional && warm && !still ? "jf-rc-pop" : animation} mt-3 break-words text-[clamp(2rem,11vw,5.25rem)] font-black leading-none tracking-tight tabular-nums`}
                  style={{ animationDelay: `${revealAt}ms`, animationPlayState: "var(--recap-play)" }}
                >
                  {slide.value}
                </p>
              )}
              {slide.detail && (
                <p
                  className={`${animation} mx-auto mt-4 max-w-sm break-words text-sm leading-relaxed text-white/80 sm:text-base`}
                  style={{ animationDelay: `${revealAt + 100}ms`, animationPlayState: "var(--recap-play)" }}
                >
                  {slide.detail}
                </p>
              )}
            </div>
          </div>

          <footer className="mx-auto w-full max-w-xl touch-none space-y-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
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
                  onClick={() => {
                    startMusic();
                    go(1);
                  }}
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
