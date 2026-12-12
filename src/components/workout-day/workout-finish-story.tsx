import { feedback } from "@/lib/feedback";
import { holdFeedVideos } from "@/components/community/inline-video";
import {
  Suspense,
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
import { OverlayLayerContext } from "@/lib/overlay-layer";
import { SHEET_SETTLE, useSwipeDownToClose } from "@/hooks/use-swipe-down-to-close";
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
import { STORY_SOUNDTRACK_BPM } from "@/lib/recap-music";
import { scheduleRecapCues } from "@/lib/recap-story-cues";
import { useRecapStoryAudio } from "@/lib/use-recap-story-audio";
import { appAudioForeground, appSoundsEnabled, subscribeAppAudioForeground, subscribeAppSounds, wakeAppAudio } from "@/lib/app-sounds";
import {
  finishSlides,
  keepOpening,
  finishStoryGesture,
  workoutStoryCues,
  nearbyLeagueRows,
  readFinishStoryPreferences,
  saveFinishStoryPreferences,
  type FinishStoryInput,
  type RecapPreferences,
} from "@/lib/workouts/finish-story";
import { resumeSlideClock } from "@/lib/workouts/finish-story-clock";
import { usePerformanceLeague } from "@/lib/use-performance-league";
import { useActionCentre } from "@/lib/action-centre.queries";
import { useServiceTier } from "@/lib/service-tier";
import { useRankingsAudience } from "@/lib/use-rankings-audience";
import { leagueToday } from "@/lib/league-boost";
import { formatLeaguePoints, WORKOUT_POINTS_DAILY_LIMIT } from "@/lib/league-points";
import { useLeagueWeekBaseline } from "@/lib/league-week.queries";
import { useBlockedClientIds, withoutBlocked } from "@/lib/crew-safety";
import { useRecapLeagueActivity, useRefreshRecapLeague } from "@/lib/workouts/recap-league.queries";
import { recapAchievement, recapStanding, recapRival, recapOpportunities, pointWindow, opportunityImpact, type LeagueBefore, type RecapOpportunity, type RecapPointSource } from "@/lib/workouts/recap-league";
import { recapStrength } from "@/lib/workouts/recap-strength";
import { useStrengthBoard } from "@/components/portal/strength-board";
import { formatLoad, formatMultiple, type StrengthRow } from "@/lib/strength-board";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { AvatarPhoto } from "@/components/user-avatar";
import { recordWorkoutRecap } from "@/lib/app-pulse/telemetry";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { compLiftFromName } from "@/lib/analytics/sbd-split";
import { Link } from "@tanstack/react-router";
import { WorkoutFinishChapter } from "./workout-finish-chapter";
import { NewAchievementReveal } from "@/components/portal/new-achievement-reveal";
import { LeaguePersonalCheckin } from "@/components/portal/league-personal-checkin";

export type { LeagueBefore } from "@/lib/workouts/recap-league";

const FullRankings = lazyWithRetry(() => import("@/components/portal/athlete-level-card").then((m) => ({ default: m.AthleteLevelCard })));
const HallOfStrength = lazyWithRetry(() => import("@/components/portal/strength-board").then((m) => ({ default: m.HallOfStrength })));
const WaterTracker = lazyWithRetry(() => import("@/components/progress/water-tracker-card").then((m) => ({ default: m.WaterTrackerCard })));
const Bodyweight = lazyWithRetry(() => import("@/components/log-bodyweight-card").then((m) => ({ default: m.LogBodyweightCard })));
const CoachCheckin = lazyWithRetry(() => import("@/components/messages/messenger-checkin-card").then((m) => ({ default: m.CheckinWizard })));

type Props = FinishStoryInput & {
  viewer: string;
  league: boolean;
  leagueBefore?: LeagueBefore | null;
  strengthBefore?: { audience: LeagueBefore["audience"]; rows: StrengthRow[] } | null;
  completionId?: string | null;
  clientId?: string | null;
  completionDate?: string;
  fresh?: boolean;
  sharing?: boolean;
  shared?: number;
  onClose: () => void;
  onDetails: () => void;
  onShare: () => void;
  onEdit?: () => void;
  onLogCardio?: () => void;
  onAskCleo?: () => void;
};

const iconButton =
  "grid size-11 shrink-0 place-items-center rounded-full text-white/90 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2";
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
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [leaving, setLeaving] = useState(false);
  const closing = useRef(false);
  const exitTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(exitTimer.current), []);

  // Keep the recap paused and this sheet mounted until the exit finishes.
  // The shared swipe handler leaves the transform at the finger's release
  // position, so the same transition completes a swipe, X, backdrop or Esc.
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    if (!node || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      onClose();
      return;
    }
    node.style.transition = SHEET_SETTLE;
    node.style.transform = "translate3d(0, 100%, 0)";
    setLeaving(true);
    exitTimer.current = window.setTimeout(onClose, 220);
  };
  useSwipeDownToClose(node, !leaving, close);

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[109] bg-black/70 motion-safe:transition-opacity motion-safe:duration-200" style={{ opacity: leaving ? 0 : 1 }} />
        <Dialog.Content
          ref={setNode}
          aria-describedby={undefined}
          data-recap-quick-view
          className="fixed inset-x-0 bottom-0 z-[110] mx-auto flex max-h-[85dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-white/15 dark bg-[#17171b] text-white outline-none"
        >
          <div className="shrink-0 px-5 pb-4 pt-2">
            <span aria-hidden className="mx-auto mb-2 block h-1 w-9 rounded-full bg-white/30" data-sheet-handle />
            <div className="flex items-center justify-between gap-3">
              <Dialog.Title className="text-lg font-bold">{title}</Dialog.Title>
              <Dialog.Close className={iconButton} aria-label={`Close ${title}`}>
                <X size={19} />
              </Dialog.Close>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
            <OverlayLayerContext.Provider value={110}>{children}</OverlayLayerContext.Provider>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function NearbyRows({ all }: { all: Parameters<typeof recapStanding>[0] }) {
  const { rows } = nearbyLeagueRows(all);
  return (
    <ol className="mx-auto mt-3 max-w-xs text-left" aria-label="Nearby ranked athletes">
      {rows.map((row) => (
        <li key={row.client_id} aria-current={row.is_me ? "true" : undefined}
          className={`grid grid-cols-[2.5rem_minmax(0,1fr)_auto] gap-2 rounded-md px-2.5 py-1 text-sm tabular-nums ${row.is_me ? "bg-white/12 font-bold text-white" : "text-white/75"}`}>
          <span>{row.rank == null ? "–" : `#${row.rank}`}</span>
          <span className="truncate">{row.is_me ? "You" : row.display_name}</span>
          <span>{formatLeaguePoints(row.total_points)}</span>
        </li>
      ))}
    </ol>
  );
}

function RivalFaces({ rival }: { rival: NonNullable<ReturnType<typeof recapRival>> }) {
  return (
    <div className="mx-auto mt-4 grid max-w-sm grid-cols-[1fr_auto_1fr] items-center gap-3">
      {[rival.me, rival.rival].map((person) => (
        <div key={person.client_id} className={`min-w-0 ${person.is_me ? "col-start-1" : "col-start-3"} row-start-1`}>
          <Avatar className={`mx-auto size-[clamp(3rem,13vw,4.5rem)] ${person.is_me ? "ring-2 ring-[var(--jf-scene-accent)] ring-offset-2 ring-offset-[#1c2a3b]" : ""}`}>
            <AvatarPhoto src={person.avatar_url} alt="" />
            <AvatarFallback className="bg-white/15 text-white">{person.display_name.slice(0, 1)}</AvatarFallback>
          </Avatar>
          <div className="mt-2 truncate text-sm font-bold">{person.is_me ? "You" : person.display_name}</div>
          <div className="mt-1 text-lg font-black tabular-nums">{formatLeaguePoints(person.total_points)} <span className="text-xs text-white/75">pts</span></div>
          <div className="text-xs tabular-nums text-white/70">#{person.rank}</div>
        </div>
      ))}
      <span aria-hidden="true" className="col-start-2 row-start-1 text-xs font-bold tracking-wider text-white/60">VS</span>
    </div>
  );
}

const OPPORTUNITY_SOURCE: Partial<Record<RecapOpportunity["key"], RecapPointSource>> = {
  water: "water_logged",
  bodyweight: "bodyweight",
  crew: "community_post",
  "coach-checkin": "weekly_checkin",
  "personal-checkin": "weekly_checkin",
};

export function WorkoutFinishStory({
  viewer,
  league,
  leagueBefore,
  strengthBefore,
  completionId,
  clientId,
  completionDate,
  fresh,
  sharing,
  shared,
  onClose,
  onDetails,
  onShare,
  onEdit,
  onLogCardio,
  onAskCleo,
  ...input
}: Props) {
  const { summary, title, athlete, minutes, record, trend, volumeRecord, cardio, points, offline, discovery, recovery } = input;
  const { stored, audience: defaultAudience } = useRankingsAudience();
  const { isSelfServe, isCoaching } = useServiceTier();
  const { data: actions } = useActionCentre(fresh && !offline && isCoaching ? clientId : null);
  const ownCheckinId = actions?.find((item) => item.messenger_checkin_id)?.messenger_checkin_id;
  const audience = !stored && isSelfServe ? "community" : defaultAudience;
  const live = !!fresh && league && !offline;
  const standings = usePerformanceLeague("current", audience, live, true, true);
  const activity = useRecapLeagueActivity(viewer, completionId, league && !offline);
  const baseline = useLeagueWeekBaseline(audience, live);
  const blocked = useBlockedClientIds(live);
  const refresh = useRefreshRecapLeague();
  const month = leagueToday().slice(0, 7);
  const currentRows = useMemo(() => live && blocked.isSuccess && standings.isFetchedAfterMount && !standings.isError && !standings.isPaused
    ? withoutBlocked((standings.data ?? []).filter((row) => row.month_start.slice(0, 7) === month), blocked.data)
    : [], [live, blocked.isSuccess, blocked.data, standings.isFetchedAfterMount, standings.isError, standings.isPaused, standings.data, month]);
  const before = leagueBefore?.audience === audience && leagueBefore.month === month &&
    standings.dataUpdatedAt > leagueBefore.fetchedAt ? leagueBefore.rows : undefined;
  const comparison = before?.length ? before : baseline.data;
  const standing = useMemo(() => recapStanding(currentRows, comparison), [currentRows, comparison]);
  const rival = useMemo(() => recapRival(currentRows, comparison, baseline.data), [currentRows, comparison, baseline.data]);
  const strongLift = live && !!record?.exceptional && !!compLiftFromName(record.title);
  const hall = useStrengthBoard(audience, strongLift, true);
  const strength = useMemo(() => strongLift && blocked.isSuccess && hall.isFetchedAfterMount && !hall.isError && !hall.isPaused
    ? recapStrength(hall.data ?? [], strengthBefore?.audience === audience ? withoutBlocked(strengthBefore.rows, blocked.data) : undefined,
      record?.title, completionDate, summary.displayUnit)
    : null, [strongLift, blocked.isSuccess, blocked.data, hall.isFetchedAfterMount, hall.isError, hall.isPaused, hall.data, strengthBefore, audience, record?.title, completionDate, summary.displayUnit]);
  const activityData = useMemo(() => {
    if (activity.isError || activity.isPaused || !activity.data) return null;
    return fresh && activity.isFetchedAfterMount ? activity.data : fresh ? null : { ...activity.data, current: false, opportunities: null };
  }, [activity.data, activity.isError, activity.isPaused, activity.isFetchedAfterMount, fresh]);
  const myRow = currentRows.find((r) => r.is_me);
  // The recap endpoint is deliberately a nearby slice. Only request the existing
  // full-board read when it can actually cover the cohort (normal cap: 50).
  const population = myRow?.ranked_population ?? 0;
  const compareCategories = live && !!myRow?.qualified && population >= 20 && population <= 50;
  const categoryBoard = usePerformanceLeague("current", audience, compareCategories, true);
  const categoryRows = useMemo(() => compareCategories && blocked.isSuccess && categoryBoard.isFetchedAfterMount && !categoryBoard.isError && !categoryBoard.isPaused
    ? withoutBlocked((categoryBoard.data ?? []).filter(row => row.month_start.slice(0, 7) === month), blocked.data)
    : [], [compareCategories, blocked.isSuccess, blocked.data, categoryBoard.isFetchedAfterMount, categoryBoard.isError, categoryBoard.isPaused, categoryBoard.data, month]);
  const achievement = useMemo(() => live ? recapAchievement(currentRows, audience, categoryRows) : null,
    [live, currentRows, audience, categoryRows]);
  const opportunities = useMemo(() => live && activity.isFetchedAfterMount
    ? recapOpportunities(activityData, myRow).filter((item) => item.key !== "personal-checkin" || isSelfServe)
    : [], [live, activity.isFetchedAfterMount, activityData, myRow, isSelfServe]);
  const candidates = useMemo(() => finishSlides({
    summary, title, athlete, minutes, record, trend, volumeRecord, cardio, points, offline, discovery, recovery,
    leagueActivity: activityData, standing, rival, strength: strength?.moment, achievement, opportunity: opportunities[0],
    competitionExpected: live, unranked: !!myRow && (!myRow.qualified || myRow.rank == null),
  }), [summary, title, athlete, minutes, record, trend, volumeRecord, cardio, points, offline, discovery, recovery,
    activityData, standing, rival, strength, achievement, opportunities, live, myRow]);
  const snapshot = useMemo(() => ({ slides: candidates, rows: currentRows, rival, strength, opportunity: opportunities[0] }),
    [candidates, currentRows, rival, strength, opportunities]);
  const [sequence, setSequence] = useState<typeof snapshot | null>(null);
  const [opening, setOpening] = useState<{
    slide: (typeof candidates)[number];
    payoff?: (typeof candidates)[number];
    rival: typeof rival;
  } | null>(null);
  const latest = useRef(snapshot);
  useLayoutEffect(() => { latest.current = snapshot; }, [snapshot]);
  const [openingDeadline, setOpeningDeadline] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setOpeningDeadline(true), 3500);
    return () => window.clearTimeout(timer);
  }, []);
  // Give verified competitive reads a bounded head start rather than freezing a
  // local PR hook at 400ms. Offline/replay and failed reads never block the story.
  const rankingSettled = (standings.isFetchedAfterMount || standings.isError || standings.isPaused)
    && (blocked.isSuccess || blocked.isError || blocked.isPaused);
  const activitySettled = !completionId || activity.isFetchedAfterMount || activity.isError || activity.isPaused;
  const categoriesSettled = !compareCategories || categoryBoard.isFetchedAfterMount || categoryBoard.isError || categoryBoard.isPaused;
  const loadingOpening = live && !opening && !openingDeadline && !(rankingSettled && activitySettled && categoriesSettled);
  useEffect(() => {
    if (loadingOpening || opening) return;
    const [slide, ...chapters] = latest.current.slides;
    setOpening({ slide, payoff: chapters.find((chapter) => chapter.id === slide.payoff), rival: latest.current.rival });
  }, [loadingOpening, opening]);
  const selected = sequence ?? snapshot;
  const selectedRival = opening?.slide.payoff === "rival" ? opening.rival : selected.rival;
  const slides = useMemo(() => !sequence && opening
    ? keepOpening(selected.slides, opening.slide, opening.payoff) : selected.slides,
    [selected.slides, sequence, opening]);
  const [index, setIndex] = useState(0);
  const [replay, setReplay] = useState(0);
  const [prefs, setPrefs] = useState(() => readFinishStoryPreferences(viewer));
  const [systemStill, setSystemStill] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [hidden, setHidden] = useState(() => !appAudioForeground());
  const [held, setHeld] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [weekCheckinId, setWeekCheckinId] = useState<string | null>(null);
  const [rankingsAudience, setRankingsAudience] = useState(audience);
  const [sheet, setSheet] = useState<"league" | "rankings" | "opportunities" | "strength" | "settings" | RecapOpportunity["key"] | null>(null);
  const [confirmed, setConfirmed] = useState<RecapOpportunity["key"][]>([]);
  const wasShared = useRef(shared ?? 0);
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
  const still = prefs.still || systemStill;
  const paused = loadingOpening || held || userPaused || !!sheet || hidden || leaving || !!sharing;
  const playbackKey = `${slide.id}:${replay}`;
  const soundsOn = useSyncExternalStore(subscribeAppSounds, appSoundsEnabled, () => true);
  const audioEligible = soundsOn && !prefs.muted && !paused;
  const { music, retry: retryAudio, stop: stopAudio } = useRecapStoryAudio(true, audioEligible, replay);
  const beatMs = 60_000 / STORY_SOUNDTRACK_BPM;
  const revealAt = useMemo(
    () => music.current?.beatDelay?.(slide.cue === "fanfare" ? 950 : 280)
      ?? (slide.cue === "fanfare" ? 1100 : Math.round(beatMs)),
    [playbackKey, slide.cue, beatMs, music],
  );
  const duration = last ? null : slide.duration;
  const dragProgress = Math.min(dragY, 320) / 320;

  // The first chapter can pick up freshly settled reads. Navigation then locks
  // the order, so late records can't move the chapter under the athlete.
  const go = useCallback(
    (offset: number) => {
      if (closing.current || loadingOpening || sheet) return;
      setSequence((current) => current ?? { ...snapshot, slides });
      setIndex((current) => Math.max(0, Math.min(current + offset, slides.length - 1)));
    },
    [snapshot, slides, loadingOpening, sheet],
  );
  const restart = () => {
    if (soundsOn && !prefs.muted) wakeAppAudio();
    stopAudio();
    recordWorkoutRecap("replay");
    setOpening(null);
    setSequence(snapshot);
    setIndex(0);
    setReplay((n) => n + 1);
    setUserPaused(false);
  };
  const update = (value: Partial<RecapPreferences>) => {
    const next = { ...prefs, ...value };
    setPrefs(next);
    saveFinishStoryPreferences(viewer, next);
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
  useEffect(() => {
    if (activeClock.current !== playbackKey) {
      activeClock.current = playbackKey;
      elapsed.current = 0;
    }
    if (paused || still) return;
    const stopCues = audioEligible
      ? scheduleRecapCues(workoutStoryCues(slide, revealAt), elapsed.current, (sound, options) => {
        if (!closing.current) music.current?.sfx(sound, options);
      })
      : undefined;
    const stopClock = resumeSlideClock(elapsed.current, duration, null, () => {}, () => go(1));
    return () => {
      stopCues?.();
      elapsed.current = stopClock();
    };
  }, [playbackKey, paused, still, audioEligible, duration, slide, revealAt, go, music]);

  useEffect(() => { if (last) recordWorkoutRecap("completed"); }, [last, replay]);
  const exit = () => { if (!last) recordWorkoutRecap("slide_exit", index + 1); };
  const earned = async (key: RecapOpportunity["key"], close = true) => {
    if (close) setSheet(null);
    const source = OPPORTUNITY_SOURCE[key];
    const previous = source ? activityData?.sources[source]?.other_today ?? 0 : 0;
    const [result] = await Promise.all([activity.refetch(), refresh(false)]);
    const next = source ? result.data?.sources[source]?.other_today ?? 0 : 0;
    if (!result.isError && result.data?.current && result.data.month === activityData?.month && next > previous) {
      setConfirmed((items) => items.includes(key) ? items : [...items, key]);
      recordWorkoutRecap("opportunity_completed");
    }
  };
  useEffect(() => {
    if ((shared ?? 0) > wasShared.current) {
      wasShared.current = shared ?? 0;
      void earned("crew", false);
    }
  }, [shared]);
  const openRankings = () => {
    recordWorkoutRecap("rankings_open");
    setRankingsAudience(audience);
    setSheet(offline ? "league" : "rankings");
  };
  const openOpportunity = (opportunity: RecapOpportunity) => {
    if (opportunity.key === "crew") {
      setSheet(null);
      onShare();
    } else if (opportunity.key === "boost") {
      openRankings();
    } else {
      if (opportunity.key === "coach-checkin") setWeekCheckinId(activityData?.opportunities?.checkinId ?? null);
      setSheet(opportunity.key);
    }
  };
  const activeOpportunity = selected.opportunity && opportunities.find((x) => x.key === selected.opportunity?.key);

  const closeNow = () => {
    if (closing.current) return;
    closing.current = true;
    exit();
    stopAudio();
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
        feedback("swipe");
        closing.current = true;
        setLeaving(true);
        exit();
        stopAudio();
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
  const opportunityEarned = slide.id === "opportunity" && selected.opportunity && confirmed.includes(selected.opportunity.key);
  let stageAction: ReactNode;
  switch (slide.id) {
    case "opening":
      if (slide.competition && league) stageAction = <button type="button" className={secondaryButton} onClick={openRankings}>{offline ? "Workout points" : "View League"} <ChevronRight size={15} /></button>;
      break;
    case "standing":
    case "rival":
      stageAction = <button type="button" className={secondaryButton} onClick={openRankings}>Rankings <ChevronRight size={15} /></button>;
      break;
    case "strength":
      stageAction = <button type="button" className={secondaryButton} onClick={() => setSheet("strength")}>Hall of Strength <ChevronRight size={15} /></button>;
      break;
    case "opportunity":
      stageAction = <>
        {activeOpportunity && <button type="button" className="min-h-11 rounded-xl bg-white px-4 text-sm font-bold text-[#131318] focus-visible:outline-2 focus-visible:outline-offset-2" onClick={() => openOpportunity(activeOpportunity)}>{activeOpportunity.action}</button>}
        {opportunities.length > 1 && <button type="button" className={secondaryButton} onClick={() => setSheet("opportunities")}>More</button>}
      </>;
      break;
    case "league":
    case "habits":
      if (league) stageAction = <button type="button" className={secondaryButton} onClick={openRankings}>{offline ? "Workout points" : "View League"} <ChevronRight size={15} /></button>;
      break;
    case "finish":
      if (ownCheckinId && !opportunities.some((item) => item.key === "coach-checkin")) {
        stageAction = <button type="button" className={secondaryButton} onClick={() => {
          setWeekCheckinId(ownCheckinId);
          setSheet("coach-checkin");
        }}>Your Week <ChevronRight size={15} /></button>;
      } else if (league) stageAction = <button type="button" className={secondaryButton} onClick={openRankings}>{offline ? "Workout points" : "View League"} <ChevronRight size={15} /></button>;
      break;
    case "plan":
      if (onAskCleo) stageAction = <button type="button" className={secondaryButton} onClick={onAskCleo}>Ask Cleo</button>;
      break;
  }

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
          data-chapter={slide.id}
          onPointerUpCapture={() => retryAudio()}
          onKeyDownCapture={() => retryAudio()}
          aria-describedby={undefined}
          className="jf-workout-story fixed inset-0 z-[96] flex flex-col overflow-hidden text-white outline-none selection:bg-white/20"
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
          <OverlayLayerContext.Provider value={96}>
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
            <div className="mt-2 flex items-center justify-between gap-2">
              <img
                src="/logo.png"
                alt="JF Effect"
                width="36"
                height="36"
                className="size-7 object-contain opacity-90"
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
                    if (soundsOn && prefs.muted && !paused) retryAudio(true);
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
            {loadingOpening ? <div role="status" className="m-auto text-center text-white/80"><p className="text-xs font-bold uppercase tracking-widest text-red-300">Performance League</p><p className="mt-3 text-lg font-bold">Calculating your standings…</p></div> : <WorkoutFinishChapter
              key={playbackKey}
              slide={opportunityEarned ? { ...slide, detail: "Confirmed in your League points" } : slide}
              revealAt={revealAt}
              paused={paused}
              still={still}
              actions={stageAction}
            >
              {last && (
                <div className="mt-4 space-y-3">
                  <button type="button" className={secondaryButton} onClick={() => { exit(); onDetails(); }}>
                    Workout score · {summary.score}/100
                  </button>
                  {points && points.level.total > 0 && <p className="text-sm text-white/80">Logging Level · +{points.level.total} XP</p>}
                  {fresh && league && !offline && clientId && <NewAchievementReveal clientId={clientId} />}
                </div>
              )}
              {slide.id === "standing" && <NearbyRows all={withoutBlocked(selected.rows, blocked.data)} />}
              {slide.id === "rival" && selectedRival && !blocked.data?.includes(selectedRival.rival.client_id) && <RivalFaces rival={selectedRival} />}
              {slide.id === "opportunity" && activeOpportunity && (
                <p className="mt-2 max-w-xs text-xs leading-relaxed text-white/75">
                  {opportunityImpact(selected.rows, selected.rows.find((row) => row.is_me), activeOpportunity)}
                </p>
              )}
            </WorkoutFinishChapter>}
          </div>

          <footer className="mx-auto w-full max-w-xl touch-none px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
            {onLogCardio && last && (
              <button type="button" className="mb-1 min-h-11 px-3 text-sm font-semibold text-white/90 hover:text-white" onClick={onLogCardio}>
                Log cardio
              </button>
            )}
            <div className="flex items-center gap-1 border-t border-white/15 pt-1">
              <button
                type="button"
                className={`${iconButton} disabled:invisible`}
                onClick={() => go(-1)}
                disabled={index === 0}
                aria-label="Previous slide"
              >
                <ArrowLeft size={18} />
              </button>
              <button
                type="button"
                className={`min-h-11 min-w-0 flex-1 rounded-xl px-2 text-center text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 sm:text-sm ${last ? "bg-white font-bold text-[#131318]" : "text-white/80 hover:text-white"}`}
                onClick={last ? closeNow : () => { exit(); onDetails(); }}
              >
                {last ? "Done" : "Workout details"}
              </button>
              {last ? (
                <button type="button" className={iconButton} onClick={restart} aria-label="Replay">
                  <RotateCcw size={18} />
                </button>
              ) : (
                <button type="button" className={iconButton} onClick={() => { retryAudio(); go(1); }} aria-label="Next slide">
                  <ArrowRight size={18} />
                </button>
              )}
              <button type="button" className={iconButton} onClick={onShare} aria-label="Share workout">
                <Share2 size={18} />
              </button>
            </div>
          </footer>

          {(sheet === "league" || sheet === "rankings") && (
            <QuickView title={sheet === "rankings" ? "Rankings" : "Workout points"} onClose={() => setSheet(null)}>
              <details className="mb-3 rounded-xl border border-white/10 bg-white/[0.04] px-3" open={sheet === "league" ? true : undefined}>
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold">
                  <span>Workout points{points && points.league.total > 0 ? ` · +${formatLeaguePoints(points.league.total)} pts` : ""}</span>
                  <ChevronRight size={16} aria-hidden />
                </summary>
              {(activityData?.current ? [
                ["This workout", "workout"], ["Other points today", "other_today"],
                ...(activityData.previousKnown ? [["Since the previous workout", "since_previous"] as const] : []),
                ["This League week", "this_week"],
              ] as const : [["This workout", "workout"]] as const).map(([label, period]) => {
                const earned = pointWindow(activityData, period);
                if (!earned.length) return null;
                return <div key={period} className="border-b border-white/10 py-3 text-sm">
                  <div className="flex justify-between gap-3 font-semibold"><span>{label}</span><span>+{formatLeaguePoints(earned.reduce((sum, entry) => sum + entry.points, 0))}</span></div>
                  <p className="mt-1 text-xs text-white/75">{earned.map((a) => `${a.label} +${a.points}`).join(" · ")}</p>
                </div>;
              })}
              {!activityData && points && points.league.total > 0 && (
                <p className="pb-3 text-sm">Earned this workout · +{formatLeaguePoints(points.league.total)} pts</p>
              )}
              {/* the League's one-workout-a-day limit (Dec 12 2026): a second workout that day says why it earned none */}
              {!offline && points && points.league.completed === 0 && (
                <p className="border-b border-white/10 py-3 text-sm text-white/80" data-workout-points-daily-limit>
                  {WORKOUT_POINTS_DAILY_LIMIT}
                </p>
              )}
              {activityData?.current && <p className="border-b border-white/10 py-3 text-sm font-semibold">Total today · +{formatLeaguePoints([...pointWindow(activityData, "workout"), ...pointWindow(activityData, "other_today")].reduce((sum, entry) => sum + entry.points, 0))} pts</p>}
              {myRow && <p className="py-3 text-sm font-semibold">This month · {formatLeaguePoints(myRow.total_points)} pts</p>}
              </details>
              {sheet === "rankings" && (
                <Suspense fallback={<p role="status" className="py-8 text-center text-sm">Loading rankings…</p>}>
                  <FullRankings audience={rankingsAudience} clientId={clientId ?? null} onShowCommunity={() => setRankingsAudience("community")} />
                </Suspense>
              )}
            </QuickView>
          )}
          {sheet === "strength" && selected.strength && (
            <QuickView title="Hall of Strength" onClose={() => setSheet(null)}>
              {selected.strength.next && (
                <p className="mb-3 text-sm text-white/80">
                  Next rank · {selected.strength.next.display_name} · {selected.strength.mode === "absolute"
                    ? formatLoad(selected.strength.next.kg, selected.strength.unit)
                    : `${formatMultiple(selected.strength.next.bw_multiple)} bodyweight`}
                </p>
              )}
              <Suspense fallback={<p role="status">Loading Hall of Strength…</p>}>
                <HallOfStrength audience={audience} initialMode={selected.strength.mode}
                  initialDivision={selected.strength.division} initialLift={selected.strength.lift} />
              </Suspense>
            </QuickView>
          )}
          {sheet === "opportunities" && (
            <QuickView title="Points within reach" onClose={() => setSheet(null)}>
              <ul className="space-y-2">
                {opportunities.map((option) => <li key={option.key}>
                  <button type="button" className={`${secondaryButton} w-full justify-between text-left`} onClick={() => openOpportunity(option)}>
                    <span>{option.title}</span><span className="shrink-0">{option.conditional ? "Up to " : ""}+{formatLeaguePoints(option.points)}</span>
                  </button>
                </li>)}
              </ul>
            </QuickView>
          )}
          {sheet === "water" && (
            <QuickView title="Log water already consumed" onClose={() => setSheet(null)}>
              <Suspense fallback={<p role="status">Opening water log…</p>}>
                <WaterTracker userId={viewer} currentUserId={viewer} viewerRole="owner" compact onConfirmed={() => void earned("water")} />
              </Suspense>
            </QuickView>
          )}
          {sheet === "bodyweight" && clientId && (
            <QuickView title="Log today’s bodyweight" onClose={() => setSheet(null)}>
              <Suspense fallback={<p role="status">Opening bodyweight log…</p>}>
                <Bodyweight clientId={clientId} defaultUnit={summary.displayUnit} recap onConfirmed={() => void earned("bodyweight")} />
              </Suspense>
            </QuickView>
          )}
          {sheet === "coach-checkin" && clientId && weekCheckinId && (
            <Suspense fallback={<p role="status">Opening check-in…</p>}>
              <CoachCheckin open entry="workout" submissionId={weekCheckinId} taskType="weekly_checkin" clientId={clientId}
                onOpenChange={(value) => { if (!value) setSheet(null); }}
                onSubmitted={() => void earned("coach-checkin", false)} />
            </Suspense>
          )}
          {sheet === "personal-checkin" && (
            <QuickView title="Weekly check-in" onClose={() => setSheet(null)}>
              <LeaguePersonalCheckin onSaved={() => void earned("personal-checkin")} />
            </QuickView>
          )}
          {sheet === "workout" && (
            <QuickView title="Prescribed workouts" onClose={() => setSheet(null)}>
              <p className="mb-3 text-sm text-white/80">Complete your next session as scheduled.</p>
              <Link to="/portal/workouts" className={secondaryButton}>Open workouts</Link>
            </QuickView>
          )}
          {sheet === "settings" && (
            <QuickView title="Recap settings" onClose={() => setSheet(null)}>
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
          </OverlayLayerContext.Provider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
