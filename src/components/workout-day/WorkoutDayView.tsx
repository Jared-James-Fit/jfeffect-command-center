import { appSoundsEnabled, wakeAppAudio } from "@/lib/app-sounds";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { Component, Fragment, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { supabase } from "@/integrations/supabase/client";
import { usePortalUserId } from "@/lib/client-impersonation";
import { PageHeader, usePageBack } from "@/components/app-shell";
import { restoredPortalTab } from "@/lib/portal-tab-scroll";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, OfflineState, SlowNote } from "@/components/loading";
import { queryView } from "@/lib/loading/load-state";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ArrowLeft, ArrowUp, ArrowDown, ChevronsUpDown, Check, CheckCircle2, Circle, Video, StickyNote, NotebookPen, Info, AlertTriangle, RefreshCw, Send, MessageCircle, ChevronDown, ChevronUp, Zap, Trophy, HelpCircle, Loader2, Trash2, GripVertical, SlidersHorizontal, Repeat, Undo2, Redo2, RotateCcw, ArrowLeftRight, Target, LineChart, Pencil } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import { formatDualLoad } from "@/lib/dual-load";
import { resolveMovementFamily } from "@/lib/exercise-family";
import {
  cardRest,
  derivePurposeLabels,
  exerciseMetaOf,
  resolveCategory,
  purposeLabelText,
  type ExerciseMeta,
} from "@/lib/exercise-metadata";
import { listClientMaxes, listClientMaxesAsOf, buildMaxIndex, computeRowLoad } from "@/lib/pl-maxes";
import { percentLoadLine, maxReference } from "@/lib/percent-load-line";
import { withLivePercent } from "@/lib/workouts/backoff-basis";
import { plannedLoadView, type PlannedLoadView } from "@/lib/workouts/planned-load";
import { focusNames } from "@/lib/workouts/focus-names";
import { noteLead } from "@/lib/workouts/note-lead";
import { distanceInputValue, formatDistance, isRunningExercise, parseDistanceInput, readDistanceUnit, runPrescription, runSummaryLine, writeDistanceUnit, type DistanceUnit } from "@/lib/running/run-log";
import { hasRpeCap, isMaxBasis, referenceFamily, rpeCapValue, type LiftFamily } from "@/lib/workouts/load-reference";
import { referenceLines } from "@/lib/workouts/planning-e1rm";
import { isStrengthBasis, strengthLoadInputs, type StrengthRefs } from "@/lib/strength-intel/planning";
import { useAutosave, readLocalDraft, clearLocalDraft } from "@/hooks/use-autosave";
import { useUnsavedWarning } from "@/hooks/use-unsaved-warning";
import { useBodyScrollLock } from "@/hooks/use-body-scroll-lock";
import { SaveStatus } from "@/components/save-status";
import { ActionButton } from "@/components/action-button";
import { TrainingHelpSheet } from "@/components/training-help-sheet";
import { WarmupButton } from "@/components/warmup-sheet";
import { dayScheduledDate, cleanDayTitle } from "@/lib/workout-today";
import { format, parseISO, startOfDay } from "date-fns";
import { useServerFn } from "@tanstack/react-start";
import { SessionTimeRow } from "@/components/workout-day/SessionTimeRow";
import { notifyCoachOfWorkoutFailure } from "@/lib/support-alerts.functions";
import { getRowBlockSummariesFn } from "@/lib/exercise-blocks.functions";
import {
  startWorkout as startWorkoutFn,
  saveDraft as saveDraftFn,
  completeWorkout as completeWorkoutFn,
  syncFinishedWorkout as syncFinishedWorkoutFn,
} from "@/lib/workout-completion.functions";
import { runJob } from "@/lib/progress-jobs";
import { cn } from "@/lib/utils";
import { haptic } from "@/platform/haptics";
import { useWorkoutView } from "@/lib/use-workout-view";
import { FocusIntro, FocusTips, useFocusIntro } from "@/components/workout-day/focus-intro";
import { QuickLogTips } from "@/components/workout-day/quick-log-tips";
import { FocusUsageTracker } from "@/lib/focus-usage";
import { FocusClock, StoryChrome, WorkoutViewToggle, exerciseInView, pickStoryStart, runStoryTransition, slideCard, visibleCard, type StoryFinish } from "@/components/workout-day/workout-story";
import {
  selectExerciseNoteHistory,
  noteContextLabel,
  NOTE_PREVIEW_CHARS,
} from "@/lib/exercise-note-history";
import { isNoteEdited, noteDay } from "@/lib/exercise-note-versions";
import { EditedToggle, NoteVersions } from "@/components/workout/shared/note-edit-history";
import { WorkoutEmptyCard } from "@/components/workout-empty-state";
import { isLoggedWorkout } from "@/lib/at-home-backup";
import { titleExerciseFromRow, workoutDisplayTitle } from "@/lib/workouts/workout-title";
import { WorkoutDayLoading } from "@/components/workout-day/workout-day-loading";
import { RenameWorkoutSheet } from "@/components/workouts/rename-workout-sheet";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { useEntitlement, useServiceTier } from "@/lib/service-tier";
import { pushWorkoutNote } from "@/lib/workout-notes";
import { writeSetEditAudit } from "@/lib/logged-set-audit";
import { saveExerciseUnitPref, type WUnit } from "@/lib/exercise-unit-prefs";
import { clearRelabel, markRelabel, relabelIntent, relabeledLoad, unitSwitchAsk, type UnitSwitchAsk } from "@/lib/workouts/unit-relabel";
import { UnitSwitchSheet } from "@/components/workout-day/unit-switch-sheet";
import { athleteHabitUnit, isMainLiftFamily, readUnitHabitHint, resolveWorkoutRowUnits, writeUnitHabitHint } from "@/lib/workout-unit-resolution";

/** As long as the copy the app saves on the phone (QUERY_PERSIST_MAX_AGE, 24h). */
const UNIT_CACHE_MS = 24 * 60 * 60_000;
import { backoffCards, firstHeavyCards, rangeLift } from "@/lib/workouts/pick-range";
import { cardioLast, cardioRowDone, focusPlaceLabel, isPlanCardioRow, liftAndCardioProgress, liftCount, withCardioDone, workoutCardioDate } from "@/lib/workouts/workout-cardio";
import {
  convertLoad,
  displayLoadInUnit,
  equalDisplayLoads,
  originalUnit,
  originalValue,
  persistedLoadForDisplayValue,
} from "@/lib/workout-unit-persistence";
import { WorkoutUndoProvider } from "@/lib/workout-undo";
import { WorkoutSyncBanner } from "@/components/workout-sync-banner";
import { writePlanCache, cachedInitialData, cachedUpdatedAt } from "@/lib/workout-plan-cache";
import { WarmupRows, bestE1rm, useWarmupSets, type WarmupRead } from "@/components/workout-day/final-warmup-input";
import { planRestore, setPayload, snapshotOf, type CardSet, type CardSnapshot } from "@/lib/card-history";
import { matchPreviousWeekSlots, type SlotRow } from "@/lib/previous-week-slot";
import { LastWeekSwapChip, type LastWeekSwap } from "@/components/workout-day/last-week-swap";
import { useCardHistory, type CardHistoryAction } from "@/components/workout-day/use-card-history";
import { LoadSuggestionCard, PlannedLoadCell, LoadSuggestionsChip, LoadSuggestionsDone, LoadSuggestionsDoneNote, LoadSuggestionsNudge, REF_BAR, REF_CELL, REF_DIVIDER, REF_LABEL, REF_TAP, REF_VALUE } from "@/components/workout-day/load-suggestion-card";
import { lastTimeLoad, ymdMs } from "@/lib/workouts/exercise-history";
import { effortRange, loggedRpe, setGuidance } from "@/lib/workouts/plan-vs-actual";
import { useFormulaLabObservation } from "@/lib/formula-lab-observation";
import { dismissSuggestionsNudgeForNow, suggestionsNudgeDismissed, useShowLoadSuggestions, LOAD_SUGGESTIONS_TRIED_KEY } from "@/lib/load-suggestion-visibility";
import { TypedValueInput } from "@/components/workout-day/typed-value-input";
import { EffortScaleHeader } from "@/components/workout-day/effort-scale-help";
import { applyOptimisticSetResult } from "@/lib/optimistic-set-result";
import { getClientBodyweightKgSeries, smoothedBodyweightKgAt, type BodyweightKgPoint } from "@/lib/bodyweight";
import { finalWarmupRow, offersLastWarmup, warmupInUnit, warmupStyleOf, warmupsForModel } from "@/lib/final-warmup";
import { enqueueOfflineWrite, registerQueueHandler, supersedeOfflineWrite } from "@/lib/workout-offline-queue";
import { getSetVideoJobs, isActiveJob } from "@/lib/set-videos/jobs";
import { queueFinishedWorkoutFilm } from "@/lib/offline/workout-completion-sync";
import { FILM_REVIEW_WAIT_MS } from "@/lib/workout-film";
import { clearOfflineCompletion, saveOfflineCompletion } from "@/lib/offline/workout-completion-store";
import { DEFAULT_AUDIENCE, readStoredAudience } from "@/lib/rankings-audience";
import { leagueToday } from "@/lib/league-boost";
import type { PerformanceLeagueRow } from "@/lib/use-performance-league";
import type { LeagueBefore } from "@/components/workout-day/workout-finish-story";
import { useCleoAccess } from "@/hooks/use-cleo-access";
import { openSummer } from "@/lib/cleo-open";
import { RestLine, useRestAutoStart } from "@/components/workout-day/RestTimerButton";
import { clearRestTimer, restHosts, startRestTimer as startWorkoutRest } from "@/lib/rest-timer-store";
import { SwipeToReveal } from "@/components/workout-day/swipe-to-reveal";
import { ExerciseQuickActions } from "@/components/workout-day/exercise-action-row";
import { SetKeyboardBar } from "@/components/workout-day/set-keyboard-bar";
import { CardMenu, CardMenuItem, CardMenuSeparator } from "@/components/workout-day/card-menu";
import { SetupLine, SetupSheet, type SetupSheetMode } from "@/components/equipment/setup-sheet";
import { useAthleteEquipment } from "@/lib/equipment/equipment-queries";
import {
  LIVE_WINDOW_MS,
  cardSetupView,
  comparesAcrossEquipment,
  equipmentName,
  setupPhotos,
  settingsFromNote,
} from "@/lib/equipment/equipment";
import { useViewingAsClient } from "@/lib/client-impersonation";
import { setGridTemplate } from "@/components/workout-day/set-grid";
import { SetNumberBadge } from "@/components/workout-day/set-number-badge";
import { SetPrIndicator } from "@/components/workout-day/set-pr-indicator";
import { isGenuineSetPr, setPrItems } from "@/lib/set-pr-items";
import { SetVideoCell, setVideosKey, useLooseWarmupClip, useRowHasSetVideos, useSetVideosForDay } from "@/components/workout-day/set-video-cell";
import { FilmingReminder } from "@/components/workout-day/filming-reminder";
import { analysableExercise } from "@/lib/lift-analysis/exercise";
import type { ReminderRow } from "@/lib/set-videos/filming-reminder";
import { setVideoLabel } from "@/lib/set-videos/label";
import {
  DeferredQuickSwapSheet,
  DeferredExerciseHistorySheet,
  useIdleActionPreload,
} from "@/components/workout-day/deferred-exercise-actions";
import { ExerciseHowToButton } from "@/components/workout-day/exercise-how-to";
import { CardToolsRow, WorkoutToolsProvider, useWorkoutToolsActions } from "@/components/workout-tools/workout-tools";
import { WorkoutAddExercise } from "@/components/workout-day/workout-add-exercise";
import type { WorkoutImportRow } from "@/components/workout-day/paste-workout";
import { addExerciseToWorkout, addImportedExercisesToWorkout, listRemovedExercises, moveExerciseInFutureWorkouts, reorderWorkoutExercises, removeExerciseFromWorkout, restoreExerciseToWorkout } from "@/lib/quick-swap.functions";
import { convertWeight } from "@/lib/progress-metrics";
import {
  selectPreviousLifts,
  formatPreviousTimed,
  type PreviousLift,
  type PreviousLiftIdentity,
  type PreviousLiftLog,
} from "@/lib/workout-previous-lift";
import { computeRepMaxBests, computeAssistedBests, detectAssistedSetPR, detectSetPR } from "@/lib/workout-pr";
import {
  buildLoadModel,
  equipmentKindOf,
  liftKindOf,
  parseRpe,
  planningTarget,
  suggestionPicks,
  suggestSetLoad,
  NEUTRAL_READINESS,
  type LoadModel,
  type LoadSuggestion,
  type Readiness,
} from "@/lib/load-suggestion";
import { type DayRead } from "@/lib/workout-day-read";
import { fetchClientLiftHistory, fetchLastOtherReview, fetchStrengthReadInputs, rowsReadStrength, strengthDayFor, strengthRefsAsOf } from "@/lib/workouts/card-suggestion-reads";
import {
  backoffPlanFor,
  capHeldFor,
  carryTodayIn,
  dayReads,
  historyByRow,
  liftIdentityOf,
  loadEquipmentByRow as loadEquipmentForRows,
  parseEffortTarget,
  prescribedWeightFor,
  progressionPlanFor,
  readinessFromReview,
  todaySetsIn,
  topSetBasisFor,
  weightIncrement,
  type TopSetBasis,
} from "@/lib/workouts/card-suggestion";
import { hasSeenFeature, markFeatureSeen } from "@/lib/feature-seen";
import { WeightValueInput } from "@/components/workout-day/weight-value-input";
import { isSetLogComplete, timedSetAutoDuration } from "@/lib/set-completion";
import { isTimedCardio, MAX_SET_CALORIES } from "@/lib/timed-cardio";
import { planCascade, type CascadeOrigin, type CascadeSetState } from "@/lib/set-cascade";
import { parseRepTarget, planFieldCascade } from "@/lib/set-input-cascade";
import {
  formatLoadDisplay,
  loadColumnLabel,
  normalizeDefaultLoadType,
  resolveLoadType,
  type LoadType,
} from "@/lib/workout-load-type";
import { SetTimerInput } from "@/components/workout-day/set-timer-input";
import { WorkoutSubmissionSummary, preloadWorkoutFinishStory } from "@/components/workout-submission-summary";
import { computeWorkoutSummary, type WorkoutSummary } from "@/lib/workout-summary";
import type { StrengthRow } from "@/lib/strength-board";
import { collectSessionPRs, recapTrainingDiscovery } from "@/lib/workout-takeaways";
import { useWorkoutPoints, useWorkoutRecords } from "@/lib/training-records";
import { WorkoutRecordsContext, useSetRecord } from "@/components/records/training-records";
import { cardioStatus } from "@/lib/cardio-plan";
import { WorkoutTimerSheet, QuickConfirmDuration, type TimerCompletionPayload } from "@/components/workout-timer-sheet";
import { formatClockSeconds, formatDuration } from "@/lib/duration";
import {
  getTimerTarget, setTimerTarget, getRowInputs, setRowInputs, getVelocityDefault, setVelocityDefault, type RowInputOverrides,
} from "@/lib/log-as-override";
import { Timer, Heart, Activity, ChevronRight, ClipboardList, MessageSquare } from "lucide-react";
import { LIFT_ANALYSIS_CHANGED } from "@/lib/lift-analysis/store";
import { useVelocityModel } from "@/lib/lift-analysis/queries";
import { predictVelocity } from "@/lib/lift-analysis/velocity-model";
import { DayCoachNotes, ScheduledDayLine, loggerMeta, loggerTitle } from "@/components/workout-day/logger-top";
import { exerciseNoteForAthlete } from "@/lib/workouts/coach-notes";
import type { WorkoutContextAdapter } from "@/lib/workout-context";
import {
  requiredRowsFromExerciseRows,
  summarizeCompleteness,
  type RequiredRowSpec,
  type LoggedSetSpec,
  type RowMetricKind,
} from "@/lib/workout-completeness";
import { lastLoggedSet, reviewPromptDelay, shouldPromptReview, timedSetAwaitingEffort, workoutSetProgress } from "@/lib/workout-set-progress";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useWorkoutHeartbeat, readHeartbeatTimestamps, clearHeartbeatTimestamps } from "@/hooks/use-workout-heartbeat";
import { computeActiveSeconds } from "@/lib/workout-duration";
import { WorkoutProgressRing } from "@/components/workout/shared/workout-progress-ring";
import { CompletedWorkoutActions } from "@/components/workout/shared/completed-workout-actions";
import { useFinishedWorkoutSync } from "@/hooks/use-finished-workout-sync";
import {
  WorkoutReviewEditor,
  type ReviewInitial,
} from "@/components/workout/shared/workout-review-editor";
import {
  WorkoutTimer,
  beginWorkoutSession,
  clearWorkoutSession,
  formatDurationMin,
  sessionDurationMin,
  sessionDurationSeconds,
  estimateDurationFromLogs,
} from "@/components/workout-day/WorkoutTimer";
import { listenChannel } from "@/lib/realtime-channel";
import { feedback, primeFeedback } from "@/lib/feedback";
import { afterAdd, afterRemove, getSetSession, putBackWrites, rowsWithSkips, setKindAt, setRemoval, setSetSession, shownSetCount, takeOutWrites, withLoggedShown } from "@/lib/workouts/set-session";
import { useSetSessionsVersion } from "@/lib/workouts/use-set-session";
import { HapticTap } from "@/components/haptic-tap";

/* -------------------------------------------------------------------------- */
/* Target-parsing helpers (Suggested → Draft → Confirmed fast-logging)         */
/* -------------------------------------------------------------------------- */

type RangeTarget = { exact?: number; min?: number; max?: number };

/** The rows before they load: one array, so memos keyed on it hold. */
const NO_ROWS: any[] = [];
/** A change queued because the app went to the background waits this long, so the screen's own save (sent at once) lands first and supersedes it. */
const HIDDEN_QUEUE_GRACE_MS = 20_000;

function repChips(t: RangeTarget): number[] {
  if (t.exact != null) {
    return Array.from(new Set([t.exact - 1, t.exact, t.exact + 1].filter((x) => x > 0)));
  }
  if (t.min != null && t.max != null) {
    const span = t.max - t.min;
    if (span <= 2) return Array.from({ length: span + 1 }, (_, i) => t.min! + i);
    return [t.min, Math.round((t.min + t.max) / 2), t.max];
  }
  return [];
}

function rpeChips(t: RangeTarget): number[] {
  if (t.exact != null) {
    return [t.exact - 0.5, t.exact, t.exact + 0.5].filter((x) => x >= 5 && x <= 10);
  }
  if (t.min != null && t.max != null) {
    const out: number[] = [];
    for (let v = t.min; v <= t.max + 1e-9; v += 0.5) out.push(Math.round(v * 2) / 2);
    return out.slice(0, 4);
  }
  return [];
}

function rirChips(t: RangeTarget): number[] {
  if (t.exact != null) {
    return [t.exact - 1, t.exact, t.exact + 1].filter((x) => x >= 0 && x <= 10);
  }
  if (t.min != null && t.max != null) {
    const out: number[] = [];
    for (let v = t.min; v <= t.max; v++) out.push(v);
    return out.slice(0, 4);
  }
  return [];
}

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

/**
 * An open set's saved row holds something of the person's beyond the plan: a
 * weight, bodyweight, a time, calories, a distance, a velocity, or reps / RPE
 * other than prescribed. A row holding only the plan (a weight they cleared) is
 * an untouched set, never an amber draft.
 */
function savedBeyondPlan(r: any, planReps: string, planRpe: string): boolean {
  if (!r) return false;
  if (r.actual_load != null && Number(r.actual_load) > 0) return true;
  if (resolveLoadType(r.load_type, r.is_bodyweight) === "bodyweight") return true;
  if (r.completed_duration_seconds != null || r.actual_calories != null || r.actual_distance_m != null || r.mean_concentric_velocity_mps != null) return true;
  const reps = r.actual_reps != null ? String(r.actual_reps) : "";
  const rpe = r.actual_rpe_num != null ? String(r.actual_rpe_num) : String(r.actual_rpe ?? "");
  return (reps !== "" && reps !== planReps) || (rpe !== "" && rpe !== planRpe);
}

/**
 * Build the standardized client-facing prescription line:
 *   "Sets × Reps @ Weight | RPE"
 * Examples: "3 × 8–12 @ 40 lb | RPE 8", "3 × 10 | RPE 8", "1 × 3 @ 82.5% | RPE 7".
 * Only includes segments that are actually prescribed — never falls back to logged
 * results or previous-session values.
 */
function formatPrescription(p: {
  sets: number | null | undefined;
  repsText: string | null | undefined;
  suggestedWeight: number | null | undefined;
  unit: "kg" | "lb";
  percentage: number | string | null | undefined;
  percentageBasis: string | null | undefined;
  manualOverride: boolean | null | undefined;
  rpe: string | number | null | undefined;
  rir: string | number | null | undefined;
  measurementType?: "reps" | "time";
  durationSeconds?: number | null | undefined;
}): string {
  const sets = p.sets ?? 1;
  if (p.measurementType === "time") {
    // Time-based prescription: "3 × 45 sec @ 20 lb | RPE 7"
    const dur = p.durationSeconds && p.durationSeconds > 0 ? formatDuration(p.durationSeconds) : "—";
    let load = "";
    if (p.suggestedWeight != null) load = `@ ${formatDualLoad(Number(fmtNum(p.suggestedWeight)), p.unit)}`;
    let effort = "";
    if (p.rpe != null && String(p.rpe).trim() !== "") effort = `| RPE ${p.rpe}`;
    else if (p.rir != null && String(p.rir).trim() !== "") effort = `| ${p.rir} RIR`;
    return [`${sets} × ${dur}`, load, effort].filter(Boolean).join(" ");
  }
  // Normalize "8-12" → "8–12" for readability; leave AMRAP / Max / other text untouched.
  const repsRaw = (p.repsText ?? "").toString().trim();
  const reps = repsRaw ? repsRaw.replace(/\s*-\s*/g, "–") : "?";
  let load = "";
  if (p.suggestedWeight != null) {
    load = `@ ${formatDualLoad(Number(fmtNum(p.suggestedWeight)), p.unit)}`;
  } else if (
    p.percentage &&
    !p.manualOverride &&
    p.percentageBasis &&
    p.percentageBasis !== "none" &&
    p.percentageBasis !== "manual"
  ) {
    load = `@ ${p.percentage}%`;
  }
  let effort = "";
  if (p.rpe != null && String(p.rpe).trim() !== "") effort = `| RPE ${p.rpe}`;
  else if (p.rir != null && String(p.rir).trim() !== "") effort = `| ${p.rir} RIR`;
  return [`${sets} × ${reps}`, load, effort].filter(Boolean).join(" ");
}

/**
 * Shared workout day view.
 *
 * Phase B extraction: the entire client logger body lives here, accepting
 * `dayId` + `search` from props instead of route params. Phase C/D will
 * progressively replace internal `sb.from("pl_*")` reads/writes with
 * `adapter.*` calls so the member route can mount this same component.
 * Until then, this component is only mounted from the portal route (kind=client)
 * and behaviour is byte-identical with the previous monolith route.
 */
export type WorkoutDayViewSearch = {
  readonly?: 1;
  edit?: 1;
  review?: 1;
  recap?: 1;
  /**
   * Slice 2b: pl_scheduled_workouts.id of the calendar instance the
   * player opened. When present, the client adapter scopes completion
   * reads/writes by scheduled_workout_id.
   */
  instance?: string;
  /**
   * pl_exercise_rows.id to scroll to and briefly highlight on open, e.g. when a
   * coach taps a client's exercise-note notification.
   */
  focus?: string;
};

/**
 * Navigation paths injected by the route that mounts this view. Keeps the
 * shared component free of `/portal/...` vs `/m/...` knowledge so it can
 * mount under either the coach/portal flow or the member flow.
 */
export type WorkoutDayViewNavigation = {
  /** Back-button target in the PageHeader. */
  backTo: string;
  /** Full-list page for "All workouts" links + post-completion navigation. */
  listPath: string;
  hasCoach: boolean;
  /** Coaching conversation or member support, according to the viewed athlete. */
  messagesPath: string;
};

const WorkoutNavigationContext = createContext<WorkoutDayViewNavigation | null>(null);

function useWorkoutNavigation(): WorkoutDayViewNavigation {
  const ctx = useContext(WorkoutNavigationContext);
  if (!ctx) {
    throw new Error("WorkoutDayView navigation context missing — wrap in <WorkoutDayView navigation={...} />");
  }
  return ctx;
}

/**
 * Optional adapter context. When `null`, write sites fall back to direct
 * `sb.from("pl_*")` calls (legacy portal path). When set, every write
 * routes through `adapter.upsertPl*Raw` — byte-identical for the client
 * adapter (passthrough), and reshaped into `member_*` tables by the
 * member adapter in turn 4c.
 */
const WorkoutAdapterContext = createContext<WorkoutContextAdapter | null>(null);
function useOptionalAdapter(): WorkoutContextAdapter | null {
  return useContext(WorkoutAdapterContext);
}

export function WorkoutDayView({
  dayId,
  search,
  adapter,
  navigation,
  children,
}: {
  dayId: string;
  search: WorkoutDayViewSearch;
  /**
   * Phase C′ (feature-gated): when provided, future read/write paths
   * route through this adapter so the same component can mount under
   * both the coach/portal and member flows. When `undefined` (the
   * default), the legacy direct-`sb.from("pl_*")` paths run unchanged,
   * keeping the portal route byte-identical. Conversion of individual
   * call sites happens incrementally in follow-up turns.
   */
  adapter?: WorkoutContextAdapter;
  navigation: WorkoutDayViewNavigation;
  children?: ReactNode;
}) {
  return (
    <WorkoutNavigationContext.Provider value={navigation}>
      <WorkoutAdapterContext.Provider value={adapter ?? null}>
        <WorkoutUndoProvider>
          <WorkoutToolsProvider scopeKey={dayId}>
            <WorkoutDay key={`${dayId}:${search.instance ?? ""}`} dayId={dayId} search={search} adapter={adapter} navigation={navigation}>
              {children}
            </WorkoutDay>
          </WorkoutToolsProvider>
        </WorkoutUndoProvider>
      </WorkoutAdapterContext.Provider>
    </WorkoutNavigationContext.Provider>
  );
}

const sb = supabase as any;

// Sets this device just wrote ("rowId:setIndex" -> when). Live sync skips its
// own echo: the save already refetched the day's results.
const ownResultWrites = new Map<string, number>();
function markOwnResultWrite(rowId: unknown, setIndex: unknown) {
  const now = Date.now();
  for (const [k, t] of ownResultWrites) if (now - t > 10_000) ownResultWrites.delete(k);
  ownResultWrites.set(`${rowId}:${setIndex}`, now);
}
function isOwnResultEcho(row: any): boolean {
  // a bar speed the server put on the set from its video is never this device's echo: it can land
  // in the same moment as the athlete's own save (the set linking its video), and must show at once
  if (row?.velocity_source === "video") return false;
  const t = row ? ownResultWrites.get(`${row.row_id}:${row.set_index}`) : undefined;
  return t !== undefined && Date.now() - t < 10_000;
}

/**
 * Derive the swap-persistence target for an exercise row. Members
 * persist swaps in `member_exercise_swaps` keyed by (enrollment, week,
 * day, exercise_index); coaches/clients persist by mutating
 * `pl_exercise_rows`. Returns `undefined` when the adapter is missing
 * or the row id can't be decoded (defaults to the client write path).
 */
function swapContextForRow(
  adapter: WorkoutContextAdapter | undefined,
  dayId: string,
  rowId: string,
):
  | { kind: "client" }
  | { kind: "member"; enrollmentId: string; weekIndex: number; dayIndex: number; exerciseIndex: number }
  | undefined {
  if (!adapter) return undefined;
  if (adapter.kind !== "member") return { kind: "client" };
  const enrollmentId = (adapter.ref as any).enrollmentId as string | undefined;
  if (!enrollmentId) return undefined;
  const [wRaw, dRaw] = dayId.split(":");
  const weekIndex = Number(wRaw);
  const dayIndex = Number(dRaw);
  const m = /^ex:(\d+)$/.exec(rowId);
  const exerciseIndex = m ? Number(m[1]) : NaN;
  if (!Number.isFinite(weekIndex) || !Number.isFinite(dayIndex) || !Number.isFinite(exerciseIndex)) {
    return undefined;
  }
  return { kind: "member", enrollmentId, weekIndex, dayIndex, exerciseIndex };
}

function withMemberWorkoutIndexes<T extends Record<string, any>>(
  payload: T,
  adapter: WorkoutContextAdapter | null | undefined,
  dayId: string | null | undefined,
): T {
  if (adapter?.kind !== "member" || !dayId) return payload;
  const [weekIndexRaw, dayIndexRaw] = String(dayId).split(":");
  const weekIndex = Number(weekIndexRaw);
  const dayIndex = Number(dayIndexRaw);
  if (!Number.isFinite(weekIndex) || !Number.isFinite(dayIndex)) return payload;
  return { ...payload, week_index: weekIndex, day_index: dayIndex };
}

function WorkoutDay({
  dayId,
  search,
  adapter,
  navigation,
  children,
}: {
  dayId: string;
  search: WorkoutDayViewSearch;
  adapter?: WorkoutContextAdapter;
  navigation: WorkoutDayViewNavigation;
  children?: ReactNode;
}) {
  const portalUserId = usePortalUserId();
  useFocusExerciseRow(search.focus);
  // Phase B turn 2: day/rows/results reads route through the adapter when
  // provided. Other reads/writes still on sb.* for now (turns 3/4).
  const qc = useQueryClient();
  const cacheScope = `portal:${dayId}`;
  // Gate the workout-detail queries on a fully hydrated auth session.
  // Root cause of the Ashley Santos "No exercises assigned" bug: on cold
  // launches (mobile PWA especially) `pl_exercise_rows` was queried
  // before `auth.uid()` resolved on the network, so the RLS policy
  // silently returned 0 rows and the previous `?? []` swallowed the
  // error into a false-empty state. `useAuth()` exposes `loading` +
  // `user` so we can wait for the session before hitting Supabase.
  const { user: authUser, loading: authLoading } = useAuth();
  const adminSurface = useRouterState({ select: (state) => state.location.pathname.startsWith("/admin/") });
  const cleoAllowed = useCleoAccess();
  const authReady = !authLoading && !!authUser;

  // Register a passthrough handler so any autosave that hits its
  // permanent-failure threshold can hand the write to the durable queue.
  // The queue retries on its own schedule and escalates to coaches after 3
  // more attempts. Handler is idempotent: payload describes table + row.
  useEffect(() => {
    registerQueueHandler("portal_table_upsert", async (p: any) => {
      if (!p?.table) return;
      // Route through the active adapter when one is mounted so member
      // contexts replay queued writes against member_* tables, not pl_*.
      // Falls back to direct sb.from() for legacy portal-only deploys.
      if (adapter) {
        if (p.table === "pl_row_results") {
          await adapter.upsertPlRowResultRaw(p.payload, p.id ?? null);
          return;
        }
        if (p.table === "pl_exercise_notes") {
          await adapter.upsertPlExerciseNoteRaw(p.payload, p.id ?? null);
          return;
        }
        if (p.table === "pl_day_completions") {
          await adapter.upsertPlDayCompletionRaw(p.payload, p.id ?? null);
          return;
        }
      }
      if (p.id) {
        const { error } = await sb.from(p.table).update(p.payload).eq("id", p.id);
        if (error) throw error;
      } else if (p.table === "pl_row_results") {
        const { error } = await sb.from(p.table)
          .upsert(p.payload, { onConflict: "row_id,client_id,set_index" });
        if (error) throw error;
      } else if (p.table === "pl_day_completions") {
        const { error } = await sb.from(p.table)
          .upsert(p.payload, { onConflict: "day_id,client_id" });
        if (error) throw error;
      } else {
        const { error } = await sb.from(p.table).insert(p.payload);
        if (error) throw error;
      }
    });
  }, [adapter]);

  const { data: clientFromQuery } = useQuery({
    queryKey: [
      "workout-subject",
      adapter?.kind ?? null,
      adapter?.ref.ownerId ?? portalUserId ?? null,
    ],
    enabled: adapter ? true : !!portalUserId,
    queryFn: async () => {
      if (adapter) return await adapter.getActiveSubject();
      return (
        await supabase
          .from("clients")
          .select("id, full_name, preferred_weight_unit, weight_unit_confirmed_at")
          .eq("user_id", portalUserId!)
          .maybeSingle()
      ).data;
    },
  });
  // Desktop Client POV regression fix: when a coach/admin enters Client POV
  // and `adapter.getActiveSubject()` returns null (e.g. RLS edge, transient
  // hiccup), the previous code left `client` undefined which disabled every
  // downstream `enabled: !!client?.id` query (results, completion, notes,
  // feedback) — the page rendered exercise rows but no logged values. On
  // mobile this was masked by stale localStorage plan-cache; on desktop the
  // coach saw an empty workout. The adapter already carries the canonical
  // clients.id as `adapter.ref.ownerId`, so synthesize a minimal subject
  // from it whenever the subject query has not produced one yet. Real
  // `getActiveSubject` data still wins (provides full_name + weight unit).
  const client = useMemo(() => {
    if (clientFromQuery) return clientFromQuery as any;
    // Fallback: if getActiveSubject() returned null (RLS edge, transient hiccup),
    // synthesize a minimal subject from the adapter's ownerId so downstream
    // queries (results, completion, notes, inputs) remain enabled.
    // Applies to both client POV (adapter.kind==='client') and member workouts (adapter.kind==='member').
    if (adapter && adapter.ref.ownerId) {
      return { id: adapter.ref.ownerId, full_name: null, preferred_weight_unit: null } as any;
    }
    return clientFromQuery as any;
  }, [clientFromQuery, adapter]);

  const dayQ = useQuery({
    queryKey: ["pl-day", dayId, adapter?.kind ?? null, adapter?.ref.ownerId ?? null],
    initialData: cachedInitialData<any>(cacheScope, "day"),
    initialDataUpdatedAt: () => cachedUpdatedAt(cacheScope, "day"),
    // Days don't mutate while a workout is open. Treat as fresh for the
    // whole session so remounts (tab toggles, back nav) are instant.
    staleTime: 5 * 60_000,
    enabled: authReady,
    retry: 2,
    queryFn: async () => {
      let d: any;
      if (adapter) {
        d = await adapter.getDayRaw(dayId);
      } else {
        const { data, error } = await sb.from("pl_days").select("*").eq("id", dayId).maybeSingle();
        if (error) throw error;
        d = data;
      }
      if (d) writePlanCache(cacheScope, "day", d);
      return d;
    },
  });
  const day = dayQ.data;

  // Resolve week + block in a single round-trip via the FK join.
  // Previously this was three sequential queries (day → week.block_id →
  // week → block), causing visible pop-in as each settled. Weeks/blocks
  // are immutable for an open workout, so cache for the session.
  const weekQ = useQuery({
    queryKey: ["pl-week-with-block", day?.week_id],
    enabled: !!day?.week_id,
    staleTime: 5 * 60_000,
    // Kept on the phone with the day: the header (its name, "Logged workout")
    // paints right the first time instead of changing once this lands.
    initialData: () => {
      const cached = cachedInitialData<any>(cacheScope, "weekBlock");
      return cached && cached.id === day?.week_id ? cached : undefined;
    },
    initialDataUpdatedAt: () => cachedUpdatedAt(cacheScope, "weekBlock"),
    queryFn: async () => {
      const { data } = await sb
        .from("pl_weeks")
        .select("*, pl_blocks(*)")
        .eq("id", day.week_id)
        .maybeSingle();
      if (data) writePlanCache(cacheScope, "weekBlock", data);
      return data;
    },
  });
  const weekWithBlock = weekQ.data ?? null;
  const week = weekWithBlock
    ? (() => {
        const { pl_blocks: _pl_blocks, ...rest } = weekWithBlock as any;
        return rest;
      })()
    : null;
  const block = (weekWithBlock as any)?.pl_blocks ?? null;
  const blockId = (block as any)?.id ?? (weekWithBlock as any)?.block_id ?? null;
  // A workout logged off-program: no program around it, so it starts empty and
  // its header says what it is instead of a block and week.
  const loggedWorkout = isLoggedWorkout(block, day);
  const [renameOpen, setRenameOpen] = useState(false);

  // The same workout's notes last week, so notes that haven't changed fold to
  // one line and a new sentence leads (DayCoachNotes, coach-notes.ts). Only
  // asked when this day has notes for the athlete and there is a last week.
  const lastWeekIndex = (week as any)?.week_index != null ? Number((week as any).week_index) - 1 : 0;
  const { data: lastWeekDayNotes = null } = useQuery({
    queryKey: ["pl-day-notes-last-week", blockId, lastWeekIndex, day?.day_index ?? null],
    enabled: !!blockId && lastWeekIndex >= 1 && day?.day_index != null && day?.notes_client_visible === true && !!String(day?.notes ?? "").trim(),
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await sb
        .from("pl_days")
        .select("notes, notes_client_visible, pl_weeks!inner(block_id, week_index)")
        .eq("pl_weeks.block_id", blockId)
        .eq("pl_weeks.week_index", lastWeekIndex)
        .eq("day_index", day.day_index)
        .limit(1)
        .maybeSingle();
      return (data as any)?.notes_client_visible === true ? ((data as any).notes ?? null) : null;
    },
  });

  const { isImpersonating } = useClientImpersonation();
  const scheduledWorkoutId = adapter?.kind === "client"
    ? adapter.ref.scheduledWorkoutId ?? (search as any)?.instance ?? null
    : null;
  const instanceCacheKey = scheduledWorkoutId ?? "legacy";
  const resultsCacheKey = (clientId: string) => `results:${clientId}:${instanceCacheKey}`;
  const completionCacheKey = (clientId: string) => `completion:${clientId}:${instanceCacheKey}`;

  // Canonical schedule instance (pl_scheduled_workouts) owns WHEN this
  // workout happens. When the logger was opened from a calendar instance,
  // its date must beat pl_days.scheduled_date and any cadence derivation.
  const { data: instanceRow = null } = useQuery({
    queryKey: ["pl-scheduled-workout", scheduledWorkoutId],
    enabled: !!scheduledWorkoutId,
    staleTime: 60_000,
    queryFn: async () => {
      const { data } = await sb
        .from("pl_scheduled_workouts")
        .select("id, scheduled_date, source_day_id")
        .eq("id", scheduledWorkoutId!)
        .maybeSingle();
      return data;
    },
  });

  const scheduledDate = useMemo(() => {
    if (!day) return null;
    return dayScheduledDate({
      day,
      week,
      block,
      completion: null,
      scheduledDate: (instanceRow as any)?.scheduled_date ?? null,
    } as any);
  }, [day, week, block, instanceRow]);
  const today = startOfDay(new Date());
  const isOutsideScheduledDay = !!scheduledDate && scheduledDate.getTime() !== today.getTime();
  // Workouts are ALWAYS editable — past, today, future, completed. There is no
  // automatic lock based on date, block status, program status, or completion.
  // The only way a workout becomes read-only is an explicit manual lock
  // (currently none exist). Admin/coach POV mode also stays fully editable so
  // they can fix client logs in place.
  const readonly = false;

  const {
    data: rawRows,
    isSuccess: rowsLoaded,
    isFetching: rowsFetching,
    isError: rowsIsError,
    error: rowsError,
    refetch: refetchRows,
  } = useQuery({
    queryKey: ["pl-day-rows", dayId, adapter?.kind ?? null, adapter?.ref.ownerId ?? null],
    initialData: cachedInitialData<any[]>(cacheScope, "rows"),
    initialDataUpdatedAt: () => cachedUpdatedAt(cacheScope, "rows"),
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
    // Never run the exercise-rows read before Supabase has a session —
    // otherwise the RLS policy on pl_exercise_rows filters everything
    // out and we render the false-empty state.
    enabled: authReady,
    retry: 2,
    retryDelay: (attempt) => Math.min(1500 * 2 ** attempt, 6_000),
    queryFn: async () => {
      let r: any[];
      if (adapter) {
        r = await adapter.listRowsRaw(dayId);
      } else {
        const { data, error } = await sb
          .from("pl_exercise_rows")
          .select("*, exercises(id,name,cues,muscle_group,category,equipment,difficulty,pl_lift_group,default_load_unit,default_load_type,exercise_category,is_competition_lift,competition_lift_type,movement_family,default_measurement_type)")
          .eq("day_id", dayId)
          .order("sort_order");
        // Surface RLS / network errors to react-query so the failure
        // card renders and retries kick in, instead of silently
        // collapsing to an empty array (root cause of Ashley Santos'
        // "No exercises are assigned" report).
        if (error) throw error;
        r = data ?? [];
      }
      writePlanCache(cacheScope, "rows", r);
      return r;
    },
  });
  // The day's cardio (the client's cardio plan's row) is its own part of the
  // workout, after the lifting: always last, under its own heading, never one
  // of the exercises it's counted with (workout-cardio.ts).
  const rows = useMemo(() => (rawRows ? cardioLast(rawRows as any[]) : NO_ROWS), [rawRows]);
  const liftRows = useMemo(() => liftCount(rows as any[]), [rows]);

  useEffect(() => {
    // Empty state is now rendered inline (see WorkoutEmptyCard below) so we
    // no longer fire the misleading "empty workout" toast — that read like a
    // crash to clients. Failed loads are still caught by WorkoutLoadBoundary.
  }, [rowsLoaded, rows.length]);

  const addExerciseSrv = useServerFn(addExerciseToWorkout);
  const reorderExercisesSrv = useServerFn(reorderWorkoutExercises);
  const removeExerciseSrv = useServerFn(removeExerciseFromWorkout);
  const moveInFutureSrv = useServerFn(moveExerciseInFutureWorkouts);
  const restoreExerciseSrv = useServerFn(restoreExerciseToWorkout);
  const listRemovedSrv = useServerFn(listRemovedExercises);
  const clockScope = scheduledWorkoutId ?? search.instance ?? dayId;
  const canEditWorkoutStructure = adapter?.kind !== "member" && /^[0-9a-f-]{36}$/i.test(dayId);

  const addingExerciseRef = useRef(false);
  // A pasted or uploaded workout: its exercises after the lifting, the day's cardio still last.
  const importExercisesSrv = useServerFn(addImportedExercisesToWorkout);
  const importExercisesNow = async (list: WorkoutImportRow[]) => {
    if (!canEditWorkoutStructure) return;
    try {
      const { rowIds } = await importExercisesSrv({ data: { dayId, exercises: list } });
      const before = rows as any[];
      const cardio = before.filter((r) => isPlanCardioRow(r)).map((r) => r.id as string);
      if (cardio.length && rowIds.length) {
        const lifts = before.filter((r) => !isPlanCardioRow(r)).map((r) => r.id as string);
        await reorderExercisesSrv({ data: { dayId, orderedRowIds: [...lifts, ...rowIds, ...cardio] } }).catch(() => undefined);
      }
      await qc.refetchQueries({ queryKey: ["pl-day-rows", dayId] });
      toast.success(`${rowIds.length} ${rowIds.length === 1 ? "exercise" : "exercises"} added`);
    } catch (error: any) {
      await qc.refetchQueries({ queryKey: ["pl-day-rows", dayId] });
      toast.error(error?.message ?? "Couldn't add them. Try again.");
      throw error;
    }
  };

  const addExerciseNow = async (
    exercise: { id: string; name: string },
    // the end of the lifting: the day's cardio stays after it
    insertAt = liftRows,
  ) => {
    if (!canEditWorkoutStructure || addingExerciseRef.current) return;
    addingExerciseRef.current = true;
    let inserted = false;
    try {
      const created = await addExerciseSrv({ data: { dayId, exerciseId: exercise.id } });
      inserted = true;
      const ordered = (rows as any[]).map((row) => row.id as string);
      const target = Math.max(0, Math.min(ordered.length, insertAt));
      ordered.splice(target, 0, created.rowId);

      // The server appends new rows safely. If the client tapped an inline
      // insertion point, immediately normalize the canonical order so the
      // exercise lands exactly where the + control was tapped.
      if (target < ordered.length - 1) {
        await reorderExercisesSrv({ data: { dayId, orderedRowIds: ordered } });
      }

      await qc.refetchQueries({ queryKey: ["pl-day-rows", dayId] });
      toast.success(`${exercise.name} added`);
    } catch (error: any) {
      await qc.refetchQueries({ queryKey: ["pl-day-rows", dayId] });
      if (inserted) {
        toast.error(`${exercise.name} was added. Check its position in the workout.`);
        return;
      }
      toast.error(error?.message ?? "Could not add exercise");
      throw error;
    } finally {
      addingExerciseRef.current = false;
    }
  };

  // Removed exercises can be put back (pl_exercise_row_trash): the Undo on the
  // toast, or Restore under the list for anything removed earlier.
  const removedKey = ["pl-day-removed-exercises", dayId] as const;
  const restoreExerciseNow = async (trashId: string, exerciseName: string) => {
    try {
      const { rowId } = await restoreExerciseSrv({ data: { dayId, trashId } });
      // In Focus, land on the exercise that just came back.
      storyLandRowRef.current = rowId;
      await Promise.all([
        qc.refetchQueries({ queryKey: ["pl-day-rows", dayId] }),
        qc.invalidateQueries({ queryKey: ["pl-day-results", dayId] }),
        qc.invalidateQueries({ queryKey: removedKey }),
      ]);
      toast.success(`${exerciseName} is back`);
    } catch (error: any) {
      toast.error(error?.message ?? "Could not put it back");
    }
  };

  const removeExerciseNow = async (rowId: string, exerciseName: string) => {
    if (!canEditWorkoutStructure) return;
    const previous = rows as any[];
    qc.setQueryData(
      ["pl-day-rows", dayId, adapter?.kind ?? null, adapter?.ref.ownerId ?? null],
      previous.filter((row) => row.id !== rowId),
    );
    try {
      const { trashId } = await removeExerciseSrv({ data: { dayId, rowId } });
      haptic("light");
      toast.success(`${exerciseName} removed`, {
        description: "Only this workout. Your program is unchanged.",
        duration: 8000,
        action: { label: "Undo", onClick: () => void restoreExerciseNow(trashId, exerciseName) },
      });
      await qc.invalidateQueries({ queryKey: ["pl-day-rows", dayId] });
      await qc.invalidateQueries({ queryKey: ["pl-day-results", dayId] });
      await qc.invalidateQueries({ queryKey: removedKey });
    } catch (error: any) {
      qc.setQueryData(
        ["pl-day-rows", dayId, adapter?.kind ?? null, adapter?.ref.ownerId ?? null],
        previous,
      );
      toast.error(error?.message ?? "Could not remove exercise");
    }
  };

  // After a move, offer to carry it to the same workout in later weeks. Off by
  // default: a one-off tweak for today shouldn't quietly rewrite the program.
  // The neighbours are captured now so a later move can't change what this does.
  const offerFutureMove = (ordered: string[], rowId: string, message: string) => {
    const i = ordered.indexOf(rowId);
    if (i < 0) return;
    const prevRowId = ordered[i - 1] ?? null;
    const nextRowId = ordered[i + 1] ?? null;
    // The action button closes this toast, so progress/result get their own id.
    const resultId = "exercise-moved-future";
    toast.success(message, {
      id: "exercise-moved",
      description: "Move it the same way in later weeks of this block?",
      duration: 8000,
      action: {
        label: "Apply",
        onClick: () => {
          toast.loading("Updating future workouts…", { id: resultId });
          moveInFutureSrv({ data: { dayId, rowId, prevRowId, nextRowId } })
            .then(({ updatedDays, matchedDays }) => {
              if (updatedDays > 0) {
                toast.success(`Moved in ${updatedDays} future workout${updatedDays === 1 ? "" : "s"}`, { id: resultId, duration: 4000 });
              } else if (matchedDays > 0) {
                toast.message("Future workouts are already in that order", { id: resultId, duration: 4000 });
              } else {
                toast.message("No later workouts in this block have that exercise", { id: resultId, duration: 4000 });
              }
              // Other days' cached order is now stale.
              void qc.invalidateQueries({ queryKey: ["pl-day-rows"] });
            })
            .catch((error: any) => {
              toast.error(error?.message ?? "Could not update future workouts", { id: resultId });
            });
        },
      },
    });
  };

  const moveExerciseNow = async (rowId: string, direction: -1 | 1) => {
    if (!canEditWorkoutStructure) return;
    const ordered = (rows as any[]).map((row) => row.id as string);
    const from = ordered.indexOf(rowId);
    const to = from + direction;
    // the lifts move among themselves; the day's cardio stays last
    if (from < 0 || to < 0 || to >= liftRows || from >= liftRows) return;
    [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
    qc.setQueryData(
      ["pl-day-rows", dayId, adapter?.kind ?? null, adapter?.ref.ownerId ?? null],
      ordered.map((id) => (rows as any[]).find((row) => row.id === id)),
    );
    try {
      await reorderExercisesSrv({ data: { dayId, orderedRowIds: ordered } });
      await qc.refetchQueries({ queryKey: ["pl-day-rows", dayId] });
      offerFutureMove(ordered, rowId, direction < 0 ? "Moved up" : "Moved down");
    } catch (error: any) {
      await qc.refetchQueries({ queryKey: ["pl-day-rows", dayId] });
      toast.error(error?.message ?? "Could not move exercise");
    }
  };

  const moveExerciseTo = async (rowId: string, position: number) => {
    if (!canEditWorkoutStructure) return;
    const current = (rows as any[]).map((row) => row.id as string);
    const from = current.indexOf(rowId);
    const to = Math.max(0, Math.min(liftRows - 1, position - 1));
    if (from < 0 || from >= liftRows || from === to) return;
    const ordered = [...current];
    const [moved] = ordered.splice(from, 1);
    ordered.splice(to, 0, moved);
    qc.setQueryData(
      ["pl-day-rows", dayId, adapter?.kind ?? null, adapter?.ref.ownerId ?? null],
      ordered.map((id) => (rows as any[]).find((row) => row.id === id)),
    );
    try {
      await reorderExercisesSrv({ data: { dayId, orderedRowIds: ordered } });
      await qc.refetchQueries({ queryKey: ["pl-day-rows", dayId] });
      offerFutureMove(ordered, rowId, `Moved to exercise ${to + 1}`);
    } catch (error: any) {
      await qc.refetchQueries({ queryKey: ["pl-day-rows", dayId] });
      toast.error(error?.message ?? "Could not move exercise");
    }
  };

  // Let the day shell, prescription cards, current logs, and completion state
  // commit before starting history, notes, diagnostics, and subscriptions. This
  // is deliberately a one-frame boundary: it improves first interaction without
  // changing the existing data model or hiding any required workout content.
  const [secondaryHydrationReady, setSecondaryHydrationReady] = useState(false);
  useEffect(() => {
    setSecondaryHydrationReady(false);
  }, [dayId]);
  useEffect(() => {
    if (!rowsLoaded || (rows as any[]).length === 0) return;
    const frame = requestAnimationFrame(() => setSecondaryHydrationReady(true));
    return () => cancelAnimationFrame(frame);
  }, [rowsLoaded, rows.length]);

  // Exercises removed from this workout that can still be put back.
  const { data: removedExercises = [] } = useQuery({
    queryKey: removedKey,
    enabled: canEditWorkoutStructure && secondaryHydrationReady,
    staleTime: 5 * 60_000,
    queryFn: () => listRemovedSrv({ data: { dayId } }),
  });

  const resultsQueryKey = ["pl-day-results", dayId, client?.id, adapter?.kind ?? null, adapter?.ref.ownerId ?? null, scheduledWorkoutId];
  const { data: results = [], isSuccess: resultsLoaded, isFetching: resultsFetching } = useQuery({
    queryKey: resultsQueryKey,
    enabled: !!client?.id && (rows as any[]).length > 0,
    // Logged sets belong to one scheduled instance: never show another
    // instance's (or an older visit's) sets as this one's.
    initialData: client?.id ? cachedInitialData<any[]>(cacheScope, resultsCacheKey(client.id)) : undefined,
    initialDataUpdatedAt: () => (client?.id ? cachedUpdatedAt(cacheScope, resultsCacheKey(client.id)) : undefined),
    staleTime: 2 * 60_000,
    gcTime: 10 * 60_000,
    // Override global refetchOnWindowFocus:false — when the user switches from
    // iPad to iPhone (app resume / tab focus) we want the latest set data.
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const rowIds = (rows as any[]).map((r) => r.id);
      if (!rowIds.length) return [];
      const r = adapter
        ? await adapter.listRowResultsRaw(dayId, rowIds)
        : await (async () => {
            const { data, error } = await sb.from("pl_row_results").select("*").in("row_id", rowIds).eq("client_id", client!.id);
            // A failed read must never become "no sets logged", or be saved over the good offline copy.
            if (error) throw error;
            return data ?? [];
          })();
      writePlanCache(cacheScope, resultsCacheKey(client!.id), r);
      return r;
    },
  });

  const historyOwnerId = client?.id ?? adapter?.ref.ownerId ?? null;
  const currentHistorySessionKey = adapter?.kind === "member"
    ? `member:${dayId}`
    : scheduledWorkoutId
      ? `instance:${scheduledWorkoutId}`
      : `day:${dayId}`;
  // The machine each card is on (when it changes what a weight means): "Last
  // time" and the suggestions read history on it, never another machine's.
  const { data: dayEquipment } = useAthleteEquipment(adapter?.kind === "member" ? null : client?.id ?? null);
  const loadEquipmentByRow = useMemo(
    () => loadEquipmentForRows(rows as any[], results as any[], dayEquipment),
    [rows, results, dayEquipment],
  );
  const previousLiftIdentities = useMemo<PreviousLiftIdentity[]>(
    () => (rows as any[]).map((row) => liftIdentityOf(row, loadEquipmentByRow.get(row.id) ?? null)),
    [rows, loadEquipmentByRow],
  );
  const previousLiftIdentityKey = useMemo(
    () => previousLiftIdentities
      .map((identity) => `${identity.exerciseId ?? "name"}:${identity.exerciseName}`)
      .sort()
      .join("|"),
    [previousLiftIdentities],
  );
  const { data: previousLiftLogs = [] } = useQuery<PreviousLiftLog[]>({
    queryKey: [
      "workout-previous-lifts",
      adapter?.kind ?? "client",
      historyOwnerId,
      // A client's history depends only on who and which lifts, so days that
      // share lifts share one download (a member's is read per enrollment day).
      adapter?.kind === "member" ? dayId : null,
      previousLiftIdentityKey,
    ],
    enabled: authReady && secondaryHydrationReady && !!historyOwnerId && previousLiftIdentities.length > 0,
    staleTime: 2 * 60_000,
    gcTime: 10 * 60_000,
    retry: 1,
    queryFn: async () => {
      if (adapter?.kind === "member") {
        if (!adapter.ref.enrollmentId) return [];
        const memberExerciseIds = Array.from(
          new Set(previousLiftIdentities.map((identity) => identity.exerciseId).filter(Boolean) as string[]),
        );
        if (!memberExerciseIds.length) return [];
        const { data, error } = await (supabase as any)
          .from("member_set_logs")
          .select("id, week_index, day_index, exercise_id, logged_at, updated_at, reps, rpe, rir, entered_value, entered_unit, normalized_kg, normalized_lb, load_kg, load_lb, is_working_set, is_bodyweight, load_type")
          .eq("enrollment_id", adapter.ref.enrollmentId)
          .in("exercise_id", memberExerciseIds)
          .order("logged_at", { ascending: false })
          .limit(2000);
        if (error) throw error;
        return ((data ?? []) as any[]).map((log) => ({
          id: log.id,
          exerciseId: log.exercise_id ?? null,
          exerciseName: null,
          sessionKey: `member:${log.week_index}:${log.day_index}`,
          occurredAt: log.logged_at ?? log.updated_at ?? null,
          reps: log.reps ?? null,
          rpe: log.rpe ?? null,
          rir: log.rir ?? null,
          enteredValue: log.entered_value ?? log.load_kg ?? log.load_lb ?? null,
          enteredUnit: log.entered_unit === "kg" || log.entered_unit === "lb"
            ? log.entered_unit
            : log.load_kg != null
              ? "kg"
              : log.load_lb != null
                ? "lb"
                : null,
          normalizedKg: log.normalized_kg ?? log.load_kg ?? null,
          normalizedLb: log.normalized_lb ?? log.load_lb ?? null,
          isWorkingSet: log.is_working_set ?? null,
          loadType: resolveLoadType(log.load_type, log.is_bodyweight),
        }));
      }

      return fetchClientLiftHistory(historyOwnerId!, previousLiftIdentities);
    },
  });
  const previousLiftByRow = useMemo(
    () => selectPreviousLifts(previousLiftIdentities, previousLiftLogs, currentHistorySessionKey),
    [previousLiftIdentities, previousLiftLogs, currentHistorySessionKey],
  );
  // Cards after the first one of a lift (back-offs, a variation after the
  // top set): the athlete is already warm, so no "last warm-up" ask there.
  const warmedUpRowIds = useMemo(() => {
    const seen = new Set<string>();
    const later = new Set<string>();
    for (const r of rows as any[]) {
      const family = r.exercises?.movement_family;
      const key = isMainLiftFamily(family) ? `family:${family}` : `exercise:${r.exercises?.id ?? r.exercise_id ?? r.id}`;
      if (seen.has(key)) later.add(r.id);
      seen.add(key);
    }
    return later;
  }, [rows]);

  // The cards that hold the day's first heavy set of a barbell squat, bench or
  // deadlift: only there is a suggestion a few weights to choose from by how the
  // warm-ups move (pick-range.ts). Later cards of the lift, and every card once
  // the lift has a set logged elsewhere, read one number.
  const firstHeavyRowIds = useMemo(() => {
    const logged = new Set<string>();
    for (const x of results as any[]) {
      if (x.completed_at && resolveLoadType(x.load_type, x.is_bodyweight) === "external") logged.add(x.row_id);
    }
    return firstHeavyCards(rows as any[], logged);
  }, [rows, results]);
  // A later card of the same exercise today: its back-offs (pick-range.ts).
  const backoffRowIds = useMemo(() => backoffCards(rows as any[]), [rows]);

  // Bodyweight (smoothed) — strength scales with it, so past sets are adjusted
  // for any change since they were lifted. See load-suggestion.ts.
  // The finish sting's code (a few KB, no audio files) is fetched quietly once
  // the workout has settled, so the recap plays it instantly even when the gym
  // has no signal by the end of the session.
  useEffect(() => {
    if (!secondaryHydrationReady) return;
    const idle = (fn: () => void) => ((window as any).requestIdleCallback ? (window as any).requestIdleCallback(fn, { timeout: 3000 }) : window.setTimeout(fn, 0));
    const t = window.setTimeout(() => {
      void import("@/lib/achievement-music").then((m) => idle(() => m.warmUpStings())).catch(() => {});
      idle(() => void preloadWorkoutFinishStory().catch(() => {}));
    }, 4000);
    return () => window.clearTimeout(t);
  }, [secondaryHydrationReady]);
  // The logging cues (confirm, set, exercise, PR, rest, upload, the finish) are
  // rendered into buffers in idle time as the workout opens, so the first set's
  // pop is as quick as the tenth. Never makes a sound; nothing is downloaded.
  useEffect(() => {
    const t = window.setTimeout(() => primeFeedback(), 1200);
    return () => window.clearTimeout(t);
  }, []);

  const { data: bodyweightSeries = [] } = useQuery<BodyweightKgPoint[]>({
    queryKey: ["load-bodyweight", historyOwnerId],
    enabled: secondaryHydrationReady && adapter?.kind !== "member" && !!historyOwnerId,
    staleTime: 10 * 60_000,
    retry: 1,
    queryFn: () => getClientBodyweightKgSeries(historyOwnerId!, 120),
  });
  const bodyweightNowKg = useMemo(
    () => smoothedBodyweightKgAt(bodyweightSeries, Date.now()),
    [bodyweightSeries],
  );

  // "Last week this slot was …": the same day of last week in this block, so a
  // card whose exercise changed (swapped either week, or reprogrammed) can show
  // what was done there. See previous-week-slot.ts. Coaching programs only.
  const weekId = (day as any)?.week_id ?? null;
  const dayIndexForSlots = (day as any)?.day_index ?? null;
  const { data: lastWeekDay = null } = useQuery({
    queryKey: ["last-week-slots", dayId, weekId, dayIndexForSlots, historyOwnerId],
    enabled: secondaryHydrationReady && adapter?.kind !== "member" && !!historyOwnerId && !!weekId && dayIndexForSlots != null,
    staleTime: 10 * 60_000,
    retry: 1,
    queryFn: async () => {
      const { data: week } = await sb.from("pl_weeks").select("block_id, week_index").eq("id", weekId).maybeSingle();
      if (!week || week.week_index == null || week.week_index < 1) return null;
      const { data: prevWeek } = await sb.from("pl_weeks").select("id")
        .eq("block_id", week.block_id).eq("week_index", week.week_index - 1).limit(1).maybeSingle();
      if (!prevWeek) return null;
      const { data: prevDay } = await sb.from("pl_days").select("id")
        .eq("week_id", prevWeek.id).eq("day_index", dayIndexForSlots).limit(1).maybeSingle();
      if (!prevDay) return null;
      const { data: prevRows } = await sb.from("pl_exercise_rows")
        .select("id, exercise_id, exercise_name_override, sort_order, purpose_label, exercises(name, muscle_group, category, movement_family)")
        .eq("day_id", prevDay.id);
      const ids = ((prevRows ?? []) as any[]).map((r) => r.id);
      if (!ids.length) return null;
      const { data: sets } = await sb.from("pl_row_results")
        .select("id, row_id, set_index, entered_value, entered_unit, actual_load, actual_load_unit, normalized_kg, normalized_lb, actual_load_kg, actual_load_lb, actual_reps, actual_rpe, actual_rpe_num, load_type, is_bodyweight, completed_at")
        .in("row_id", ids).eq("client_id", historyOwnerId).not("completed_at", "is", null);
      return { rows: (prevRows ?? []) as any[], sets: (sets ?? []) as any[] };
    },
  });
  const lastWeekSwapByRow = useMemo(() => {
    const out = new Map<string, LastWeekSwap>();
    if (!lastWeekDay) return out;
    const toSlot = (r: any): SlotRow => ({
      id: r.id,
      exerciseId: r.exercise_id ?? r.exercises?.id ?? null,
      name: r.exercises?.name ?? r.exercise_name_override ?? "",
      sortOrder: r.sort_order ?? null,
      purposeLabel: r.purpose_label ?? null,
      muscleGroup: r.exercises?.muscle_group ?? null,
      category: r.exercises?.category ?? null,
      family: r.exercises?.movement_family ?? null,
    });
    const matched = matchPreviousWeekSlots((rows as any[]).map(toSlot), lastWeekDay.rows.map(toSlot));
    for (const [rowId, slot] of matched) {
      const sets = lastWeekDay.sets.filter((x: any) => x.row_id === slot.id);
      if (sets.length && slot.name) out.set(rowId, { name: slot.name, sets });
    }
    return out;
  }, [lastWeekDay, rows]);

  // A "% of …" that reads the strength read (a % of Est. 1RM, a competition PR,
  // a variation's own e1RM: strength-intel) fetches it once, only when this
  // workout has such a row; the references are read on the workout's own day
  // (strengthRefs, below), so a finished workout keeps what it was planned from.
  // Cached exercise rows may render before the session has been restored.
  const readsStrength = useMemo(
    () => adapter?.kind !== "member" && !!historyOwnerId && rowsReadStrength(rows as any[]),
    [adapter?.kind, historyOwnerId, rows],
  );
  const { data: strengthInputs = null, isLoading: e1rmLoading } = useQuery({
    queryKey: ["logged-e1rm", "v3", historyOwnerId],
    enabled: authReady && readsStrength,
    staleTime: 5 * 60_000,
    queryFn: () => fetchStrengthReadInputs(historyOwnerId!),
  });
  const e1rmPending = e1rmLoading || (readsStrength && !authReady && !strengthInputs);

  // Per-row history for RPE-based load suggestions — same batch, same matching
  // rules as Last Time, current session excluded.
  const loadHistoryByRow = useMemo(
    () => historyByRow(previousLiftIdentities, previousLiftLogs, currentHistorySessionKey, bodyweightSeries),
    [previousLiftIdentities, previousLiftLogs, currentHistorySessionKey, bodyweightSeries],
  );

  // Live across cards: how today's logged sets of each lift compare with its
  // history, so a back-off or variation adapts to the top set before its own
  // first set (load-suggestion.ts, note 9). Recomputes on every set save (the
  // results cache is patched optimistically).
  const dayReadByRow = useMemo(
    () => dayReads(rows as any[], results as any[], loadHistoryByRow, bodyweightNowKg),
    [rows, results, loadHistoryByRow, bodyweightNowKg],
  );

  // Predicted readiness from the most recent OTHER workout review. Only v2
  // reviews carry a real session RPE (legacy ones mapped status → fake RPE).
  const { data: lastReview = null } = useQuery({
    queryKey: ["load-readiness", historyOwnerId, dayId],
    enabled: secondaryHydrationReady && adapter?.kind !== "member" && !!historyOwnerId,
    staleTime: 5 * 60_000,
    retry: 1,
    queryFn: () => fetchLastOtherReview(historyOwnerId!, dayId),
  });
  const readiness = useMemo<Readiness>(
    () => readinessFromReview(lastReview),
    [lastReview],
  );

  // Exact rep-max PR baselines: best historical set per rep count (1–12) for
  // every row, computed locally from the SAME batched history query as
  // Last Time (no extra DB round-trips). The current session is excluded so
  // today's sets never become their own baseline.
  const repMaxBestsByRow = useMemo(() => {
    const map = new Map<string, Map<number, PreviousLiftLog>>();
    for (const identity of previousLiftIdentities) {
      const bests = computeRepMaxBests(identity, previousLiftLogs, currentHistorySessionKey);
      if (bests.size > 0) map.set(identity.rowId, bests);
    }
    return map;
  }, [previousLiftIdentities, previousLiftLogs, currentHistorySessionKey]);

  const assistedBestsByRow = useMemo(() => {
    const map = new Map<string, Map<number, PreviousLiftLog>>();
    for (const identity of previousLiftIdentities) {
      const bests = computeAssistedBests(identity, previousLiftLogs, currentHistorySessionKey);
      if (bests.size > 0) map.set(identity.rowId, bests);
    }
    return map;
  }, [previousLiftIdentities, previousLiftLogs, currentHistorySessionKey]);

  // ── Cross-device real-time sync ──────────────────────────────────────────
  // Subscribe to Supabase Realtime for pl_row_results so that when a set is
  // saved on one device (e.g. iPad) every other device (e.g. iPhone) gets an
  // instant cache invalidation and re-fetches the latest results within ~1 s.
  const rowIds = useMemo(() => (rows as any[]).map((r: any) => r.id as string), [rows]);
  useEffect(() => {
    if (!secondaryHydrationReady || !client?.id || rowIds.length === 0) return;
    const channelName = `workout-results:${dayId}:${client.id}`;
    const channel = listenChannel(channelName)
      .on(
        // @ts-ignore — "postgres_changes" is a valid Realtime event type
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "pl_row_results",
          filter: `client_id=eq.${client.id}`,
        },
        (payload: any) => {
          // Only invalidate when the changed row belongs to this workout day.
          const changedRowId: string | undefined =
            payload?.new?.row_id ?? payload?.old?.row_id;
          if (isOwnResultEcho(payload?.new)) return;
          if (!changedRowId || rowIds.includes(changedRowId)) {
            qc.invalidateQueries({ queryKey: ["pl-day-results", dayId] });
          }
        }
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secondaryHydrationReady, client?.id, dayId, rowIds.join(","), qc]);
  // ────────────────────────────────────────────────────────────────────────

  // A set video's bar speed read on this device: the server puts it on the
  // set (set_video_analysis_save), so read the sets again to show it.
  useEffect(() => {
    const on = () => void qc.invalidateQueries({ queryKey: ["pl-day-results"] });
    window.addEventListener(LIFT_ANALYSIS_CHANGED, on);
    return () => window.removeEventListener(LIFT_ANALYSIS_CHANGED, on);
  }, [qc]);

  // ── Member real-time multi-device sync ──────────────────────────────────
  // Mirror the client realtime channel for member workouts: when a member
  // saves a set on one device, every other device viewing the same workout
  // refetches `listRowResults` + completion within ~1s. Filtered by
  // enrollment_id, scoped to the active (week, day) tuple.
  const memberRealtimeCtx = (() => {
    if (adapter?.kind !== "member" || !adapter.ref.enrollmentId) return null;
    const [w, d] = dayId.split(":");
    const weekIndex = Number(w);
    const dayIndex = Number(d);
    if (!Number.isFinite(weekIndex) || !Number.isFinite(dayIndex)) return null;
    return { enrollmentId: adapter.ref.enrollmentId, weekIndex, dayIndex };
  })();
  useEffect(() => {
    if (!secondaryHydrationReady || !memberRealtimeCtx) return;
    const { enrollmentId, weekIndex, dayIndex } = memberRealtimeCtx;
    const channel = listenChannel(`member-workout:${enrollmentId}:${weekIndex}:${dayIndex}`)
      .on(
        // @ts-ignore — "postgres_changes" is a valid Realtime event type
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "member_set_logs",
          filter: `enrollment_id=eq.${enrollmentId}`,
        },
        (payload: any) => {
          const w = payload?.new?.week_index ?? payload?.old?.week_index;
          const d = payload?.new?.day_index ?? payload?.old?.day_index;
          if (w === weekIndex && d === dayIndex) {
            qc.invalidateQueries({ queryKey: ["pl-day-results", dayId] });
          }
        },
      )
      .on(
        // @ts-ignore
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "member_workout_completions",
          filter: `enrollment_id=eq.${enrollmentId}`,
        },
        (payload: any) => {
          const w = payload?.new?.week_index ?? payload?.old?.week_index;
          const d = payload?.new?.day_index ?? payload?.old?.day_index;
          if (w === weekIndex && d === dayIndex) {
            qc.invalidateQueries({ queryKey: ["pl-day-completion", dayId] });
            qc.invalidateQueries({ queryKey: ["m-completions", enrollmentId] });
          }
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secondaryHydrationReady, memberRealtimeCtx?.enrollmentId, memberRealtimeCtx?.weekIndex, memberRealtimeCtx?.dayIndex, dayId, qc]);
  // ────────────────────────────────────────────────────────────────────────

  // Slice 3 client fail-safe. A row "is unsupported" when it carries
  // any non-Straight block, or more than one block — i.e. anything the
  // legacy logger would otherwise mis-render or silently flatten. The
  // server-side activation guard prevents this state from reaching a
  // client-visible program under normal flow; the fail-safe exists for
  // exactly the rare scenario where a row slipped through (e.g. logger
  // toggled on, then a program containing unsupported blocks is opened
  // while the toggle is off again).
  const rowBlockSummariesFn = useServerFn(getRowBlockSummariesFn);
  const startWorkoutSrv = useServerFn(startWorkoutFn);
  const saveDraftSrv = useServerFn(saveDraftFn);
  const completeWorkoutSrv = useServerFn(completeWorkoutFn);
  const syncFinishedSrv = useServerFn(syncFinishedWorkoutFn);
  const { data: unsupportedRows = {} } = useQuery<Record<string, boolean>>({
    queryKey: ["pl-day-row-block-summaries", dayId, (rows as any[]).map((r) => r.id).sort().join(",")],
    enabled: secondaryHydrationReady && (rows as any[]).length > 0,
    queryFn: async () => {
      const rowIds = (rows as any[]).map((r) => r.id);
      if (!rowIds.length) return {} as Record<string, boolean>;
      const summary = await rowBlockSummariesFn({ data: { rowIds } });
      // Best-effort client diagnosis log: any unsupported row reaching
      // a client is an error condition that admin needs to see.
      const bad = Object.entries(summary as Record<string, boolean>)
        .filter(([, v]) => v)
        .map(([k]) => k);
      if (bad.length) {
        // eslint-disable-next-line no-console
        console.warn("[pl-block-failsafe] Unsupported block rows in this workout", {
          dayId,
          rowIds: bad,
        });
      }
      return summary;
    },
  });

  const { data: completion, isPending: completionPending } = useQuery({
    queryKey: ["pl-day-completion", dayId, client?.id, adapter?.kind ?? null, scheduledWorkoutId],
    enabled: !!client?.id,
    // Completion state is critical — always fetch fresh to prevent stuck UI states
    // where the workout appears both completed and incomplete simultaneously.
    staleTime: 0,
    initialData: client?.id ? cachedInitialData<any>(cacheScope, completionCacheKey(client.id)) : undefined,
    initialDataUpdatedAt: () => (client?.id ? cachedUpdatedAt(cacheScope, completionCacheKey(client.id)) : undefined),
    queryFn: async () => {
      const c = adapter
        ? await adapter.getDayCompletionRaw(dayId)
        : await (async () => {
            const { data, error } = await sb.from("pl_day_completions").select("*").eq("day_id", dayId).eq("client_id", client!.id).maybeSingle();
            // A failed read must never read as "not finished", or be saved over the good offline copy.
            if (error) throw error;
            return data;
          })();
      writePlanCache(cacheScope, completionCacheKey(client!.id), c);
      return c;
    },
  });
  const strengthRefs = useMemo(
    () => strengthRefsAsOf(strengthInputs, strengthDayFor((completion as any)?.completed_at ?? null)),
    [strengthInputs, (completion as any)?.completed_at],
  );

  // Exercise notes for this day
  const { data: exerciseNotes = [], isLoading: notesLoading } = useQuery({
    queryKey: ["pl-day-exercise-notes", dayId, client?.id, adapter?.kind ?? null],
    enabled: secondaryHydrationReady && !!client?.id,
    staleTime: 60_000,
    queryFn: async () =>
      adapter
        ? await adapter.listExerciseNotesRaw(dayId)
        : await (async () => {
            const { data, error } = await sb.from("pl_exercise_notes").select("*").eq("client_id", client!.id).eq("day_id", dayId);
            if (error) throw error;
            return data ?? [];
          })(),
  });

  // Existing review (pl_workout_feedback) for the post-completion actions card.
  // Scoped by client + day; one row per (client, day) thanks to the Phase 1 unique constraint.
  const { data: existingReview } = useQuery({
    queryKey: ["pl-workout-feedback", dayId, client?.id, adapter?.kind ?? null],
    enabled: secondaryHydrationReady && !!client?.id && !!completion?.id,
    staleTime: 60_000,
    queryFn: async () => {
      if (adapter) {
        return (await adapter.getWorkoutFeedbackRaw(dayId)) as any;
      }
      const { data } = await sb
        .from("pl_workout_feedback")
        .select("*")
        .eq("day_id", dayId)
        .eq("client_id", client!.id)
        .maybeSingle();
      return data as any;
    },
  });
  const notesByRowId = useMemo(() => {
    const m = new Map<string, any>();
    for (const n of exerciseNotes as any[]) if (n.row_id) m.set(n.row_id, n);
    return m;
  }, [exerciseNotes]);

  // Derive ordered purpose labels (Primary/Secondary/.../Assistance) for the day.
  const purposeLabels = useMemo(
    () => derivePurposeLabels(rows as any[], (r: any) => (r.exercises as ExerciseMeta | null) ?? null),
    [rows],
  );
  const purposeLabelById = useMemo(() => {
    const m = new Map<string, string>();
    (rows as any[]).forEach((r, i) => m.set(r.id, purposeLabels[i]));
    return m;
  }, [rows, purposeLabels]);

  // Opening or previewing a workout is read-only. Lifecycle state is created
  // only after a meaningful athlete action through markInProgress() below, or
  // immediately before the explicit Finish Workout action. This prevents route
  // navigation, future-workout previews, history, deep links, and Client POV
  // views from creating an in-progress completion shell.

  // Mark in_progress when any meaningful entry occurs
  const markInProgress = async () => {
    if (!client?.id) return;
    // Same POV safety as startWorkout above — coach/admin reviewing a
    // client's workout must not flip the client's in_progress timestamp.
    if (isImpersonating) return;
    if (completion?.in_progress_at) return;
    try {
      const isMember = adapter?.kind === "member";
      const memberRef = isMember ? (adapter?.ref as any) : null;
      const startData = isMember && memberRef?.enrollmentId
        ? { kind: "member" as const, enrollmentId: memberRef.enrollmentId, weekIndex: Number(dayId.split(":")[0]), dayIndex: Number(dayId.split(":")[1]) }
        : { kind: "client" as const, dayId, scheduledWorkoutId };
      await startWorkoutSrv({ data: startData });
      qc.invalidateQueries({ queryKey: ["pl-day-completion", dayId] });
      if (isMember) qc.invalidateQueries({ queryKey: ["member-workout-completion"] });
    } catch (err) {
      console.warn("markInProgress failed", err);
    }
  };

  // Heartbeat: persist activity timestamps to localStorage while the
  // workout is in-flight so the final active_duration_seconds reflects
  // real engaged time and survives a mid-workout refresh.
  const heartbeatEnabled = !!completion?.id && !completion?.completed_at && !readonly && !isImpersonating;

  // NOTE: opening the page is browsing, not training — the Workout Session
  // clock is started explicitly (Start control) or auto-started on the first
  // meaningful logging action via `beginSessionOnAction()` below.
  const beginSessionOnAction = useCallback(() => {
    if (readonly || isImpersonating) return;
    if (completion?.completed_at) return;
    beginWorkoutSession(clockScope);
  }, [clockScope, readonly, isImpersonating, completion?.completed_at]);

  // Ping shape depends on the mounted adapter: members address workouts by
  // (enrollmentId, weekIndex, dayIndex) tuples (the member adapter encodes
  // these into the `"week:day"` dayId), so the heartbeat must report the
  // tuple — there's no `pl_day_completions` row to key by on the member
  // side. Falls back to the legacy client ping when no member adapter is
  // mounted, keeping the portal route byte-identical.
  const heartbeatPing = (() => {
    if (adapter?.kind === "member" && adapter.ref.enrollmentId) {
      const [w, d] = dayId.split(":");
      const weekIndex = Number(w);
      const dayIndex = Number(d);
      if (Number.isFinite(weekIndex) && Number.isFinite(dayIndex)) {
        return {
          kind: "member" as const,
          enrollmentId: adapter.ref.enrollmentId,
          weekIndex,
          dayIndex,
        };
      }
    }
    return { kind: "client" as const, dayId, scheduledWorkoutId };
  })();
  useWorkoutHeartbeat(
    heartbeatEnabled
      ? { enabled: true, completionId: completion!.id, ping: heartbeatPing }
      : { enabled: false },
  );

  const [notes, setNotes] = useState("");
  const [actualMin, setActualMin] = useState<string>("");

  // Weight unit preference: client choice persists to clients.preferred_weight_unit.
  // Falls back to the builder's load_kg/load_lb shape (kg if any row has load_kg).
  const builderDefaultUnit: "kg" | "lb" = useMemo(() => {
    const r = (rows as any[]).find((x) => x.load_kg || x.load_lb);
    if (r?.load_lb && !r?.load_kg) return "lb";
    return "kg";
  }, [rows]);
  const [unit, setUnit] = useState<"kg" | "lb">("kg");
  const [unitHydrated, setUnitHydrated] = useState(false);
  useEffect(() => {
    if (unitHydrated) return;
    const pref = (client as any)?.preferred_weight_unit as "kg" | "lb" | undefined;
    setUnit(pref ?? builderDefaultUnit);
    setUnitHydrated(true);
  }, [client, builderDefaultUnit, unitHydrated]);

  // ----------------------------------------------------------------
  // Per-exercise unit overrides (client preference + history detection)
  // ----------------------------------------------------------------
  const exerciseIds = useMemo(
    () => Array.from(new Set((rows as any[]).map((r) => r.exercises?.id ?? r.exercise_id).filter(Boolean) as string[])),
    [rows],
  );

  // Every read that decides a card's unit is kept for a day (UNIT_CACHE_MS, the
  // copy the app saves on the phone), so the next open paints in the right unit
  // instead of flipping once the logs arrive.
  const { data: prefRows = [] } = useQuery({
    queryKey: ["client-exercise-unit-prefs", adapter?.kind ?? "client", client?.id, exerciseIds.join(",")],
    enabled: secondaryHydrationReady && !!client?.id && exerciseIds.length > 0,
    staleTime: 60_000,
    gcTime: UNIT_CACHE_MS,
    queryFn: async () => {
      // Route through the adapter so the member adapter can read its own
      // member_exercise_unit_prefs table (parity with client side).
      if (adapter) {
        const list = await adapter.listUnitPrefs(exerciseIds);
        return list.map((p) => ({ exercise_id: p.exerciseId, unit: p.unit }));
      }
      return (
        (await sb.from("client_exercise_unit_prefs").select("exercise_id, unit").eq("client_id", client!.id).in("exercise_id", exerciseIds)).data ?? []
      );
    },
  });

  // The newest loaded sets of each exercise in this workout (a set with no
  // weight took whatever unit the card showed, so it says nothing). Enough rows
  // that a lift trained a few weeks back isn't crowded out by today's others.
  const { data: historyRows = [] } = useQuery({
    queryKey: ["client-exercise-unit-history", client?.id, exerciseIds.join(",")],
    enabled: secondaryHydrationReady && !!client?.id && exerciseIds.length > 0,
    staleTime: 5 * 60_000,
    gcTime: UNIT_CACHE_MS,
    queryFn: async () => (await sb
      .from("pl_row_results")
      .select("actual_load_unit, actual_load, pl_exercise_rows!inner(exercise_id)")
      .eq("client_id", client!.id)
      .in("pl_exercise_rows.exercise_id", exerciseIds)
      .not("actual_load_unit", "is", null)
      .gt("actual_load", 0)
      .order("created_at", { ascending: false })
      .limit(400)).data ?? [],
  });

  // The athlete's latest loaded logs of anything: the unit they use for squat /
  // bench / deadlift across every variation, and the unit nearly everything
  // they log is in (their habit), so a lift they've never logged opens in it.
  // Read on every workout, accessory days included (see resolveWorkoutRowUnits).
  const { data: familyHistoryRows, isSuccess: familyHistoryLoaded } = useQuery({
    queryKey: ["client-lift-family-unit-history", client?.id],
    enabled: secondaryHydrationReady && !!client?.id,
    staleTime: 5 * 60_000,
    gcTime: UNIT_CACHE_MS,
    queryFn: async () => (await sb
      .from("pl_row_results")
      .select("actual_load_unit, actual_load, pl_exercise_rows(exercises(movement_family))")
      .eq("client_id", client!.id)
      .not("actual_load_unit", "is", null)
      .gt("actual_load", 0)
      .order("created_at", { ascending: false })
      .limit(150)).data ?? [],
  });
  // The habit as last read on this phone, so the first paint of a workout
  // already shows it while the logs load.
  const habitHint = useMemo(() => readUnitHabitHint(client?.id), [client?.id]);
  useEffect(() => {
    if (!familyHistoryLoaded || !client?.id) return;
    writeUnitHabitHint(client.id, athleteHabitUnit(familyHistoryRows as any[]));
  }, [familyHistoryLoaded, familyHistoryRows, client?.id]);

  // Map exercise_id -> resolved unit, recomputed when inputs change.
  const [unitOverrides, setUnitOverrides] = useState<Record<string, WUnit>>({});
  // One unit per exercise per workout — see resolveWorkoutRowUnits.
  const resolvedUnitMap = useMemo(
    () => resolveWorkoutRowUnits({
      rows: rows as any[],
      prefRows: prefRows as any[],
      historyRows: historyRows as any[],
      familyHistoryRows: familyHistoryLoaded ? (familyHistoryRows as any[]) : undefined,
      habitHint,
      // The account's unit, only once confirmed: used when the logs show no habit (see resolveWorkoutRowUnits).
      athleteChosenUnit: (client as any)?.weight_unit_confirmed_at ? (client as any)?.preferred_weight_unit ?? null : null,
      overrides: unitOverrides,
    }),
    [rows, prefRows, historyRows, familyHistoryRows, familyHistoryLoaded, habitHint, unitOverrides, (client as any)?.preferred_weight_unit, (client as any)?.weight_unit_confirmed_at],
  );

  const setExerciseUnit = async (exerciseId: string | null, rowId: string, next: WUnit, opts?: { relabel?: boolean }) => {
    const rowKey = `row:${rowId}`;
    const key = exerciseId ? `exercise:${exerciseId}` : rowKey;
    const previousOverride = unitOverrides[key];
    const prevUnit = resolvedUnitMap[rowKey] ?? unit;

    // One optimistic override per exercise so top sets/backoffs stay in sync.
    setUnitOverrides((m) => ({ ...m, [key]: next }));

    if (client?.id && exerciseId) {
      try {
        if (adapter) await adapter.saveExerciseUnitPref({ exerciseId, unit: next });
        else await saveExerciseUnitPref(client.id, exerciseId, next);
      } catch {
        setUnitOverrides((m) => {
          const copy = { ...m };
          if (previousOverride === "kg" || previousOverride === "lb") copy[key] = previousOverride;
          else delete copy[key];
          return copy;
        });
        toast.error("Could not save the exercise unit — try again");
        return;
      }
      await qc.invalidateQueries({ queryKey: ["client-exercise-unit-prefs"] });
    }

    const restorePreviousUnit = async () => {
      setUnitOverrides((m) => ({ ...m, [key]: prevUnit }));
      if (client?.id && exerciseId) {
        try {
          if (adapter) await adapter.saveExerciseUnitPref({ exerciseId, unit: prevUnit });
          else await saveExerciseUnitPref(client.id, exerciseId, prevUnit);
          await qc.invalidateQueries({ queryKey: ["client-exercise-unit-prefs"] });
        } catch {
          toast.error("Could not restore the previous exercise unit");
        }
      }
    };
    // Undo lives on the confirmation itself — right where the change happened.
    // Weights kept as typed ("They were lb") go back the same way: the numbers
    // stay and only their unit returns (unit-relabel.ts).
    toast.success(opts?.relabel ? `Kept your numbers, now in ${next}` : `Now in ${next} for this exercise`, {
      duration: 5000,
      action: {
        label: "Undo",
        onClick: () => {
          if (opts?.relabel) markRelabel(prevUnit);
          else clearRelabel();
          void restorePreviousUnit();
        },
      },
    });
  };

  // "Try live suggestions" — shown on the first card that can suggest, once
  // per app load, until the athlete turns suggestions on once (tried state is
  // server-side, so it never nags on another device). Never in coach preview.
  const [showSuggestions] = useShowLoadSuggestions();
  const suggestUserId = !isImpersonating ? authUser?.id ?? null : null;
  const { data: suggestionsTried = true } = useQuery({
    queryKey: ["feature-seen", LOAD_SUGGESTIONS_TRIED_KEY, suggestUserId],
    enabled: !!suggestUserId,
    staleTime: Infinity,
    retry: 1,
    queryFn: () => hasSeenFeature(suggestUserId!, LOAD_SUGGESTIONS_TRIED_KEY),
  });
  useEffect(() => {
    if (!showSuggestions || !suggestUserId || suggestionsTried !== false) return;
    qc.setQueryData(["feature-seen", LOAD_SUGGESTIONS_TRIED_KEY, suggestUserId], true);
    void markFeatureSeen(suggestUserId, LOAD_SUGGESTIONS_TRIED_KEY);
  }, [showSuggestions, suggestUserId, suggestionsTried, qc]);
  const [suggestNudgeHidden, setSuggestNudgeHidden] = useState(suggestionsNudgeDismissed);
  const [suggestEligible, setSuggestEligible] = useState<string[]>([]);
  const reportSuggestEligible = useCallback((rowId: string, eligible: boolean) => {
    setSuggestEligible((prev) => {
      const has = prev.includes(rowId);
      if (eligible === has) return prev;
      return eligible ? [...prev, rowId] : prev.filter((id) => id !== rowId);
    });
  }, []);
  const suggestNudgeRowId =
    suggestUserId && suggestionsTried === false && !showSuggestions && !suggestNudgeHidden && !completion?.completed_at
      ? ((rows as any[]).find((r) => suggestEligible.includes(r.id))?.id ?? null)
      : null;
  const hideSuggestNudge = useCallback(() => {
    dismissSuggestionsNudgeForNow();
    setSuggestNudgeHidden(true);
  }, []);

  const unitForRow = (r: any): WUnit => {
    return resolvedUnitMap[`row:${r.id}`] ?? unit;
  };

  // A back-off's % only follows a top set of the same exercise: after a swap
  // of either one it reads as plain RPE (backoff-basis.ts).
  const viewRows = useMemo(
    () => new Map((rows as any[]).map((r) => [r.id as string, withLivePercent(r, rows as any[])])),
    [rows],
  );

  // A back-off at a % of today's top set follows the top set they LOGGED (its
  // number tapped, or its numbers typed in): never a weight only filled in from
  // Suggested and not lifted yet, which would plan the back-offs off a guess.
  // Resolve the nearest matching exercise above this row and feed its heaviest
  // logged load into the back-off card.
  const topSetBasisForRow = (r: any, rowIndex: number): TopSetBasis | null =>
    topSetBasisFor(r, rowIndex, rows as any[], results as any[]);

  // Story view: one exercise at a time, full screen (workout-story.tsx). The
  // account's saved choice opens it; it's the list's own cards laid out side by
  // side, so switching view never remounts a card or drops what's typed in it.
  const { view: savedView, setView: saveWorkoutView, tried: focusTried, known: focusKnown, noteIntro, tipsSeen: focusTipsSeen, markTipsSeen, loggingTipsSeen, markLoggingTipsSeen } = useWorkoutView();
  // How Focus works: by itself once per account (the first time in Focus), and from its ? any time.
  const [focusTipsOpen, setFocusTipsOpen] = useState(false);
  // "Fastest way to log" (quick-log-tips.tsx): by itself once per account, the
  // first time they log their own workout, and from "Log faster" any time.
  const [quickLogOpen, setQuickLogOpen] = useState(false);
  // it showed on this visit: the Focus invite waits for another visit (one intro at a time)
  const [quickLogShownHere, setQuickLogShownHere] = useState(false);
  const quickLogVideo = useEntitlement("lift_review") && adapter?.kind !== "member";
  const [storyOpen, setStoryOpen] = useState(false);
  // Without view transitions: "in" story view's cards rising in, "back" the list fading in after it
  const [storyAnim, setStoryAnim] = useState<"in" | "back" | null>(null);
  // Which exercise Focus is on. A ref, not state: the bars (StoryChrome) track
  // the swipe themselves, so swiping never re-renders the whole logger.
  const storyRowRef = useRef<string | null>(null);
  const storyListRef = useRef<HTMLDivElement | null>(null);
  // the slide to land on when it opens / the exercise to land on in the list when it closes
  const storyReturnRef = useRef<string | null>(null);
  const listInteractionRef = useRef<string | null>(null);
  // Focus lands here when this exercise appears (one just put back with Undo / Restore)
  const storyLandRowRef = useRef<string | null>(null);
  // the workout the saved choice was already applied to (it opens story view once per workout)
  const storyAutoDayRef = useRef<string | null>(null);
  const storyTimerRef = useRef<number | undefined>(undefined);
  // every set logged, per exercise (written each render from statusSummary)
  const storyDoneRef = useRef<ReadonlySet<string>>(new Set());
  // The exercise logger is isolated by WorkoutLoadBoundary while Finish Workout
  // renders outside that boundary. Track a caught body error at this level so a
  // fatal logger failure can never leave completion actionable by mistake.
  const [workoutBodyError, setWorkoutBodyError] = useState(false);
  useEffect(() => {
    setWorkoutBodyError(false);
  }, [dayId]);
  
  useLayoutEffect(() => {
    if (!storyOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [storyOpen]);

  // Restore any unsynced draft for this workout's notes/duration before render.
  const draftKey = client?.id ? `workout:${dayId}:${client.id}:meta` : null;
  const [draftHydrated, setDraftHydrated] = useState(false);
  useEffect(() => {
    if (!draftKey || draftHydrated) return;
    const draft = readLocalDraft<{ notes: string; actualMin: string }>(draftKey);
    if (draft?.value) {
      if (draft.value.notes) setNotes(draft.value.notes);
      if (draft.value.actualMin) setActualMin(draft.value.actualMin);
      toast.info("Restored unsaved workout notes");
    }
    setDraftHydrated(true);
  }, [draftKey, draftHydrated]);

  // After local-draft hydration, seed notes/actualMin from the saved completion
  // when the field is still empty. Without this, editing a past completed
  // workout's notes would autosave `actual_duration_min: null` and clobber the
  // previously-saved duration (and vice-versa).
  const [completionHydrated, setCompletionHydrated] = useState(false);
  useEffect(() => {
    if (!draftHydrated || completionHydrated) return;
    if (completion === undefined) return; // query still loading
    if (completion) {
      setNotes((prev) => (prev.length === 0 && completion.client_notes ? String(completion.client_notes) : prev));
      setActualMin((prev) => (prev.length === 0 && completion.actual_duration_min != null ? String(completion.actual_duration_min) : prev));
    }
    setCompletionHydrated(true);
  }, [draftHydrated, completionHydrated, completion]);

  // The Session time sheet edits a finished workout's length server-side.
  // Mirror it here, or the next notes autosave writes the old length back.
  const serverDurationMin = completion?.completed_at ? completion?.actual_duration_min ?? null : null;
  useEffect(() => {
    if (!completionHydrated || serverDurationMin == null) return;
    setActualMin(String(serverDurationMin));
  }, [completionHydrated, serverDurationMin]);

  // Autosave workout-level notes + actual minutes into pl_day_completions (draft state — does NOT set completed_at).
  const metaSave = useAutosave({
    key: draftKey,
    value: { notes, actualMin },
    delay: 1000,
    // Only autosave once both local-draft and server-completion hydration
    // have run AND the current value actually differs from what's persisted
    // on the completion row. Without this, opening a completed workout
    // hydrates the fields from the server and then immediately re-saves
    // the same values back — producing a constant "Saving…/Saved" flicker.
    enabled:
      !!client?.id &&
      draftHydrated &&
      completionHydrated &&
      (
        notes !== (completion?.client_notes ?? "") ||
        actualMin !== (completion?.actual_duration_min != null ? String(completion.actual_duration_min) : "")
      ),
    onPermanentFailure: ({ value, hidden }) => {
      if (!client?.id) return;
      enqueueOfflineWrite({
        id: `portal_meta:${dayId}:${client.id}`,
        label: "Workout notes",
        // the app was only put away: this screen's own save gets the first go
        notBefore: hidden ? Date.now() + HIDDEN_QUEUE_GRACE_MS : undefined,
        handlerKey: "portal_table_upsert",
        payload: {
          table: "pl_day_completions",
          id: completion?.id ?? null,
          payload: {
            day_id: dayId,
            client_id: client.id,
            scheduled_workout_id: scheduledWorkoutId,
            client_notes: value.notes || null,
            actual_duration_min: value.actualMin ? parseInt(value.actualMin) : null,
          },
        },
      });
    },
    onSave: async ({ notes, actualMin }) => {
      if (!client?.id) return;
      await saveDraftSrv({
        data: {
          kind: "client",
          dayId,
          scheduledWorkoutId,
          clientNotes: notes || null,
          actualDurationMin: actualMin ? parseInt(actualMin) : null,
          actAsClientId: isImpersonating && client?.id ? client.id : null,
        } as any,
      });
      supersedeOfflineWrite(`portal_meta:${dayId}:${client.id}`);
      if (!completion) qc.invalidateQueries({ queryKey: ["pl-day-completion", dayId] });
    },
  });

  // Defer PWA updates while the workout has unsaved meta (notes / actual minutes).
  // No beforeunload prompt — set rows persist via their own autosaves and would
  // otherwise nag every time the member taps away from the page.
  useUnsavedWarning(
    metaSave.state === "saving" || metaSave.state === "offline" || metaSave.state === "error",
    { warnOnUnload: false },
  );

  // A set saved from this screen on this visit (keyed to the workout): a coach
  // viewing as a client only gets the finish review after logging here.
  const promptKey = `${dayId}:${scheduledWorkoutId ?? "legacy"}`;
  const [loggedHereFor, setLoggedHereFor] = useState<string | null>(null);
  const loggedHere = loggedHereFor === promptKey;
  const refresh = () => {
    setLoggedHereFor(promptKey);
    // A set save refetches the day's results itself just before calling this;
    // don't fetch them a second time.
    const resultsAge = Math.min(
      ...qc.getQueryCache().findAll({ queryKey: ["pl-day-results", dayId] }).map((q) => Date.now() - q.state.dataUpdatedAt),
    );
    if (!(resultsAge < 1500)) qc.invalidateQueries({ queryKey: ["pl-day-results", dayId] });
    // Starting the session is the only change a set makes to the completion row.
    if (!completion?.in_progress_at) qc.invalidateQueries({ queryKey: ["pl-day-completion", dayId] });
    // LAST TIME and the PR checks leave out this session, so a new set can't
    // change them: mark them stale (fresh on the next open) instead of
    // re-downloading the whole lift history after every set.
    qc.invalidateQueries({ queryKey: ["workout-previous-lifts"], refetchType: "none" });
    // The History sheet only refetches while it's open.
    qc.invalidateQueries({ queryKey: ["exercise-history"] });
    beginSessionOnAction();
    markInProgress();
  };
  // The day's cardio, logged before, during or after the lifting (or later
  // that day): its sets save like any other, but never start the workout, its
  // clock or "in progress" (workout-cardio.ts). The Workouts card shows it done.
  // Every screen that says whether the day's cardio is done hears it now: the
  // Workouts card and Home (the cached list, set in place, then read again on
  // their next open), the card's own day read, and Nutrition's status line and
  // the cardio card (the plan's completion, which the database writes as the
  // set saves).
  const refreshCardio = async () => {
    await qc.invalidateQueries({ queryKey: ["pl-day-results", dayId] });
    const cardio = (rows as any[]).find((r) => isPlanCardioRow(r));
    const latest = qc.getQueryData<any[]>(resultsQueryKey);
    if (cardio && Array.isArray(latest)) {
      const done = cardioRowDone(cardio.id, latest);
      qc.setQueriesData({ queryKey: ["my-workouts"] }, (old: unknown) => withCardioDone(old, dayId, done));
      qc.setQueriesData({ queryKey: ["workout-progress", dayId] }, (old: unknown) =>
        old && typeof old === "object" ? { ...(old as object), cardioDone: done } : old,
      );
    }
    void qc.invalidateQueries({ queryKey: ["my-workouts"], refetchType: "none" });
    void qc.invalidateQueries({ queryKey: ["workout-progress", dayId], refetchType: "none" });
    void qc.invalidateQueries({ queryKey: ["exercise-history"] });
    void qc.invalidateQueries({
      predicate: (q) => {
        const k = String(q.queryKey[0] ?? "");
        return k === "workout-cardio-status" || k.startsWith("cardio-completion") || k.startsWith("cardio-analytics") || k.startsWith("cardio-compliance") || k === "client-cardio-resolved" || k === "cal-client-cardio";
      },
    });
  };


  // The completed workout’s recap and its optional details sheet.
  const navigate = useNavigate();
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [finishStoryOpen, setFinishStoryOpen] = useState(false);
  const [finishOffline, setFinishOffline] = useState(false);
  const [savedCompletionId, setSavedCompletionId] = useState<string | null>(null);
  const finishingRef = useRef(false);
  const finishSavedRef = useRef(false);
  const leagueBefore = useRef<LeagueBefore | null>(null);
  const strengthBefore = useRef<{ audience: LeagueBefore["audience"]; rows: StrengthRow[] } | null>(null);
  const [lastSummary, setLastSummary] = useState<WorkoutSummary | null>(null);
  const [lastSessionRating, setLastSessionRating] = useState<number | null>(null);
  // Snapshot the authoritative local session clock at finish. The completion
  // query can still contain an older draft duration for a render or two, and
  // the local timer is cleared immediately after persistence. Keeping this
  // value prevents the celebration screen from showing that stale draft.
  const [lastFinishedDurationMin, setLastFinishedDurationMin] = useState<number | null>(null);

  // ── Celebration screen inputs: session PRs + prescribed-cardio status ────
  const summaryDisplayUnit: "kg" | "lb" =
    ((client as any)?.preferred_weight_unit === "kg" ? "kg" : "lb");
  // the unit each logged set was typed in: a record on the recap reads in it, never relabelled
  const setUnitOf = useCallback(
    (setId: string): "kg" | "lb" | null => {
      const r = (results as any[]).find((x) => x?.id === setId);
      const u = r?.entered_unit ?? r?.actual_load_unit;
      return u === "kg" || u === "lb" ? u : null;
    },
    [results],
  );
  const sessionPRs = useMemo(
    () =>
      collectSessionPRs(
        rows as any[],
        results as any[],
        repMaxBestsByRow,
        assistedBestsByRow,
        summaryDisplayUnit,
      ),
    [rows, results, repMaxBestsByRow, assistedBestsByRow, summaryDisplayUnit],
  );
  // Server-side records (ATPR / PROGRAM PR / BLOCK PR + tonnage). Re-derived
  // from the logged sets whenever a set is saved, corrected or removed.
  const resultsVersion = useMemo(() => {
    const done = (results as any[]).filter((r) => r.completed_at);
    return `${done.length}:${done.reduce((m, r) => (String(r.updated_at ?? r.completed_at) > m ? String(r.updated_at ?? r.completed_at) : m), "")}:${done.reduce((sum, r) => sum + (Number(r.normalized_kg) || 0) * (Number(r.actual_reps) || 0), 0).toFixed(1)}`;
  }, [results]);
  const isClientWorkout = adapter?.kind !== "member" && !!client?.id;
  const recapRecovery = /\b(deload|recovery|taper|rehab)\b/i.test([day?.title, day?.focus, week?.label, week?.phase, block?.name, block?.training_focus].filter(Boolean).join(" "));
  const recapDiscovery = useMemo(() => {
    if (!summaryOpen || recapRecovery) return null;
    const finishedAt = Date.parse(completion?.completed_at ?? "");
    const prior = Number.isFinite(finishedAt)
      ? selectPreviousLifts(previousLiftIdentities, previousLiftLogs.filter((log) =>
        !!log.occurredAt && Date.parse(log.occurredAt) < finishedAt), currentHistorySessionKey)
      : previousLiftByRow;
    return recapTrainingDiscovery(results as Parameters<typeof recapTrainingDiscovery>[0], prior, week?.phase);
  }, [summaryOpen, recapRecovery, completion?.completed_at, previousLiftIdentities, previousLiftLogs,
    currentHistorySessionKey, previousLiftByRow, results, week?.phase]);
  // Edit workout (the Workouts card's ⋯, the recap's pencil): the finished
  // card says it's being edited, with Done, until they leave.
  const [editingFinished, setEditingFinished] = useState(search.edit === 1);
  // A finished workout's review editor and its Workout details sheet: the page's ⋯ opens both.
  const [finishedReviewOpen, setFinishedReviewOpen] = useState(false);
  const [finishedDetailsOpen, setFinishedDetailsOpen] = useState(false);
  // A finished workout edited here (Edit workout, a set fixed after Finish):
  // once the edits settle, its stored numbers, set-video captions and every
  // screen that reads logged sets catch up (use-finished-workout-sync.ts).
  const finishedSync = useFinishedWorkoutSync({
    enabled: isClientWorkout && !!completion?.completed_at && rowsLoaded && resultsLoaded && !rowsFetching && !resultsFetching,
    dayId,
    scheduledWorkoutId: scheduledWorkoutId ?? null,
    clientId: client?.id ?? null,
    rows: rows as any[],
    results: results as any[],
    sessionWeight: () => {
      const unit: "kg" | "lb" = (client as any)?.preferred_weight_unit === "kg" ? "kg" : "lb";
      const s = computeWorkoutSummary(rows as any[], results as any[], { displayUnit: unit, hasNote: false });
      return s.totalLifted > 0 ? { total: s.totalLifted, unit } : { total: null, unit: null };
    },
    syncOnLeave: editingFinished && !!completion?.completed_at,
  });
  useEffect(() => {
    if (search.edit === 1) setEditingFinished(true);
  }, [search.edit, dayId]);
  const { data: workoutRecords } = useWorkoutRecords(client?.id, scheduledWorkoutId, dayId, resultsVersion, isClientWorkout);
  // Points this workout earned — fetched fresh whenever the recap opens.
  const { data: workoutPoints } = useWorkoutPoints(client?.id, scheduledWorkoutId, dayId, isClientWorkout && summaryOpen);
  const recordsContextValue = useMemo(
    () => (isClientWorkout
      ? {
          bySetId: new Map((workoutRecords?.records ?? []).map((r) => [r.set_id, r])),
          loadBySetId: new Map((workoutRecords?.load_records ?? []).map((r) => [r.set_id, r])),
        }
      : null),
    [isClientWorkout, workoutRecords],
  );
  const cardioDateStr = workoutCardioDate(scheduledDate, completion?.completed_at);
  const cardioTargetId = (rows as any[]).find(isPlanCardioRow)?.cardio_target_id;
  const { data: cardioDayLog } = useQuery({
    queryKey: ["workout-cardio-status", client?.id, cardioDateStr, cardioTargetId ?? null],
    enabled: !!client?.id && !!cardioDateStr,
    staleTime: 30_000,
    queryFn: async () => {
      const query = (supabase as any)
        .from("cardio_completions")
        .select("completed, skipped, duration_minutes, distance, distance_unit, avg_heart_rate")
        .eq("client_id", client!.id)
        .eq("completed_date", cardioDateStr);
      if (cardioTargetId) query.eq("cardio_target_id", cardioTargetId);
      const { data } = await query.order("completed", { ascending: false }).order("updated_at", { ascending: false }).limit(1);
      return ((data ?? []) as any[])[0] ?? null;
    },
  });
  const cardioTakeaway = cardioDayLog
    ? {
        status: cardioStatus(cardioDayLog as any),
        minutes: cardioDayLog.duration_minutes,
        distance: cardioDayLog.distance,
        distanceUnit: cardioDayLog.distance_unit,
        avgHeartRate: cardioDayLog.avg_heart_rate,
      }
    : null;
  // Review links can still open the shared editor on completed workouts.
  const [autoOpenReviewAfterFinish, setAutoOpenReviewAfterFinish] = useState(false);
  const [quickFinishReviewOpen, setQuickFinishReviewOpen] = useState(false);
  // Keeps the finish-by-review sheet mounted through its close animation:
  // saving finishes the workout, and unmounting an open sheet mid-save while
  // the recap opened froze the page.
  const [quickFinishMounted, setQuickFinishMounted] = useState(false);
  useEffect(() => {
    if (quickFinishReviewOpen) setQuickFinishMounted(true);
  }, [quickFinishReviewOpen]);
  // Notifications can deep-link with ?review=1 to nudge the member to open
  // the shared review sheet on a completed workout.
  const reviewParam = search.review === 1;
  const autoOpenedReviewRef = useRef(false);
  useEffect(() => {
    if (!reviewParam) { autoOpenedReviewRef.current = false; return; }
    if (autoOpenedReviewRef.current) return;
    if (!completion?.completed_at) return;
    autoOpenedReviewRef.current = true;
    setAutoOpenReviewAfterFinish(true);
  }, [reviewParam, completion?.completed_at]);

  // ?recap=1 deep-link → open the workout score/recap dialog for an
  // already-completed workout (read-only). Reuses the same summary modal
  // shown right after submission so coaches and clients see the same view.
  const recapParam = search.recap === 1;
  const autoOpenedRecapRef = useRef(false);
  const recapFromSubmitRef = useRef(false);
  const submittedRecapOpened = useRef(false);
  const recapViewer = !isImpersonating || (adminSurface && cleoAllowed) ? authUser?.id ?? null : null;
  const openSubmittedRecap = () => {
    if (submittedRecapOpened.current) return;
    submittedRecapOpened.current = true;
    recapFromSubmitRef.current = true;
    setFinishStoryOpen(!!recapViewer && !isImpersonating && !readonly);
    setSummaryOpen(true);
  };

  // Build a summary from the current rows/results snapshot. Shared by the
  // ?recap=1 deep-link, the post-submit celebration, and the "View Score"
  // button on the completed workout page.
  const openRecapSummary = () => {
    const displayUnit: "kg" | "lb" =
      ((client as any)?.preferred_weight_unit === "kg" ? "kg" : "lb");
    const computed = computeWorkoutSummary(
      rows as any[],
      results as any[],
      {
        displayUnit,
        hasNote: !!completion?.client_notes,
      },
    );
    setLastSummary(computed);
    recapFromSubmitRef.current = false;
    setFinishStoryOpen(false);
    setSummaryOpen(true);
  };

  useEffect(() => {
    if (!recapParam) { autoOpenedRecapRef.current = false; return; }
    if (autoOpenedRecapRef.current || finishingRef.current || finishSavedRef.current) return;
    if (!completion?.completed_at) return;
    if ((rows as any[]).length === 0) return;
    autoOpenedRecapRef.current = true;
    recapFromSubmitRef.current = false;
    setFinishStoryOpen(false);
    const displayUnit: "kg" | "lb" =
      ((client as any)?.preferred_weight_unit === "kg" ? "kg" : "lb");
    const computed = computeWorkoutSummary(
      rows as any[],
      results as any[],
      {
        displayUnit,
        hasNote: !!completion?.client_notes,
      },
    );
    setLastSummary(computed);
    setSummaryOpen(true);
  }, [recapParam, completion?.completed_at, completion?.client_notes, rows, results, client]);

  // NOTE: useBodyScrollLock was removed here.
  // ROOT CAUSE FIX 2026-06-26: useBodyScrollLock applies position:fixed to the
  // body which conflicts with Radix's own scroll management on Sheet/Dialog
  // components. When a second Radix overlay (e.g. ExerciseHistorySheet) opens
  // while the body is already position:fixed, Radix's cleanup on close leaves
  // the body in an inconsistent state — pointer-events frozen, page unresponsive.
  // Radix Sheet and Dialog components already manage their own scroll locking
  // internally. The manual lock is redundant and causes the freeze bug.
  // void completeOpen; // keep reference to avoid lint warning

  const refreshNotes = () => {
    qc.invalidateQueries({ queryKey: ["pl-day-exercise-notes", dayId] });
    qc.invalidateQueries({ queryKey: ["client-exercise-notes", client?.id] });
    beginSessionOnAction();
    markInProgress();
  };


  const reviewedFinish = useRef<ReturnType<typeof prepareFinishWorkout>>(null);

  // Capture the same finish intent before the review request can be interrupted.
  function prepareFinishWorkout(completionMethod: "manual" | "automatic", requireSavedReview = false) {
    if (!client?.id || completion?.completed_at) return null;
    const audience = readStoredAudience(portalUserId) ?? (client?.service_tier === "self_serve" ? "community" : DEFAULT_AUDIENCE);
    const standings = qc.getQueryState<PerformanceLeagueRow[]>(["athlete-rankings-monthly-view", "current", portalUserId ?? null, audience]);
    const myStanding = standings?.data?.find((row) => row.is_me);
    const month = leagueToday();
    leagueBefore.current = myStanding && standings && leagueToday(new Date(standings.dataUpdatedAt)).slice(0, 7) === month.slice(0, 7)
      ? { audience, month: month.slice(0, 7), rank: myStanding.rank, fetchedAt: standings.dataUpdatedAt, rows: standings.data }
      : null;
    const hall = qc.getQueryState<StrengthRow[]>(["strength-board", "all", portalUserId ?? null, audience]);
    strengthBefore.current = hall?.data && Date.now() - hall.dataUpdatedAt <= 30 * 60_000 ? { audience, rows: hall.data }
      : null;

    const displayUnit: "kg" | "lb" =
      ((client as any)?.preferred_weight_unit === "kg" ? "kg" : "lb");
    const isMember = adapter?.kind === "member";
    const finishNotes = isMember ? null : completionHydrated ? notes || null : completion?.client_notes ?? null;
    const computed = computeWorkoutSummary(rows as any[], results as any[], {
      displayUnit,
      hasNote: !!finishNotes,
    });
    // The lifting: the day's cardio may come later that day and never counts as a missed log.
    const requiredRows: RequiredRowSpec[] = requiredRowsFromExerciseRows(rows as any[]);
    const heartbeats = readHeartbeatTimestamps(completion?.id ?? null);
    const typedMin = Number.parseInt(actualMin, 10);
    // Real session time first; if the timer never ran, estimate from the
    // first logged set to now. Never persist a 0 or an abandoned-session value.
    const firstLogAt = (results as any[])
      .map((x: any) => x?.completed_at)
      .filter(Boolean)
      .sort()[0] ?? null;
    const sessionSeconds = sessionDurationSeconds(clockScope);
    const sessionMin = sessionDurationMin(clockScope);
    const fallbackMin = estimateDurationFromLogs(firstLogAt);
    // The workout-session clock is the source of truth. A hydrated/stale
    // actualMin draft must never override a valid running timer. Only fall
    // back to a manually-entered/stored value when no trustworthy timer was
    // captured for this session.
    const resolvedDurationMin = sessionMin
      ?? (Number.isFinite(typedMin) && typedMin > 0 ? typedMin : null)
      ?? fallbackMin
      ?? completion?.actual_duration_min
      ?? null;

    const memberEnrollmentId = isMember ? (adapter?.ref as any)?.enrollmentId : null;
    const [memberWeekIndex, memberDayIndex] = String(dayId).split(":").map(Number);
    const completionData = {
      requiredRows,
      activityTimestamps: heartbeats,
      completionMethod,
      completionSource: "workout_view",
      sessionRating: null,
      notes: finishNotes,
      actualDurationMin: resolvedDurationMin,
      sessionElapsedSeconds: sessionSeconds,
      sessionWeightTotal: computed.totalLifted > 0 ? computed.totalLifted : null,
      sessionWeightUnit: computed.totalLifted > 0 ? displayUnit : null,
      confirmedMissingLogs: true,
      preserveCompleted: true,
    };
    const payload = isMember && memberEnrollmentId && Number.isFinite(memberWeekIndex) && Number.isFinite(memberDayIndex)
      ? { ...completionData, kind: "member" as const, enrollmentId: String(memberEnrollmentId), weekIndex: memberWeekIndex!, dayIndex: memberDayIndex! }
      : { ...completionData, kind: "client" as const, dayId, scheduledWorkoutId, actAsClientId: isImpersonating ? client.id : null };
    const offlineKey = scheduledWorkoutId ?? dayId;
    const clips = qc.getQueryData<Array<{ result_id?: string | null; origin?: string; uploaded_by?: string | null }>>(setVideosKey(dayId));
    const filmAfterFinish = !isMember && !isImpersonating && (
      clips === undefined || clips.some((clip) => clip.result_id && clip.origin !== "chat" && clip.uploaded_by === authUser?.id) ||
      getSetVideoJobs().some((clip) => clip.dayId === dayId && clip.setIndex > 0 && isActiveJob(clip))
    );
    const staged = !isImpersonating && !!authUser?.id && saveOfflineCompletion({
      id: `${offlineKey}:${client.id}`,
      dayId: offlineKey,
      clientId: client.id,
      userId: authUser.id,
      payload: { ...payload, filmAfterFinish, requireSavedReview },
    });
    return { payload, computed, staged, offlineKey, filmAfterFinish, isMember, resolvedDurationMin };
  }

  // Persistence and its follow-up work run before the recap can open.
  async function handleFinishWorkout(
    completionMethod: "manual" | "automatic" = "manual",
    showRecap = true,
  ): Promise<boolean> {
    if (!client?.id || finishingRef.current) return false;
    if (finishSavedRef.current || completion?.completed_at) return true;
    finishingRef.current = true;
    try {
      return await persistFinishedWorkout(completionMethod, showRecap);
    } finally {
      finishingRef.current = false;
    }
  }

  async function persistFinishedWorkout(
    completionMethod: "manual" | "automatic",
    showRecap: boolean,
  ): Promise<boolean> {
    if (!client?.id) return false;
    if (appSoundsEnabled()) wakeAppAudio();
    const prepared = completionMethod === "automatic" ? reviewedFinish.current : null;
    reviewedFinish.current = null;
    const finish = prepared ?? prepareFinishWorkout(completionMethod);
    if (!finish) return false;
    const { payload, computed, staged, offlineKey, filmAfterFinish, isMember, resolvedDurationMin } = finish;
    setLastFinishedDurationMin(resolvedDurationMin);
    const showSavedRecap = () => {
      finishSavedRef.current = true;
      setLastSummary(computed);
      if (showRecap) openSubmittedRecap();
    };
    const showSavedOffline = () => {
      setFinishOffline(true);
      showSavedRecap();
      toast.message("Workout saved offline", { description: "We'll sync it when you're back online." });
    };
    if (navigator.onLine === false && staged) {
      showSavedOffline();
      return true;
    }

    // A draft failure stays visible in the save indicator and can't block Finish.
    await metaSave.flush().catch(() => {});
    try {
      const saved = await completeWorkoutSrv({ data: payload });
      if (!saved.id) throw new Error("The workout was not finalized. Please try finishing again.");
      setSavedCompletionId(saved.id);
      if (filmAfterFinish && authUser?.id) {
        queueFinishedWorkoutFilm(saved.id, dayId, authUser.id,
          Date.now() + (completionMethod === "manual" ? FILM_REVIEW_WAIT_MS : 0));
      }
      if (staged) clearOfflineCompletion(offlineKey, client.id);
      setFinishOffline(false);
    } catch (err: any) {
      if (staged && (navigator.onLine === false || err instanceof TypeError)) {
        showSavedOffline();
        return true;
      }
      if (staged) clearOfflineCompletion(offlineKey, client.id);
      toast.error("Could not submit workout", { description: err?.message });
      return false;
    }
    // A set fixed after it was filmed: its video's card and film caption say
    // the set as finished (the stored numbers were just written, so only those).
    if (!isMember && client?.id) {
      void syncFinishedSrv({ data: { workouts: [{ dayId, scheduledWorkoutId: scheduledWorkoutId ?? null }], clientId: client.id } })
        .catch((err) => console.warn("[finish] set video captions", err));
    }

    if (draftKey) clearLocalDraft(draftKey);
    clearHeartbeatTimestamps(completion?.id ?? null);
    // Session is finished — drop the local clock so reopening the completed
    // workout to edit logs can never overwrite the stored duration.
    clearWorkoutSession(clockScope);
    clearRestTimer(clockScope);
    void qc.invalidateQueries({ queryKey: ["athlete-rankings-monthly-view"], refetchType: "none" });
    showSavedRecap();
    void Promise.all([
      qc.invalidateQueries({ queryKey: ["pl-day-completion", dayId] }),
      qc.invalidateQueries({ queryKey: ["my-workouts", client.id] }),
      qc.invalidateQueries({ queryKey: ["workouts-experience-client", client.id] }),
      qc.invalidateQueries({ queryKey: ["workouts-priority-rows", client.id] }),
      qc.invalidateQueries({ queryKey: ["portal-workouts-client"] }),
      qc.invalidateQueries({ queryKey: ["schedule"] }),
      qc.invalidateQueries({ queryKey: ["resolved-client-days"] }),
      qc.invalidateQueries({ queryKey: ["pl-workout-feedback", dayId, client.id] }),
      // Finishing a workout makes today's sets history: the next workout's
      // LAST TIME must show them (stale now, fetched on open; this one
      // leaves its own session out, so the recap needn't wait on it).
      qc.invalidateQueries({ queryKey: ["workout-previous-lifts"], refetchType: "none" }),
      qc.invalidateQueries({ queryKey: ["exercise-history"] }),
    ]);
    return true;
  }

  // Where the workout is, set by set: the Focus bars, the progress ring and
  // the finish review all read this one (workout-set-progress.ts), so the
  // review can't pop early (an extra set on one exercise standing in for a
  // missing one on another) or never (bodyweight, reps-only, weight-only sets).
  // A program set skipped today (set-session.ts) is nothing left to do here,
  // though the prescription (and every summary of it) still counts it.
  const setSessionsVersion = useSetSessionsVersion();
  const setScope = client?.id ? `${client.id}:${scheduledWorkoutId ?? dayId}` : null;
  const progressRows = useMemo(
    () => rowsWithSkips(rows as any[], (id) => getSetSession(setScope, id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, setScope, setSessionsVersion],
  );
  const loggedProgress = useMemo(() => workoutSetProgress(progressRows, results as any[]), [progressRows, results]);
  // Only remind about prescribed, outstanding cardio; a log from Nutrition
  // or an explicit skip for the day also counts as resolved.
  const pendingCardioRow = cardioTakeaway?.status === "logged" || cardioTakeaway?.status === "skipped"
    ? undefined
    : progressRows.find((r: any) => isPlanCardioRow(r) && !r.skipped && !cardioRowDone(r.id, results as any[]));
  // The lifting alone: the day's cardio is done before, during or after it (or
  // later that day), so the ring and the Finish button never wait on it (workout-cardio.ts).
  const liftLogged = useMemo(
    () => (liftRows > 0 && liftRows < progressRows.length ? workoutSetProgress(progressRows.slice(0, liftRows), results as any[]) : loggedProgress),
    [progressRows, results, liftRows, loggedProgress],
  );
  // Review the prescribed workout independently of the day's plan cardio.
  // Cardio may be logged before or after the review; cardio-only workouts
  // retain the existing all-rows fallback.
  // The workout's lifting in order and which still has sets to log: a rest
  // that finishes an exercise shows on the next one up too (restHosts).
  const restOrder = useMemo(
    () => (rows as any[]).slice(0, liftRows).map((r) => ({ id: String(r.id), open: !loggedProgress.doneRowIds.has(String(r.id)) })),
    [rows, liftRows, loggedProgress],
  );
  const autoFinishReady = liftLogged.allDone;
  const reviewReady = liftLogged.allDone;

  const online = useOnlineStatus();
  const reviewPromptedRef = useRef<string | null>(null);
  // Re-armed whenever the workout isn't fully logged (a set cleared or added).
  if (!autoFinishReady && reviewPromptedRef.current === promptKey) reviewPromptedRef.current = null;
  const promptReview = shouldPromptReview({
    allDone: autoFinishReady,
    settled: !readonly && !workoutBodyError && !rowsIsError && authReady && rowsLoaded && !rowsFetching && resultsLoaded && !!client?.id,
    finished: !!completion?.completed_at,
    online,
    previewing: isImpersonating,
    loggedHere,
    alreadyPrompted: reviewPromptedRef.current === promptKey,
  });
  // A timed set that finished the workout with no RPE yet (its timer just
  // stopped, or only calories went in) gets room for RPE before the review.
  const reviewRowIds = new Set(progressRows.slice(0, liftRows || progressRows.length).map((row: any) => String(row.id)));
  const awaitingEffort = timedSetAwaitingEffort(lastLoggedSet((results as any[]).filter((r) => reviewRowIds.has(String(r.row_id)))));
  useEffect(() => {
    if (!promptReview) return;
    // Never while a box is focused: the last set counts as done as soon as it
    // can (a walk's calories, a lift's reps), but the person may still be
    // typing the rest of it (RPE). Held until they leave the box, then a beat
    // (reviewPromptDelay, workout-set-progress.ts). Marked as shown only when
    // it actually opens: a refetch landing inside the wait just runs it again.
    const editing = () => {
      const el = document.activeElement as HTMLElement | null;
      return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
    };
    let id = 0;
    let live = true;
    const schedule = (leftABox: boolean) => {
      window.clearTimeout(id);
      if (!live) return;
      const wait = reviewPromptDelay({ editing: editing(), leftABox, awaitingEffort });
      if (wait == null) return;
      id = window.setTimeout(() => {
        if (!live || editing()) return;
        reviewPromptedRef.current = promptKey;
        setQuickFinishReviewOpen(true);
        // nothing left to rest for: no countdown or beep over the review
        clearRestTimer(clockScope);
        // never waits on the network: the session's start is stamped behind it
        void markInProgress();
      }, wait);
    };
    const onFocusIn = () => window.clearTimeout(id);
    // focus moves out of one box and into the next in two events: look once it has landed
    const onFocusOut = () => window.setTimeout(() => schedule(true), 0);
    schedule(false);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      live = false;
      window.clearTimeout(id);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptReview, promptKey, awaitingEffort]);

  // ── Story view ─────────────────────────────────────────────────────────
  const storyRowKey = (rows as any[]).map((r) => String(r.id)).join("|");
  const storyRowIds = useMemo(() => (storyRowKey ? storyRowKey.split("|") : []), [storyRowKey]);
  const storyReduced = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  useEffect(() => () => {
    window.clearTimeout(storyTimerRef.current);
  }, []);

  const openStory = useCallback((animate: boolean) => {
    window.clearTimeout(storyTimerRef.current);
    const list = storyListRef.current;
    const from = animate ? exerciseInView(list, listInteractionRef.current) : null;
    const start = pickStoryStart(storyRowIds, storyDoneRef.current, from);
    const update = () => {
      storyRowRef.current = storyRowIds[start] ?? null;
      setStoryAnim(null);
      setStoryOpen(true);
    };
    // The card glides from its spot in the list to the top of the stage.
    if (animate && runStoryTransition(update, visibleCard(list, storyRowIds[start]))) return;
    update();
    if (animate) setStoryAnim("in");
  }, [storyRowIds]);

  const closeStory = useCallback(() => {
    window.clearTimeout(storyTimerRef.current);
    const id = storyRowRef.current;
    listInteractionRef.current = id;
    storyReturnRef.current = id;
    (document.activeElement as HTMLElement | null)?.blur?.();
    const update = () => {
      setStoryOpen(false);
      setStoryAnim(null);
    };
    // ...and back down into its place in the list.
    if (runStoryTransition(update, slideCard(storyListRef.current, id))) return;
    update();
    setStoryAnim("back");
    storyTimerRef.current = window.setTimeout(() => setStoryAnim(null), 260);
  }, []);

  // The List / Story switch: saved to the account, and the view follows.
  const chooseWorkoutView = useCallback((next: "list" | "story") => {
    storyAutoDayRef.current = dayId;
    saveWorkoutView(next);
    feedback("tap");
    if (next === "story") openStory(true);
    else closeStory();
  }, [dayId, saveWorkoutView, openStory, closeStory]);

  // Focus's ← Workouts: leaves the workout like the list page's back button,
  // and Focus stays the saved view. A number still being typed commits first
  // (its set saves on the commit), then the page goes.
  const resumedTab = useRouterState({ select: (state) => !!restoredPortalTab(state.location) });
  const pageBack = usePageBack(navigation.backTo, resumedTab);
  const leaveFromStory = () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    requestAnimationFrame(() => requestAnimationFrame(pageBack));
  };

  const jumpStory = useCallback((i: number, opts?: { instant?: boolean }) => {
    const el = storyListRef.current;
    if (!el) return;
    const n = Math.max(0, Math.min(storyRowIds.length - 1, i));
    // a set being typed saves on blur, and the keyboard doesn't ride along
    (document.activeElement as HTMLElement | null)?.blur?.();
    const from = el.clientWidth ? Math.round(el.scrollLeft / el.clientWidth) : n;
    // Always an instant jump: iOS doesn't run a smooth scrollTo on this snapping,
    // overflow-hidden row (Next and ‹ did nothing on iPhone). The glide is the
    // card's own entrance instead, the same as a swipe's.
    el.scrollTo({ left: n * el.clientWidth, behavior: "auto" });
    // a swipe brings its own (vertical) entrance, so no sideways glide
    if (opts?.instant || storyReduced() || from === n) return;
    const card = el.querySelectorAll<HTMLElement>("[data-story-slide]")[n]?.firstElementChild as HTMLElement | null;
    card?.animate?.(
      [{ transform: `translateX(${(n > from ? 1 : -1) * 48}px)`, opacity: 0 }, { transform: "none", opacity: 1 }],
      { duration: 240, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  }, [storyRowIds.length]);

  // Closing: the list picks up at the exercise story view was on.
  useLayoutEffect(() => {
    const id = storyReturnRef.current;
    if (storyOpen || !id) return;
    storyReturnRef.current = null;
    const card = storyListRef.current?.querySelector<HTMLElement>(`[data-story-slide="${CSS.escape(id)}"]`);
    if (card) window.scrollTo({ top: Math.max(0, card.getBoundingClientRect().top + window.scrollY - 88), behavior: "auto" });
  }, [storyOpen]);

  // Use the row ID when cards move, and restore Focus before paint when
  // React shows the parked workout again (its scroll container was hidden).
  const storyPrevIdsRef = useRef(storyRowIds);
  useLayoutEffect(() => {
    const prev = storyPrevIdsRef.current;
    storyPrevIdsRef.current = storyRowIds;
    const el = storyListRef.current;
    if (!storyOpen || !el || storyRowIds.length === 0) return;
    const landAt = storyLandRowRef.current ? storyRowIds.indexOf(storyLandRowRef.current) : -1;
    if (landAt >= 0) storyLandRowRef.current = null;
    const current = storyRowRef.current;
    const at = current ? storyRowIds.indexOf(current) : -1;
    const oldIndex = current ? prev.indexOf(current) : 0;
    const target = landAt >= 0 ? landAt : at >= 0 ? at : Math.max(0, Math.min(oldIndex, storyRowIds.length - 1));
    storyRowRef.current = storyRowIds[target];
    el.scrollLeft = target * el.clientWidth;
  }, [storyRowIds, storyOpen]);

  // The saved choice opens story view once per workout, for logging: not on a
  // finished workout, and not when a link asks for something on the list (a
  // note to look at, the review, the recap).
  // Nothing left to show one at a time (load error, last exercise removed):
  // back to the list for now, never stuck on an empty stage.
  useEffect(() => {
    if (storyOpen && (workoutBodyError || rowsIsError || (rowsLoaded && storyRowIds.length === 0))) {
      setStoryOpen(false);
      setStoryAnim(null);
    }
  }, [storyOpen, workoutBodyError, rowsIsError, rowsLoaded, storyRowIds.length]);

  // Before the first paint, so the list never flashes up first.
  useLayoutEffect(() => {
    if (storyAutoDayRef.current === dayId || storyOpen || savedView !== "story") return;
    // A logged workout is built as it goes (Add exercise is the list's): it stays the list.
    if (loggedWorkout) { storyAutoDayRef.current = dayId; return; }
    if (!rowsLoaded || storyRowIds.length === 0 || (client?.id && completionPending)) return;
    storyAutoDayRef.current = dayId;
    if (completion?.completed_at || search.focus || search.review === 1 || search.recap === 1 || search.edit === 1) return;
    openStory(false);
  }, [dayId, savedView, rowsLoaded, storyRowIds.length, client?.id, completionPending, completion?.completed_at, search.focus, search.review, search.recap, search.edit, storyOpen, openStory, loggedWorkout]);

  // Their own unfinished workout, the first time since "Fastest way to log"
  // shipped: it opens by itself once (never over another sheet, never for a
  // coach viewing as them), before Focus's own tips.
  const quickLogDue =
    focusKnown && !loggingTipsSeen && !isImpersonating && !readonly && !!client?.id &&
    rowsLoaded && (rows as any[]).length > 0 && !completionPending && !completion?.completed_at;
  useEffect(() => {
    if (!quickLogDue || quickLogOpen) return;
    let tries = 0;
    let t = 0;
    const tryOpen = () => {
      const busy =
        !!document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]') ||
        (document.activeElement instanceof HTMLElement && document.activeElement.matches("input, textarea, select"));
      if (busy && ++tries < 30) { t = window.setTimeout(tryOpen, 1000); return; }
      if (busy) return;
      setQuickLogShownHere(true);
      setQuickLogOpen(true);
    };
    t = window.setTimeout(tryOpen, 700);
    return () => window.clearTimeout(t);
  }, [quickLogDue, quickLogOpen]);
  // The smart filming reminder (filming-reminder.tsx): the client's own logger only, a coaching
  // client with set videos, while the workout is open and no other intro holds the screen.
  const filmingOn =
    quickLogVideo && !readonly && !isImpersonating && !!client?.id && rowsLoaded && resultsLoaded &&
    !completionPending && !completion?.completed_at && !quickLogDue && !quickLogOpen && !focusTipsOpen;
  const { data: dayClips } = useSetVideosForDay(dayId, filmingOn);
  const filmingRows = useMemo<ReminderRow[]>(() => {
    if (!filmingOn) return [];
    return (rows as any[]).map((r) => {
      const ex = r.exercises ?? {};
      const name = (r.exercise_name_override as string | null) || (ex.name as string | null) || "Exercise";
      const mine = (results as any[]).filter((x) => x.row_id === r.id);
      return {
        rowId: r.id as string,
        name,
        main: !!ex.is_competition_lift || !!ex.competition_lift_type || /\b(top|main|comp|competition|primary)\b/i.test(String(r.purpose_label ?? "")),
        sets: Math.max(1, Number(r.sets) || 1),
        logged: mine.filter((x) => x.actual_reps != null || x.actual_load != null).map((x) => Number(x.set_index)),
        filmed: (dayClips ?? []).filter((v) => v.row_id === r.id && (v.set_index ?? 0) > 0).map((v) => Number(v.set_index)),
        barbell: analysableExercise(name, ex.equipment ?? null),
      };
    });
  }, [filmingOn, rows, results, dayClips]);
  const closeQuickLog = useCallback(() => {
    setQuickLogOpen(false);
    if (!loggingTipsSeen && !isImpersonating) markLoggingTipsSeen();
  }, [loggingTipsSeen, isImpersonating, markLoggingTipsSeen]);

  useEffect(() => {
    if (storyOpen && focusKnown && !focusTipsSeen && !isImpersonating && !quickLogDue && !quickLogOpen) setFocusTipsOpen(true);
  }, [storyOpen, focusKnown, focusTipsSeen, isImpersonating, quickLogDue, quickLogOpen]);
  useEffect(() => {
    if (!storyOpen) setFocusTipsOpen(false);
  }, [storyOpen]);

  // Invites people who haven't used the List / Focus switch yet: once per app launch.
  const focusIntro = useFocusIntro({
    dayId,
    eligible:
      !storyOpen && !readonly && !isImpersonating && rowsLoaded && (rows as any[]).length >= 2 &&
      !completionPending && !completion?.completed_at && !quickLogDue && !quickLogOpen && !quickLogShownHere,
    tried: focusTried,
    known: focusKnown,
    noteIntro,
  });

  // The header reads the block (a logged workout's name and line): wait for it
  // too, so it paints once. Offline (paused) or failed, open with what's here.
  const awaitingBlock = !!day?.week_id && weekQ.data === undefined && weekQ.fetchStatus === "fetching";
  if (!day || awaitingBlock) {
    if (day) return <WorkoutDayLoading onRetry={() => weekQ.refetch()} />;
    // Never a skeleton forever: a workout that isn't there (deleted, moved off the plan) or
    // that couldn't load says so with a way back; offline with nothing saved says it'll load.
    const dayState = queryView(dayQ as any).kind;
    if (dayState === "empty" || dayState === "error" || dayState === "offline") {
      return (
        <div className="mx-auto w-full max-w-3xl space-y-3 p-6">
          {dayState === "empty" ? (
            <EmptyState title="This workout isn't on your plan anymore" detail="Open Workouts to see your current schedule." />
          ) : dayState === "offline" ? (
            <OfflineState what="this workout" />
          ) : (
            <ErrorState error={dayQ.error} what="this workout" onRetry={() => dayQ.refetch()} retrying={dayQ.isFetching} />
          )}
          <div className="flex justify-center">
            <Button variant="outline" className="h-10" asChild>
              <Link to={navigation.listPath as any}>Back to workouts</Link>
            </Button>
          </div>
        </div>
      );
    }
    return <WorkoutDayLoading onRetry={() => dayQ.refetch()} />;
  }

  // Shared workout summary for the pinned status bar AND the inline quality badge.
  const statusSummary = (() => {
    try {
      const detectTimed = (r: any): boolean => {
        if (r?.tracking_type === "time" || r?.measurement_type === "time") return true;
        if ((r as any)?.exercises?.default_measurement_type === "time") return true;
        if (r?.duration_seconds != null && Number(r.duration_seconds) > 0) return true;
        return /\b(sec(onds?)?|min(utes?)?)\b/i.test(String(r?.reps_text ?? ""));
      };
      const required: RequiredRowSpec[] = (rows as any[])
        .filter((r: any) => !r?.skipped && !isPlanCardioRow(r))
        .map((r: any) => ({
          rowId: String(r.id),
          prescribedSets: Math.max(1, Number(r.sets) || 1),
          skipped: !!r.skipped,
          metricKind: (detectTimed(r) ? "timed" : "load_reps") as RowMetricKind,
        }));
      const logged: LoggedSetSpec[] = (results as any[]).map((x: any) => ({
        rowId: String(x.row_id),
        setIndex: x.set_index ?? 0,
        reps: x.actual_reps,
        loadLb: x.actual_load_unit === "kg" ? null : x.actual_load,
        loadKg: x.actual_load_unit === "kg" ? x.actual_load : null,
        rpe: x.actual_rpe_num ?? x.actual_rpe,
        completedDurationSeconds: x.completed_duration_seconds ?? null,
      }));
      const sum = required.length > 0 ? summarizeCompleteness(required, logged) : null;
      // Done per exercise, every set on screen (skipped exercises count as done):
      // story view's bars and the ring, the same reading as the finish review.
      return {
        summary: sum,
        // the ring and the % are the lifting; every card's done (the Focus bars, cardio included) is per row
        exercisesDone: liftLogged.exercisesDone,
        exercisesTotal: liftLogged.exercisesTotal,
        setsDone: liftLogged.setsDone,
        setsTotal: liftLogged.setsTotal,
        doneRowIds: loggedProgress.doneRowIds,
      };
    } catch {
      return { summary: null, exercisesDone: 0, exercisesTotal: 0, setsDone: 0, setsTotal: 0, doneRowIds: new Set<string>() };
    }
  })();

  storyDoneRef.current = statusSummary.doneRowIds;
  // Story view's last button: the same finish as the list's card, under the same gate.
  const storyFinish: StoryFinish =
    !readonly && !workoutBodyError && !completion?.completed_at && !rowsIsError && authReady && rowsLoaded && (rows as any[]).length > 0
      ? {
          kind: "finish",
          review: reviewReady,
          onFinish: async () => {
            if (reviewReady) {
              setQuickFinishReviewOpen(true);
              return;
            }
            await handleFinishWorkout();
          },
        }
      : { kind: "done" };

  const reviewSubmitted = !!(
    existingReview?.review_submitted_at ??
    existingReview?.created_at
  );
  const completionLoggingPctRaw = completion?.logging_percentage;
  const completionLoggingPct =
    completionLoggingPctRaw == null || completionLoggingPctRaw === ""
      ? null
      : Number(completionLoggingPctRaw);
  const completionIncomplete =
    completion?.completed_with_missing_logs === true ||
    (
      completionLoggingPct != null &&
      Number.isFinite(completionLoggingPct) &&
      completionLoggingPct < 100
    );

  const statusBarVisible =
    !readonly &&
    statusSummary.exercisesTotal > 0 &&
    (!!completion?.started_at || !!completion?.in_progress_at || !!completion?.completed_at);

  // Tiny header progress indicator (ring beside the Day title). It counts the
  // lifts; the day's cardio is its own heart beside them (workout-cardio.ts).
  const liftProgress = liftAndCardioProgress(rows as any[], statusSummary.doneRowIds);
  const progressPct = statusSummary.setsTotal > 0
    ? Math.min(100, Math.round((statusSummary.setsDone / statusSummary.setsTotal) * 100))
    : 0;
  const progressStatus: import("@/lib/workout-progress").WorkoutProgressStatus =
    completion?.completed_at && reviewSubmitted
      ? "completed"
      : statusSummary.setsDone > 0
        ? "in_progress"
        : "not_started";

  const loggedExercises = loggedWorkout
    ? [...(rows as any[])].sort((x: any, y: any) => (x.sort_order ?? 0) - (y.sort_order ?? 0)).map(titleExerciseFromRow)
    : [];
  const loggedTitle = loggedWorkout ? workoutDisplayTitle({ title: day.title, logged: true, exercises: loggedExercises }) : "";
  const canRenameLogged = loggedWorkout && canEditWorkoutStructure && !readonly && !!client?.id;

  return (
    <WorkoutRecordsContext.Provider value={recordsContextValue}>
      <div className="jf-workout-enter" data-workout-page>
      {canRenameLogged && (
        <RenameWorkoutSheet
          open={renameOpen}
          onOpenChange={setRenameOpen}
          clientId={client!.id}
          dayId={dayId}
          storedTitle={day.title}
          autoName={workoutDisplayTitle({ logged: true, exercises: loggedExercises })}
        />
      )}
      <PageHeader
        backTo={navigation.backTo}
        onBack={pageBack}
        backLabel="Workouts"
        /* The workout's name is the title (the name they tapped on Workouts);
           how far through it they are rides on the back button's row. */
        title={
          loggedWorkout ? (
            // their own name, else what's in it ("Push"), else "Custom workout": the same as its card
            canRenameLogged ? (
              <button
                type="button"
                onClick={() => setRenameOpen(true)}
                className="-mx-1 inline-flex max-w-full items-center gap-1.5 rounded-md px-1 text-left active:opacity-70 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                aria-label={`${loggedTitle}. Rename workout`}
                data-testid="rename-logged-workout"
              >
                <span className="min-w-0 truncate">{loggedTitle}</span>
                <Pencil className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            ) : (
              loggedTitle
            )
          ) : (
            loggerTitle(day)
          )
        }
        actions={
          <>
          {statusSummary.setsTotal > 0 ? (
            <button
              type="button"
              onClick={scrollToFirstIncompleteExercise}
              data-testid="workout-progress"
              className="inline-flex shrink-0 items-center h-10 gap-1.5 whitespace-nowrap rounded-full bg-secondary/60 px-3 text-[13px] font-semibold tabular-nums text-muted-foreground transition-colors hover:bg-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              aria-label={`Workout progress ${progressPct}%, ${liftProgress.liftsDone} of ${liftProgress.liftsTotal} exercises${liftProgress.cardioTotal > 0 ? `, cardio ${liftProgress.cardioDone ? "done" : "not done yet"}` : ""}. Scroll to first incomplete exercise.`}
            >
              {/* The ring is the sets logged; the count is the exercises. */}
              <WorkoutProgressRing pct={progressPct} status={progressStatus} size={16} strokeWidth={3} />
              <span className="text-foreground">{liftProgress.liftsDone}/{liftProgress.liftsTotal}</span>
              {liftProgress.cardioTotal > 0 && (
                /* The day's cardio, apart from the lifts: a pulse line (never a
                   heart, which read as a favourite), green once it's done. */
                <span
                  className={`inline-flex items-center ${liftProgress.cardioDone ? "text-success" : ""}`}
                  data-progress-cardio={liftProgress.cardioDone ? "done" : "open"}
                  aria-hidden
                >
                  <span className="mr-1.5">·</span>
                  <Activity className="h-3.5 w-3.5" strokeWidth={2.5} />
                </span>
              )}
              {/* Workout time: the live clock rides in the same pill once the
                  workout has started (nothing until then), not a card of its own. */}
              {statusBarVisible && !completion?.completed_at && (
                <span className="inline-flex items-center gap-1.5" aria-label="Workout time">
                  <span aria-hidden>·</span>
                  <WorkoutTimer
                    dayId={clockScope}
                    completedAt={null}
                    savedDurationMin={null}
                    readonly
                    variant="inline"
                  />
                </span>
              )}
            </button>
          ) : null}
          {/* A finished workout's own actions, once each, in one ⋯ (never buttons on the log) */}
          {completion?.completed_at && client?.id && (
            <CardMenu
              name={loggerTitle(day)}
              ariaLabel="Finished workout actions"
              description="The recap, the review and the details of this workout"
              vertical
              align="end"
              iconClassName="h-5 w-5"
              buttonClassName="h-10 w-10 shrink-0 text-muted-foreground"
            >
              <CardMenuItem onSelect={() => void finishedSync.flush().finally(openRecapSummary)} data-testid="logger-menu-recap">
                <Trophy className="mr-2 h-4 w-4" /> Workout recap
              </CardMenuItem>
              <CardMenuItem onSelect={() => setFinishedReviewOpen(true)} data-testid="logger-menu-review">
                {reviewSubmitted ? <Pencil className="mr-2 h-4 w-4" /> : <MessageSquare className="mr-2 h-4 w-4" />}
                {reviewSubmitted ? "Edit review" : "Finish review"}
              </CardMenuItem>
              <CardMenuItem onSelect={() => setFinishedDetailsOpen(true)} data-testid="logger-menu-details">
                <ClipboardList className="mr-2 h-4 w-4" /> Workout details
              </CardMenuItem>
              {isClientWorkout && !readonly && !editingFinished && (
                <>
                  <CardMenuSeparator />
                  <CardMenuItem
                    onSelect={() => {
                      setEditingFinished(true);
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                    data-testid="logger-menu-edit"
                  >
                    <Pencil className="mr-2 h-4 w-4" /> Edit workout
                  </CardMenuItem>
                </>
              )}
            </CardMenu>
          )}
          </>
        }
        subtitle={
          // Where it sits (never the date: that's on the outside card), and,
          // opened on another day, one quiet line saying when it was planned.
          <>
            <span className="block">{loggedWorkout
              ? `${scheduledDate && scheduledDate.getTime() > today.getTime() && !completion?.completed_at ? "Planned" : "Logged"} workout · not on your program`
              : loggerMeta(day, block, week)}</span>
            {!readonly && isOutsideScheduledDay && !completion?.completed_at && scheduledDate && (
              <ScheduledDayLine scheduled={scheduledDate} today={today} />
            )}
          </>
        }
        /* No header "?": Training help is in every exercise card's ⋯ (Focus
           has it too), the same sheet. */
      />
      <div className="px-3 pt-2 space-y-2.5 md:p-8 md:space-y-4 pb-[calc(var(--bottom-nav-clearance,96px)+env(safe-area-inset-bottom)+32px)] md:pb-8">

        <WorkoutSyncBanner
          clientId={client?.id ?? null}
          workoutId={dayId}
          pageRoute={`/portal/workouts/${dayId}`}
        />

        {/* A finished workout: one card at the top with its status and when
            it ran on one line (and its film); the recap and the review are in
            the header's ⋯ and Workout details. Editing, it's only "Editing
            this workout · Done" (never a badge here and a second "completed"
            bar under the log). */}
        {completion?.completed_at && client?.id && (
          <CompletedWorkoutActions
            ctx={{ kind: "client", dayId, scheduledWorkoutId }}
            hasCoach={navigation.hasCoach}
            actAsClientId={isImpersonating ? client.id : null}
            initialReview={
              existingReview
                ? {
                    overallRating: existingReview.overall_rating ?? null,
                    sessionRpe: existingReview.session_rpe ?? null,
                    pain: existingReview.pain ?? false,
                    painLevel: existingReview.pain_level ?? null,
                    painArea: existingReview.pain_area ?? null,
                    painNote: existingReview.pain_note ?? null,
                    clientNote: existingReview.client_note ?? null,
                    strengthFeel: existingReview.strength_feel ?? null,
                    fatigueFeel: existingReview.fatigue_feel ?? null,
                    hitTarget: existingReview.hit_target ?? null,
                    recoveryToday: existingReview.recovery_today ?? null,
                    sleepBucket: existingReview.sleep_bucket ?? null,
                    sleepNotes: existingReview.sleep_notes ?? null,
                    reviewVersion: existingReview.review_version ?? null,
                    editCount: existingReview.review_edit_count ?? 0,
                    submittedAt:
                      existingReview.review_submitted_at ??
                      existingReview.created_at ??
                      null,
                  }
                : null
            }
            onReviewSaved={() => {
              qc.invalidateQueries({ queryKey: ["pl-workout-feedback", dayId, client.id] });
              qc.invalidateQueries({ queryKey: ["my-workouts", client.id] });
            }}
            onViewScore={(rating) => {
              setLastSessionRating(rating);
              void finishedSync.flush().finally(openRecapSummary);
            }}
            autoOpenReview={autoOpenReviewAfterFinish}
            onAutoOpenReviewConsumed={() => setAutoOpenReviewAfterFinish(false)}
            // the recap reads the stored numbers too: anything waiting is sent first
            onOpenRecap={() => void finishedSync.flush().finally(openRecapSummary)}
            reviewOpen={finishedReviewOpen}
            onReviewOpenChange={setFinishedReviewOpen}
            detailsOpen={finishedDetailsOpen}
            onDetailsOpenChange={setFinishedDetailsOpen}
            editing={editingFinished}
            syncState={finishedSync.state}
            onDoneEditing={() => {
              // a number still being typed saves as its box lets go, then the page goes
              (document.activeElement as HTMLElement | null)?.blur?.();
              window.setTimeout(() => {
                void finishedSync.flush().finally(() => {
                  setEditingFinished(false);
                  pageBack();
                });
              }, 250);
            }}
            filmCompletionId={isClientWorkout && !isImpersonating ? completion.id ?? null : null}
            completedAt={completion.completed_at ?? null}
            meta={
              /* Client workouts show their length on the session time line. */
              !isClientWorkout && completion.actual_duration_min != null && completion.actual_duration_min > 0
                ? formatDurationMin(completion.actual_duration_min)
                : null
            }
            status={
              completion?.id && isClientWorkout
                ? (label) => (
                    <SessionTimeRow completion={completion as any} clientId={client.id} workoutTitle={day?.title ?? null} inCard lead={label} />
                  )
                : undefined
            }
          />
        )}
        {/* One row: the warm-up (only when there's one to open), then the
            quickest-way-to-log tips as a help button and List / Focus.
            Rescheduling lives on the outside workout card / Schedule Manager. */}
        {(!readonly || !!client?.id) && client?.id && rowsLoaded && (rows as any[]).length > 0 && (
          <div className="flex items-center gap-2" data-logger-controls>
            {!completion?.completed_at && (
              <WarmupButton
                dayId={dayId}
                blockId={blockId}
                clientId={client.id}
                warmupMode={(day as any).warmup_mode}
                dayProtocolId={(day as any).warmup_protocol_id}
                exerciseRows={rows as any[]}
                hideWhenEmpty
                className="h-10 rounded-full px-3.5 text-[13px]"
              />
            )}
            <div className="ml-auto flex items-center gap-1">
              {/* "Log faster": the fastest way to log, any time (it also opens by itself once). */}
              {!completion?.completed_at && (
                <button
                  type="button"
                  onClick={() => setQuickLogOpen(true)}
                  data-testid="quick-log-tips-open"
                  aria-label="Log faster: the quickest way to log your sets"
                  title="Log faster"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <HelpCircle className="h-5 w-5" aria-hidden />
                </button>
              )}
              {/* List or Focus (one exercise at a time, full screen), saved on the account. */}
              <WorkoutViewToggle view={storyOpen ? "story" : "list"} onChange={chooseWorkoutView} hint={focusIntro.show} />
            </div>
          </div>
        )}
        {focusIntro.show && <FocusIntro onTry={() => chooseWorkoutView("story")} onDismiss={focusIntro.dismiss} />}

        <DayCoachNotes day={day} previous={lastWeekDayNotes} />

        {/* Workouts are always editable — no date/block/program lock banners. */}

        <WorkoutLoadBoundary
          clientId={client?.id ?? null}
          clientName={(client as any)?.full_name ?? null}
          dayId={dayId}
          route={`/portal/workouts/${dayId}`}
          onCaught={() => setWorkoutBodyError(true)}
          onRetry={() => setWorkoutBodyError(false)}
        >
          {/* The same list in both views: story view only swaps its classes (one
              exercise per screen, side by side), so no card ever remounts. */}
          <div
            ref={storyListRef}
            data-testid="workout-exercise-list"
            data-scroll-restoration-id={`workout-exercise-list:${clockScope}`}
            onPointerDownCapture={(e) => {
              if (!storyOpen) listInteractionRef.current = e.target instanceof Element
                ? e.target.closest<HTMLElement>("[data-story-slide]")?.dataset.storySlide ?? null
                : null;
            }}
            onFocusCapture={(e) => {
              if (!storyOpen) listInteractionRef.current = e.target.closest<HTMLElement>("[data-story-slide]")?.dataset.storySlide ?? null;
            }}
            data-view={storyOpen ? "story" : "list"}
            data-anim={storyOpen && storyAnim === "in" ? "in" : undefined}
            data-no-pull-refresh={storyOpen ? "" : undefined}
            aria-roledescription={storyOpen ? "carousel" : undefined}
            className={
              storyOpen
                ? "workout-story"
                : cn("workout-stack-surface grid grid-cols-1 gap-3.5 p-2 sm:p-4 lg:grid-cols-2 lg:items-start", storyAnim === "back" && "workout-story-list-in")
            }
          >
            {!rowsLoaded ? (
              <WorkoutExerciseCardsSkeleton />
            ) : rowsIsError ? (
              <WorkoutLoadFailureCard
                clientId={client?.id ?? null}
                clientName={(client as any)?.full_name ?? null}
                dayId={dayId}
                route={`/portal/workouts/${dayId}`}
                error={(rowsError as Error) ?? null}
                onRetry={() => { void (refetchRows as any)(); }}
              />
            ) : authReady && rowsLoaded && !rowsFetching && (rows as any[]).length === 0 && !(loggedWorkout && canEditWorkoutStructure && !readonly) ? (
              <WorkoutEmptyCard
                clientId={client?.id ?? null}
                clientName={(client as any)?.full_name ?? null}
                workoutId={dayId}
                route={`/portal/workouts/${dayId}`}
                onRetry={() => Promise.all([
                  qc.refetchQueries({ queryKey: ["pl-day-rows", dayId] }),
                  qc.refetchQueries({ queryKey: ["pl-day", dayId] }),
                  qc.refetchQueries({ queryKey: ["pl-day-results", dayId] }),
                  qc.refetchQueries({ queryKey: ["pl-day-completion", dayId] }),
                ])}
              />
            ) : null}
            {canEditWorkoutStructure && !readonly && !storyOpen && rowsLoaded && liftRows === 0 && (
              <div className="lg:col-span-2">
                <WorkoutAddExercise onAdd={(exercise) => addExerciseNow(exercise, 0)} onImport={importExercisesNow} disabled={rowsFetching} clientId={client?.id ?? null} />
              </div>
            )}
            {(rows as any[]).map((r, rowIndex) => {
              const cardioRow = isPlanCardioRow(r);
              return (
              <Fragment key={r.id}>
              {/* The day's cardio is its own part of the workout, after the
                  lifting (workout-cardio.ts). Focus is one card a screen, so
                  there it's the card's own "Cardio" in the top bar instead. */}
              {cardioRow && rowIndex === liftRows && !storyOpen && (
                <div className="flex items-center gap-2 px-1 pt-3 lg:col-span-2" data-cardio-section>
                  <Heart className="h-4 w-4 text-muted-foreground" aria-hidden />
                  <h2 className="text-base font-semibold">Cardio</h2>
                  <span className="text-xs text-muted-foreground">Before, after or later in the day</span>
                </div>
              )}
              <div
                data-story-slide={r.id}
                data-scroll-restoration-id={`workout-slide:${clockScope}:${r.id}`}
                className="min-w-0"
                aria-label={storyOpen ? focusPlaceLabel(rowIndex, (rows as any[]).length, liftRows) : undefined}
                aria-roledescription={storyOpen ? "slide" : undefined}
              >
              <SwipeToReveal
                enabled={canEditWorkoutStructure && !readonly}
                actionLabel={`Delete ${r.exercises?.name ?? r.exercise_name_override ?? "Exercise"} from this workout`}
                onAction={() => removeExerciseNow(r.id, r.exercises?.name ?? r.exercise_name_override ?? "Exercise")}
              >
              <div className="space-y-1.5">
                {unsupportedRows[r.id] ? (
                  <UnsupportedExerciseCard row={r} />
                ) : (
                  <ExerciseBlock
                    row={viewRows.get(r.id) ?? r}
                    dayId={dayId}
                    dayTitle={cleanDayTitle(day.title, day.day_index)}
                    dayIndex={day?.day_index ?? null}
                    clientId={client?.id}
                    setScope={setScope}
                    clockScope={clockScope}
                    previousLift={previousLiftByRow.get(r.id) ?? null}
                      warmedUp={warmedUpRowIds.has(r.id)}
                      firstHeavySet={firstHeavyRowIds.has(r.id)}
                      followsSameExercise={backoffRowIds.has(r.id)}
                      lastWeekSwap={lastWeekSwapByRow.get(r.id) ?? null}
                      dayRead={dayReadByRow.get(r.id) ?? null}
                      backoffsFollow={(rows as any[]).slice(rowIndex + 1).some((o) => {
                        const id = o.exercise_id ?? o.exercises?.id;
                        return !!id && id === (r.exercise_id ?? r.exercises?.id);
                      })}
                      suggestNudge={suggestNudgeRowId === r.id ? hideSuggestNudge : null}
                      onSuggestEligible={reportSuggestEligible}
                    repMaxBests={repMaxBestsByRow.get(r.id) ?? null}
                      loadHistory={loadHistoryByRow.get(r.id) ?? null}
                      strengthRefs={strengthRefs}
                      maxesAt={(completion as any)?.completed_at ?? null}
                      e1rmPending={e1rmPending}
                      bodyweightKg={bodyweightNowKg}
                      readiness={readiness}
                    assistedBests={assistedBestsByRow.get(r.id) ?? null}
                    blockId={blockId}
                      topSetBasis={topSetBasisForRow(viewRows.get(r.id) ?? r, rowIndex)}
                    existingResults={(results as any[]).filter((x) => x.row_id === r.id)}
                      restOrder={cardioRow ? null : restOrder}
                      resultsReady={resultsLoaded && !resultsFetching}
                    existingNote={notesByRowId.get(r.id)}
                    notesLoading={notesLoading}
                    readonly={readonly}
                    unit={unitForRow(r)}
                    onUnitChange={(u, opts) => setExerciseUnit(r.exercises?.id ?? r.exercise_id ?? null, r.id, u, opts)}
                    focusMode={storyOpen}
                    weekIndex={(week as any)?.week_index ?? null}
                    onChange={cardioRow ? refreshCardio : refresh}
                    startsWorkout={!cardioRow}
                    onNoteChange={refreshNotes}
                    purposeLabel={purposeLabelById.get(r.id) ?? null}
                    swapContext={swapContextForRow(adapter, dayId, r.id)}
                    canMoveUp={canEditWorkoutStructure && !cardioRow && rowIndex > 0}
                    canMoveDown={canEditWorkoutStructure && !cardioRow && rowIndex < liftRows - 1}
                    position={rowIndex + 1}
                      movePosition={canEditWorkoutStructure && !cardioRow ? rowIndex + 1 : undefined}
                    moveCount={canEditWorkoutStructure && !cardioRow ? liftRows : undefined}
                    onMoveUp={() => void moveExerciseNow(r.id, -1)}
                    onMoveDown={() => void moveExerciseNow(r.id, 1)}
                    onMoveTo={(position) => void moveExerciseTo(r.id, position)}
                    onRemove={canEditWorkoutStructure && !readonly ? () => void removeExerciseNow(r.id, r.exercises?.name ?? r.exercise_name_override ?? "Exercise") : undefined}
                    onAddAfter={canEditWorkoutStructure && !readonly ? (exercise) => addExerciseNow(exercise, Math.min(rowIndex + 1, liftRows)) : undefined}
                    restoreActions={storyOpen && !readonly ? removedExercises.slice(0, 3).map((item) => (
                      <CardMenuItem key={item.trashId} onSelect={() => void restoreExerciseNow(item.trashId, item.name)} className="rounded-lg">
                        <RotateCcw className="mr-2 h-4 w-4 shrink-0" />
                        <span className="truncate">Restore {item.name}</span>
                      </CardMenuItem>
                    )) : undefined}
                  />
                )}
                {/* The same insertion control in either view; on a cardio card,
                    insert at the end of the lifting. */}
                {canEditWorkoutStructure && !readonly && (!cardioRow || storyOpen) && (
                  <WorkoutAddExercise
                    subtle
                    clientId={client?.id ?? null}
                    onImport={importExercisesNow}
                    onAdd={(exercise) => addExerciseNow(exercise, Math.min(rowIndex + 1, liftRows))}
                    disabled={rowsFetching}
                  />
                )}
              </div>
              </SwipeToReveal>
              </div>
              </Fragment>
              );
            })}
          </div>
        </WorkoutLoadBoundary>
        {/* typing a set's number on a phone: ‹ › Done over the keyboard, the row kept in view */}
        {!readonly && <SetKeyboardBar />}

        {removedExercises.length > 0 && !storyOpen && (
          <div data-testid="removed-exercises" className="rounded-xl border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
            <div className="py-0.5 font-semibold">Removed from this workout</div>
            {removedExercises.slice(0, 3).map((x) => (
              <div key={x.trashId} className="flex items-center justify-between gap-2 py-1">
                <span className="min-w-0 truncate">
                  <span className="font-semibold text-foreground">{x.name}</span>
                  {x.setsLogged > 0 ? ` · ${x.setsLogged} set${x.setsLogged === 1 ? "" : "s"} logged` : ""}
                </span>
                <button
                  type="button"
                  data-testid="restore-exercise"
                  onClick={() => void restoreExerciseNow(x.trashId, x.name)}
                  className="shrink-0 rounded-full bg-secondary px-3 py-1 text-xs font-bold text-foreground active:scale-95"
                >
                  Restore
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Finish Workout card — only show when workout is NOT yet completed.
             Guard: !completion?.completed_at prevents the glitchy state where
             both the completion card and the finish button are visible at once.
             This was the root cause of the Nicolas Galli stuck-state bug. */}
        {!readonly && !workoutBodyError && !completion?.completed_at && !rowsIsError && authReady && rowsLoaded && (rows as any[]).length > 0 && (
          <Card className="p-4">
            {reviewReady ? (
              <Button
                className="h-11 w-full"
                onClick={() => setQuickFinishReviewOpen(true)}
              >
                <MessageCircle className="mr-2 h-4 w-4" />
                Review to Finish
              </Button>
            ) : (
              <ActionButton
                className="w-full"
                loadingLabel="Saving…"
                successLabel="Finish Workout"
                successToast="Tap to finish"
                icon={<CheckCircle2 className="h-4 w-4" />}
                onAction={async () => {
                  await handleFinishWorkout();
                }}
              >
                Finish Workout
              </ActionButton>
            )}
          </Card>
        )}

        {children}
      </div>

      <FocusUsageTracker
        key={dayId}
        enabled={!!authUser && !isImpersonating && !readonly}
        dayId={dayId}
        clientId={client?.id ?? null}
        view={storyOpen ? "story" : "list"}
        ready={rowsLoaded && resultsLoaded && (rows as any[]).length > 0}
        setsDone={statusSummary.setsDone}
        finished={!!completion?.completed_at}
      />

      {storyOpen && storyRowIds.length > 0 && (
        <StoryChrome
          rowIds={storyRowIds}
          names={focusNames((rows as any[]).map((r) => ({
            name: r.exercises?.name ?? r.exercise_name_override ?? "Exercise",
            purposeLabel: r.purpose_label ?? null,
            notes: r.notes ?? null,
            sets: r.sets ?? null,
            reps: r.reps_text ?? null,
          })))}
          cardioFrom={liftRows}
          done={(rows as any[]).map((r) => statusSummary.doneRowIds.has(String(r.id)))}
          listRef={storyListRef}
          initialIndex={Math.max(0, storyRowIds.indexOf(storyRowRef.current ?? ""))}
          onIndex={(i) => { storyRowRef.current = storyRowIds[i] ?? null; }}
          title={cleanDayTitle(day.title, day.day_index)}
          timer={!completion?.completed_at ? <FocusClock dayId={clockScope} /> : undefined}
          finish={storyFinish}
          onJump={jumpStory}
          onExit={() => chooseWorkoutView("list")}
          onHelp={() => setFocusTipsOpen(true)}
          back={{ label: "Workouts", onBack: leaveFromStory }}
        />
      )}
      {storyOpen && focusTipsOpen && (
        <FocusTips
          onClose={() => {
            setFocusTipsOpen(false);
            if (!focusTipsSeen && !isImpersonating) markTipsSeen();
          }}
          onLoggingTips={() => {
            setFocusTipsOpen(false);
            if (!focusTipsSeen && !isImpersonating) markTipsSeen();
            setQuickLogOpen(true);
          }}
        />
      )}
      {quickLogOpen && <QuickLogTips onClose={closeQuickLog} videoOn={quickLogVideo} unit={(rows as any[])[0] ? unitForRow((rows as any[])[0]) : unit} />}
      {client?.id && filmingOn && !storyOpen && (
        <FilmingReminder clientId={client.id} dayId={dayId} rows={filmingRows} enabled={filmingOn && !storyOpen} />
      )}

      {client?.id && (quickFinishReviewOpen || quickFinishMounted || (!completion?.completed_at && reviewReady)) && (
        <WorkoutReviewEditor
          open={quickFinishReviewOpen}
          onOpenChange={setQuickFinishReviewOpen}
          ctx={
            adapter?.kind === "member" && (adapter?.ref as any)?.enrollmentId
              ? {
                  kind: "member",
                  enrollmentId: (adapter.ref as any).enrollmentId,
                  weekIndex: Number(String(dayId).split(":")[0]),
                  dayIndex: Number(String(dayId).split(":")[1]),
                }
              : { kind: "client", dayId, scheduledWorkoutId }
          }
          hasCoach={navigation.hasCoach}
          initial={
            existingReview
              ? ({
                  overallRating: existingReview.overall_rating ?? null,
                  sessionRpe: existingReview.session_rpe ?? null,
                  pain: existingReview.pain ?? false,
                  painLevel: existingReview.pain_level ?? null,
                  painArea: existingReview.pain_area ?? null,
                  painNote: existingReview.pain_note ?? null,
                  clientNote: existingReview.client_note ?? null,
                  strengthFeel: existingReview.strength_feel ?? null,
                  fatigueFeel: existingReview.fatigue_feel ?? null,
                  hitTarget: existingReview.hit_target ?? null,
                  recoveryToday: existingReview.recovery_today ?? null,
                  sleepBucket: existingReview.sleep_bucket ?? null,
                  sleepNotes: existingReview.sleep_notes ?? null,
                    reviewVersion: existingReview.review_version ?? null,
                  editCount: existingReview.review_edit_count ?? 0,
                  submittedAt:
                    existingReview.review_submitted_at ??
                    existingReview.created_at ??
                    null,
                } satisfies ReviewInitial)
              : null
          }
          actAsClientId={isImpersonating ? client.id : null}
          onBeforeSubmit={() => {
            if (appSoundsEnabled()) wakeAppAudio();
            reviewedFinish.current = prepareFinishWorkout("automatic", true);
          }}
          onSaved={async () => {
            const finalized = await handleFinishWorkout("automatic", false);
            if (!finalized) {
              throw new Error("Your review saved, but the workout still needs to be finished.");
            }
          }}
          // The editor calls this only after its sheet has fully closed.
          onViewScore={(rating) => {
            setLastSessionRating(rating);
            setQuickFinishMounted(false);
            openSubmittedRecap();
          }}
          scoreAfterEdit
        />
      )}

      {lastSummary && (
        <WorkoutSubmissionSummary
          open={summaryOpen}
          onOpenChange={setSummaryOpen}
          storyOpen={finishStoryOpen}
          onStoryChange={setFinishStoryOpen}
          storyViewer={recapViewer}
          leagueBefore={leagueBefore.current}
          strengthBefore={strengthBefore.current}
          recapClientId={isClientWorkout ? client?.id : null}
          freshRecap={recapFromSubmitRef.current}
          recovery={recapRecovery}
          discovery={recapDiscovery}
          offline={finishOffline && !completion?.completed_at}
          onAskCleo={adminSurface && cleoAllowed ? () => {
            const detail = lastSummary.plan?.lines.map((line) => `${line.name}: ${line.text}`).join("\n");
            setFinishStoryOpen(false);
            setSummaryOpen(false);
            openSummer({ clientId: client?.id, prompt: `Review the logged sets for ${day?.title ?? "this workout"}. Explain how the session compared with the prescription and what is supported by the data.\n${detail ?? ""}` });
          } : undefined}
          summary={lastSummary}
          workoutTitle={day?.title ?? null}
          durationMin={
            // For completed workouts use the stored value; for the in-app
            // recap (and offline saves) prefer the active app-open time so
            // the duration tile reflects time the workout view was actually
            // open — matching the live timer badge and the value persisted
            // on Finish.
            recapFromSubmitRef.current
              ? (lastFinishedDurationMin ?? completion?.actual_duration_min ?? null)
              : (completion?.actual_duration_min ?? sessionDurationMin(clockScope) ?? null)
          }
          workoutDate={completion?.completed_at ?? scheduledDate ?? null}
          prs={sessionPRs}
          records={isClientWorkout ? workoutRecords ?? null : undefined}
          points={isClientWorkout ? workoutPoints ?? null : undefined}
          athleteName={(client as any)?.full_name ?? null}
          displayUnit={summaryDisplayUnit}
          setUnit={setUnitOf}
          cardio={cardioTakeaway}
          onLogCardio={recapFromSubmitRef.current && pendingCardioRow && rowsLoaded && resultsLoaded && !resultsFetching && cardioDayLog !== undefined && !isImpersonating && !readonly ? () => {
            recapFromSubmitRef.current = false;
            setFinishStoryOpen(false);
            setSummaryOpen(false);
            const rowId = String(pendingCardioRow.id);
            window.setTimeout(() => {
              if (storyOpen) {
                const index = storyRowIds.indexOf(rowId);
                if (index >= 0) jumpStory(index, { instant: true });
              } else {
                document.querySelector<HTMLElement>(`[data-story-slide="${CSS.escape(rowId)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
              }
            }, 150);
          } : undefined}
          // Sharing is the athlete's own choice: not offered on membership
          // workouts, and never from a coach's "View as client" session.
          completionId={isClientWorkout && !isImpersonating
            ? (recapFromSubmitRef.current ? savedCompletionId : null) ?? (completion?.completed_at ? completion.id : null)
            : null}
          dayId={dayId}
          // the celebration right after the review plays the sting; "View score" later is the silent reveal
          celebrate={false}
          sessionRating={
            lastSessionRating ??
            (completion as any)?.session_rating ??
            existingReview?.overall_rating ??
            null
          }
          onClose={() => {
            // Only navigate to the list when the summary was opened as the
            // post-submission celebration. When opened from the "View workout
            // recap" deep link (?recap=1), keep the user on the workout page.
            if (recapFromSubmitRef.current) {
              recapFromSubmitRef.current = false;
              void navigate({ to: navigation.listPath, replace: true });
            }
          }}
          // a number to fix: the recap closes onto this workout, its sets ready to change
          onEdit={isClientWorkout && completion?.completed_at ? () => {
            recapFromSubmitRef.current = false;
            setFinishStoryOpen(false);
            setSummaryOpen(false);
            setEditingFinished(true);
            window.scrollTo({ top: 0, behavior: "smooth" });
          } : undefined}
        />
      )}
      </div>
    </WorkoutRecordsContext.Provider>
  );
}

/**
 * Exercise-level RPE suggestion: the range for today's working sets, what it's
 * planned for, and why (history / today's sets / readiness / layoff).
 */
/** Extreme absolute loads flag a likely unit / data error (very few lifters program above these for any single exercise). */
function looksSuspicious(load: number, unit: "kg" | "lb"): boolean {
  return (unit === "kg" && load >= 350) || (unit === "lb" && load >= 770);
}

function SuggestedLoadBadge({ load, unit, exerciseName }: { load: number; unit: "kg" | "lb"; exerciseName: string }) {
  const nav = useWorkoutNavigation();
  // Extreme absolute values flag a possible unit or data error for the athlete to check.
  const suspicious = looksSuspicious(load, unit);
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5">
      <div className={cn(
        "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold",
        suspicious ? "bg-amber-500/15 text-amber-700 dark:text-amber-400" : "bg-primary/10 text-primary",
      )}>
        Suggested Load: {formatDualLoad(load, unit)}
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" aria-label="What does Suggested Load mean?" className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full hover:bg-foreground/10">
              <Info className="h-3 w-3" />
            </button>
          </PopoverTrigger>
          <PopoverContent side="top" className="w-72 text-xs leading-relaxed">
            <p className="font-semibold mb-1">What is Suggested Load?</p>
            <p className="text-muted-foreground">
              The program’s starting weight for <span className="font-medium text-foreground">{exerciseName}</span>. {nav.hasCoach
                ? "Follow your coach’s instructions. If the weight looks incorrect or feels unsafe, stop and check with your coach."
                : "Check the weight and unit before starting. Skip the set if the load feels unsafe."}
            </p>
            {nav.hasCoach && (
              <Link to={nav.messagesPath} className="mt-2 inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] font-semibold text-primary-foreground">
                <MessageCircle className="h-3 w-3" /> Contact Coach
              </Link>
            )}
          </PopoverContent>
        </Popover>
      </div>
      {suspicious && (
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-3 w-3" /> Check suggested load
            </button>
          </PopoverTrigger>
          <PopoverContent side="top" className="w-72 text-xs leading-relaxed">
            <p className="font-semibold mb-1">Check this weight before lifting</p>
            <p className="text-muted-foreground">
              {load} {unit} is much higher than expected for most lifters on this exercise. Confirm whether the weight is in kg or lb. {nav.hasCoach && "If it looks incorrect, check with your coach. "}Skip the set if the load feels unsafe.
            </p>
            {nav.hasCoach && (
              <Link to={nav.messagesPath} className="mt-2 inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] font-semibold text-primary-foreground">
                <MessageCircle className="h-3 w-3" /> Contact Coach
              </Link>
            )}
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

/**
 * Slice 3 client fail-safe card. Rendered in place of `<ExerciseBlock />`
 * for any row whose pl_exercise_blocks contain anything the legacy logger
 * does not understand (multi-block prescriptions, drop sets, ascending sets,
 * etc.). Server-side guards prevent this state from reaching client-visible
 * programs under normal flow — this card exists as a defensive fail-safe so
 * a client never sees broken legacy inputs, can never fake completion, and
 * never creates incorrect set logs. The rest of the workout remains
 * loggable as normal.
 */
function UnsupportedExerciseCard({ row }: { row: any }) {
  const nav = useWorkoutNavigation();
  const name = row.exercises?.name ?? row.exercise_name_override ?? "Exercise";
  return (
    <Card className="border-amber-500/40 bg-amber-500/5 p-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
        <div className="space-y-1">
          <div className="text-sm font-bold">{name}</div>
          <p className="text-sm text-foreground/90">
            This exercise needs an updated logging format. {nav.hasCoach ? "Contact your coach before completing it." : "You can keep logging the other exercises."}
          </p>
          <Link
            to={nav.messagesPath}
            className="mt-2 inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground"
          >
            <MessageCircle className="h-3 w-3" /> {nav.hasCoach ? "Message Coach" : "Contact support"}
          </Link>
        </div>
      </div>
    </Card>
  );
}

/**
 * The coach's notes on an exercise, one quiet line: the first thing they say
 * (usually the cue that matters, "Top set: log weight, reps, RPE…"), and a tap
 * on the line opens the rest in place (rest periods, technique, the plan). A
 * note that fits shows whole and isn't a button; one that doesn't shows its
 * first sentence without the stop (`noteLead`), never the line cut with "…"
 * right after a period. Used to be a wall of italic text, then a bordered
 * button that hid even a one-line cue.
 */
function ExerciseNotesBlock({ notes }: { notes: string }) {
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);
  // Whether the whole note fits is measured on a hidden copy of it, so the
  // line can show the first sentence without changing the answer.
  const measureRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const check = () => setClipped(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [notes]);
  const lead = clipped && !open ? noteLead(notes) : null;
  const canToggle = clipped || open;
  return (
    <button
      type="button"
      onClick={canToggle ? () => setOpen((v) => !v) : undefined}
      aria-expanded={canToggle ? open : undefined}
      tabIndex={canToggle ? 0 : -1}
      data-exercise-notes={open ? "open" : "line"}
      className={cn(
        "mt-1 flex w-full min-w-0 items-start gap-1.5 text-left text-xs leading-snug text-muted-foreground",
        canToggle ? "min-h-6" : "cursor-default",
      )}
    >
      <span className="relative min-w-0 flex-1">
        <span ref={measureRef} aria-hidden className="pointer-events-none invisible absolute inset-x-0 top-0 line-clamp-1 break-words">{notes}</span>
        <span className={open ? "whitespace-pre-wrap break-words" : "line-clamp-1 break-words"} data-exercise-notes-text>{lead ?? notes}</span>
      </span>
      {canToggle && <span className="shrink-0 font-medium text-foreground/80">{open ? "Less" : "More"}</span>}
    </button>
  );
}

/**
 * When "Last time" was, short enough to sit beside its label on a phone:
 * "today", "yesterday", "3d", else "Sep 20". The day it was trained
 * (trainedOn: the History sheet's own date), never when the sets were typed.
 */
function lastTimeWhen(data: { trainedOn?: string | null; occurredAt: string | null }): string {
  const ms = data.trainedOn ? ymdMs(data.trainedOn) : data.occurredAt ? new Date(data.occurredAt).getTime() : 0;
  if (!ms) return "";
  const d = new Date(ms);
  const now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 7 ? `${days}d` : d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

/** " @ 7" from a logged RPE, " · 2 RIR" from a logged RIR, else nothing. */
function lastTimeEffort(data: { rpe?: string | number | null; rir?: string | number | null }): string {
  const n = (v: unknown) => (v == null || v === "" ? null : Number(v));
  const rpe = n(data.rpe);
  if (rpe != null && Number.isFinite(rpe) && rpe > 0) return ` @ ${Math.round(rpe * 10) / 10}`;
  const rir = n(data.rir);
  if (rir != null && Number.isFinite(rir) && rir >= 0) return ` · ${Math.round(rir * 10) / 10} RIR`;
  return "";
}

/** What "Last time" says: "55 lb × 12 @ 8" (with its unit), "Bodyweight × 12", "40 lb assist × 8", a timed session's time. */
function lastTimeText(data: PreviousLift, displayUnit: "kg" | "lb"): string | null {
  if (data.timed) return formatPreviousTimed(data.timed, formatClockSeconds, (m) => formatDistance(m, readDistanceUnit())) || null;
  const load = lastTimeLoad(data, displayUnit);
  const loadStr =
    data.loadType === "bodyweight"
      ? "Bodyweight"
      : data.loadType === "assisted"
        ? (load ? `${load} assist` : "Assisted")
        : (load ?? (data.enteredValue === 0 || data.normalizedLb === 0 ? "Bodyweight" : ""));
  const repsStr = data.reps != null ? ` × ${data.reps}` : "";
  if (!loadStr && !repsStr) return null;
  // A narrow half breaks only between the weight, "× 4" and "@ 6.5", never
  // inside one ("182.5 kg × 4 @" / "6.5" read as a typo).
  return `${loadStr}${repsStr}${lastTimeEffort(data)}`.replace(/ (?=(?:kg|lb|assist)\b)/g, "\u00a0").replace(/ ([×@·]) /g, " $1\u00a0");
}

/**
 * The left half of the card's reference row: "Last time", the top set of the
 * last session of this exercise with its unit ("55 lb × 12 @ 8"), and the
 * button into its history: a history icon, a chevron, a press state. With
 * nothing logged yet it still opens the history ("None yet").
 */
function PreviousLiftChip({ data, displayUnit, onOpen, otherOn = null }: {
  data: PreviousLift | null;
  displayUnit: "kg" | "lb";
  /** Tapping it opens this exercise's History (it is the History button). */
  onOpen?: () => void;
  /** Nothing logged on this card's machine yet: the machine last time was on. */
  otherOn?: string | null;
}) {
  const text = data ? lastTimeText(data, displayUnit) : null;
  const when = data && text ? lastTimeWhen(data) : "";
  const inner = (
    <>
      {/* "Last time · Sep 20 ›": the date is never the part that's cut (a phone's
          half is ~136pt; with a history icon too it read "Last time · Sep …"). */}
      <span className={REF_LABEL}>
        <span className="truncate">Last time</span>
        {when && <span className="shrink-0 whitespace-nowrap" data-last-time-when>· {when}</span>}
        {onOpen && <ChevronRight className="-mr-1 ml-auto h-4 w-4 shrink-0" aria-hidden="true" />}
      </span>
      {text
        ? <span className={REF_VALUE} data-last-time-timed={data?.timed?.kind}>{text}</span>
        : <span className="text-[13px] leading-snug text-muted-foreground">None yet</span>}
      {text && otherOn && <span className="truncate text-[11px] leading-tight text-muted-foreground" data-last-time-other-equipment>on {otherOn}</span>}
    </>
  );
  if (!onOpen) return <div className={REF_CELL}>{inner}</div>;
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="last-time-history"
      aria-label={text ? `Last time: ${text}${when ? `, ${when}` : ""}. Open history and progress` : "Last time: none yet. Open history and progress"}
      className={cn(REF_CELL, REF_TAP)}
    >
      {inner}
    </button>
  );
}

function ExerciseBlock({ row, dayId, dayTitle, dayIndex, clientId, blockId, setScope = null, clockScope, startsWorkout = true, existingResults, restOrder = null, resultsReady = false, topSetBasis = null, previousLift = null, lastWeekSwap = null, warmedUp = false, firstHeavySet = true, followsSameExercise = false, dayRead = null, backoffsFollow = false, suggestNudge = null, onSuggestEligible, repMaxBests = null, assistedBests = null, loadHistory = null, strengthRefs = null, maxesAt = null, e1rmPending = false, bodyweightKg = null, readiness = NEUTRAL_READINESS, existingNote, notesLoading = false, readonly = false, unit = "kg", onUnitChange, focusMode = false, weekIndex = null, onChange, onNoteChange, purposeLabel = null, swapContext = undefined, canMoveUp = false, canMoveDown = false, position, movePosition, moveCount, onMoveUp, onMoveDown, onMoveTo, onRemove, onAddAfter, restoreActions }: { row: any; dayId: string; dayTitle: string; dayIndex?: number | null; clientId: string | undefined; blockId?: string | null; /** This client and workout instance: where the card's added / skipped sets are kept (set-session.ts). */ setScope?: string | null; clockScope: string; /** Logging here starts the workout's clock (false: the day's cardio, done any time). */ startsWorkout?: boolean; existingResults: any[]; /** The workout's lifting in order, open while a card has sets to log (where a rest shows, restHosts); null on the cardio. */ restOrder?: ReadonlyArray<{ id: string; open: boolean }> | null; /** Logged sets loaded and settled (no fetch in flight). */ resultsReady?: boolean; topSetBasis?: TopSetBasis | null; previousLift?: PreviousLift | null; /** Last week's slot held a different exercise (see previous-week-slot.ts). */ lastWeekSwap?: LastWeekSwap | null; warmedUp?: boolean; /** The day's first heavy set of a barbell main lift: its card may offer a few weights to choose from (firstHeavyCards). */ firstHeavySet?: boolean; /** An earlier card today holds the same exercise: this card is its back-offs. */ followsSameExercise?: boolean; dayRead?: DayRead | null; /** A later card today holds the same exercise (its back-offs). */ backoffsFollow?: boolean; suggestNudge?: (() => void) | null; onSuggestEligible?: (rowId: string, eligible: boolean) => void; repMaxBests?: Map<number, PreviousLiftLog> | null; assistedBests?: Map<number, PreviousLiftLog> | null; loadHistory?: PreviousLiftLog[] | null; /** what a "% of …" reads from the strength read (strength-intel/planning.ts), on this workout's day */ strengthRefs?: StrengthRefs | null; /** a finished workout's moment: its % of a max reads the maxes as they stood then (listClientMaxesAsOf) */ maxesAt?: string | null; /** those estimates are still loading */ e1rmPending?: boolean; bodyweightKg?: number | null; readiness?: Readiness; existingNote?: any; notesLoading?: boolean; readonly?: boolean; unit?: "kg" | "lb"; onUnitChange?: (u: "kg" | "lb", opts?: { relabel?: boolean }) => void; focusMode?: boolean; /** The program week this workout is in (a generated note's "Week 1: …" line shows only in week 1). */ weekIndex?: number | null; onChange: () => void; onNoteChange: () => void; purposeLabel?: string | null; swapContext?: { kind: "client" } | { kind: "member"; enrollmentId: string; weekIndex: number; dayIndex: number; exerciseIndex: number } | undefined; canMoveUp?: boolean; canMoveDown?: boolean; position?: number; movePosition?: number; moveCount?: number; onMoveUp?: () => void; onMoveDown?: () => void; onMoveTo?: (position: number) => void; /** Remove from this workout only (reversible: Undo / Restore). */ onRemove?: () => void; /** Add an exercise right after this one (a swap of an exercise already logged today). */ onAddAfter?: (exercise: { id: string; name: string; muscle_group: string | null; equipment: string | null; category: string | null }) => Promise<void>; restoreActions?: ReactNode }) {
  // What the card says of the coach's note (coach-notes.ts): a coach's words as written, a generated note without its boilerplate.
  const athleteNote = exerciseNoteForAthlete(row?.notes, weekIndex);
  const adapter = useOptionalAdapter();
  const name = row.exercises?.name ?? row.exercise_name_override ?? "Exercise";
  const exercise = row.exercises ?? null;
  // Keep the row's canonical id even when the nested exercise relation is
  // temporarily absent (RLS/cache/network). History identity must not depend
  // on the optional display-details join resolving successfully.
  const exerciseId = exercise?.id ?? row.exercise_id ?? null;
  // Equipment & setup: the rack or machine this card is on and how it's set up
  // (equipment.ts). Its own sets say what a finished workout was done on; a
  // workout being logged shows the exercise's current pick. One quiet line when
  // something's saved, the sheet from it or the ⋯ menu.
  const equipmentOn = !!clientId && !!exerciseId && adapter?.kind !== "member";
  const { data: equipmentData } = useAthleteEquipment(equipmentOn ? clientId : null);
  const viewingAsClient = useViewingAsClient();
  const [setupOpen, setSetupOpen] = useState(false);
  const [noteForSetup, setNoteForSetup] = useState<string | null>(null);
  const cardSetup = useMemo(() => {
    if (!equipmentOn) return null;
    // cardSetupView (equipment.ts): the same line the coach's workout quick view shows
    const { equipmentId: shownId, equipment: eq, setup, summary } = cardSetupView(equipmentData, exerciseId, existingResults as any[]);
    const past = (existingResults as any[]).some((r) => r?.completed_at && Date.now() - Date.parse(r.completed_at) > LIVE_WINDOW_MS);
    const photos = setupPhotos(setup);
    return {
      equipmentId: shownId,
      equipment: eq,
      summary,
      photo: photos[0] ?? null,
      photoCount: photos.length,
      mode: (readonly ? "view" : past ? "past" : "live") as SetupSheetMode,
      // a PR on a machine says which (its weight means nothing on another one)
      prOn: eq && !comparesAcrossEquipment(eq.kind) ? equipmentName(eq) : null,
      instance: ((existingResults as any[]).find((r) => r?.completed_at)?.scheduled_workout_id as string | undefined) ?? null,
    };
  }, [equipmentOn, equipmentData, exerciseId, existingResults, readonly]);
  // Local mirror of the active unit so the per-exercise KG/LB toggle is always
  // instantly responsive — even if the parent's resolved-unit state takes a
  // tick to recompute or the persistence call is slow. Stays in sync with the
  // incoming prop so external changes (history hydration, undo) still apply.
  const [activeUnit, setActiveUnit] = useState<"kg" | "lb">(unit);
  useEffect(() => { setActiveUnit(unit); }, [unit]);
  const warmupSetsRef = useRef<Array<{ load: number; unit: string }>>([]);
  // A switch the logger makes itself (a "495 lb" pick on a kg card): never asks.
  const switchUnitNow = (u: "kg" | "lb", opts?: { relabel?: boolean }) => {
    if (opts?.relabel) markRelabel(u);
    else clearRelabel();
    setActiveUnit(u);
    onUnitChange?.(u, opts);
  };
  // The card's kg | lb: with weights on it in the unit it's leaving, ask
  // whether they were typed in the other unit (keep the numbers) or should be
  // converted (unit-relabel.ts); with none, just switch.
  const [unitAsk, setUnitAsk] = useState<UnitSwitchAsk | null>(null);
  const handleUnitToggle = (u: "kg" | "lb") => {
    if (u === activeUnit) return;
    const weighed = [
      ...existingResults
        .filter((r: any) => resolveLoadType(r.load_type, r.is_bodyweight) === "external")
        .sort((a: any, b: any) => (a.set_index ?? 0) - (b.set_index ?? 0))
        .map((r: any) => ({ value: Number(r.entered_value ?? r.actual_load), unit: (r.entered_unit ?? r.actual_load_unit) as "kg" | "lb" })),
      ...warmupSetsRef.current.map((w) => ({ value: Number(w.load), unit: w.unit as "kg" | "lb" })),
    ];
    const ask = unitSwitchAsk(weighed, u);
    if (ask) setUnitAsk(ask);
    else switchUnitNow(u);
  };
  // Load type default: exercise library metadata (default_load_type) decides
  // whether this exercise opens in Assisted mode. Never hardcode names here.
  const defaultLoadType: LoadType = normalizeDefaultLoadType(exercise?.default_load_type) ?? "external";
  // Header label follows whatever the client has actually logged for set 1,
  // falling back to the exercise default.
  const rowLoadType: LoadType = (() => {
    const first = existingResults.find((x) => x.set_index === 1);
    if (first) return resolveLoadType((first as any).load_type, (first as any).is_bodyweight);
    return defaultLoadType;
  })();
  // Always show the How To button for every exercise.
  // Previously this was Boolean(exerciseId || video) which hid the button for
  // exercises added via exercise_name_override without an exercise_id (e.g. Dead Bug,
  // Leg Press). HowToSheet already handles the no-video case with "Video coming soon."
  const hasGuide = true;
  const cues = exercise?.cues ?? null;
  const [sessionSetCount, setSessionSetCount] = useState(() => Math.max(1, Number(row.sets) || 1));
  useEffect(() => { setSessionSetCount(Math.max(1, Number(row.sets) || 1)); }, [row.id, row.sets]);
  // The row's own count (pl_exercise_rows.sets) and what the card shows: the
  // same, less the program's sets skipped today (set-session.ts, this phone).
  useSetSessionsVersion();
  const dbSetCount = sessionSetCount;
  // A skip never hides a set with numbers on it (withLoggedShown: an undo from
  // the ⋯, another phone logging it), read only from settled sets and never
  // while this card is moving its own sets (they're mid-write).
  const setsMovingRef = useRef(false);
  const highestLogged = existingResults.reduce(
    (m: number, x: any) => (x.completed_at || x.actual_load != null || x.completed_duration_seconds != null ? Math.max(m, Number(x.set_index) || 0) : m),
    0,
  );
  const storedSetSession = getSetSession(setScope, row.id);
  const setSession = resultsReady && !setsMovingRef.current ? withLoggedShown(dbSetCount, storedSetSession, highestLogged) : storedSetSession;
  useEffect(() => {
    if (setSession !== storedSetSession) setSetSession(setScope, row.id, setSession);
  }, [setSession, storedSetSession, setScope, row.id]);
  const setCount = shownSetCount(dbSetCount, setSession);
  const skippedToday = dbSetCount - setCount;
  const canEditSets = !readonly && adapter?.kind !== "member" && !!clientId;
  const canAddSet = canEditSets && (skippedToday > 0 || dbSetCount < 20);

  // + Add set: a set skipped today comes back first (it's the program's:
  // nothing to write); else one more set, remembered as added (it can be
  // deleted later; the program's sets only ever skip).
  const addSet = async () => {
    if (!canAddSet) return;
    const { session: nextSession, write } = afterAdd(dbSetCount, setSession);
    if (!write) {
      setSetSession(setScope, row.id, nextSession);
      toast.success(`Set ${setCount + 1} is back`);
      return;
    }
    const previous = dbSetCount;
    const next = previous + 1;
    setSessionSetCount(next);
    setSetSession(setScope, row.id, nextSession);
    try {
      const { error } = await sb.from("pl_exercise_rows").update({ sets: next }).eq("id", row.id);
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["pl-day-rows", dayId] });
      onChange();
      toast.success(`Set ${setCount + 1} added`);
    } catch (error: any) {
      setSessionSetCount(previous);
      setSetSession(setScope, row.id, setSession);
      toast.error(error?.message ?? "Could not add set");
    }
  };

  /** This card's sets as they're stored now (after a write, before the refetch lands). */
  const readCardResults = async (): Promise<any[]> => {
    const { data, error } = await sb.from("pl_row_results").select("*").eq("row_id", row.id).eq("client_id", clientId);
    if (error) throw error;
    return (data ?? []) as any[];
  };
  /** Show the stored sets straight away (a row's recent-save guard would keep old numbers on screen). */
  const showCardResults = (results: any[], count: number, from: number) => {
    shownFieldRef.current.reps.clear();
    shownFieldRef.current.rpe.clear();
    cascadeOriginRef.current.clear();
    setRestore((r) => ({ token: (r?.token ?? 0) + 1, sets: snapshotOf(results, count).sets }));
    for (let i = from; i <= Math.max(count, dbSetCount) + 1; i++) clearLocalDraft(`workout-set:${row.id}:${clientId}:${i}`);
  };

  /**
   * Take one set out (a swipe left on it, or the card's ⋯): a set the athlete
   * added is deleted (the row's count goes down), one of the program's is
   * skipped for today (the prescription stays: the coach still sees it was
   * planned). Either way its logged numbers go, the sets after it move up a
   * number, and Undo on the toast puts it all back exactly (by row, so a set's
   * video stays with it). Never asks first: Undo is the safety net.
   */
  const takeOutSet = async (setIndex: number) => {
    if (!canEditSets) return;
    const kind = setRemoval(setIndex, dbSetCount, setSession);
    if (!kind) return;
    const before = existingResults as any[];
    const removed = before.find((x: any) => Number(x.set_index) === setIndex) ?? null;
    const { shifts: shifted } = takeOutWrites(before, setIndex);
    const previous = dbSetCount;
    const next = kind === "delete" ? previous - 1 : previous;
    const sessionBefore = setSession;
    const logged = !!removed?.completed_at;
    setsMovingRef.current = true;
    // shown at once: the set goes and the ones after it move up
    if (kind === "delete") setSessionSetCount(next);
    setSetSession(setScope, row.id, afterRemove(kind, previous, sessionBefore));
    try {
      if (removed) {
        const { error } = await sb.from("pl_row_results").delete().eq("id", removed.id).eq("client_id", clientId);
        if (error) throw error;
      }
      for (const r of shifted) {
        const { error } = await sb.from("pl_row_results").update({ set_index: r.to }).eq("id", r.id).eq("client_id", clientId);
        if (error) throw error;
      }
      if (kind === "delete") {
        const { error } = await sb.from("pl_exercise_rows").update({ sets: next }).eq("id", row.id);
        if (error) throw error;
      }
      showCardResults(
        before
          .filter((x: any) => Number(x.set_index) !== setIndex)
          .map((x: any) => (Number(x.set_index) > setIndex ? { ...x, set_index: Number(x.set_index) - 1 } : x)),
        next,
        setIndex,
      );
      await Promise.all([
        kind === "delete" ? qc.invalidateQueries({ queryKey: ["pl-day-rows", dayId] }) : null,
        qc.invalidateQueries({ queryKey: ["pl-day-results", dayId] }),
      ]);
      onChange();
      feedback("tap");
      toast(kind === "delete" ? `Set ${setIndex} deleted` : `Set ${setIndex} skipped`, {
        description: kind === "skip"
          ? `Still in your program${logged ? ", its numbers cleared" : ""}. Only today changes.`
          : logged ? "Its logged numbers went with it." : undefined,
        duration: 6000,
        action: { label: "Undo", onClick: () => void putSetBack({ kind, setIndex, removed, shifted, previous }) },
      });
    } catch (error: any) {
      setSessionSetCount(previous);
      setSetSession(setScope, row.id, sessionBefore);
      await qc.invalidateQueries({ queryKey: ["pl-day-results", dayId] });
      toast.error(error?.message ?? "Could not remove set");
    } finally {
      setsMovingRef.current = false;
    }
  };
  /** Undo for takeOutSet: the sets move back down by row, the removed one comes back as it was. */
  const putSetBack = async (r: { kind: "delete" | "skip"; setIndex: number; removed: any | null; shifted: Array<{ id: string; from: number; to: number }>; previous: number }) => {
    if (!clientId) return;
    setsMovingRef.current = true;
    try {
      if (r.kind === "delete") {
        const { error } = await sb.from("pl_exercise_rows").update({ sets: r.previous }).eq("id", row.id);
        if (error) throw error;
        setSessionSetCount(r.previous);
      } else {
        const now = getSetSession(setScope, row.id);
        setSetSession(setScope, row.id, { ...now, skipped: Math.max(0, now.skipped - 1) });
      }
      // highest first, so no two sets ever share a number on the way
      for (const s of putBackWrites(r.shifted)) {
        const { error } = await sb.from("pl_row_results").update({ set_index: s.to }).eq("id", s.id).eq("client_id", clientId);
        if (error) throw error;
      }
      if (r.removed) {
        const set = snapshotOf([r.removed], r.previous).sets[0];
        const body: Record<string, any> = withMemberWorkoutIndexes({ row_id: row.id, client_id: clientId, ...setPayload(set) }, adapter, dayId);
        const { error } = await sb.from("pl_row_results").upsert(body, { onConflict: "client_id,row_id,set_index" });
        if (error) throw error;
      }
      showCardResults(await readCardResults(), r.previous, r.setIndex);
      await Promise.all([
        r.kind === "delete" ? qc.invalidateQueries({ queryKey: ["pl-day-rows", dayId] }) : null,
        qc.refetchQueries({ queryKey: ["pl-day-results", dayId] }),
      ]);
      onChange();
    } catch (error: any) {
      await qc.invalidateQueries({ queryKey: ["pl-day-results", dayId] });
      toast.error(error?.message ?? "Couldn't bring the set back. Try again.");
    } finally {
      setsMovingRef.current = false;
    }
  };
  // Tracking type resolution priority:
  //   1. Explicit row.tracking_type (set by coach in the builder)
  //   2. row.measurement_type (legacy field, same table)
  //   3. exercise.default_measurement_type (auto-detect from exercise definition)
  //   4. Default: reps_weight
  //
  // This ensures time-based exercises (planks, carries, holds) automatically
  // show the duration timer without the coach having to manually configure
  // each row. Coaches can still override by setting tracking_type explicitly.
  const exerciseDefaultMeasurementType = (exercise as any)?.default_measurement_type ?? null;
  const trackingType: "reps_weight" | "reps" | "time" =
    (row as any).tracking_type === "reps"
      ? "reps"
      : ((row as any).tracking_type === "time" || (row as any).measurement_type === "time")
        ? "time"
        : exerciseDefaultMeasurementType === "time"
          ? "time"
          // Auto-detect via duration_seconds: if the row has a duration
          // prescribed, it's time-based even without explicit tracking_type.
          : ((row as any).duration_seconds != null && Number((row as any).duration_seconds) > 0)
            ? "time"
            // Auto-detect via reps_text: if the coach typed "30 seconds",
            // "45 sec", "1 min" etc. in the reps field, treat as time-based.
            : /\b(sec(onds?)?|min(utes?)?)\b/i.test(String((row as any).reps_text ?? ""))
              ? "time"
              : "reps_weight";
  // Client-side "Log As" override — the coach's prescription is untouched; the
  // client just chooses how they want to log this row on their device.
  const prescribedMeasurementType: "reps" | "time" = trackingType === "time" ? "time" : "reps";
  // Timer is simply another available set input. Reps / Weight / Timer can all
  // coexist; the prescription decides the defaults and the input-type dropdown
  // lets the client add or remove a column on their device only.
  const prescribedInputs = {
    reps: trackingType !== "time",
    weight: trackingType === "reps_weight",
    timer: trackingType === "time",
  };
  const [inputOverrides, setInputOverridesState] = useState<RowInputOverrides>(() => getRowInputs(row.id));
  const showReps = inputOverrides.reps ?? prescribedInputs.reps;
  const showTimer = inputOverrides.timer ?? prescribedInputs.timer;
  const showWeight = inputOverrides.weight ?? prescribedInputs.weight;
  const [velocityDefault, setVelocityDefaultState] = useState(() => getVelocityDefault());
  const { data: velocityPreference } = useQuery({
    queryKey: ["velocity-input-default", clientId],
    enabled: !!clientId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await sb.from("clients").select("velocity_input_default").eq("id", clientId!).maybeSingle();
      if (error) throw error;
      return data as { velocity_input_default?: boolean | null } | null;
    },
  });
  useEffect(() => {
    if (typeof velocityPreference?.velocity_input_default !== "boolean") return;
    setVelocityDefaultState(velocityPreference.velocity_input_default);
    setVelocityDefault(velocityPreference.velocity_input_default);
  }, [velocityPreference?.velocity_input_default]);
  const persistVelocityDefault = async (next: boolean) => {
    setVelocityDefaultState(next);
    setVelocityDefault(next);
    if (!clientId) return;
    const { error } = await sb.from("clients").update({ velocity_input_default: next }).eq("id", clientId);
    if (error) {
      setVelocityDefaultState(!next);
      setVelocityDefault(!next);
      throw error;
    }
  };
  // a set whose bar speed was read from its video shows the column, unless they turned it off here
  const velocityFromVideo = (existingResults as any[]).some((x) => x?.velocity_source === "video");
  const showVelocity = inputOverrides.velocity ?? (velocityDefault || velocityFromVideo);
  // Cardio done for time (a treadmill walk, a bike) gets an optional Calories
  // box by default; any row can turn it on or off in the columns menu. It's
  // never needed for the set to count as done.
  const cardioRow = trackingType === "time" && isTimedCardio(name);
  // A run logs its distance instead (km by default, miles one tap away), and
  // its pace is worked out under the sets; either box can be switched on or
  // off on any timed row in the columns menu.
  const runRow = trackingType === "time" && isRunningExercise(name);
  const showCalories = inputOverrides.calories ?? (cardioRow && !runRow);
  const showDistance = inputOverrides.distance ?? runRow;
  const [distanceUnit, setDistanceUnitState] = useState<DistanceUnit>(readDistanceUnit);
  const flipDistanceUnit = () => {
    const next: DistanceUnit = distanceUnit === "km" ? "mi" : "km";
    setDistanceUnitState(next);
    writeDistanceUnit(next);
  };
  const toggleInput = (field: keyof RowInputOverrides) => {
    const current = { reps: showReps, weight: showWeight, timer: showTimer, velocity: showVelocity, calories: showCalories, distance: showDistance }[field];
    const next: RowInputOverrides = { ...inputOverrides, [field]: !current };
    // Never allow a row with no logging input at all (calories alone can't log a set).
    const resolved = { reps: showReps, weight: showWeight, timer: showTimer, velocity: showVelocity, [field]: !current } as Record<string, boolean>;
    if (!resolved.reps && !resolved.weight && !resolved.timer && !resolved.velocity) return;
    setInputOverridesState(next);
    setRowInputs(row.id, next);
  };
  // When the row is time-based but duration_seconds is null (coach typed
  // "30 seconds" in reps_text instead of using the duration field), parse
  // the numeric value from reps_text as the prescribed seconds. Ranges
  // ("30–60 sec") default to the TOP end, matching the rep-range philosophy.
  const repsTextParsedSec: number | null = (() => {
    const rt = String((row as any).reps_text ?? "");
    const m = rt.match(/(\d+(?:\.\d+)?)(?:\s*[–—-]\s*(\d+(?:\.\d+)?))?\s*(min(utes?)?|sec(onds?)?)/i);
    if (!m) return null;
    const n = Number(m[2] ?? m[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    return /min/i.test(m[3]) ? Math.round(n * 60) : Math.round(n);
  })();
  const [timerTargetOverride, setTimerTargetOverrideState] = useState<number | null>(() => getTimerTarget(row.id));
  const effectivePrescribedDurationSec: number | null =
    showTimer
      ? (timerTargetOverride ?? (row as any).duration_seconds ?? repsTextParsedSec ?? null)
      : null;
  const pickTimerTarget = (secs: number | null) => {
    setTimerTargetOverrideState(secs);
    setTimerTarget(row.id, secs);
  };
  // Hide the weight column for reps-only and time-only prescriptions.
  const hideWeight = !showWeight;
  // Single shared column template so the header and every set row line up
  // no matter which inputs are active.
  // Phone-first: 44px-tall cells. The set number is the done button (no
  // status column), so reps / effort / weight get the width; a coaching
  // client's sets end in a slim video column (set-video-cell.tsx).
  const setVideosOn = useEntitlement("lift_review") && adapter?.kind !== "member" && !!clientId;
  const rowHasVideos = useRowHasSetVideos(dayId, row.id, setVideosOn);
  const looseWarmupClip = useLooseWarmupClip(dayId, row.id, setVideosOn);
  const videoColumn = setVideosOn && (!readonly || rowHasVideos);
  const gridTemplate = setGridTemplate({ focusMode, showReps, showTimer, cardioTime: cardioRow || runRow, showDistance, showCalories, showVelocity, hideWeight, videoColumn });
  // The logging frontier: helper chips (suggested load, repeat previous set)
  // appear only on the next set to log — never on every row.
  const frontier = Array.from({ length: setCount }, (_, k) => k + 1)
    .find((n) => !existingResults.find((x) => x.set_index === n && x.completed_at)) ?? null;
  // "Repeat set N" — offered on the next set when the last logged set's numbers
  // differ from what's waiting below it (blank or another value).
  const repeatPrevious = (() => {
    if (readonly || frontier == null || frontier < 2) return null;
    const from = existingResults.find((x) => x.set_index === frontier - 1);
    if (!from?.completed_at || from.actual_load == null) return null;
    const loadType = resolveLoadType(from.load_type, from.is_bodyweight);
    const values = {
      load: String(from.actual_load),
      reps: from.actual_reps != null ? String(from.actual_reps) : "",
      rpe: from.actual_rpe_num != null ? String(from.actual_rpe_num) : from.actual_rpe != null ? String(from.actual_rpe) : "",
      unit: ((from.actual_load_unit as "kg" | "lb" | undefined) ?? activeUnit),
      loadType,
    };
    let differs = false;
    let overwrites = false;
    for (let n = frontier; n <= setCount; n++) {
      const r = existingResults.find((x) => x.set_index === n);
      if (r?.completed_at) continue;
      const blank = r?.actual_load == null;
      const same = !blank && Number(r.actual_load) === Number(from.actual_load)
        && (r.actual_load_unit ?? activeUnit) === values.unit
        && (r.actual_reps == null || String(r.actual_reps) === values.reps);
      if (!same) differs = true;
      if (!blank && !same) overwrites = true;
    }
    if (!differs) return null;
    const label = `${formatLoadDisplay(Number(Number(from.actual_load).toFixed(2)), loadType, values.unit)}${values.reps ? ` × ${values.reps}` : ""}`;
    return { fromSet: frontier - 1, values, label, overwrites };
  })();
  const exMeta: ExerciseMeta | null = exerciseMetaOf(exercise);
  const family = resolveMovementFamily(exMeta, row.movement_family);
  const category = resolveCategory(exMeta);
  // The rest above the sets: the program's, else the usual for this kind of exercise
  // (cardRest, exercise-metadata.ts, which the coach's workout quick view reads too).
  const { seconds: effectiveRest, usual: restIsUsual } = cardRest(row);
  // Always show the resolved rest value (programmed or category default), never
  // a vague range. "Auto · 4 min" makes it obvious when the value comes from
  // the category default rather than an explicit programmed rest.
  const fmtRest = (s: number) => (s >= 60 ? `${Math.round(s / 60)} min` : `${s} sec`);
  const restIsExplicit = !restIsUsual;
  const [notesOpen, setNotesOpen] = useState(false);
  const [cuesOpen, setCuesOpen] = useState(false);
  const hasNote = Boolean(existingNote?.id);

  // The rest starts by itself when a working set is logged (the completion
  // watcher below hears every way one is), unless turned off in the ⋯.
  const [restAuto, setRestAuto] = useRestAutoStart();
  const restRowId = String(row.id ?? exerciseId ?? name);
  const restShows = (owner: string) => {
    if (!restOrder) return false;
    // If the exercise was removed while resting, keep the countdown reachable.
    if (!restOrder.some((row) => row.id === owner)) {
      return (restOrder.find((row) => row.open) ?? restOrder[0])?.id === restRowId;
    }
    return restHosts(restOrder, owner).includes(restRowId);
  };

  // A finished workout reads its maxes as they stood when it was done, so a max
  // changed since never re-prices what was prescribed (maxesAsOf).
  const { user: authUser, loading: authLoading, role: formulaRole } = useAuth();
  const { data: maxes = [], isPending: maxesLoading } = useQuery({
    // the open workout's key is the coach's quick view's too (load-guides.ts), so it reads from cache
    queryKey: maxesAt ? ["pl-client-maxes", clientId, blockId ?? null, maxesAt] : ["pl-client-maxes", clientId, blockId ?? null],
    enabled: !authLoading && !!authUser && !!clientId && !!row.percentage && row.percentage_basis !== "manual",
    queryFn: () =>
      maxesAt
        ? listClientMaxesAsOf(clientId as string, blockId ?? null, maxesAt)
        : listClientMaxes(clientId as string, blockId ?? null),
  });
  // A % of a max reads this exercise's own max, else its lift family's competition max
  // (load-reference.ts): a High Bar Squat at 65% TM is 65% of the Competition Squat TM.
  const refFamily = referenceFamily({
    rowFamily: row.movement_family,
    competitionLiftType: row.exercises?.competition_lift_type,
    movementFamily: row.exercises?.movement_family,
  });
  const ownCompetition = !!refFamily && String(row.exercises?.competition_lift_type ?? "").toLowerCase() === refFamily;
  const strengthIn = useMemo(
    () => strengthLoadInputs(strengthRefs, row.percentage_basis, refFamily, exerciseId),
    [strengthRefs, row.percentage_basis, refFamily, exerciseId],
  );
  const { loggedE1rmKg, compPrKg, variationE1rmKg } = strengthIn;
  // what a % of a max waits on: the maxes, and for a % the strength read answers, that read
  const maxesPending = maxesLoading || (isStrengthBasis(row.percentage_basis) && e1rmPending);
  const computed = useMemo(() => {
    if (!row.percentage || !row.percentage_basis || row.percentage_basis === "manual") return null;
    return computeRowLoad({
      exerciseName: name,
      basis: row.percentage_basis,
      percentage: Number(row.percentage),
      manualLoadKg: row.load_kg ? Number(row.load_kg) : null,
      manualLoadLb: row.load_lb ? Number(row.load_lb) : null,
      // worked out and rounded once, in the unit on the card: computed in kg and
      // then rounded again in lb, a % of an lb max could land a plate step off
      unit: activeUnit,
      maxesIndex: buildMaxIndex(maxes),
      family: refFamily,
      ownCompetition,
      loggedE1rmKg,
      compPrKg,
      variationE1rmKg,
    });
  }, [row.percentage, row.percentage_basis, row.load_kg, row.load_lb, name, maxes, refFamily, ownCompetition, loggedE1rmKg, compPrKg, variationE1rmKg, activeUnit]);
  // The coach planned this load as a % (of a max, or of today's top set): it's the
  // weight in the cell, and the RPE beside it is a cap, not a target.
  const plannedFromMax = !row.manual_override && isMaxBasis(row.percentage_basis) && computed?.status === "ok" && computed.load != null;

  // Resolved suggested weight in the *active display unit*. Priority:
  // 1) coach manual_override exact load   2) computed % weight (rounded)
  // 3) raw load_kg/load_lb prescription   4) null (no safe suggestion).
  // This is "Suggested" only — it never auto-confirms a set.
  // The coach's % of the logged top set, moved by how that top set went against
  // its prescribed RPE (topSetAdjustment: harder brings the back-offs down before
  // the first one, a clear point easier nudges them up half an RPE's worth).
  const backoffPlan = useMemo(
    () => backoffPlanFor(row, topSetBasis, activeUnit),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [row.percentage_basis, row.percentage, row.load_round, topSetBasis?.value, topSetBasis?.unit, topSetBasis?.reps, topSetBasis?.rpe, topSetBasis?.target, activeUnit],
  );
  const percentageBackoffWeight: number | null = backoffPlan?.load ?? null;

  const suggestedWeight: number | null = useMemo(
    () => prescribedWeightFor(row, activeUnit, percentageBackoffWeight, computed as any),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [row.manual_override, row.load_kg, row.load_lb, percentageBackoffWeight, computed, activeUnit],
  );

  const [showSuggestionCard, setShowSuggestionCard] = useShowLoadSuggestions();
  const repTarget = useMemo(() => parseRepTarget(row.reps_text), [row.reps_text]);
  const rpeTarget = useMemo(() => parseEffortTarget(row.rpe), [row.rpe]);
  const rirTarget = useMemo(() => parseEffortTarget(row.rir), [row.rir]);
  // When the program prescribes RIR and not RPE, the input column behaves as RIR.
  const showRir = !!row.rir && !row.rpe;

  // RPE cap on a planned % load: a set logged over it brings the rest of the
  // exercise down to what would have sat at the cap (capAdjustedLoad), and it
  // stays down. Nothing here ever raises the load above the plan.
  const capOn = hasRpeCap(row) && suggestedWeight != null;
  const capValue = capOn ? rpeCapValue(row.rpe) : null;
  const capHeld = useMemo(
    () => (capOn && capValue != null ? capHeldFor(row, suggestedWeight, existingResults, activeUnit, repTarget) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [capOn, capValue, suggestedWeight, existingResults, activeUnit, repTarget?.exact, repTarget?.max, repTarget?.min],
  );
  // A run's distance, time and pace so far, under its sets.
  const runLine = useMemo(
    () => showDistance
      ? runSummaryLine(
          existingResults
            .filter((r: any) => r.completed_at)
            .map((r: any) => ({ durationSeconds: r.completed_duration_seconds, distanceM: r.actual_distance_m != null ? Number(r.actual_distance_m) : null })),
          distanceUnit,
        )
      : null,
    [showDistance, existingResults, distanceUnit],
  );
  // What an open set's weight cell starts at: the plan, or what the cap brought it down to.
  const openSetWeight = capHeld?.load ?? suggestedWeight;
  // Where a planned weight came from, in a few characters: "70% TM", "65% Comp Squat TM", "92.5% of top set".
  // RPE-based load suggestion (history + today's sets + predicted readiness).
  // A coach's fixed load, top-set back-off or % of a max stays the only
  // suggestion: on a % row the RPE is its cap, never a reason to add weight
  // (and the engine waits while the max loads, so it never flashes in first).
  const maxBasedPct =
    !!row.percentage &&
    isMaxBasis(row.percentage_basis);
  const pctLoadIsCoachs = maxBasedPct && (maxesPending || (computed?.status === "ok" && computed.load != null));
  const coachOwnsLoad = !!row.manual_override || row.percentage_basis === "top_set" || pctLoadIsCoachs;
  // What the % is of and that the RPE is its cap, under the prescription line
  // (which shows only the weight once there's one to show).
  const pctLine = useMemo(() => {
    if (hideWeight || row.manual_override || (maxBasedPct && maxesPending)) return null;
    return percentLoadLine({
      percentage: row.percentage,
      basis: row.percentage_basis,
      rpe: row.rpe,
      linkedLoad: topSetBasis,
      // a logged e1RM has no max row: it's named by the competition lift it was read from
      reference: computed?.status === "ok"
        ? maxReference(computed.max ?? (computed.refLift ? { lift: computed.refLift, unit: computed.unit } : null), computed.base, computed.unit)
        : null,
    });
  }, [hideWeight, row.manual_override, row.percentage, row.percentage_basis, row.rpe, maxBasedPct, maxesPending, topSetBasis?.value, topSetBasis?.unit, computed]);
  // The coach's % as today's weight, in the strip where an RPE card has
  // Suggested (planned-load.ts): what it's of and the weight, or what it waits
  // on. While it's there, the % line above says nothing twice.
  const plannedView = useMemo<PlannedLoadView | null>(() => {
    if (hideWeight || row.manual_override || rowLoadType !== "external") return null;
    const topSet = row.percentage_basis === "top_set";
    if (!topSet && !maxBasedPct) return null;
    const ok = !topSet && computed?.status === "ok";
    return plannedLoadView({
      percentage: row.percentage,
      basis: row.percentage_basis,
      rpe: row.rpe,
      unit: activeUnit,
      planned: topSet ? percentageBackoffWeight : plannedFromMax ? suggestedWeight : null,
      plain: topSet ? backoffPlan?.plain ?? null : null,
      adjust: topSet ? backoffPlan?.adjust ?? null : null,
      open: openSetWeight,
      linked: topSetBasis,
      reference: ok
        ? maxReference(computed!.max ?? (computed!.refLift ? { lift: computed!.refLift, unit: computed!.unit } : null), computed!.base, computed!.unit)
        : null,
      label: ok ? computed!.label ?? null : null,
      // what the reference is, where it came from, how sure, when it last moved (a stored max says none of this)
      referenceNote:
        ok && (computed!.fromTraining || row.percentage_basis === "comp_pr")
          ? referenceLines(strengthIn.ref, refFamily, activeUnit)
          : null,
      capOver: capHeld?.over ?? null,
      pending: !topSet && maxesPending,
    });
  }, [hideWeight, row.manual_override, rowLoadType, row.percentage_basis, row.percentage, row.rpe, maxBasedPct, computed, activeUnit, percentageBackoffWeight, backoffPlan?.plain, backoffPlan?.adjust, plannedFromMax, suggestedWeight, openSetWeight, topSetBasis?.value, topSetBasis?.unit, capHeld?.over?.set, capHeld?.over?.rpe, maxesPending, strengthIn.ref, refFamily]);
  const loadPlan = useMemo(
    () => planningTarget({ repTarget, rpeTarget, rirTarget }),
    [repTarget, rpeTarget, rirTarget],
  );
  // The prescription right above Suggested already reads "× 5 | RPE 6": the
  // suggestion says its reps and RPE only when the plan picked them from a range
  // (or turned RIR into RPE).
  const rxSaysPlan = !!loadPlan && repTarget.exact === loadPlan.reps && rpeTarget?.exact === loadPlan.rpe;
  // Optional final warm-up (squat / bench / deadlift and other loaded compound
  // lifts). It sharpens the FIRST working-set suggestion, so it is offered only
  // while no working set is logged yet today and only where the engine can
  // suggest at all.
  const workedToday = existingResults.some(
    (r: any) => r.completed_at && resolveLoadType(r.load_type, r.is_bodyweight) === "external",
  );
  // Warm-up sets can be logged on any external-load exercise, any time: before
  // the first working set the heaviest one feeds the suggestion engine; after
  // it, a warm-up is still a rough 1RM read (weight × reps @ RPE).
  const warmupAllowed =
    !hideWeight && rowLoadType === "external" && !readonly && adapter?.kind !== "member" && !!clientId;
  const warmupEligible = warmupAllowed && !coachOwnsLoad && !!loadPlan;
  const { sets: warmupSets, save: saveWarmup, remove: removeWarmup, replaceAll: replaceWarmups, relabel: relabelWarmups, ready: warmupsReady, atLimit: warmupAtLimit } = useWarmupSets(row.id, clientId, adapter?.kind === "client" ? adapter.ref.scheduledWorkoutId ?? null : null);
  warmupSetsRef.current = warmupSets;
  // "They were lb" on any card of this exercise: its warm-ups keep their numbers too.
  const warmupUnitRef = useRef(activeUnit);
  useEffect(() => {
    if (warmupUnitRef.current === activeUnit) return;
    warmupUnitRef.current = activeUnit;
    if (relabelIntent(activeUnit) && !readonly) void relabelWarmups(activeUnit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUnit]);
  // + Warm-up: a new row to type into (its weight box opens inside the tap).
  const [warmupAddToken, setWarmupAddToken] = useState(0);
  const warmupDraftEditRef = useRef<(() => void) | null>(null);
  const warmupStyle = useMemo(() => warmupStyleOf(family, name, exercise?.equipment), [family, name, exercise?.equipment]);
  // How this lift's history is read: the competition lifts and everything else differ (HISTORY_PROFILES).
  const liftKind = liftKindOf(row.exercises);
  // Double progression (load-suggestion.ts note 12): an accessory or variation on a
  // rep range starts from last session's weight and whether it earned the next
  // step. Never a barbell squat / bench / deadlift (RPE-led) or a back-off card.
  const progressionPlan = useMemo(
    () => progressionPlanFor({ liftKind, family, name, equipment: exercise?.equipment, followsSameExercise, repTarget, loadPlan }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [liftKind, family, name, exercise?.equipment, followsSameExercise, repTarget.min, repTarget.max, loadPlan],
  );
  // Only the first card of a lift asks for the last warm-up (see warmedUpRowIds).
  const rampsUp = useMemo(() => !warmedUp && offersLastWarmup(family, name), [warmedUp, family, name]);
  // Every warm-up logged on this card, read as one by the engine (readWarmups):
  // the same list, and the same suggestion, whatever order they were typed in.
  // Only a heavy barbell lift's warm-ups set today's weight, and only where the
  // weight is RPE-led: on an accessory (a curl, a leg press, a row) or a rep range
  // coached by double progression a warm-up is logged, never read.
  const warmupsRead = warmupEligible && warmupStyle === "last" && !progressionPlan;
  const warmupPromptable = warmupsRead && rampsUp;
  const warmupsForModelKey = warmupsRead
    ? warmupsForModel(warmupSets, activeUnit).map((w) => `${w.load}x${w.reps}@${w.rpe ?? ""}`).join(",")
    : "";
  const warmupsList = useMemo(
    () => (warmupsRead ? warmupsForModel(warmupSets, activeUnit) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [warmupsForModelKey],
  );
  const equipmentKind = useMemo(() => equipmentKindOf(name, exercise?.equipment), [name, exercise?.equipment]);
  const loadModel = useMemo<LoadModel | null>(() => {
    if (!loadHistory || hideWeight || coachOwnsLoad || rowLoadType !== "external" || !loadPlan) return null;
    const today = todaySetsIn(existingResults, activeUnit);
    // Live across cards: today's sets of this lift on other cards (dayRead).
    const carryToday = carryTodayIn(dayRead, activeUnit);
    return buildLoadModel({
      history: loadHistory, today, unit: activeUnit, readiness, warmups: warmupsList, bodyweightKg,
      dayFactor: dayRead?.factor ?? null, carryToday, lift: liftKind,
      // A back-off card reads its own past back-offs as logged, never as the
      // top set they imply (that's for a fresh first set): until today's top
      // set carries (it's rated), its number is a back-off's (note 11).
      backoffs: followsSameExercise ? "as_logged" : undefined,
      progression: progressionPlan,
      equipment: equipmentKind,
    });
  }, [loadHistory, hideWeight, coachOwnsLoad, rowLoadType, loadPlan, existingResults, activeUnit, readiness, warmupsList, bodyweightKg, dayRead, liftKind, followsSameExercise, progressionPlan, equipmentKind]);
  // Every card that can suggest gets the on/off chip (one switch for the whole
  // workout). Doesn't wait for history so the chip never pops in late.
  const canSuggest = !hideWeight && !coachOwnsLoad && rowLoadType === "external" && !!loadPlan;
  useEffect(() => {
    onSuggestEligible?.(row.id, canSuggest);
    return () => onSuggestEligible?.(row.id, false);
  }, [onSuggestEligible, row.id, canSuggest]);
  const loadHint = useMemo<LoadSuggestion | null>(
    () => (loadModel && loadPlan ? suggestSetLoad(loadModel, loadPlan) : null),
    [loadModel, loadPlan],
  );
  // Once the card is done: where next time starts. On a rep range it's the same
  // double-progression read of today's sets (add a step once every set hit the top).
  const nextTimeHint = useMemo<LoadSuggestion | null>(() => {
    const p = loadModel?.progressionNext;
    return p ? { low: p.load, high: p.load, target: p.load, unit: loadModel!.unit, progression: p } : loadHint;
  }, [loadModel, loadHint]);
  // The first heavy set of a main lift, by feel: a few weights to choose from by
  // how the warm-ups move (suggestionPicks); everything else stays one number.
  const loadPicks = useMemo(
    () => (loadHint && loadModel
      ? suggestionPicks({
          hint: loadHint, model: loadModel,
          mainLift: rangeLift(family, name, exercise?.equipment), effortPrescribed: rpeTarget != null || rirTarget != null,
          firstOfLift: firstHeavySet, loggedHere: workedToday,
        })
      : null),
    [loadHint, loadModel, family, name, exercise?.equipment, rpeTarget, rirTarget, firstHeavySet, workedToday],
  );
  // The weight an open set logs at with one tap on its number while its box is
  // empty: the one the strip shows (the coach's planned weight, else Suggested
  // while it's on), never put in the box itself. A range logs at its middle,
  // the engine's own estimate (hint.target); a weight picked by feel inside it
  // is typed in set 1, which fills the sets below the same way.
  const quickLoadFromStrip: number | null =
    readonly || hideWeight || rowLoadType !== "external" ? null
    : plannedView ? (plannedView.load != null && plannedView.value ? plannedView.load : null)
    : showSuggestionCard && canSuggest && loadHint && loadModel && loadModel.status !== "calibrating" ? loadHint.target
    : null;
  // The warm-up today's number is read from (the heaviest; ties by rating, then reps: finalWarmupRow).
  const heaviestWarmupId = useMemo(() => finalWarmupRow(warmupSets)?.id ?? null, [warmupSets]);
  // Tuning only happens before the first working set. Nothing prompts a warm-up
  // or suggests its weight: one logged with + Warm-up is simply read.
  const warmupTunes = !!(warmupPromptable && loadModel && !workedToday);
  // Today's best set for Workout Tools → e1RM: logged working sets and
  // warm-ups (external load only), one tap to fill it in.
  const e1rmSets = useMemo(() => {
    // Compound lifts only: a rough 1RM on a curl or a raise is noise.
    if (hideWeight || rowLoadType !== "external" || !offersLastWarmup(family, name)) return null;
    const worked = existingResults
      .filter((r: any) => r.completed_at && resolveLoadType(r.load_type, r.is_bodyweight) === "external")
      .map((r: any) => ({ load: Number(displayLoadInUnit(r, activeUnit)), reps: Number(r.actual_reps), rpe: parseRpe(r.actual_rpe_num ?? r.actual_rpe) }))
      .filter((x) => x.load > 0 && x.reps > 0);
    const warm = warmupSets.map((w) => ({ ...warmupInUnit(w, activeUnit) }));
    return [...worked, ...warm];
  }, [hideWeight, rowLoadType, family, name, existingResults, warmupSets, activeUnit]);
  const toolsActions = useWorkoutToolsActions();
  const e1rmBest = useMemo(() => (e1rmSets ? bestE1rm(e1rmSets, activeUnit) : null), [e1rmSets, activeUnit]);
  useEffect(() => {
    toolsActions?.reportE1rm(row.id, e1rmBest
      ? { rowId: row.id, name, order: movePosition ?? position ?? 0, unit: activeUnit, e1rm: e1rmBest.e1rm, from: e1rmBest.from }
      : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolsActions, row.id, name, movePosition, position, activeUnit, e1rmBest?.e1rm, e1rmBest?.from.load, e1rmBest?.from.reps, e1rmBest?.from.rpe]);
  useEffect(() => () => toolsActions?.reportE1rm(row.id, null), [toolsActions, row.id]);
  // What the warm-ups did to today's weight, said in the warm-up header: tuned it,
  // too easy to read (RPE 5 or easier: history's number stands, or set 1 sets it),
  // or too far under the working weight to say anything.
  const warmupTooEasyFrom: "history" | "cold" | null = !warmupTunes
    ? null
    : loadHint?.warmup === "too_easy" ? "history" : loadModel?.warmupTooEasy ? "cold" : null;
  const warmupTooEasy = warmupTooEasyFrom != null;
  const tunedWarmupId =
    warmupTunes && !warmupTooEasy && loadHint?.warmup !== "light" && (loadModel?.source === "warmup" || loadModel?.source === "history_warmup") ? heaviestWarmupId : null;
  const warmupRead: WarmupRead = !warmupTunes ? null
    : loadHint?.warmup === "light" ? "light"
    : warmupTooEasyFrom === "history" ? "too_easy"
    : warmupTooEasyFrom === "cold" ? "too_easy_cold"
    : tunedWarmupId ? "tuned"
    : null;
  // With Suggest off, a last warm-up logged before set 1 still sets today's
  // weight: it's what set 1's tap logs, said under the warm-up (never in a box).
  // (A warm-up too easy to read leaves it at history's number: that's still today's.)
  const warmupTodayLoad: number | null =
    !readonly && !showSuggestionCard && (!!tunedWarmupId || warmupTooEasy) && canSuggest && loadHint && loadModel &&
    loadModel.status !== "calibrating" && !loadPicks ? loadHint.target : null;
  const quickLoad: number | null = quickLoadFromStrip ?? warmupTodayLoad;

  // Logging feedback: one round pop and a medium tap each time this card gains
  // a completed set — however it was completed (typed, tapped, filled down,
  // timed), in the same render its number turns green — and its pop with a
  // short ascending chime when it was the last one. A fill-down that logs three
  // sets at once is one. Not on load, not for a coach view, and each set once
  // (keyed by when it was logged): a refetch that drops and brings back a set,
  // an offline write syncing or a remount never sounds it again, and a set
  // logged long ago (another device, an old workout) is history.
  const completedSets = existingResults.filter((x: any) => x.completed_at && Number(x.set_index) <= setCount);
  const completedSetCount = completedSets.length;
  const newestCompleted = completedSets.reduce<any>(
    (a: any, x: any) => (!a || String(x.completed_at) > String(a.completed_at) ? x : a),
    null,
  );
  const soundedCountRef = useRef<number | null>(null);
  useEffect(() => {
    if (readonly || !resultsReady) return;
    const before = soundedCountRef.current;
    soundedCountRef.current = completedSetCount;
    if (before == null || completedSetCount <= before || !newestCompleted) return;
    const moment = feedback(completedSetCount >= setCount ? "exercise" : "set", {
      key: `${row.id}:${newestCompleted.set_index}:${newestCompleted.completed_at}`,
      at: newestCompleted.completed_at,
    });
    // a working set in: its rest starts (warm-ups never count; the cardio has none)
    if (moment && restAuto && restOrder && effectiveRest && effectiveRest > 0) startWorkoutRest(clockScope, restRowId, effectiveRest);
  }, [completedSetCount, resultsReady, readonly, setCount]);

  // For the finished card's "why": the last working weight and how the sets felt.
  const todayRead = useMemo(() => {
    const done = existingResults
      .filter((r: any) => r.completed_at && resolveLoadType(r.load_type, r.is_bodyweight) === "external")
      .sort((a: any, b: any) => a.set_index - b.set_index);
    const last = done[done.length - 1];
    const load = last ? Number(displayLoadInUnit(last, activeUnit)) : NaN;
    if (!(load > 0)) return null;
    const rated = done.map((r: any) => parseRpe(r.actual_rpe_num ?? r.actual_rpe)).filter((x: number | null): x is number => x != null);
    return { load, rpe: rated.length ? rated.reduce((a: number, b: number) => a + b, 0) / rated.length : null };
  }, [existingResults, activeUnit]);
  const openSetCount = Array.from({ length: setCount }, (_, i) => i + 1)
    .filter((i) => !existingResults.find((x: any) => x.set_index === i && x.completed_at)).length;
  // Observe actual visible opportunities, without changing the calculation or logging flow.
  const formulaNextIndex = Array.from({length:setCount},(_,i)=>i+1).find(i=>!existingResults.some((r:any)=>r.set_index===i&&r.completed_at)) ?? null;
  const formulaObservation = useFormulaLabObservation({
    enabled: !!authUser && (formulaRole==="client"||formulaRole==="member") && !viewingAsClient && !readonly && resultsReady && canSuggest && !plannedView,
    scope: setScope ?? clockScope,
    rowId:String(row.id),exerciseKey:String(exerciseId??name),name,equipment:exercise?.equipment??null,
    show:showSuggestionCard,hint:loadModel?.status==="calibrating"?null:loadHint,plan:loadPlan,
    effortPrescribed:rpeTarget!=null||rirTarget!=null,nextIndex:formulaNextIndex,picks:loadPicks,
    outcomes:existingResults.filter((r:any)=>r.completed_at&&resolveLoadType(r.load_type,r.is_bodyweight)==="external").map((r:any)=>({
      index:Number(r.set_index),kg:Number(displayLoadInUnit(r,"kg")),reps:Number(r.actual_reps),rpe:loggedRpe(r)
    })).filter(x=>Number.isFinite(x.kg)&&x.kg>0&&Number.isInteger(x.reps)&&x.reps>0),
  });
  // The latest set against its prescription, said only when it changes the
  // next set or the back-offs (plan-vs-actual.ts); normal sets say nothing.
  const timedRow = row.tracking_type === "time" || row.measurement_type === "time";
  const setNote = useMemo(() => {
    if (readonly || timedRow) return null;
    const sets = existingResults
      .filter((r: any) => r.completed_at && r.is_working_set !== false)
      .map((r: any) => {
        const load = resolveLoadType(r.load_type, r.is_bodyweight) === "external" && !hideWeight ? Number(displayLoadInUnit(r, activeUnit)) : NaN;
        return { set: Number(r.set_index), load: load > 0 ? load : null, reps: r.actual_reps == null ? null : Number(r.actual_reps), rpe: loggedRpe(r) };
      });
    const note = setGuidance({
      reps: repTarget,
      effort: effortRange(row.rpe, row.rir),
      sets,
      openSets: openSetCount,
      backoffsFollow,
      unit: activeUnit,
      step: weightIncrement(activeUnit),
      coachLoad: coachOwnsLoad,
      suggested: loadHint?.target ?? null,
      suggestionShown: showSuggestionCard && !!loadModel && !!loadPlan,
    });
    // An overshoot on a % row is the RPE-cap line's to say.
    if (note?.kind === "harder" && capHeld && openSetCount > 0) return null;
    return note;
  }, [readonly, timedRow, existingResults, hideWeight, activeUnit, repTarget, row.rpe, row.rir, openSetCount, backoffsFollow, coachOwnsLoad, loadHint?.target, capHeld, showSuggestionCard, loadModel, loadPlan]);
  // Put one weight into every open set as a draft (never a confirmed set);
  // each set keeps its own reps / RPE.
  // Each set row's own handle: the strip's chip logs through the exact path a
  // tap on a set's number takes.
  const setRowHandlesRef = useRef(new Map<number, SetRowHandle>());
  const registerSetRow = useCallback((i: number, h: SetRowHandle | null) => {
    if (h) setRowHandlesRef.current.set(i, h);
    else setRowHandlesRef.current.delete(i);
  }, []);
  /**
   * The chip (Suggested, or the coach's planned weight): logs the first open
   * set at it and the untouched sets below with it, like a tap on that set's
   * number. A range logs at its middle (the chip is handed hint.target), and
   * the toast says the weight with Undo.
   */
  const logOpenSetsAt = async (load: number): Promise<number> => {
    let first: number | null = null;
    for (let i = 1; i <= setCount; i++) {
      const ex = existingResults.find((x: any) => x.set_index === i) as any;
      if (!ex?.completed_at) { first = i; break; }
    }
    const h = first != null ? setRowHandlesRef.current.get(first) : null;
    if (!h) return 0;
    return h.logAt(load);
  };
  // "Apply to remaining" — runs from a completed SetRow, pushes Draft values
  // into all later un-completed sets of this same exercise. Never overwrites
  // a confirmed (completed_at != null) set.
  const qc = useQueryClient();

  // ── Quick-fill loading state for the "Fill All Sets" button ──
  const [quickFillLoading, setQuickFillLoading] = useState(false);
  // Bumped after "Fill All Sets" / "Apply to remaining" persists so child
  // SetRows force-hydrate from the freshly-written server values even if
  // their post-save guard would otherwise block the refresh. Without this,
  // re-running Fill on the same exercise (especially after an autosave on a
  // later set) leaves the later sets visually empty even though the DB has
  // the new draft values.
  const [fillToken, setFillToken] = useState(0);
  // Snapshot of the load/reps/rpe/unit just written by Fill All Sets so
  // child SetRows can display the freshly-filled values without waiting
  // on the React Query cache refetch (which can race the token bump).
  const [fillSnapshot, setFillSnapshot] = useState<{
    load: string;
    reps: string;
    rpe: string;
    unit: "kg" | "lb";
    loadType: LoadType;
    /** Also show the fill on set 1 (warm-up "use for all sets"); Fill All copies FROM set 1. */
    includeFirst?: boolean;
  } | null>(null);

  // ── Smart downward cascade ────────────────────────────────────────────
  // Entering/changing a load on one set flows it into the eligible sets
  // below (blank or previously auto-derived), stops at a manual override,
  // never propagates upward, stamps completion for every valid set and
  // persists them in one batch. See src/lib/set-cascade.ts for the rule.
  const cascadeOriginRef = useRef<Map<number, CascadeOrigin>>(new Map());
  const cascadeTokenRef = useRef(0);
  const [cascade, setCascade] = useState<{
    token: number;
    targets: number[];
    load: string;
    loadType: LoadType;
    unit: "kg" | "lb";
    reps: string;
    rpe: string;
  } | null>(null);

  // ── Undo / redo / reset (the ⋯ menu) ──────────────────────────────────
  // The card's logged sets, set count and warm-ups are its state; each
  // settled change is a step (see use-card-history). A restore writes a
  // snapshot back through the same paths as logging, and the rows show it
  // straight away (`restore`) instead of waiting on the refetch.
  const [restore, setRestore] = useState<{ token: number; sets: CardSet[] } | null>(null);
  // The row's own count (never the shown one): a restore writes it back to pl_exercise_rows.
  const cardSnapshot = useMemo(
    () => snapshotOf(existingResults, dbSetCount, warmupSets),
    [existingResults, dbSetCount, warmupSets],
  );
  const applyCardSnapshot = async (target: CardSnapshot, current: CardSnapshot) => {
    if (!clientId) return;
    const plan = planRestore(existingResults as Array<{ id: string; set_index: number }>, current, target);
    if (plan.setCount != null && adapter?.kind !== "member") {
      const { error } = await sb.from("pl_exercise_rows").update({ sets: plan.setCount }).eq("id", row.id);
      if (error) throw error;
      setSessionSetCount(plan.setCount);
    }
    for (const id of plan.deletes) {
      if (adapter) await adapter.deleteRowResult(id);
      else {
        const { error } = await sb.from("pl_row_results").delete().eq("id", id);
        if (error) throw error;
      }
    }
    for (const { id, set } of plan.upserts) {
      const body: Record<string, any> = withMemberWorkoutIndexes({ row_id: row.id, client_id: clientId, ...setPayload(set) }, adapter, dayId);
      if (adapter) await adapter.upsertPlRowResultRaw(body, id);
      else {
        const { error } = id
          ? await sb.from("pl_row_results").update(body).eq("id", id)
          : await sb.from("pl_row_results").upsert(body, { onConflict: "client_id,row_id,set_index" });
        if (error) throw error;
      }
    }
    if (plan.warmups) await replaceWarmups(plan.warmups);
    // Nothing typed-but-unsaved may come back over the restored sets, and
    // restored values count as typed, not filled from above.
    for (let i = 1; i <= Math.max(current.setCount, target.setCount); i++) clearLocalDraft(`workout-set:${row.id}:${clientId}:${i}`);
    cascadeOriginRef.current.clear();
    durationOriginRef.current.clear();
    shownFieldRef.current.reps.clear();
    shownFieldRef.current.rpe.clear();
    setRestore((r) => ({ token: (r?.token ?? 0) + 1, sets: target.sets }));
    await Promise.all([
      qc.refetchQueries({ queryKey: ["pl-day-results", dayId] }),
      plan.setCount != null ? qc.invalidateQueries({ queryKey: ["pl-day-rows", dayId] }) : null,
    ]);
    onChange();
  };
  const cardHistory = useCardHistory({
    storeKey: `${row.id}:${clientId ?? ""}:${adapter?.kind === "client" ? adapter.ref.scheduledWorkoutId ?? dayId : dayId}`,
    snapshot: cardSnapshot,
    ready: resultsReady && warmupsReady && !readonly && !!clientId,
    apply: applyCardSnapshot,
  });
  const runCardHistory = async (action: CardHistoryAction) => {
    try {
      if (!(await cardHistory.run(action))) return;
      if (action === "reset") {
        // back to how it started: the program's sets skipped today come back too
        if (setSession.skipped) setSetSession(setScope, row.id, { ...setSession, skipped: 0 });
        toast.success(`${name} reset`, {
          description: "Cleared back to how it started.",
          action: { label: "Undo", onClick: () => void runCardHistory("undo") },
        });
      } else {
        toast(action === "undo" ? "Undone" : "Redone", {
          description: name,
          duration: 2500,
          action: { label: action === "undo" ? "Redo" : "Undo", onClick: () => void runCardHistory(action === "undo" ? "redo" : "undo") },
        });
      }
    } catch (error: any) {
      toast.error(error?.message ?? "Couldn't change this exercise. Try again.");
    }
  };
  const [swapOpen, setSwapOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // The History sheet's code comes down while the logger is idle ("Last time" opens it).
  useIdleActionPreload();

  // Timer results follow the same controlled downward cascade as weight:
  // blank / auto-derived sets below adopt the value, manual ones are protected.
  const durationOriginRef = useRef<Map<number, "manual" | "auto">>(new Map());
  const cascadeTimerFromSet = async (fromSetIndex: number, seconds: number) => {
    if (!clientId || readonly || !seconds || seconds <= 0) return;
    durationOriginRef.current.set(fromSetIndex, "manual");
    const states: CascadeSetState[] = Array.from({ length: setCount }, (_, i) => {
      const idx = i + 1;
      const ex = existingResults.find((x: any) => x.set_index === idx) as any;
      const origin = durationOriginRef.current.get(idx);
      const hasValue = !!ex && ex.completed_duration_seconds != null;
      return { index: idx, origin, hasValue, locked: !!ex?.completed_at && origin !== "auto" };
    });
    const targets = planCascade(fromSetIndex, states);
    if (!targets.length) return;
    for (const t of targets) durationOriginRef.current.set(t, "auto");
    const tasks: Array<Promise<any>> = [];
    for (const idx of targets) {
      const ex = existingResults.find((x: any) => x.set_index === idx) as any;
      const body: Record<string, any> = withMemberWorkoutIndexes({
        row_id: row.id,
        client_id: clientId,
        set_index: idx,
        completed_duration_seconds: seconds,
      }, adapter, dayId);
      if (adapter) {
        tasks.push(adapter.upsertPlRowResultRaw(body, ex?.id ?? null));
      } else if (ex?.id) {
        tasks.push(sb.from("pl_row_results").update(body).eq("id", ex.id).then(({ error }: any) => { if (error) throw error; }));
      } else {
        tasks.push(sb.from("pl_row_results").upsert(body, { onConflict: "client_id,row_id,set_index" }).then(({ error }: any) => { if (error) throw error; }));
      }
    }
    try {
      await Promise.all(tasks);
      onChange();
      await qc.refetchQueries({ queryKey: ["pl-day-results", dayId] });
    } catch {
      /* the source set is already saved; a failed fill is non-fatal */
    }
  };

  const cascadeFromSet = async (
    fromSetIndex: number,
    payload: { load: string; loadType: LoadType; unit: "kg" | "lb"; reps: string; rpe: string },
    opts?: { announce?: boolean },
  ): Promise<number> => {
    if (!clientId || readonly) return 0;
    // The edited set is always a manual source from now on.
    cascadeOriginRef.current.set(fromSetIndex, "manual");
    const bodyweight = payload.loadType === "bodyweight";
    // Clearing a set clears only that set — never the rest of the workout.
    if (!bodyweight && payload.load === "") return 0;
    const states: CascadeSetState[] = Array.from({ length: setCount }, (_, i) => {
      const idx = i + 1;
      const ex = existingResults.find((x: any) => x.set_index === idx) as any;
      const origin = cascadeOriginRef.current.get(idx);
      const exType = ex ? resolveLoadType(ex.load_type, ex.is_bodyweight) : "external";
      const hasValue = !!ex && (ex.actual_load != null || exType === "bodyweight");
      return { index: idx, origin, hasValue, locked: !!ex?.completed_at && origin !== "auto" };
    });
    const targets = planCascade(fromSetIndex, states);
    if (!targets.length) return 0;
    for (const t of targets) cascadeOriginRef.current.set(t, "auto");
    // While these sets are being written, a reps / RPE typed onto them waits for
    // the write and patches the rows it made (cascadeFieldFromSet).
    let settle!: () => void;
    const settled = new Promise<void>((r) => (settle = r));
    weightCascadeRef.current = { targets: new Set(targets), done: settled };
    const release = () => {
      settle();
      if (weightCascadeRef.current?.done === settled) weightCascadeRef.current = null;
    };
    // 1) Optimistic local state — every affected row updates in one pass.
    const token = ++cascadeTokenRef.current;
    setCascade({ token, targets, ...payload });
    // 2) Batch persistence through the canonical row-results path.
    if (startsWorkout) beginWorkoutSession(clockScope);
    const loadNum = bodyweight ? 0 : Number(payload.load);
    const srcReps = payload.reps ? parseInt(payload.reps, 10) : null;
    const srcRpe = payload.rpe || null;
    const tasks: Array<Promise<any>> = [];
    for (const idx of targets) {
      const ex = existingResults.find((x: any) => x.set_index === idx) as any;
      // What the set shows is what it saves, whatever order things were typed in:
      // reps / RPE typed on it (or filled down onto it from a set above) before
      // its weight arrived, else what it already has, else the source set's.
      const shownReps = shownFieldRef.current.reps.get(idx);
      const shownRpe = shownFieldRef.current.rpe.get(idx);
      const repsNum = shownReps !== undefined
        ? (shownReps !== "" ? parseInt(shownReps, 10) : null)
        : ex?.actual_reps != null ? Number(ex.actual_reps) : srcReps;
      // Keep any RPE/RIR the set already has; otherwise carry the source set's,
      // the same way reps are carried.
      const rpeStr = shownRpe !== undefined
        ? (shownRpe !== "" ? shownRpe : null)
        : ex?.actual_rpe_num != null ? String(ex.actual_rpe_num) : (ex?.actual_rpe ?? srcRpe);
      const rpeNum = rpeStr ? Number(rpeStr) : null;
      const complete = isSetLogComplete({
        requireReps: showReps,
        requireTime: showTimer,
        hideWeight,
        loadType: payload.loadType,
        load: loadNum,
        reps: repsNum,
        durationSeconds: ex?.completed_duration_seconds ?? null,
      });
      const body: Record<string, any> = withMemberWorkoutIndexes({
        row_id: row.id,
        client_id: clientId,
        set_index: idx,
        actual_load: loadNum,
        actual_load_unit: payload.unit,
        entered_value: loadNum,
        entered_unit: payload.unit,
        actual_reps: repsNum,
        actual_rpe: rpeStr,
        actual_rpe_num: Number.isFinite(rpeNum as number) ? rpeNum : null,
        load_type: payload.loadType,
        is_bodyweight: bodyweight,
        completed_at: complete ? (ex?.completed_at ?? new Date().toISOString()) : null,
      }, adapter, dayId);
      if (adapter) {
        tasks.push(adapter.upsertPlRowResultRaw(body, ex?.id ?? null));
      } else if (ex?.id) {
        tasks.push(sb.from("pl_row_results").update(body).eq("id", ex.id).then(({ error }: any) => { if (error) throw error; }));
      } else {
        tasks.push(sb.from("pl_row_results").upsert(body, { onConflict: "client_id,row_id,set_index" }).then(({ error }: any) => { if (error) throw error; }));
      }
    }
    try {
      await Promise.all(tasks);
      onChange();
      await qc.refetchQueries({ queryKey: ["pl-day-results", dayId] });
    } catch {
      toast.error("Some sets didn’t save — check your connection");
      return 0;
    } finally {
      release();
    }
    // One tap logged several sets (a set's number, or the chip): say so, with
    // Undo for a tap that wasn't meant. A typed weight is deliberate: no toast.
    if (opts?.announce) {
      toast.success(`${targets.length + 1} sets logged at ${payload.load} ${payload.unit}`, {
        description: "Change any set that went differently.",
        duration: 4000,
        action: { label: "Undo", onClick: () => void runCardHistory("undo") },
      });
    }
    return targets.length;
  };

  // ── Reps / RPE fill-down ──────────────────────────────────────────────
  // Same mental model as weight: typing reps or RPE on set N fills the sets
  // below that weren't set by hand (see planFieldCascade). Only that field is
  // written; load and completion are untouched. The screen updates first
  // (broadcast + cache patch), the server catches up behind it.
  const fieldManualRef = useRef<Record<"reps" | "rpe", Set<number>>>({ reps: new Set(), rpe: new Set() });
  // The reps / RPE each set shows from typing or a fill-down (not yet saved, or
  // saved since): the weight's fill-down saves these, so a set never saves one
  // number while showing another (an RPE typed on set 2 before set 1's weight).
  const shownFieldRef = useRef<Record<"reps" | "rpe", Map<number, string>>>({ reps: new Map(), rpe: new Map() });
  // A weight fill-down's writes in flight: the sets it's logging, and when it's done.
  const weightCascadeRef = useRef<{ targets: Set<number>; done: Promise<void> } | null>(null);
  /** This card's saved row for a set as the cache has it now (after a refetch), never an optimistic one. */
  const savedRowNow = (idx: number): any | null => {
    for (const [, data] of qc.getQueriesData({ queryKey: ["pl-day-results", dayId] })) {
      if (!Array.isArray(data)) continue;
      const r = (data as any[]).find((x) => x?.row_id === row.id && Number(x.set_index) === idx && x.id && !String(x.id).startsWith("optimistic:"));
      if (r) return r;
    }
    return null;
  };
  const fieldCascadeTokenRef = useRef(0);
  const [fieldCascade, setFieldCascade] = useState<{ token: number; targets: number[]; field: "reps" | "rpe"; value: string } | null>(null);
  const cascadeFieldFromSet = async (fromSetIndex: number, field: "reps" | "rpe", value: string, previousValue: string) => {
    if (!clientId || readonly) return;
    fieldManualRef.current[field].add(fromSetIndex);
    shownFieldRef.current[field].set(fromSetIndex, value);
    if (value === "") return; // clearing a set clears only that set
    // An RPE over the cap isn't carried down: the sets below are being made
    // lighter (capHeld) precisely so they land at the cap, so the 7.5 that set 1
    // was must never sit on set 2 as if it were what set 2 will be.
    if (field === "rpe" && capValue != null && Number(value) > capValue) return;
    const states = Array.from({ length: setCount }, (_, i) => {
      const idx = i + 1;
      const ex = existingResults.find((x: any) => x.set_index === idx) as any;
      const stored = field === "reps"
        ? (ex?.actual_reps != null ? String(ex.actual_reps) : "")
        : (ex?.actual_rpe_num != null ? String(ex.actual_rpe_num) : (ex?.actual_rpe ?? ""));
      return { index: idx, value: stored, completed: !!ex?.completed_at, manual: fieldManualRef.current[field].has(idx) };
    });
    const targets = planFieldCascade(fromSetIndex, previousValue, states);
    if (!targets.length) return;
    for (const t of targets) shownFieldRef.current[field].set(t, value);
    setFieldCascade({ token: ++fieldCascadeTokenRef.current, targets, field, value });
    const patchFor = (idx: number): Record<string, any> => field === "reps"
      ? { actual_reps: parseInt(value, 10) }
      : { actual_rpe: value, actual_rpe_num: Number(value) };
    // Sets with no saved row yet only change on screen (like the prescription
    // pre-fill) and save with the rest of the set when it's logged — creating
    // rows here would mark untouched sets as drafts.
    const saved = targets
      .map((idx) => existingResults.find((x: any) => x.set_index === idx) as any)
      .filter((ex) => ex?.id && !String(ex.id).startsWith("optimistic:"));
    // Sets a weight fill-down is logging right now have no row id yet: once it's
    // written, they're patched too, so a set never saves one value while showing
    // another (300 on set 1, then RPE 9 on set 2 before set 3's row came back).
    const inflight = weightCascadeRef.current;
    const waiting = inflight
      ? targets.filter((idx) => inflight.targets.has(idx) && !saved.some((ex: any) => Number(ex.set_index) === idx))
      : [];
    if (!saved.length && !waiting.length) return;
    qc.setQueriesData({ queryKey: ["pl-day-results", dayId] }, (old: any) => {
      let next = old;
      for (const ex of saved) next = applyOptimisticSetResult(next, { row_id: row.id, set_index: ex.set_index, ...patchFor(ex.set_index) }, ex.id);
      return next;
    });
    const writeOne = (ex: any) => {
      const body: Record<string, any> = withMemberWorkoutIndexes({
        row_id: row.id, client_id: clientId, set_index: ex.set_index, ...patchFor(ex.set_index),
      }, adapter, dayId);
      if (adapter) return adapter.upsertPlRowResultRaw(body, ex.id);
      return sb.from("pl_row_results").update(body).eq("id", ex.id).then(({ error }: any) => { if (error) throw error; });
    };
    const tasks: Array<Promise<unknown>> = saved.map(writeOne);
    if (waiting.length && inflight) {
      tasks.push(inflight.done.then(async () => {
        for (const idx of waiting) {
          const ex = savedRowNow(idx);
          if (ex) await writeOne(ex);
        }
      }));
    }
    try {
      await Promise.all(tasks);
      onChange();
    } catch {
      toast.error("Some sets didn’t save — check your connection");
    }
    await qc.refetchQueries({ queryKey: ["pl-day-results", dayId] });
  };

  const applyToRemaining = async (fromSetIndex: number, payload: { load: string; reps: string; rpe: string; unit: "kg" | "lb"; loadType?: LoadType }) => {
    if (!clientId) return;
    if (startsWorkout) beginWorkoutSession(clockScope);
    const fillLoadType: LoadType = payload.loadType ?? "external";
    const loadNum = payload.load ? Number(payload.load) : null;
    const repsNum = payload.reps ? parseInt(payload.reps, 10) : null;
    const rpeNum = payload.rpe ? Number(payload.rpe) : null;
    const tasks: Array<Promise<any>> = [];
    for (let i = fromSetIndex + 1; i <= setCount; i++) {
      const ex = existingResults.find((x) => x.set_index === i);
      if (ex?.completed_at) continue; // never touch confirmed sets
      const body: Record<string, any> = withMemberWorkoutIndexes({
        row_id: row.id,
        client_id: clientId,
        set_index: i,
        actual_load: loadNum,
        actual_load_unit: payload.unit,
        entered_value: loadNum,
        entered_unit: payload.unit,
        // a field the source set doesn't have keeps the set's own (the screen
        // keeps showing it, so blanking it here would hide a wiped value)
        actual_reps: repsNum ?? ex?.actual_reps ?? null,
        actual_rpe: payload.rpe || ex?.actual_rpe || null,
        actual_rpe_num: rpeNum ?? ex?.actual_rpe_num ?? null,
        load_type: fillLoadType,
        is_bodyweight: fillLoadType === "bodyweight",
        completed_at: null, // Draft only — must be confirmed per set
      }, adapter, dayId);
      if (adapter) {
        tasks.push(adapter.upsertPlRowResultRaw(body, ex?.id ?? null));
      } else {
        if (ex?.id) tasks.push(sb.from("pl_row_results").update(body).eq("id", ex.id));
        else tasks.push(sb.from("pl_row_results").upsert(body, { onConflict: "client_id,row_id,set_index" }));
      }
    }
    if (!tasks.length) return;
    await Promise.all(tasks);
    onChange();
    await qc.refetchQueries({ queryKey: ["pl-day-results", dayId] });
    setFillSnapshot({
      load: loadNum != null ? String(loadNum) : "",
      reps: repsNum != null ? String(repsNum) : "",
      rpe: payload.rpe ?? "",
      unit: payload.unit,
      loadType: fillLoadType,
    });
    setFillToken((t) => t + 1);
    toast.success(`Applied to ${tasks.length} remaining set${tasks.length === 1 ? "" : "s"} as draft`);
  };

  // The card's ⋯ (top right, beside the name): everything that isn't logging a set.
  const cardMenu = (
    <>
      {/* Workout Tools, one tap each, over the workout (list or Focus) */}
      {toolsActions && (
        <>
          <CardToolsRow unit={activeUnit} />
          <CardMenuSeparator />
        </>
      )}
      {!readonly && clientId && (
        <>
          {/* Undo / Redo stay open so a few taps walk back several steps. */}
          <div className="grid grid-cols-2 gap-1">
            <CardMenuItem
              data-testid="card-undo"
              disabled={!cardHistory.canUndo || cardHistory.busy}
              onSelect={(e) => { e.preventDefault(); void runCardHistory("undo"); }}
              aria-label={`Undo last change to ${name}`}
              className="h-10 justify-center rounded-lg font-semibold"
            >
              <Undo2 className="mr-1.5 h-4 w-4" /> Undo
            </CardMenuItem>
            <CardMenuItem
              data-testid="card-redo"
              disabled={!cardHistory.canRedo || cardHistory.busy}
              onSelect={(e) => { e.preventDefault(); void runCardHistory("redo"); }}
              aria-label={`Redo change to ${name}`}
              className="h-10 justify-center rounded-lg font-semibold"
            >
              <Redo2 className="mr-1.5 h-4 w-4" /> Redo
            </CardMenuItem>
          </div>
          <CardMenuItem
            data-testid="card-reset"
            disabled={!cardHistory.canReset || cardHistory.busy}
            onSelect={() => void runCardHistory("reset")}
            className="items-start rounded-lg py-2"
          >
            <RotateCcw className="mr-2 mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex flex-col leading-tight">
              <span>Reset exercise</span>
              <span className="text-[11px] text-muted-foreground">Clear everything logged here</span>
            </span>
          </CardMenuItem>
          <CardMenuSeparator />
        </>
      )}
      <CardMenuItem onSelect={() => setSwapOpen(true)} className="rounded-lg">
        <ArrowLeftRight className="mr-2 h-4 w-4" /> Swap exercise
      </CardMenuItem>
      {clientId && (
        <CardMenuItem onSelect={() => setHistoryOpen(true)} className="rounded-lg" data-testid="card-history">
          <LineChart className="mr-2 h-4 w-4" /> History & progress
        </CardMenuItem>
      )}
      {equipmentOn && (
        <CardMenuItem onSelect={() => setSetupOpen(true)} className="rounded-lg" data-testid="card-setup">
          <SlidersHorizontal className="mr-2 h-4 w-4" /> {cardSetup?.summary || cardSetup?.photo ? "Setup & equipment" : "Add your setup"}
        </CardMenuItem>
      )}
      {canSuggest && !readonly && (
        // One switch for every card (the line's ⓘ has it too).
        <CardMenuItem onSelect={() => setShowSuggestionCard(!showSuggestionCard)} className="rounded-lg" data-testid="card-suggestions">
          <Target className="mr-2 h-4 w-4" /> {showSuggestionCard ? "Turn off weight suggestions" : "Suggest weights"}
        </CardMenuItem>
      )}
      {!readonly && restOrder && effectiveRest != null && effectiveRest > 0 && (
        // every card's rest (this phone): the line above the sets starts it either way
        <CardMenuItem onSelect={() => setRestAuto(!restAuto)} className="rounded-lg" data-testid="card-rest-auto">
          <Timer className="mr-2 h-4 w-4" /> Start rest after each set
          <span className="ml-auto pl-3 text-sm text-muted-foreground" data-rest-auto-state>{restAuto ? "On" : "Off"}</span>
        </CardMenuItem>
      )}
      {cues && (
        <CardMenuItem onSelect={() => setCuesOpen((v) => !v)} className="rounded-lg">
          {cuesOpen ? <ChevronUp className="mr-2 h-4 w-4" /> : <ChevronDown className="mr-2 h-4 w-4" />}
          {cuesOpen ? "Hide cues" : "Show cues"}
        </CardMenuItem>
      )}
      <CardMenuItem onSelect={() => setHelpOpen(true)} className="rounded-lg">
        <HelpCircle className="mr-2 h-4 w-4" /> Training help
      </CardMenuItem>
      {(canMoveUp || canMoveDown || (moveCount ?? 0) > 1) && (
        <>
          <CardMenuSeparator />
          <div className="px-2 py-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            Exercise {movePosition} of {moveCount}
          </div>
          <div className="grid grid-cols-2 gap-1">
            <CardMenuItem disabled={!canMoveUp} onSelect={onMoveUp} aria-label="Move exercise up" className="h-10 justify-center rounded-lg">
              <ArrowUp className="mr-1.5 h-4 w-4" /> Up
            </CardMenuItem>
            <CardMenuItem disabled={!canMoveDown} onSelect={onMoveDown} aria-label="Move exercise down" className="h-10 justify-center rounded-lg">
              <ArrowDown className="mr-1.5 h-4 w-4" /> Down
            </CardMenuItem>
          </div>
          {(moveCount ?? 0) > 2 && (
            <>
              <div className="px-2 pb-0.5 pt-1.5 text-xs text-muted-foreground">Move to position</div>
              <div className="grid grid-cols-4 gap-1 p-1">
                {Array.from({ length: moveCount ?? 0 }, (_, i) => i + 1).map((position) => (
                  <CardMenuItem
                    key={position}
                    disabled={position === movePosition}
                    onSelect={() => onMoveTo?.(position)}
                    className="h-10 justify-center rounded-lg p-0 font-semibold"
                  >
                    {position}
                  </CardMenuItem>
                ))}
              </div>
            </>
          )}
        </>
      )}
      {canEditSets && setCount > 1 && (() => {
        // The swipe's twin for anyone who doesn't swipe (or uses a
        // keyboard / screen reader): the program's sets skip for
        // today, sets they added delete. Later sets move up; Undo on
        // the toast puts it back.
        const all = Array.from({ length: setCount }, (_, i) => i + 1);
        const planned = all.filter((n) => setKindAt(n, dbSetCount, setSession) === "planned");
        const added = all.filter((n) => setKindAt(n, dbSetCount, setSession) === "added");
        const chip = "h-10 justify-center rounded-lg border border-border p-0 font-semibold tabular-nums";
        return (
          <>
            <CardMenuSeparator />
            {planned.length > 0 && (
              <>
                <div className="px-2 pb-0.5 pt-1.5 text-xs text-muted-foreground">Skip a set today (stays in your program)</div>
                <div className="grid grid-cols-5 gap-1 p-1" data-testid="card-skip-set">
                  {planned.map((n) => (
                    <CardMenuItem key={n} onSelect={() => void takeOutSet(n)} aria-label={`Skip set ${n} of ${name} today`} className={chip}>
                      {n}
                    </CardMenuItem>
                  ))}
                </div>
              </>
            )}
            {added.length > 0 && (
              <>
                <div className="px-2 pb-0.5 pt-1.5 text-xs text-muted-foreground">Delete a set you added</div>
                <div className="grid grid-cols-5 gap-1 p-1" data-testid="card-delete-set">
                  {added.map((n) => (
                    <CardMenuItem key={n} onSelect={() => void takeOutSet(n)} aria-label={`Delete set ${n} of ${name}`} className={cn(chip, "text-destructive focus:text-destructive")}>
                      {n}
                    </CardMenuItem>
                  ))}
                </div>
              </>
            )}
          </>
        );
      })()}
      {onRemove && (
        <>
          <CardMenuSeparator />
          <CardMenuItem
            data-testid="card-remove"
            onSelect={onRemove}
            className="items-start rounded-lg py-2 text-destructive focus:bg-destructive/10 focus:text-destructive"
          >
            <Trash2 className="mr-2 mt-0.5 h-4 w-4 shrink-0" />
            <span className="flex flex-col leading-tight">
              <span className="font-semibold">Remove from this workout</span>
              <span className="text-[11px] text-muted-foreground">Only this workout. You can undo it.</span>
            </span>
          </CardMenuItem>
          {restoreActions}
        </>
      )}
    </>
  );
  const quickActions = (
    <ExerciseQuickActions
      name={name}
      howTo={hasGuide ? (
        <ExerciseHowToButton
          exerciseId={exerciseId}
          fallbackName={name}
          iconOnly
          className="h-10 w-10 shrink-0 rounded-full border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-muted hover:text-foreground dark:bg-transparent dark:hover:bg-muted [&_svg]:size-[22px]"
        />
      ) : null}
      hasNote={hasNote}
      onOpenNote={() => setNotesOpen(true)}
    />
  );

  return (
    <Card
      ref={formulaObservation.ref}
      data-workout-exercise
      data-workout-row={row?.id}
      className={cn(
        "workout-card-surface relative scroll-mt-24 overflow-hidden p-3.5 transition-[colors,box-shadow] hover:border-builder-card-border-strong sm:p-5",
      )}
    >
      {/* The name, with the card's unit (a small kg | lb switch) and its ⋯ top
          right; its role in the day under it in plain words, then its setup.
          The order lives in Focus's "Exercise N of M" and the list's own order. */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 pt-1 text-xl font-bold leading-tight tracking-tight break-words" data-exercise-name>{name}</div>
        {/* No weight to log (a walk, a plank): no kg / lb switch either. */}
        {!readonly && onUnitChange && !hideWeight && <div className="pt-1"><UnitSwitch unit={activeUnit} onChange={handleUnitToggle} /></div>}
        {(exerciseId || name) && (
          <CardMenu
            name={name}
            buttonClassName="-mr-2 -mt-0.5 h-10 w-10 shrink-0 rounded-full p-0 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg]:size-[22px]"
          >
            {cardMenu}
          </CardMenu>
        )}
        {unitAsk && (
          <UnitSwitchSheet
            ask={unitAsk}
            onKeep={() => { setUnitAsk(null); switchUnitNow(unitAsk.to, { relabel: true }); }}
            onConvert={() => { setUnitAsk(null); switchUnitNow(unitAsk.to); }}
            onClose={() => setUnitAsk(null)}
          />
        )}
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] text-muted-foreground">
        <span data-exercise-role>{purposeLabelText(purposeLabel || category)}</span>
        {lastWeekSwap && <LastWeekSwapChip swap={lastWeekSwap} unit={activeUnit} />}
      </div>
      {/* The athlete's own setup, on every card (any exercise, list or Focus, live or finished):
          what's saved on one slim line with its photo, else a quiet "Add your setup". Never required. */}
      {cardSetup && (cardSetup.summary || cardSetup.photo || cardSetup.mode !== "view") && (
        <SetupLine
          text={cardSetup.summary}
          retired={!!cardSetup.equipment?.archived_at}
          photo={cardSetup.photo}
          photoCount={cardSetup.photoCount}
          onOpen={() => setSetupOpen(true)}
        />
      )}
      {/* Standardized prescription line: Sets × Reps @ Weight | RPE (a run reads as a run:
          "3 × 8 min · 2 min easy jog between | RPE 6–7") */}
      <div className={cn("flex items-center justify-between gap-3", cardSetup ? "mt-1.5" : "mt-2.5")}>
      <div className={cn("min-w-0 flex-1 font-bold leading-tight tracking-tight text-foreground break-words", runRow || cardioRow ? "text-lg" : "text-2xl")} data-run-rx={runRow || undefined} data-rx>
        {runRow || cardioRow ? runPrescription({
          run: runRow,
          sets: row.sets,
          durationSeconds: effectivePrescribedDurationSec ?? (row as any).duration_seconds,
          restSeconds: row.rest_seconds,
          repsText: row.reps_text,
          role: row.purpose_label,
          rpe: row.rpe,
        }) : formatPrescription({
          sets: row.sets,
          repsText: row.reps_text,
          // a % stays the coach's "@ 92.5%" here: the weight it means today is the strip's
          suggestedWeight: percentageBackoffWeight != null || plannedFromMax ? null : suggestedWeight,
          unit: activeUnit,
          percentage: row.percentage,
          percentageBasis: row.percentage_basis,
          manualOverride: row.manual_override,
          rpe: row.rpe,
          rir: row.rir,
          measurementType: showTimer && !showReps ? "time" : "reps",
          durationSeconds: effectivePrescribedDurationSec,
        })}
        {row.tempo && <span className="ml-2 text-sm font-normal tracking-normal text-muted-foreground">tempo {row.tempo}</span>}
      </div>
      </div>
      {pctLine && !plannedView && (
        <p className="mt-0.5 text-xs text-muted-foreground" data-pct-line>{pctLine}</p>
      )}
      {/* Under the prescription, what it's read against, in one quiet strip:
          Last time on the left (it IS the History button: icon, chevron, press
          state) and today's Suggested on the right (one tap fills every open
          set's weight as a draft; its ⓘ explains it). With suggestions off, the Suggest
          switch takes Suggested's place; a finished card says "Next time" there. */}
      {(exerciseId || name) && (() => {
        const done = openSetCount === 0 && workedToday;
        const right = plannedView
          ? (done || readonly ? null : <PlannedLoadCell view={plannedView} onApply={clientId && openSetCount > 0 ? logOpenSetsAt : null} />)
          : canSuggest && !readonly && !showSuggestionCard
          ? <div className={cn(REF_CELL, "items-start")}><LoadSuggestionsChip highlight={!!suggestNudge} /></div>
          : showSuggestionCard && loadModel && loadPlan
            ? done
              ? <LoadSuggestionsDone next={nextTimeHint} plan={nextTimeHint?.progression ? null : loadPlan} />
              : <LoadSuggestionCard hint={loadHint} model={loadModel} plan={loadPlan} warmupReads={warmupTunes} fromName={dayRead?.fromName ?? null} picks={loadPicks} showPlan={!rxSaysPlan} onApply={!readonly && clientId && openSetCount > 0 ? async (load) => { const count=await logOpenSetsAt(load); if(count>0) formulaObservation.markApplied(formulaNextIndex); return count; } : null} />
            : null;
        return (
          <>
            <div className={REF_BAR} data-rx-refs>
              <PreviousLiftChip
                data={previousLift}
                displayUnit={activeUnit}
                onOpen={clientId ? () => setHistoryOpen(true) : undefined}
                otherOn={previousLift?.otherEquipment && previousLift.equipmentId
                  ? equipmentName(equipmentData.equipment.find((e) => e.id === previousLift.equipmentId)) || "another machine"
                  : null}
              />
              {right && <span aria-hidden="true" className={REF_DIVIDER} />}
              {right}
            </div>
            {showSuggestionCard && loadModel && loadPlan && done && (
              <LoadSuggestionsDoneNote own={dayRead?.own ?? null} next={nextTimeHint} plan={loadPlan} today={todayRead} />
            )}
          </>
        );
      })()}
      {historyOpen && clientId && (
        <DeferredExerciseHistorySheet
          clientId={clientId}
          exerciseId={exerciseId}
          exerciseName={name}
          displayUnit={activeUnit}
          currentDayIndex={dayIndex}
          currentDayId={dayId}
          // Fix a past day's sets right here, without leaving the workout.
          editable={!readonly}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {setupOpen && equipmentOn && cardSetup && (
        <SetupSheet
          open={setupOpen}
          onOpenChange={setSetupOpen}
          clientId={clientId!}
          exercise={{ id: exerciseId!, name, equipment: (exercise as any)?.equipment ?? null }}
          mode={cardSetup.mode}
          dayId={dayId}
          instance={cardSetup.instance}
          shownEquipmentId={cardSetup.equipmentId}
          noteText={noteForSetup ?? existingNote?.content ?? null}
          coachView={viewingAsClient}
        />
      )}
      {canSuggest && !readonly && suggestNudge && !showSuggestionCard && <LoadSuggestionsNudge onDismiss={suggestNudge} />}
      {row.manual_override && (row.load_kg || row.load_lb) && (
        <SuggestedLoadBadge
          load={Number(
            convertWeight(
              (row.load_kg ?? row.load_lb) as number,
              row.load_kg ? "kg" : "lb",
              activeUnit,
            ).toFixed(1),
          )}
          unit={activeUnit}
          exerciseName={name}
        />
      )}
      {!row.manual_override && computed && computed.status === "ok" && computed.load != null && looksSuspicious(Number(convertWeight(computed.load, computed.unit, activeUnit)), activeUnit) && (
        <SuggestedLoadBadge
          load={Number(convertWeight(computed.load, computed.unit, activeUnit).toFixed(1))}
          unit={activeUnit}
          exerciseName={name}
        />
      )}
      {row.percentage_basis === "none" && !hideWeight && (
        <div className="mt-1 inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
          Log the load used
        </div>
      )}
      {(row as any).cardio_target_id && focusMode && (
        // the client's cardio plan, added after the lifting (program_cardio_sync): logging it here is the day's cardio.
        // The list says it once under its Cardio heading; Focus has no heading, so the card says it.
        <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground" data-cardio-plan-row>
          <Heart className="h-3.5 w-3.5 shrink-0" aria-hidden /> Your cardio plan · now or later today
        </p>
      )}
      {/* The note as the athlete should read it: a coach's words as written, a generated one without its boilerplate (coach-notes.ts). */}
      {athleteNote && <ExerciseNotesBlock notes={athleteNote} />}
      <DeferredQuickSwapSheet
        open={swapOpen}
        onOpenChange={setSwapOpen}
        rowId={row.id}
        exerciseId={exerciseId}
        exerciseName={name}
        muscleGroup={exercise?.muscle_group ?? null}
        category={exercise?.category ?? null}
        equipment={(exercise as any)?.equipment ?? null}
        difficulty={(exercise as any)?.difficulty ?? null}
        swapContext={swapContext}
        loggedSets={existingResults.length}
        onAddInstead={onAddAfter}
      />
      <TrainingHelpSheet open={helpOpen} onOpenChange={setHelpOpen} />
      {!readonly && !trackingType.includes("time") && clientId && (() => {
        const firstSet = existingResults.find((x: any) => x.set_index === 1);
        const firstLoad = firstSet?.actual_load;
        const hasFirstWeight = firstLoad != null && isFinite(Number(firstLoad));
        const uncompletedAfterFirst = Array.from({ length: setCount }, (_, i) => i + 1)
          .filter((i) => i > 1 && !existingResults.find((x: any) => x.set_index === i && x.completed_at)).length;
        if (uncompletedAfterFirst === 0 || firstSet?.completed_at) return null;
        // Once set 1 is logged, "Repeat set N" on the next set takes over.
        // Only offer it when it would change something: Set 1 has a weight and
        // an open set below still differs (blank or another load). Otherwise
        // it's a dead row — the weight cascade already fills blanks below.
        const needsFill = hasFirstWeight && Array.from({ length: setCount }, (_, i) => i + 1).some((i) => {
          if (i === 1) return false;
          const r = existingResults.find((x) => x.set_index === i);
          if (r?.completed_at) return false;
          return r?.actual_load == null || Number(r.actual_load) !== Number(firstLoad)
            || (r.actual_load_unit ?? activeUnit) !== (firstSet?.actual_load_unit ?? activeUnit);
        });
        if (!needsFill) return null;
        const firstUnit = (firstSet?.actual_load_unit as "kg" | "lb" | undefined) ?? activeUnit;
        const displayLoad = Number(Number(firstLoad ?? 0).toFixed(2));
        const firstLoadType = resolveLoadType(firstSet?.load_type, firstSet?.is_bodyweight);
        const fillLabel = formatLoadDisplay(displayLoad, firstLoadType, firstUnit);
        const onFill = async () => {
          // Refetch fresh results before reading Set 1 so the second fill always
          // uses the current Set 1 value, not a stale cached snapshot.
          await qc.refetchQueries({ queryKey: ["pl-day-results", dayId] });
          const freshResults = (qc.getQueryData([
            "pl-day-results",
            dayId,
            clientId,
            adapter?.kind ?? null,
            adapter?.ref.ownerId ?? null,
          ]) as any[]) ?? existingResults;
          const freshFirstSet = freshResults.find((x: any) => x.set_index === 1);
          const freshFirstLoad = freshFirstSet?.actual_load;
          const freshHasFirstWeight = freshFirstLoad != null && isFinite(Number(freshFirstLoad));
          if (!freshHasFirstWeight) return;
          const freshFirstUnit = (freshFirstSet?.actual_load_unit as "kg" | "lb" | undefined) ?? activeUnit;
          setQuickFillLoading(true);
          try {
            await applyToRemaining(1, {
              loadType: resolveLoadType(freshFirstSet?.load_type, freshFirstSet?.is_bodyweight),
              load: String(freshFirstLoad),
              reps: freshFirstSet?.actual_reps != null ? String(freshFirstSet.actual_reps) : "",
              rpe: freshFirstSet?.actual_rpe_num != null
                ? String(freshFirstSet.actual_rpe_num)
                : freshFirstSet?.actual_rpe != null ? String(freshFirstSet.actual_rpe) : "",
              unit: freshFirstUnit,
            });
          } finally {
            setQuickFillLoading(false);
          }
        };
        return (
          <div className="mt-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void onFill()}
              disabled={!hasFirstWeight || quickFillLoading}
              className="w-full h-9 text-xs font-semibold disabled:opacity-50 gap-1.5"
              title={hasFirstWeight
                ? `Copy ${fillLabel} from Set 1 into the remaining ${uncompletedAfterFirst} set${uncompletedAfterFirst !== 1 ? "s" : ""}`
                : "Enter a weight in Set 1 first"}
            >
              <Zap className="h-3.5 w-3.5" />
              {`Fill All Sets with ${fillLabel}`}
            </Button>
          </div>
        );
      })()}

      {cues && cuesOpen && (
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground border-l-2 border-border pl-2">
          {typeof cues === "string" ? cues : Array.isArray(cues) ? cues.join(" · ") : null}
        </p>
      )}

      {/* Right above the sets: the rest ("Rest 3 min", the countdown while it
          runs, on the next exercise too once this one's done) and How To ·
          Note. One rest for the workout (RestLine). */}
      <RestLine
        seconds={restOrder && !readonly ? effectiveRest ?? null : null}
        auto={!restIsExplicit}
        scopeKey={clockScope}
        timerId={restRowId}
        shows={restShows}
        // before the sets are all in; a finished card shows a rest only while it runs
        idle={!readonly && openSetCount > 0}
        onStart={() => { if (startsWorkout) beginWorkoutSession(clockScope); }}
      >
        {quickActions}
      </RestLine>
      <div className={cn("mt-1 overflow-hidden rounded-md border border-builder-card-border bg-builder-inset", focusMode && "text-base")}>
        <div
          className={cn(
            "grid items-center justify-items-center gap-1.5 border-b border-builder-card-border bg-builder-card/60 px-2 py-1.5 text-xs font-medium text-muted-foreground",
            focusMode && "text-[13px]",
          )}
          style={{ gridTemplateColumns: gridTemplate }}
        >
          {/* The Set column's header is the column picker (reps, weight, timer,
              calories, velocity): the numbers under it explain themselves. */}
          {readonly ? <span>Set</span> : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Log columns for ${name}`}
                  title="Choose what to log (reps, weight, timer, calories, velocity)"
                  className="-my-1 inline-flex h-7 w-full items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span className="sr-only">Log columns</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-52">
                {([
                  ["reps", "Reps", showReps],
                  ["weight", "Weight", showWeight],
                  ["timer", "Timer", showTimer],
                  ["distance", "Distance", showDistance],
                  ["calories", "Calories", showCalories],
                  ["velocity", "Avg velocity (m/s)", showVelocity],
                ] as const).map(([field, label, on]) => (
                  <DropdownMenuItem
                    key={field}
                    onSelect={(e) => { e.preventDefault(); toggleInput(field); }}
                    className="text-xs font-semibold"
                  >
                    <span className={cn("mr-2 inline-flex h-3.5 w-3.5 items-center justify-center", !on && "opacity-0")}>
                      <Check className="h-3.5 w-3.5" />
                    </span>
                    {label}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={(e) => {
                    e.preventDefault();
                    const next = !velocityDefault;
                    void persistVelocityDefault(next)
                      .then(() => {
                        if (next && !showVelocity) {
                          const updated = { ...inputOverrides, velocity: true };
                          setInputOverridesState(updated);
                          setRowInputs(row.id, updated);
                        }
                        toast.success(next ? "Velocity will open by default on your workouts" : "Velocity default turned off");
                      })
                      .catch(() => toast.error("Could not save velocity default"));
                  }}
                  className="text-xs font-semibold"
                >
                  Velocity default: {velocityDefault ? "On" : "Off"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {showReps && <span>Reps</span>}
          {showTimer && (cardioRow || runRow ? (
            <span className="flex flex-col items-center leading-tight" title="Minutes:seconds, or hours:minutes:seconds for long sessions">
              <span>Time</span>
              <span className="text-[9px] font-normal text-muted-foreground">
                {(effectivePrescribedDurationSec ?? 0) >= 3600 || existingResults.some((result) => Number(result.completed_duration_seconds ?? 0) >= 3600) ? "hr:min:sec" : "min:sec"}
              </span>
            </span>
          ) : <span>Time</span>)}
          {showDistance && (readonly ? <span>{distanceUnit === "km" ? "Km" : "Mi"}</span> : (
            <button
              type="button"
              onClick={flipDistanceUnit}
              title={`Distance in ${distanceUnit === "km" ? "kilometres" : "miles"}: tap for ${distanceUnit === "km" ? "miles" : "kilometres"}`}
              aria-label={`Distance in ${distanceUnit === "km" ? "kilometres" : "miles"}, tap to switch`}
              data-distance-unit={distanceUnit}
              className="-my-1 inline-flex h-7 items-center justify-center rounded-md hover:bg-secondary hover:text-foreground"
            >
              {distanceUnit === "km" ? "Km" : "Mi"}
            </button>
          ))}
          {showCalories && <span title="Calories from the machine or your watch (optional)">Cal</span>}
          <EffortScaleHeader rir={showRir} />
          {showVelocity && <span title="Average concentric velocity of the set, in m/s">Avg Vel</span>}
          {!hideWeight && <span className="truncate">{loadColumnLabel(rowLoadType, activeUnit)}</span>}
          {videoColumn && (
            <span className="flex justify-center" title="A video of the set">
              <Video className="h-3.5 w-3.5" aria-hidden />
              <span className="sr-only">Video</span>
            </span>
          )}
        </div>
        {(warmupSets.length > 0 || warmupAllowed) && (
          <WarmupRows
            sets={warmupSets}
            unit={activeUnit}
            gridTemplate={gridTemplate}
            canEdit={warmupAllowed}
            onSave={async (v) => {
              const id = await saveWarmup(v);
              // a clip filmed on the open warm-up is tied to it as it saves: read it back
              if (!v.id && looseWarmupClip) void qc.invalidateQueries({ queryKey: setVideosKey(dayId) });
              return id;
            }}
            onRemove={removeWarmup}
            // added only with + Warm-up; a heavy barbell lift's logged warm-ups stay open before set 1
            // (they can still tune today's weight), folded everywhere else
            style={rampsUp ? warmupStyle : "secondary"}
            ramp={!workedToday}
            tunes={warmupTunes}
            read={warmupRead}
            suggestOn={showSuggestionCard}
            // the weight set 1's tap logs once this warm-up is in (Suggest off: it's said in the header)
            todayLoad={warmupTodayLoad}
            target={warmupTunes && loadPlan ? loadPlan : null}
            // the rows line up with the set table's columns
            columns={{ focusMode, showReps, showTimer, showDistance, showCalories, showVelocity, videoColumn }}
            effortKind={showRir ? "rir" : "rpe"}
            looseClip={looseWarmupClip}
            addToken={warmupAddToken}
            draftEditRef={warmupDraftEditRef}
            // a video for the coach on the warm-up, like a working set's (set 0)
            video={videoColumn ? ({ warmupId, logged, label }) => (
              <SetVideoCell
                clientId={clientId}
                rowId={row.id}
                dayId={dayId}
                dayTitle={dayTitle}
                exerciseName={name}
                setIndex={0}
                resultId={warmupId}
                logged={logged}
                done={false}
                readonly={readonly}
                focusMode={focusMode}
                label={label}
              />
            ) : null}
          />
        )}
        {Array.from({ length: setCount }).map((_, i) => {
          const existing = existingResults.find((x) => x.set_index === i + 1);
          const prevExisting = i > 0 ? existingResults.find((x) => x.set_index === i) : undefined;
          // A swipe left takes the set out: Delete one they added, Skip one of
          // the program's (the card's ⋯ has the same for anyone who doesn't swipe).
          const removal = canEditSets ? setRemoval(i + 1, dbSetCount, setSession) : null;
          return (
            <SwipeToReveal
              key={i}
              variant="row"
              enabled={!!removal}
              actionText={removal === "skip" ? "Skip" : "Delete"}
              tone={removal === "skip" ? "neutral" : "destructive"}
              actionLabel={removal === "skip" ? `Skip set ${i + 1} of ${name} today` : `Delete set ${i + 1} of ${name}`}
              onAction={() => void takeOutSet(i + 1)}
            >
            <SetRow
              prOn={cardSetup?.prOn ?? null}
              rowId={row.id}
              workoutId={dayId}
              clockScope={clockScope}
              startsWorkout={startsWorkout}
              exerciseId={exerciseId ?? null}
              exerciseName={name}
              clientId={clientId}
              setIndex={i + 1}
              setCount={setCount}
              gridTemplate={gridTemplate}
              showReps={showReps}
              showTimer={showTimer}
              showDistance={showDistance}
              distanceUnit={distanceUnit}
              showCalories={showCalories}
              showVelocity={showVelocity}
              prescribedDurationSeconds={effectivePrescribedDurationSec}
              onTimerTargetChange={pickTimerTarget}
              onTimerCascade={cascadeTimerFromSet}
              existing={existing}
              prevExisting={prevExisting}
              repMaxBests={repMaxBests}
              assistedBests={assistedBests}
              defaultLoadType={defaultLoadType}
              targetReps={row.reps_text}
              targetRpe={row.rpe}
              targetRir={row.rir}
              suggestedWeight={openSetWeight}
              loadHint={loadHint}
              quickLoad={quickLoad}
              lastTimeWeight={activeUnit === "kg" ? (previousLift?.normalizedKg ?? null) : (previousLift?.normalizedLb ?? null)}
              repTarget={repTarget}
              rpeTarget={rpeTarget}
              rirTarget={rirTarget}
              isNextSet={frontier === i + 1}
              // never "Same as set 1" after a set over the RPE cap: the cap just made the next one lighter
              repeat={frontier === i + 1 && !capHeld ? repeatPrevious : null}
              onApplyToRemaining={applyToRemaining}
              cascade={cascade}
              autoFilled={cascadeOriginRef.current.get(i + 1) === "auto"}
              onCascadeFromSet={cascadeFromSet}
              fieldCascade={fieldCascade}
              onFieldCascade={cascadeFieldFromSet}
              forceHydrateToken={fillToken}
              forcedFill={fillSnapshot}
              restore={restore}
              readonly={readonly}
              unit={activeUnit}
              hideWeight={hideWeight}
              focusMode={focusMode}
              onChange={onChange}
              onSwitchUnit={!readonly && onUnitChange && !hideWeight ? switchUnitNow : undefined}
              videoColumn={videoColumn}
              dayTitle={dayTitle}
              registerHandle={registerSetRow}
            />
            </SwipeToReveal>
          );
        })}
        {/* Program sets skipped today: said once, quietly (+ Add set brings one back). */}
        {skippedToday > 0 && (
          <p className="px-3 py-1.5 text-[12px] text-muted-foreground" data-sets-skipped={skippedToday}>
            {skippedToday === 1 ? "1 set" : `${skippedToday} sets`} skipped today, still in your program
          </p>
        )}
        {/* A set went over the RPE cap: the open sets start lighter (their cells
            already hold it when untouched). Quiet, and only while sets are left. */}
        {runLine && (
          <p className="px-3 py-1.5 text-[12px] font-medium tabular-nums text-muted-foreground" data-run-summary>{runLine}</p>
        )}
        {!capHeld && backoffPlan?.adjust && openSetCount > 0 && !readonly && (
          <p className="px-3 py-1.5 text-[12px] text-muted-foreground" data-backoff-adjust={backoffPlan.adjust.dir}>
            Top set hit RPE {fmtNum(backoffPlan.adjust.rpe)}, {backoffPlan.adjust.dir === "down" ? "over" : "under"} its {backoffPlan.adjust.target} · back-offs {fmtNum(backoffPlan.load)} {activeUnit}
          </p>
        )}
        {capHeld && openSetCount > 0 && !readonly && (
          <p className="px-3 py-1.5 text-[12px] text-muted-foreground" data-rpe-cap-next>
            Set {capHeld.over.set} hit RPE {fmtNum(capHeld.over.rpe)}, over the RPE {fmtNum(capValue as number)} cap · next sets {fmtNum(capHeld.load)} {activeUnit}
          </p>
        )}
        {/* The latest set strayed from the plan: one quiet line, amber when it
            was harder or short of the reps. */}
        {setNote && (
          <p className="flex items-start gap-2 px-3 py-1.5 text-[12px] leading-snug text-muted-foreground" data-set-guidance={setNote.kind}>
            <span aria-hidden className={cn("mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full", setNote.kind === "easier" ? "bg-muted-foreground/50" : "bg-warning")} />
            <span>{setNote.text}</span>
          </p>
        )}
        {/* One tap adds a working set; a warm-up is its own small "+ Warm-up"
            beside it (only where warm-ups can be logged). */}
        {!readonly && adapter?.kind !== "member" && (
          <div className="flex items-center justify-center gap-1 border-t border-builder-card-border bg-background/80 py-1">
            <Button
              type="button"
              variant="ghost"
              className="h-10 rounded-full px-4 text-[13px] font-semibold text-muted-foreground hover:text-foreground"
              onClick={() => void addSet()}
              disabled={!canAddSet}
              aria-label={`Add set to ${name}`}
            >
              <span className="text-base font-medium leading-none" aria-hidden>+</span>
              Add set
            </Button>
            {warmupAllowed && (
              <Button
                type="button"
                variant="ghost"
                className="h-10 rounded-full px-3 text-xs font-medium text-muted-foreground hover:text-foreground"
                onClick={() => {
                  // the new row mounts now, so its weight box opens inside this tap (keyboard up)
                  flushSync(() => setWarmupAddToken((t) => t + 1));
                  warmupDraftEditRef.current?.();
                }}
                disabled={warmupAtLimit}
                aria-label={`Add warm-up set to ${name}`}
                title={warmupsRead && !workedToday ? "Your last warm-up sets today's weight" : "Logged, never counted as a set"}
              >
                + Warm-up
              </Button>
            )}
          </div>
        )}
      </div>
      <ExerciseNotesSheet
        open={notesOpen}
        onOpenChange={setNotesOpen}
        clientId={clientId}
        dayId={dayId}
        dayTitle={dayTitle}
        rowId={row.id}
        exerciseId={exerciseId}
        exerciseName={name}
        existingNote={existingNote}
        loading={notesLoading}
        onSaved={(content) => {
          onNoteChange();
          // "Rack height 30" typed into a note: offer to keep it as the card's setup
          if (!equipmentOn || readonly || !content) return;
          const found = settingsFromNote(content);
          if (!found.length) return;
          const saved = cardSetup?.summary ?? "";
          if (found.every((f) => saved.toLowerCase().includes(`${f.label} ${f.value}`.toLowerCase()))) return;
          setNoteForSetup(content);
          toast("Save it as your setup?", {
            description: `${found.map((f) => `${f.label} ${f.value}`).join(" · ")} shows on this card every time.`,
            action: { label: "Save", onClick: () => setSetupOpen(true) },
            duration: 6000,
          });
        }}
      />
    </Card>
  );
}


/**
 * Save an exercise note with a single automatic retry when the database
 * connection reports "current transaction is aborted, commands ignored
 * until end of transaction block" (Postgres SQLSTATE 25P02). That state
 * is left behind on a pooled connection when a prior statement on the
 * same transaction failed; the next request on the same connection will
 * keep failing until the transaction is rolled back. PostgREST resets
 * the connection between requests, so a short delay + one retry is
 * enough to land the upsert cleanly.
 */
async function saveExerciseNoteWithRetry(doSave: () => Promise<void>) {
  const isAbortError = (err: unknown) => {
    const e = err as { code?: string; message?: string } | null | undefined;
    if (!e) return false;
    if (e.code === "25P02") return true;
    const msg = String(e.message ?? "").toLowerCase();
    return msg.includes("current transaction is aborted");
  };
  try {
    await doSave();
  } catch (err) {
    if (!isAbortError(err)) throw err;
    // Give the pooled connection a beat to roll back before retrying.
    await new Promise((r) => setTimeout(r, 200));
    try {
      await doSave();
    } catch (retryErr) {
      // Surface a friendlier message; original error is preserved upstream
      // via console for debugging.
      // eslint-disable-next-line no-console
      console.error("Exercise note save failed after retry", retryErr);
      throw retryErr;
    }
  }
}

function ExerciseNotesSheet({ open, onOpenChange, clientId, dayId, dayTitle, rowId, exerciseId, exerciseName, existingNote, loading = false, onSaved }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  clientId: string | undefined;
  dayId: string;
  dayTitle: string;
  rowId: string;
  exerciseId: string | null;
  exerciseName: string;
  existingNote?: any;
  loading?: boolean;
  /** After a save, with what was saved. */
  onSaved: (content?: string) => void;
}) {
  const [draft, setDraft] = useState(existingNote?.content ?? "");
  // Only re-hydrate the draft when the sheet (re)opens or the underlying
  // note row changes identity. Resetting on every `content` change wiped
  // out user edits whenever a refetch came back with the previous saved
  // content, making it feel like the note couldn't be edited.
  useEffect(() => { setDraft(existingNote?.content ?? ""); }, [existingNote?.id, open]);
  // This workout's note's earlier versions, and which older note is being edited in place.
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  useEffect(() => { if (!open) { setVersionsOpen(false); setEditingId(null); } }, [open]);
  const adapter = useOptionalAdapter();
  const qc = useQueryClient();
  // A coaching client's note goes to their coach in Messages (a member has no coach; a coach in
  // "View as client" isn't the athlete talking, so nothing is sent then).
  const { isCoaching } = useServiceTier();
  const { isImpersonating } = useClientImpersonation();
  const toCoach = isCoaching && !isImpersonating;

  // Per-exercise note history. Lazy: only fetched when the sheet is open,
  // keyed by canonical exercise identity, and cached so reopening is instant.
  // Same table (pl_exercise_notes) the coach view / POV read — one source.
  // Ordered by the day each note was written: an edit never moves a note.
  const { data: historyRaw = [], isLoading: historyLoading } = useQuery({
    queryKey: ["exercise-note-history", clientId, exerciseId ?? "", exerciseName],
    enabled: open && !!clientId,
    staleTime: 30_000,
    queryFn: async () => {
      let q = sb
        .from("pl_exercise_notes")
        .select(
          "id, exercise_id, exercise_name, content, status, created_at, updated_at, edited_at, day_id, pl_days(title, day_index, pl_weeks(week_index, pl_blocks(name)))",
        )
        .eq("client_id", clientId!)
        .order("created_at", { ascending: false })
        .limit(50);
      q = exerciseId ? q.eq("exercise_id", exerciseId) : q.eq("exercise_name", exerciseName);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as any[];
    },
  });
  const history = useMemo(
    () =>
      selectExerciseNoteHistory(historyRaw as any[], {
        exerciseId,
        exerciseName,
        excludeNoteId: existingNote?.id ?? null,
        excludeDayId: dayId,
        limit: 20,
      }),
    [historyRaw, exerciseId, exerciseName, existingNote?.id, dayId],
  );

  /** Rewords a note already written (this workout's or an older one): the same row, never a second note. */
  const updateNote = async (id: string, content: string) => {
    // the database keeps the wording it replaces and stamps the edit; the coach's card follows it
    const payload = { content, status: "edited" };
    await saveExerciseNoteWithRetry(async () => {
      if (adapter) {
        await adapter.upsertPlExerciseNoteRaw(payload, id);
      } else {
        const { error } = await sb.from("pl_exercise_notes").update(payload).eq("id", id);
        if (error) throw error;
      }
    });
    qc.invalidateQueries({ queryKey: ["exercise-note-history", clientId] });
    qc.invalidateQueries({ queryKey: ["exercise-note-revisions", id] });
    qc.invalidateQueries({ queryKey: ["workout-note-card", "exercise", id] });
    qc.invalidateQueries({ queryKey: ["client-workout-notes", clientId ?? null] });
  };

  const editingOlder = !!editingId;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" hideCloseButton className="keyboard-aware-bottom-sheet h-[88vh] overflow-y-auto p-0 sm:max-w-xl sm:mx-auto sm:rounded-t-2xl">
        <SheetHeader className="sticky top-0 z-10 bg-background/95 backdrop-blur border-b border-border px-5 py-3 text-left">
          <SheetTitle className="text-base font-bold">{exerciseName}</SheetTitle>
          <SheetDescription className="text-xs">{dayTitle} · Exercise notes</SheetDescription>
        </SheetHeader>
        <div className="px-5 py-4 space-y-5 pb-32">
          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`exercise-note-${rowId}`} className="text-[13px] font-semibold">{toCoach ? "Note for your coach" : "Your note"}</label>
              {existingNote && (
                <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground" data-note-dates>
                  <span>{noteDay(existingNote.created_at)}</span>
                  {isNoteEdited(existingNote) && (
                    <>
                      <span aria-hidden>·</span>
                      <EditedToggle note={existingNote} open={versionsOpen} onToggle={() => setVersionsOpen((v) => !v)} />
                    </>
                  )}
                </span>
              )}
            </div>
            {loading && !existingNote ? (
              <div className="mt-1 h-[140px] w-full jf-skeleton rounded-md border border-border bg-muted/40" aria-busy="true" aria-label="Loading note" />
            ) : (
              <Textarea
                id={`exercise-note-${rowId}`}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={6}
                placeholder="How did this exercise feel? Form cues, pain, PRs, equipment notes… (tap to edit anytime)"
                className="mt-1"
              />
            )}
            {existingNote && (
              <NoteVersions
                noteId={existingNote.id}
                note={existingNote}
                open={versionsOpen}
                onRestore={(content) => setDraft(content)}
                className="mt-3"
              />
            )}
            {toCoach ? (
              <p className="mt-1.5 text-[11px] text-muted-foreground" data-exercise-note-to-coach>
                {existingNote?.coach_message_id
                  ? "In your coach's Messages. Edits update that same message."
                  : "Goes to your coach in Messages."}
              </p>
            ) : existingNote && (
              <p className="mt-1.5 text-[11px] text-muted-foreground">
                Edit it anytime. Earlier versions are kept.
              </p>
            )}
          </div>

          {/* Previous notes for THIS exercise, by the day each was written,
              newest first. Each one edits in place (the same note, its earlier
              wording kept), never as a new note. */}
          <div data-testid="exercise-note-history">
            <div className="text-[13px] font-semibold">Previous notes</div>
            {historyLoading ? (
              <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading history…
              </div>
            ) : history.length === 0 ? (
              <p className="mt-2 text-xs text-muted-foreground">
                No previous notes for this exercise yet.
              </p>
            ) : (
              <ul className="mt-2 space-y-2">
                {history.map((n) => (
                  <NoteHistoryItem
                    key={n.id}
                    note={n}
                    canEdit={!!clientId}
                    editing={editingId === n.id}
                    onEdit={(on) => setEditingId(on ? n.id : null)}
                    onSave={async (content) => {
                      await updateNote(n.id, content);
                      setEditingId(null);
                      toast.success("Note updated");
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
        </div>
        {/* One save button on screen at a time: an older note being edited has its own. */}
        {!editingOlder && (
        <div
          className="sticky bottom-0 left-0 right-0 border-t border-border bg-background/95 backdrop-blur px-5 pt-3 space-y-2"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom), 0.75rem)" }}
        >
          <ActionButton
            className="w-full"
            size="lg"
            loadingLabel="Saving…"
            successLabel={existingNote ? "Updated" : "Saved"}
            successToast={existingNote ? "Note updated" : toCoach ? "Sent to your coach" : "Note saved"}
            disabled={!clientId || (draft.trim() === (existingNote?.content ?? "").trim())}
            onAction={async () => {
              if (!clientId) return;
              const trimmed = draft.trim();
              // the card the coach had before this save (an edit updates it; only a note's first words post one)
              const cardBefore: string | null = existingNote?.coach_message_id ?? null;
              if (existingNote) {
                await updateNote(existingNote.id, trimmed);
              } else {
                if (!trimmed) throw new Error("Note is empty");
                const payload = {
                  client_id: clientId,
                  day_id: dayId,
                  row_id: rowId,
                  exercise_id: exerciseId,
                  exercise_name: exerciseName,
                  content: trimmed,
                  status: "new",
                };
                await saveExerciseNoteWithRetry(async () => {
                  if (adapter) {
                    await adapter.upsertPlExerciseNoteRaw(payload, null);
                  } else {
                    const { error } = await sb.from("pl_exercise_notes").insert(payload);
                    if (error) throw error;
                  }
                });
                qc.invalidateQueries({ queryKey: ["exercise-note-history", clientId] });
                qc.invalidateQueries({ queryKey: ["client-workout-notes", clientId] });
              }
              // the database put a new card in the coach's Messages: push them. An edit only
              // updates the card they already have, so it never pushes.
              if (toCoach && !cardBefore) {
                void (async () => {
                  const { data } = await sb.from("pl_exercise_notes").select("coach_message_id").eq("client_id", clientId).eq("day_id", dayId).eq("row_id", rowId).maybeSingle();
                  if (data?.coach_message_id && data.coach_message_id !== cardBefore) await pushWorkoutNote(data.coach_message_id);
                })().catch(() => {});
              }
              onSaved(trimmed);
            }}
          >
            <StickyNote className="mr-2 h-4 w-4" /> {existingNote ? "Update Note" : "Save Note"}
          </ActionButton>
          <Button variant="outline" className="w-full" size="lg" onClick={() => onOpenChange(false)}>
            <ArrowLeft className="mr-2 h-4 w-4" /> Back to Workout
          </Button>
        </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/**
 * One earlier note: the day it was written first (an edit never changes it),
 * where it was, the words (long ones fold), "Edited …" opening its earlier
 * versions, and Edit, which rewords it right here.
 */
function NoteHistoryItem({ note, canEdit, editing, onEdit, onSave }: {
  note: any;
  canEdit: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onSave: (content: string) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [draft, setDraft] = useState<string>(note.content ?? "");
  const [saving, setSaving] = useState(false);
  const content: string = note.content ?? "";
  const isLong = content.length > NOTE_PREVIEW_CHARS;
  const ctx = noteContextLabel(note);
  const written = note.created_at ? format(parseISO(note.created_at), "MMM d, yyyy") : "";
  const unchanged = draft.trim() === content.trim();
  const save = async () => {
    if (saving || unchanged || !draft.trim()) return;
    setSaving(true);
    try {
      await onSave(draft.trim());
    } catch (err) {
      toast.error((err as Error)?.message || "Couldn't save the note. Try again.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <li className={cn("rounded-xl border p-3", editing ? "border-foreground/40 bg-card" : "border-border bg-secondary/30")} data-note-history-item={note.id}>
      <div className="flex items-center gap-2 text-[11px]">
        <span className="shrink-0 font-semibold text-foreground">{written}</span>
        {ctx && <span className="min-w-0 truncate text-muted-foreground">{ctx}</span>}
        {canEdit && !editing && (
          <button
            type="button"
            onClick={() => { setDraft(content); onEdit(true); }}
            className="-my-2 ml-auto inline-flex h-9 shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] font-semibold text-muted-foreground active:bg-muted"
            aria-label={`Edit your note from ${written}`}
            data-note-history-edit
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit
          </button>
        )}
      </div>
      {editing ? (
        <>
          <Textarea
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={4}
            className="mt-2"
            aria-label={`Your note from ${written}`}
          />
          <div className="mt-2 flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" className="h-10" onClick={() => onEdit(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="button" className="h-10 min-w-[88px]" onClick={() => void save()} disabled={saving || unchanged || !draft.trim()} data-note-history-save>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className={cn("mt-1 whitespace-pre-wrap text-sm", isLong && !expanded && "line-clamp-2")}>
            {content}
          </p>
          {isLong && (
            <button
              type="button"
              className="mt-0.5 text-[11px] font-semibold text-muted-foreground underline underline-offset-2"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? "Show less" : "Read more"}
            </button>
          )}
        </>
      )}
      {isNoteEdited(note) && (
        <div className="mt-1.5">
          <EditedToggle note={note} open={versionsOpen} onToggle={() => setVersionsOpen((v) => !v)} />
          <NoteVersions
            noteId={note.id}
            note={note}
            open={versionsOpen}
            onRestore={canEdit ? (c) => { setDraft(c); if (!editing) onEdit(true); } : undefined}
            className="mt-2"
          />
        </div>
      )}
    </li>
  );
}

/** How long a weight typed in the other unit waits for the card's KG / LB switch to render. */
const UNIT_PICK_WAIT_MS = 5000;

/** The card's way into one set row: the chip logs through the set's own number. */
type SetRowHandle = { logAt: (load: number) => Promise<number> };

function SetRow({
  rowId, workoutId, clockScope, startsWorkout = true, exerciseId, exerciseName, clientId, setIndex, existing, prevExisting,
  targetReps, targetRpe, targetRir, suggestedWeight, loadHint = null, quickLoad = null, lastTimeWeight,
  repTarget, rpeTarget, rirTarget,
  repMaxBests = null,
  assistedBests = null,
  defaultLoadType = "external",
  isNextSet = true,
  repeat = null, onApplyToRemaining, forceHydrateToken = 0,
  forcedFill = null,
  restore = null,
  cascade = null,
  autoFilled = false,
  onCascadeFromSet,
  fieldCascade = null,
  onFieldCascade,
  readonly = false, unit = "kg", hideWeight = false, focusMode = false, onChange,
  setCount, showReps = true, showTimer = false, showDistance = false, distanceUnit = "km", showCalories = false, showVelocity = false, gridTemplate, prescribedDurationSeconds = null,
  onTimerTargetChange,
  onTimerCascade,
  videoColumn = false,
  registerHandle,
  dayTitle = "",
  onSwitchUnit,
  prOn = null,
}: {
  /** The machine the set was done on, when its weight means nothing on another one (a PR says which). */
  prOn?: string | null;
  loadHint?: LoadSuggestion | null;
  /** The card's KG / LB switch: a weight typed in the other unit switches it, then saves. */
  onSwitchUnit?: (u: "kg" | "lb") => void;
  rowId: string;
  workoutId?: string | null;
  clockScope: string;
  /** Logging starts the workout's clock (false: the day's cardio, done any time that day). */
  startsWorkout?: boolean;
  exerciseId?: string | null;
  exerciseName?: string | null;
  clientId: string | undefined;
  setIndex: number;
  setCount?: number;
  /** Which inputs this row shows — Timer is just another optional column. */
  showReps?: boolean;
  showTimer?: boolean;
  /** Optional distance input (runs by default), in distanceUnit; never needed for the set to count as done. */
  showDistance?: boolean;
  distanceUnit?: DistanceUnit;
  /** Optional calories input (cardio rows by default); never needed for the set to count as done. */
  showCalories?: boolean;
  /** Optional average concentric velocity (m/s) input; multi-rep sets use the final rep. */
  showVelocity?: boolean;
  /** Shared grid-template-columns string from the exercise card header. */
  gridTemplate?: string;
  prescribedDurationSeconds?: number | null;
  onTimerTargetChange?: (seconds: number | null) => void;
  /** Fill eligible sets below with this timer result. */
  onTimerCascade?: (fromSetIndex: number, seconds: number) => void | Promise<void>;
  existing?: any;
  prevExisting?: any;
  targetReps?: string | null;
  targetRpe?: string | null;
  targetRir?: string | null;
  suggestedWeight?: number | null;
  /**
   * The weight one tap on this set's number logs while its box is empty (what
   * Suggested or the coach's planned weight fills). Never shown in the box.
   */
  quickLoad?: number | null;
  lastTimeWeight?: number | null;
  repTarget?: RangeTarget;
  rpeTarget?: RangeTarget;
  rirTarget?: RangeTarget;
  /** Historical best set per exact rep count (1–12) for PR badge detection. */
  repMaxBests?: Map<number, PreviousLiftLog> | null;
  /** Lowest historical assistance per rep count (assisted exercises only). */
  assistedBests?: Map<number, PreviousLiftLog> | null;
  /** Exercise-library default load type (assisted machines open in Assisted). */
  defaultLoadType?: LoadType;
  /** First set without a completion — where helper chips appear. */
  isNextSet?: boolean;
  /** Offered on the next set: repeat the last logged set into every open set below. */
  repeat?: { fromSet: number; label: string; overwrites: boolean; values: { load: string; reps: string; rpe: string; unit: "kg" | "lb"; loadType?: LoadType } } | null;
  onApplyToRemaining?: (fromSetIndex: number, payload: { load: string; reps: string; rpe: string; unit: "kg" | "lb"; loadType?: LoadType }) => Promise<void> | void;
  /** Bumped by parent after a "Fill All Sets" write to force re-hydration
   *  from the freshly-saved `existing` even if the recent-save guard would
   *  otherwise block it. */
  forceHydrateToken?: number;
  /** Snapshot of values just written by Fill All Sets — used to bypass
   *  the cache race when force-hydrating. */
  forcedFill?: { load: string; reps: string; rpe: string; unit: "kg" | "lb"; loadType?: LoadType; includeFirst?: boolean } | null;
  /** Undo / redo / reset from the card's ⋯ menu: the sets just written (a set missing here was cleared). */
  restore?: { token: number; sets: CardSet[] } | null;
  /** Broadcast of a cascade the parent just applied + persisted. */
  cascade?: {
    token: number;
    targets: number[];
    load: string;
    loadType: LoadType;
    unit: "kg" | "lb";
    reps: string;
    rpe: string;
  } | null;
  /** True when this set's values came from a cascade above (not typed or confirmed by hand). */
  autoFilled?: boolean;
  /** Reps/RPE fill-down the parent just applied + persisted. */
  fieldCascade?: { token: number; targets: number[]; field: "reps" | "rpe"; value: string } | null;
  /** Called when this set's reps/RPE is typed by hand — starts the fill-down. */
  onFieldCascade?: (fromSetIndex: number, field: "reps" | "rpe", value: string, previousValue: string) => void | Promise<void>;
  /** Called when this set's load is manually changed — starts the cascade. */
  onCascadeFromSet?: (
    fromSetIndex: number,
    payload: { load: string; loadType: LoadType; unit: "kg" | "lb"; reps: string; rpe: string },
    opts?: { announce?: boolean },
  ) => void | number | Promise<void | number>;
  readonly?: boolean;
  unit?: "kg" | "lb";
  hideWeight?: boolean;
  focusMode?: boolean;
  onChange: () => void;
  /** The set ends in a video cell (a coaching client: film or attach this set for the coach). */
  videoColumn?: boolean;
  /** The workout's name, for the set video's chat card. */
  dayTitle?: string;
  /** The card's way into this set: log it at a weight (the chip) or open its weight box (a range). */
  registerHandle?: (setIndex: number, handle: SetRowHandle | null) => void;
}) {
  const { user } = useAuth();
  const { isImpersonating, client: povClient } = useClientImpersonation();
  const adapter = useOptionalAdapter();
  const qc = useQueryClient();
  // Display weight is the raw value the client typed. The KG/LB toggle is
  // display-only: it changes labels/preferences, never the saved number.
  // Helper to format a weight value for display — rounds to 4 sig figs and
  // strips trailing zeros to avoid showing '110.0001' instead of '110'.
  const fmtLoad = (v: number | null | undefined): string => {
    if (v == null) return "";
    const rounded = Math.round(v * 10000) / 10000; // 4 decimal places max
    return fmtNum(rounded);
  };
  const existingDisplayLoad = fmtLoad(displayLoadInUnit(existing, unit));
  // A set nobody has touched starts empty (the blue box): the card's Suggested
  // or planned weight is one tap away, never put in for them.
  const [load, setLoad] = useState(existingDisplayLoad);
  // The unit `load` is written in. It changes in the same update as `load`, so
  // the saved pair is always physically consistent. Saving `load` with the
  // card's current `unit` instead let one render pair the old number with a
  // new unit after a kg/lb flip, and a save in that render stored e.g. 135 kg
  // for a set typed as 135 lb (Jared McIntyre, Paused Bench, Oct 2026).
  const [loadUnit, setLoadUnit] = useState<"kg" | "lb">(unit);
  const unitRef = useRef(unit);
  unitRef.current = unit;
  const setLoadPaired = (next: string | ((prev: string) => string)) => {
    setLoad(next as any);
    setLoadUnit(unitRef.current);
  };
  const serverVelocity = (existing as any)?.mean_concentric_velocity_mps != null ? Number((existing as any).mean_concentric_velocity_mps) : null;
  const serverVelocityText = serverVelocity != null ? String(serverVelocity) : "";
  // what the server holds now: a save sends the velocity only when it's been changed from this,
  // so saving the reps or RPE never wipes (or claims as typed) a speed read from the set's video
  const serverVelocityRef = useRef(serverVelocityText);
  serverVelocityRef.current = serverVelocityText;
  const velocityFromVideo = (existing as any)?.velocity_source === "video";
  const velocityEstimated = (existing as any)?.velocity_quality === "estimated";
  const [velocity, setVelocity] = useState(serverVelocityText);
  // what this set is expected to move at, from the athlete's own measured sets (velocity-model.ts):
  // shown only in the empty box, as "≈0.42", never as a value
  const velocityModel = useVelocityModel(clientId, exerciseId, showVelocity);
  const velocityRef = useRef(velocity);
  velocityRef.current = velocity;
  const velocityFocusedRef = useRef(false);
  useEffect(() => {
    const shown = velocityRef.current.trim() === "" ? null : Number(velocityRef.current);
    if (velocityFocusedRef.current || shown === serverVelocity) return;
    setVelocity(serverVelocityText);
    // already saved (a video's read, another device): shown, never saved a second time
    adoptShownAsSaved(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverVelocity]);
  const velocityChanged = (typed: string) => {
    const a = typed.trim();
    const b = serverVelocityRef.current;
    if (!a || !b) return a !== b;
    return Number(a) !== Number(b);
  };
  // Calories for a cardio set (from the machine or a watch). Optional.
  const serverCalories = (existing as any)?.actual_calories != null ? Number((existing as any).actual_calories) : null;
  const [calories, setCalories] = useState(serverCalories != null ? String(serverCalories) : "");
  const [caloriesEdited, setCaloriesEdited] = useState(false);
  // a save landing mid-typing must never replace what's still being typed
  const caloriesFocusedRef = useRef(false);
  useEffect(() => {
    if (caloriesFocusedRef.current) return;
    setCalories(serverCalories != null ? String(serverCalories) : "");
  }, [serverCalories]);
  // A run's distance (stored in metres, shown in the card's km / mi). Optional.
  const serverDistanceM = (existing as any)?.actual_distance_m != null ? Number((existing as any).actual_distance_m) : null;
  const [distance, setDistance] = useState(() => distanceInputValue(serverDistanceM, distanceUnit));
  const [distanceEdited, setDistanceEdited] = useState(false);
  const distanceFocusedRef = useRef(false);
  useEffect(() => {
    if (distanceFocusedRef.current) return;
    setDistance(distanceInputValue(serverDistanceM, distanceUnit));
  }, [serverDistanceM, distanceUnit]);
  // what a save writes for the distance box (nothing when the row has no box)
  const distanceFields = (raw: string, u: DistanceUnit) => {
    if (!showDistance) return {};
    const meters = raw ? parseDistanceInput(raw, u) : null;
    return { actual_distance_m: meters, actual_distance_unit: meters != null ? u : null };
  };
  // Timer result for this set (seconds actually performed). Local state keeps
  // the cell responsive; the server value re-hydrates it whenever it changes.
  const serverDuration =
    (existing as any)?.completed_duration_seconds != null
      ? Number((existing as any).completed_duration_seconds)
      : null;
  const [durationSec, setDurationSec] = useState<number | null>(serverDuration);
  useEffect(() => {
    setDurationSec(serverDuration);
  }, [serverDuration]);
  // Bodyweight (BW) sets store a 0 numeric load plus this flag, so BW counts
  // as a real logged set without polluting weight PRs / volume with fake 0s.
  // Load type: external | bodyweight | assisted. Assisted stores a positive
  // assistance value (never a negative weight, never a fake bodyweight set).
  const [loadType, setLoadType] = useState<LoadType>(
    existing ? resolveLoadType((existing as any).load_type, (existing as any).is_bodyweight) : defaultLoadType,
  );
  const bw = loadType === "bodyweight";
  const setBw = (next: boolean) => setLoadType(next ? "bodyweight" : "external");
  // Derive the prescribed reps/RPE for Quick Log auto-fill.
  const prescribedRepsStr = (() => {
    // Rep ranges pre-fill the TOP end (8-10 → 10): clients most often hit the
    // top of the prescribed range, so that's the least-editing default.
    if (repTarget?.max != null) return String(repTarget.max);
    if (repTarget?.exact != null) return String(repTarget.exact);
    if (repTarget?.min != null) return String(repTarget.min);
    // Extract only the FIRST number from the reps_text. Patterns like "12, 6, 12"
    // (drop sets) must not be stripped of commas and concatenated — that turns
    // "12, 6, 12" into "126" which is then displayed as the pre-filled reps value.
    if (targetReps) { const m = String(targetReps).match(/(\d+)/); return m ? m[1] : ""; }
    return "";
  })();
  const prescribedRpeStr = (() => {
    // RPE ranges default to the TOP end, matching reps (7–8 => 8).
    if (rpeTarget?.max != null) return String(rpeTarget.max);
    if (rpeTarget?.exact != null) return String(rpeTarget.exact);
    if (rpeTarget?.min != null) return String(rpeTarget.min);
    if (targetRpe) return String(targetRpe).replace(/[^0-9.]/g, "").slice(0, 4);
    if (rirTarget?.exact != null) return String(Math.min(10, Math.max(0, 10 - rirTarget.exact)));
    if (rirTarget?.max != null) return String(Math.min(10, Math.max(0, 10 - rirTarget.max)));
    return "";
  })();
  // Initialize reps/RPE from actual (if logged) OR fall back to prescribed (Quick Log).
  const [reps, setReps] = useState(existing?.actual_reps?.toString() ?? prescribedRepsStr);
  // the set's expected bar speed: its weight (typed, else what a tap logs it at) and reps against the
  // athlete's own line, moved by how today's measured sets ran; null when the line can't speak for it
  const expectedVelocity = useMemo(() => {
    if (!showVelocity || !velocityModel?.model.ok || loadType !== "external") return null;
    const typed = Number(load);
    const w = typed > 0 ? typed : Number(suggestedWeight ?? 0);
    const inKg = typed > 0 ? loadUnit === "kg" : unit === "kg";
    const kg = inKg ? w : w * 0.45359237;
    const r = Number(reps);
    if (!(kg > 0) || !(r >= 1)) return null;
    return predictVelocity(velocityModel.model, kg, r, velocityModel.today);
  }, [showVelocity, velocityModel, loadType, load, loadUnit, unit, suggestedWeight, reps]);
  const [rpe, setRpe] = useState(existing?.actual_rpe_num != null ? String(existing.actual_rpe_num) : (existing?.actual_rpe ?? prescribedRpeStr));
  // Track whether the client has manually edited reps/RPE away from the prescription.
  const [repsEdited, setRepsEdited] = useState(Boolean(existing?.actual_reps));
  const [rpeEdited, setRpeEdited] = useState(Boolean(existing?.actual_rpe_num != null || existing?.actual_rpe));
  const [statusSaving, setStatusSaving] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  useEffect(() => { setStatusError(null); }, [existing?.id, existing?.completed_at]);
  // Hydrate from any unsynced local draft on first mount for this set
  const draftKey = clientId ? `workout-set:${rowId}:${clientId}:${setIndex}` : null;
  const [hydrated, setHydrated] = useState(false);
  // CORRUPTION GUARD (2026-06-25): autosave must not fire until server data has
  // been received and the display state set from it. Without this, autosave fires
  // on mount with empty/stale state and overwrites stored values with null/wrong unit.
  // If !existing there is no server data to wait for, so start as true.
  // DO NOT remove this guard — it prevents the weight corruption regression.
  const [serverHydrated, setServerHydrated] = useState(!existing);
  // Track which field (if any) is currently focused so we never overwrite
  // what the user is actively typing with a stale server refetch.
  const [focusedField, setFocusedField] = useState<"load" | "reps" | "rpe" | null>(null);
  // iOS / mobile safety: blur events occasionally fail to fire when an input
  // is removed from the DOM, the keyboard auto-dismisses, or the page loses
  // focus. If focus stays set for too long we'll never autosave because the
  // enabled guard blocks. Clear stale focus after 6s of no activity.
  const focusClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearEditGuard = () => {
    setFocusedField(null);
  };
  useEffect(() => {
    if (focusClearTimerRef.current) clearTimeout(focusClearTimerRef.current);
    if (!focusedField) return;
    focusClearTimerRef.current = setTimeout(() => {
      clearEditGuard();
    }, 6000);
    return () => {
      if (focusClearTimerRef.current) clearTimeout(focusClearTimerRef.current);
    };
  }, [focusedField, load, reps, rpe]);
  useEffect(() => {
    if (!draftKey || hydrated) return;
    const d = readLocalDraft<{ load: string; reps: string; rpe: string; unit?: "kg" | "lb" }>(draftKey);
    if (d?.value && (d.value.load || d.value.reps || d.value.rpe)) {
      // Only restore draft if server has nothing for this set yet
      if (!existing) {
        // A draft keeps the unit it was typed in; show it converted to the
        // card's unit so the screen and the saved pair agree.
        const draftUnit = d.value.unit === "kg" || d.value.unit === "lb" ? d.value.unit : unit;
        const draftNum = Number(d.value.load);
        setLoadPaired(
          d.value.load && Number.isFinite(draftNum) && draftUnit !== unit
            ? fmtLoad(convertLoad(draftNum, draftUnit, unit))
            : d.value.load,
        );
        setReps(d.value.reps);
        setRpe(d.value.rpe);
      }
    }
    setHydrated(true);
  }, [draftKey, hydrated, existing]);

  // Reset from server when the persisted result changes (but never while typing).
  // Original entered value/unit remains the durable source of truth; normalized
  // kg/lb mirrors are used only to render that same physical load in the active
  // display unit. Never hydrate a raw number under a different unit label.
  const lastUnitRef = useRef<"kg" | "lb">(unit);
  // Ref to the current focused field — used in the effect below without
  // causing the effect to re-run when focus changes.
  const focusedFieldRef = useRef<"load" | "reps" | "rpe" | null>(null);
  // After a successful save, block the server-reset effect for 3 s so a fast
  // server response can never overwrite what the user is still typing.
  const recentlySavedRef = useRef(false);
  const recentlySavedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // OVERWRITE FIX (2026-08-14): the last weight this row committed, kept until
  // the server actually reports it back. `recentlySavedRef` is time-based (8 s)
  // and therefore cannot protect an edit whose write is slow, retried, or whose
  // refetch was already in flight with the OLD value — that stale response was
  // what resurrected the previous weight (50) after typing a new one (500).
  // While a commit is unconfirmed, server hydration for the load field is
  // refused unless the server value matches what we committed.
  const committedLoadRef = useRef<{ load: string; loadType: LoadType } | null>(null);
  // Keep a live reference to the latest server result so the force-hydrate
  // effect can never read a stale closure when parent bumps fillToken.
  // Values an effect here puts on screen that are already saved, or only shown
  // (a unit switch, a fill from the set above, Fill All, undo / redo): adopted
  // as the saved state once they've rendered (the effect after useAutosave),
  // so they never save a second time — a fill-down must not turn untouched
  // sets into drafts. `keepUnsaved`: a change of the person's that hasn't
  // saved yet (waiting, retrying after a failure, offline) isn't adopted; it
  // saves with the rest.
  // 0 idle · 1 applied (values not rendered yet) · 2 rendered: adopt as saved
  const adoptStepRef = useRef<0 | 1 | 2>(0);
  const [, setAdoptTick] = useState(0);
  const adoptShownAsSaved = (keepUnsaved: boolean) => {
    if (keepUnsaved && saveRef.current?.hasPending()) return;
    adoptStepRef.current = 1;
    setAdoptTick((n) => n + 1);
  };
  const latestExistingRef = useRef(existing);
  useEffect(() => { latestExistingRef.current = existing; }, [existing]);
  useEffect(() => { focusedFieldRef.current = focusedField; }, [focusedField]);
  useEffect(() => {
    // Never overwrite a field the user is actively typing in, and never
    // overwrite within 8 s of a save completing (prevents server responses
    // and window-focus refetches from clobbering typed values on mobile).
    // 8s covers: save latency + Realtime invalidation + window-focus refetch.
    const focused = focusedFieldRef.current;
    const display0 = fmtLoad(displayLoadInUnit(existing, unit));
    const serverType0 = existing
      ? resolveLoadType((existing as any).load_type, (existing as any).is_bodyweight)
      : defaultLoadType;
    const pendingCommit = committedLoadRef.current;
    let loadLocked = false;
    if (pendingCommit) {
      const matches = display0 === pendingCommit.load && serverType0 === pendingCommit.loadType;
      // Server hasn't caught up yet (or returned a stale snapshot): keep the
      // committed value on screen instead of reverting to the old one. Only
      // the LOAD field is locked — reps/RPE hydrate normally.
      if (matches) committedLoadRef.current = null;
      else loadLocked = true;
    }
    if (recentlySavedRef.current) return;
    const display = display0;
    if (focused !== "load" && !loadLocked) {
      setLoadPaired(display);
      setLoadType(serverType0);
    }
    if (focused !== "reps") {
      // If the server has a stored reps value, hydrate from it. If the
      // server has null AND the user has explicitly edited (e.g. cleared
      // the field), keep their current value — don't re-fill with the
      // prescribed default, that would undo the clear. Only fall back to
      // the prescription for sets the user hasn't touched yet.
      if (existing?.actual_reps != null) setReps(existing.actual_reps.toString());
      else if (!repsEdited) setReps(prescribedRepsStr);
    }
    if (focused !== "rpe") {
      if (existing?.actual_rpe_num != null) setRpe(String(existing.actual_rpe_num));
      else if (existing?.actual_rpe != null) setRpe(existing.actual_rpe);
      else if (!rpeEdited) setRpe(prescribedRpeStr);
    }
    // Track the display unit at hydration so later preference changes can
    // convert only the displayed number while preserving the stored pair.
    lastUnitRef.current = unit;
    // Signal that server data has arrived — autosave is now safe to fire
    setServerHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existing?.id, existing?.actual_load, existing?.actual_reps, existing?.actual_rpe_num, existing?.actual_rpe]);

  useEffect(() => {
    if (lastUnitRef.current === unit) return;
    const previousUnit = lastUnitRef.current;
    lastUnitRef.current = unit;
    // A weight typed in the other unit ("495 lb" on a kg card) switched the
    // card: it's the person's own number in the new unit, saved like any pick
    // (never converted, never adopted as already saved).
    const pick = unitPickRef.current;
    unitPickRef.current = null;
    if (pick && pick.unit === unit && Date.now() - pick.at < UNIT_PICK_WAIT_MS) {
      applyWeightPick(pick);
      return;
    }
    // "They were lb": the number stays exactly as typed and only its unit
    // changes (unit-relabel.ts). Never adopted as saved, so the row saves it
    // again in the new unit through its own save, like a weight retyped.
    if (relabelIntent(unit)) {
      const kept = relabeledLoad(load, previousUnit, unit, existing ? { value: originalValue(existing as any), unit: originalUnit(existing as any) } : null);
      if (kept !== load) setLoadPaired(kept);
      else setLoadUnit(unit);
      return;
    }
    // The toggle changes only the display representation. Convert the visible
    // number so 90 kg becomes 198.4 lb (and vice versa), then retain the
    // existing entered pair as the autosave baseline. No unit toggle may
    // relabel or rewrite historical storage.
    const current = Number(load);
    if (load.trim() !== "" && Number.isFinite(current)) {
      setLoadPaired(fmtLoad(convertLoad(current, previousUnit, unit)));
    } else {
      setLoadUnit(unit);
    }
    adoptShownAsSaved(true);
  }, [unit]);

  // Parent-initiated "Fill All Sets" / "Apply to remaining" — force-hydrate
  // from the freshly-written `existing` regardless of the recent-save guard
  // and the focused-field guard. This is an explicit user action that must
  // win over those defensive heuristics; otherwise re-filling after an
  // autosave on a later set leaves it visually empty. We read from a ref so
  // the effect always sees the latest `existing` prop, not a stale closure.
  useEffect(() => {
    if (!forceHydrateToken) return;
    const latest = latestExistingRef.current;
    // Cancel any pending autosave so it can't immediately overwrite the
    // values we're about to display.
    recentlySavedRef.current = false;
    setFocusedField(null);
    // Explicit user action: it supersedes any unconfirmed inline commit.
    committedLoadRef.current = null;
    // Prefer the freshly-written snapshot from the parent: it bypasses the
    // React Query cache race (refetch may not have landed by the time this
    // effect runs, so `latest` can still hold a stale value like 90 lb from
    // a previous session).
    //
    // FIX 2026-06-27: applyToRemaining explicitly SKIPS sets that already
    // have completed_at (it never overwrites confirmed sets in the DB).
    // So forcedFill must also skip them visually — otherwise the display
    // shows the fill value (e.g. "330 lb") while the DB still holds the
    // original entry (e.g. "110 kg"), producing the history-vs-input
    // mismatch reported on Jared McIntyre's Block 1 / Wk 2 / Day 1.
    if (forcedFill && (setIndex !== 1 || forcedFill.includeFirst) && !latest?.completed_at) {
      // forcedFill wins for uncompleted sets — it's the value just written to the DB
      const forcedLoad = Number(forcedFill.load);
      setLoadPaired(Number.isFinite(forcedLoad) ? fmtLoad(convertLoad(forcedLoad, forcedFill.unit, unit)) : forcedFill.load);
      if (forcedFill.loadType) setLoadType(forcedFill.loadType);
      if (forcedFill.reps) setReps(forcedFill.reps);
      if (forcedFill.rpe) setRpe(forcedFill.rpe);
    } else {
      const display = fmtLoad(displayLoadInUnit(latest, unit));
      setLoadPaired(display);
      if (latest?.actual_reps != null) setReps(String(latest.actual_reps));
      if (latest?.actual_rpe_num != null) setRpe(String(latest.actual_rpe_num));
      else if (latest?.actual_rpe != null) setRpe(latest.actual_rpe);
    }
    adoptShownAsSaved(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forceHydrateToken]);

  // Cascade from a set above: adopt the load/type instantly (the parent has
  // already fired the batch write) and show the row as complete immediately
  // instead of waiting for the refetch.
  const [optimisticComplete, setOptimisticComplete] = useState(false);
  useEffect(() => {
    if (!cascade || !cascade.targets.includes(setIndex)) return;
    recentlySavedRef.current = true;
    if (recentlySavedTimerRef.current) clearTimeout(recentlySavedTimerRef.current);
    recentlySavedTimerRef.current = setTimeout(() => { recentlySavedRef.current = false; }, 8000);
    setFocusedField(null);
    setLoadType(cascade.loadType);
    const cascadeLoad = Number(cascade.load);
    setLoadPaired(cascade.loadType === "bodyweight" ? "0" : Number.isFinite(cascadeLoad) ? fmtLoad(convertLoad(cascadeLoad, cascade.unit, unit)) : cascade.load);
    // The parent's batch write carries this value — treat it as our commit so
    // a stale refetch can't restore the pre-cascade weight either.
    committedLoadRef.current = {
      load: cascade.loadType === "bodyweight" ? "0" : Number.isFinite(cascadeLoad) ? fmtLoad(convertLoad(cascadeLoad, cascade.unit, unit)) : cascade.load,
      loadType: cascade.loadType,
    };
    if (!repsEdited && existing?.actual_reps == null && cascade.reps) setReps(cascade.reps);
    if (!rpeEdited && existing?.actual_rpe_num == null && existing?.actual_rpe == null && cascade.rpe) setRpe(cascade.rpe);
    setOptimisticComplete(
      isSetLogComplete({
        requireReps: showReps,
        requireTime: showTimer,
        hideWeight,
        loadType: cascade.loadType,
        load: cascade.loadType === "bodyweight" ? 0 : cascade.load,
        reps: existing?.actual_reps ?? cascade.reps,
        durationSeconds: durationSec,
      }),
    );
    adoptShownAsSaved(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cascade?.token]);

  // Undo / redo / reset (the card's ⋯ menu): show the restored set now — or,
  // for a cleared set, a fresh one with the prescribed reps/RPE — drop any
  // unsaved draft, and adopt it as the saved baseline so nothing writes back.
  // Only a new token applies, never one that was already there at mount.
  const seenRestoreRef = useRef(restore?.token ?? 0);
  useEffect(() => {
    if (!restore || restore.token === seenRestoreRef.current) return;
    seenRestoreRef.current = restore.token;
    const found = restore.sets.find((x) => x.set_index === setIndex);
    const src: any = found ? setPayload(found) : null;
    recentlySavedRef.current = false;
    if (recentlySavedTimerRef.current) clearTimeout(recentlySavedTimerRef.current);
    committedLoadRef.current = null;
    setFocusedField(null);
    setOptimisticComplete(false);
    if (draftKey) clearLocalDraft(draftKey);
    setLoadPaired(fmtLoad(displayLoadInUnit(src, unit)));
    setLoadType(src ? resolveLoadType(src.load_type, src.is_bodyweight) : defaultLoadType);
    setReps(src?.actual_reps != null ? String(src.actual_reps) : prescribedRepsStr);
    setRpe(src?.actual_rpe_num != null ? String(src.actual_rpe_num) : src?.actual_rpe ?? prescribedRpeStr);
    setRepsEdited(src?.actual_reps != null);
    setRpeEdited(src?.actual_rpe_num != null || !!src?.actual_rpe);
    setVelocity(src?.mean_concentric_velocity_mps != null ? String(src.mean_concentric_velocity_mps) : "");
    setCalories(src?.actual_calories != null ? String(src.actual_calories) : "");
    setCaloriesEdited(false);
    setDistance(distanceInputValue(src?.actual_distance_m != null ? Number(src.actual_distance_m) : null, distanceUnit));
    setDistanceEdited(false);
    setDurationSec(src?.completed_duration_seconds != null ? Number(src.completed_duration_seconds) : null);
    adoptShownAsSaved(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restore?.token]);

  const value = useMemo(() => ({ load, reps, rpe, velocity, calories, distance, distanceUnit, unit: loadUnit, bw, loadType }), [load, reps, rpe, velocity, calories, distance, distanceUnit, loadUnit, bw, loadType]);
  // A timed set is done at its prescribed time once RPE or calories go in (timedSetAutoDuration).
  const autoDurationFor = (edited: boolean): number | null =>
    timedSetAutoDuration({ showTimer, loggedSeconds: durationSec, edited, prescribedSeconds: prescribedDurationSeconds });
  // Forward-ref to the autosave handle so effects defined above can call
  // markClean() without a TDZ error.
  const saveRef = useRef<ReturnType<typeof useAutosave<typeof value>> | null>(null);
  // The pure persistence contract keeps the stored entered pair stable while
  // the current card renders the same physical load in either unit.
  const save = useAutosave({
    key: draftKey,
    value,
    delay: 1000, // fast enough that filled sets sync and turn green without feeling delayed
    // Unit-only changes are display/preference only. The raw typed load is
    // the saved value, so the set row is dirty only when load/reps/RPE change.
    equals: (a, b) => {
      if (a.reps !== b.reps || a.rpe !== b.rpe || a.velocity !== b.velocity || a.calories !== b.calories) return false;
      // the same distance shown in the other unit isn't a change
      const metersOf = (v: typeof a) => (v.distance ? parseDistanceInput(v.distance, v.distanceUnit) ?? v.distance : null);
      const [ma, mb] = [metersOf(a), metersOf(b)];
      if (typeof ma === "number" && typeof mb === "number" ? Math.abs(ma - mb) >= 1 : ma !== mb) return false;
      if (a.bw !== b.bw) return false;
      if (a.loadType !== b.loadType) return false;
      return equalDisplayLoads(a, b);
    },
    // NOTE: hydrated is intentionally excluded from this condition.
    // hydrated only gates the draft-restore optimization; it must not
    // gate whether saves work. If a user types before the draft-restore
    // effect fires (common on fast mobile taps), their value would never
    // save because enabled=false means the baseline is never established.
    // CORRUPTION GUARD: serverHydrated must be true before autosave fires.
    // Prevents autosave from running on mount before server data arrives.
    // Root cause of weight corruption bug — fixed 2026-06-25. DO NOT remove.
    //
    // Autosave even while a field remains focused so mobile keyboards / sticky
    // focus cannot leave workout inputs unsaved. The server hydration effect
    // still refuses to overwrite the focused field, so active typing is safe.
    enabled: !readonly && !!clientId && serverHydrated && (load.length > 0 || reps.length > 0 || rpe.length > 0 || velocity.length > 0 || calories.length > 0 || distance.length > 0 || bw || !!existing),
    // A set that can't save right now (offline, or its first failed try) goes
    // to the durable queue at once, so leaving the workout or the app closing
    // can't lose it; the row's own later save supersedes it.
    permanentFailureAfter: 1,
    onPermanentFailure: ({ value, error, hidden }) => {
      if (!clientId || (error as { invalid?: boolean } | null)?.invalid) return;
      const repsNum = value.reps ? parseInt(value.reps, 10) : null;
      const rpeNum = value.rpe ? Number(value.rpe) : null;
      const velocityNum = value.velocity ? Number(value.velocity) : null;
      const caloriesNum = value.calories ? Number(value.calories) : null;
      const autoDuration = autoDurationFor(rpeEdited || caloriesEdited || distanceEdited);
      const persistedLoad = value.bw
        ? { value: 0, unit: value.unit }
        : persistedLoadForDisplayValue(value.load, value.unit, existing);
      const completedAt = isSetLogComplete({
        requireReps: showReps,
        requireTime: showTimer,
        hideWeight,
        loadType: value.loadType,
        load: value.bw ? 0 : value.load,
        reps: repsNum,
        durationSeconds: durationSec ?? autoDuration,
      })
        ? (existing?.completed_at ?? new Date().toISOString())
        : null;
      enqueueOfflineWrite({
        id: `portal_set:${rowId}:${clientId}:${setIndex}`,
        label: `Saved set ${setIndex}`,
        // the app was only put away (or is closing): the row's own save gets the
        // first go; if the app is gone, the next launch sends this copy
        notBefore: hidden ? Date.now() + HIDDEN_QUEUE_GRACE_MS : undefined,
        handlerKey: "portal_table_upsert",
        payload: {
          table: "pl_row_results",
          id: existing?.id ?? null,
          payload: withMemberWorkoutIndexes({
            row_id: rowId,
            client_id: clientId,
            set_index: setIndex,
            actual_load: persistedLoad.value,
            actual_load_unit: persistedLoad.unit,
            entered_value: persistedLoad.value,
            entered_unit: persistedLoad.unit,
            is_bodyweight: value.bw,
            load_type: value.loadType,
            actual_reps: repsNum,
            actual_rpe: value.rpe || null,
            actual_rpe_num: rpeNum,
            ...(velocityChanged(value.velocity) ? { mean_concentric_velocity_mps: velocityNum } : {}),
            ...(showCalories ? { actual_calories: caloriesNum } : {}),
            ...distanceFields(value.distance, value.distanceUnit),
            ...(autoDuration ? { completed_duration_seconds: autoDuration, completion_method: "prescribed_quick_confirm" } : {}),
            completed_at: completedAt,
          }, adapter, workoutId),
        },
      });
    },
    onSave: async ({ load, reps, rpe, velocity, calories, distance, distanceUnit: distUnit, unit, bw, loadType }) => {
      if (readonly) return;
      if (!clientId) return;
      if (!load && !reps && !rpe && !velocity && !calories && !distance && !bw && !existing) return;
      // Auto-start the Workout Session clock on the first meaningful log (never the day's cardio).
      if (startsWorkout) beginWorkoutSession(clockScope);
      // Validate numerics; silently skip persistence for invalid values (input stays).
      const displayLoadNum = bw ? 0 : load ? Number(load) : null;
      const repsNum = reps ? parseInt(reps, 10) : null;
      const rpeNum = rpe ? Number(rpe) : null;
      const velocityNum = velocity ? Number(velocity) : null;
      const caloriesNum = calories ? Number(calories) : null;
      // a value that can't be saved as typed (never queued: retrying can't fix it)
      const invalid = (message: string) => Object.assign(new Error(message), { invalid: true });
      if (calories && (caloriesNum == null || !Number.isInteger(caloriesNum) || caloriesNum < 0 || caloriesNum > MAX_SET_CALORIES)) throw invalid(`Calories must be 0–${MAX_SET_CALORIES}`);
      if (showDistance && distance && parseDistanceInput(distance, distUnit) == null) throw invalid(`Distance must be a number up to ${distUnit === "km" ? "300 km" : "186 mi"}`);
      if (velocity && (velocityNum == null || !isFinite(velocityNum) || velocityNum <= 0 || velocityNum > 3.5)) throw invalid("Velocity must be 0.01–3.50 m/s");
      if (load && (displayLoadNum == null || !isFinite(displayLoadNum) || displayLoadNum < 0)) throw invalid("Weight must be a number");
      if (reps && (repsNum == null || !isFinite(repsNum) || repsNum < 0)) throw invalid("Reps must be a whole number");
      if (rpe && (rpeNum == null || !isFinite(rpeNum) || rpeNum < 0 || rpeNum > 10)) throw invalid("RPE must be 0–10");
      const persistedLoad = bw
        ? { value: 0, unit }
        : persistedLoadForDisplayValue(load, loadUnit, existing);
      const autoDuration = autoDurationFor(rpeEdited || caloriesEdited || distanceEdited);
      const completedAt = isSetLogComplete({
        requireReps: showReps,
        requireTime: showTimer,
        hideWeight,
        loadType,
        load: bw ? 0 : load,
        reps: repsNum,
        durationSeconds: durationSec ?? autoDuration,
      })
        ? (existing?.completed_at ?? new Date().toISOString())
        : null;
      // Nothing but the plan (no weight, reps / RPE as prescribed, nothing
      // logged): there's nothing of theirs to keep. No row is made for it, and
      // a draft left with only the plan (its weight cleared) goes back to
      // empty, so the prescription is never stored as if they'd typed it.
      const onlyPlan = !completedAt && !autoDuration && durationSec == null && !bw && !load && !velocity && !calories && !distance
        && (!reps || reps === prescribedRepsStr) && (!rpe || rpe === prescribedRpeStr);
      if (onlyPlan && !existing) return;
      if (autoDuration) {
        if (startsWorkout) beginWorkoutSession(clockScope);
        setDurationSec(autoDuration);
      }
      const payload = withMemberWorkoutIndexes({
        row_id: rowId,
        load_type: loadType,
        client_id: clientId,
        set_index: setIndex,
        actual_load: persistedLoad.value,
        actual_load_unit: persistedLoad.unit,
        entered_value: persistedLoad.value,
        entered_unit: persistedLoad.unit,
        is_bodyweight: bw,
        actual_reps: onlyPlan ? null : repsNum,
        actual_rpe: onlyPlan ? null : rpe || null,
        actual_rpe_num: onlyPlan ? null : rpeNum,
        ...(velocityChanged(velocity) ? { mean_concentric_velocity_mps: velocityNum } : {}),
        ...(showCalories ? { actual_calories: caloriesNum } : {}),
        ...distanceFields(distance, distUnit),
        ...(autoDuration
          ? { completed_duration_seconds: autoDuration, completion_method: "prescribed_quick_confirm", timer_completed_at: new Date().toISOString() }
          : {}),
        completed_at: completedAt,
      }, adapter, workoutId);
      let savedId: string | null = existing?.id ?? null;
      // Optimistic: today's sets drive the load suggestions, so patch the cache
      // now and let them recalculate instantly. The hydrate guard keeps this
      // from touching the inputs; a failed write refetches the truth below.
      recentlySavedRef.current = true;
      // a speed typed here is theirs (the server stamps it the same way): the video's mark comes off at once
      const cachePatch = "mean_concentric_velocity_mps" in payload
        ? { ...payload, velocity_source: payload.mean_concentric_velocity_mps == null ? null : "device", velocity_set_video_id: null }
        : payload;
      qc.setQueriesData({ queryKey: ["pl-day-results", workoutId] }, (old: any) =>
        applyOptimisticSetResult(old, cachePatch, existing?.id ?? null));
      // PostgREST keeps a pooled connection in "current transaction is
      // aborted" (SQLSTATE 25P02) state if a prior statement on the same
      // connection failed. Detect that and retry exactly once after a brief
      // pause so the pool can roll back; if it still fails, surface the
      // error so the autosave's backoff / timeout path takes over.
      const isAbortError = (err: any) => {
        if (!err) return false;
        if (err.code === "25P02") return true;
        return String(err.message ?? "").toLowerCase().includes("current transaction is aborted");
      };
      const writeWithAbortRetry = async (fn: () => Promise<any>) => {
        try {
          return await fn();
        } catch (err) {
          if (!isAbortError(err)) throw err;
          await new Promise((r) => setTimeout(r, 200));
          return await fn();
        }
      };
      // Snapshot "before" in the display unit so the audit diff is meaningful.
      const before = existing
        ? {
            weight: existing.actual_load ?? null,
            reps: existing.actual_reps ?? null,
            rpe: existing.actual_rpe_num ?? existing.actual_rpe ?? null,
            unit: existing.actual_load_unit ?? null,
            status: existing.completed_at ? "completed" : null,
          }
        : { weight: null, reps: null, rpe: null, unit: null, status: null };
      markOwnResultWrite(payload.row_id, payload.set_index);
      try {
      if (existing) {
        if (adapter) {
          await writeWithAbortRetry(() => adapter.upsertPlRowResultRaw(payload, existing.id));
        } else {
          await writeWithAbortRetry(async () => {
            // OVERWRITE FIX: an update matching zero rows is NOT an error in
            // PostgREST. Read the affected row back; if the canonical result
            // no longer exists under that id, upsert on the natural key so the
            // edit still lands instead of being silently dropped.
            const { data, error } = await sb
              .from("pl_row_results")
              .update(payload)
              .eq("id", existing.id)
              .select("id")
              .maybeSingle();
            if (error) throw error;
            if (!data?.id) {
              const { error: upErr } = await sb
                .from("pl_row_results")
                .upsert(payload, { onConflict: "client_id,row_id,set_index" });
              if (upErr) throw upErr;
            }
          });
        }
      } else {
        if (adapter) {
          const res = await writeWithAbortRetry(() => adapter.upsertPlRowResultRaw(payload, null));
          savedId = (res as any)?.id ?? null;
        } else {
          const inserted = await writeWithAbortRetry(async () => {
            const { data, error } = await sb.from("pl_row_results").upsert(payload, { onConflict: "client_id,row_id,set_index" }).select("id").maybeSingle();
            if (error) throw error;
            return data;
          });
          savedId = (inserted as any)?.id ?? null;
        }
      }
      } catch (writeError) {
        // Roll the optimistic patch back to whatever the server really has.
        void qc.invalidateQueries({ queryKey: ["pl-day-results", workoutId] });
        throw writeError;
      }
      // this set's older offline copy (queued after earlier failures) must not replay over it
      supersedeOfflineWrite(`portal_set:${rowId}:${clientId}:${setIndex}`);
      await qc.refetchQueries({ queryKey: ["pl-day-results", workoutId] });
      onChange();
      // Block the server-reset effect for 3 s after a successful save so the
      // query refetch triggered by onChange() can never overwrite what the
      // user is still typing (e.g. typing '110' — save fires at '1', server
      // responds, reset effect would clobber '10' back to '1').
      recentlySavedRef.current = true;
      if (recentlySavedTimerRef.current) clearTimeout(recentlySavedTimerRef.current);
      recentlySavedTimerRef.current = setTimeout(() => { recentlySavedRef.current = false; }, 8000);
      // Coach/admin POV audit trail. Only writes when impersonating, only the
      // fields that actually changed, only after the save succeeds.
      if (isImpersonating && user?.id && povClient?.id === clientId) {
        const after = {
          weight: persistedLoad.value,
          reps: repsNum,
          rpe: rpeNum,
          unit: persistedLoad.unit,
          status: existing?.completed_at ? "completed" : "saved",
        };
        void writeSetEditAudit(before, after, {
          setLogId: savedId,
          clientId,
          workoutId: workoutId ?? null,
          exerciseId: exerciseId ?? null,
          exerciseName: exerciseName ?? null,
          editedByUserId: user.id,
          editedByRole: "coach_pov",
          editSource: "coach_pov",
          pageRoute: typeof window !== "undefined" ? window.location.pathname : null,
        });
      }
    },
  });

  // Keep the forward-ref synced with the latest autosave handle so the
  // unit-toggle effect above can call markClean() / retry() safely.
  saveRef.current = save;
  // adoptShownAsSaved: the effect's state updates render on a later pass, so
  // adopt them there — after the autosave hook has seen them — never in the
  // effect's own pass (that would adopt the old values and count the shown
  // ones as unsaved, saving them again). Each step forces the next render so
  // it never waits for (and adopts) a later edit. Then one more render so the
  // row's save badge reads the clean state.
  useEffect(() => {
    if (adoptStepRef.current === 0) return;
    if (adoptStepRef.current === 1) { adoptStepRef.current = 2; setAdoptTick((n) => n + 1); return; }
    adoptStepRef.current = 0;
    save.markClean();
    setAdoptTick((n) => n + 1);
  });

  // Canonical "commit now" signal for the inline weight cell.
  //
  // RACE FIX: onPick used to call `setTimeout(() => save.flush())`. React's
  // passive effects (including useAutosave's own value effect, which copies
  // the new value into its pendingValue ref) can run AFTER a macrotask on
  // mobile, so that flush could persist the PREVIOUS weight and leave the
  // freshly typed value unsaved until another edit. Bumping a token in the
  // same state update guarantees this effect runs after the autosave hook's
  // value effect in the same commit, so flush() always writes the new value.
  const [commitFlushToken, setCommitFlushToken] = useState(0);
  useEffect(() => {
    if (!commitFlushToken) return;
    void save.flush().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commitFlushToken]);

  /** The weight cell's pick, saved at once (see commitFlushToken). */
  const applyWeightPick = ({ load: nextLoad, bodyweight, loadType: nextType }: { load: string; bodyweight: boolean; loadType: LoadType }) => {
    // Guard against a window-focus refetch clobbering the pick.
    recentlySavedRef.current = true;
    if (recentlySavedTimerRef.current) clearTimeout(recentlySavedTimerRef.current);
    recentlySavedTimerRef.current = setTimeout(() => { recentlySavedRef.current = false; }, 8000);
    // Canonical overwrite marker: hold this value on screen until the
    // server reports it back (works for create, update, bodyweight,
    // assisted and explicit clear alike).
    committedLoadRef.current = { load: bodyweight ? "0" : nextLoad, loadType: nextType };
    setLoadType(nextType);
    setLoadPaired(bodyweight ? "0" : nextLoad);
    setFocusedField(null);
    setOptimisticComplete(false);
    // Commit → persist + re-evaluate completion immediately, after the
    // autosave hook has seen the new value (see commitFlushToken).
    setCommitFlushToken((t) => t + 1);
    // Manual change → cascade downward into eligible sets below.
    void onCascadeFromSet?.(setIndex, {
      load: bodyweight ? "0" : nextLoad,
      loadType: nextType,
      unit,
      reps,
      rpe,
    });
  };
  /** A pick in the other unit, waiting for the card's switch to render. */
  const unitPickRef = useRef<{ load: string; bodyweight: boolean; loadType: LoadType; unit: "kg" | "lb"; at: number } | null>(null);

  const flushSaveAfterEdit = () => {
    clearEditGuard();
    // flush() rejects on failure; the autosave status chip shows the error
    // and schedules its own retry, so swallow here to avoid an unhandled
    // rejection.
    setTimeout(() => { void save.flush().catch(() => {}); }, 0);
  };

  const onEnter: React.KeyboardEventHandler<HTMLInputElement> = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      (e.target as HTMLInputElement).blur();
      flushSaveAfterEdit();
    }
  };

  // State labels: Suggested (no draft, no confirm), Draft (typed but not all valid yet
  // OR explicitly saved with completed_at=null), Confirmed (existing.completed_at set).
  // A set is "confirmed" (green) only when completed_at is set AND the row
  // actually has the value its kind requires. Without this guard, sets that
  // were marked complete with no weight (legacy data, fat-finger taps, or
  // status-only saves) render as fully logged green rows even though the WT
  // column is blank. Applies app-wide for every client.
  const isTimeKind = showTimer;
  const existingLoadNum = existing?.actual_load != null ? Number(existing.actual_load) : NaN;
  const existingRepsNum = existing?.actual_reps != null ? Number(existing.actual_reps) : NaN;
  // Persisted-row completeness (green styling) uses the same shared validator
  // as the autosave stamp so the circle can never disagree with the data.
  const hasLoggedValue = isSetLogComplete({
    requireReps: showReps,
    requireTime: showTimer,
    hideWeight,
    loadType: existing ? resolveLoadType((existing as any).load_type, (existing as any).is_bodyweight) : "external",
    load: existing?.actual_load ?? null,
    reps: existing?.actual_reps ?? null,
    durationSeconds: durationSec,
  });
  // Live (unsaved) completeness — lets the status circle flip the instant the
  // last required field is entered, before the 1s autosave lands.
  const liveComplete = isSetLogComplete({
    requireReps: showReps,
    requireTime: showTimer,
    hideWeight,
    loadType,
    load: bw ? 0 : load,
    reps,
    durationSeconds: durationSec ?? autoDurationFor(rpeEdited || caloriesEdited || distanceEdited),
  });
  // Optimistic green: only while the row's own save for those values is still
  // in flight. Once it lands, `existing.completed_at` carries the state — and a
  // manual "mark incomplete" tap (no pending save) is never overridden.
  const liveOptimistic =
    !readonly && liveComplete && (save.hasPending() || save.state === "saving");
  // A cascaded row is green the moment the value lands locally; the parent's
  // batch write carries the real `completed_at` a beat later.
  const isConfirmed =
    (Boolean(existing?.completed_at) && hasLoggedValue) ||
    liveOptimistic ||
    (optimisticComplete && liveComplete);
  // hasAnyEntry only counts weight (the field the client must enter) and
  // manually-edited reps/RPE. Pre-filled prescription values do NOT count
  // as draft data — otherwise every unlogged set shows the amber border.
  // Reps / RPE that still say what the plan says aren't theirs either: a set
  // holding only the plan (its weight cleared, say) is an untouched set, not a draft.
  const repsOwn = repsEdited && reps !== "" && reps !== prescribedRepsStr;
  const rpeOwn = rpeEdited && rpe !== "" && rpe !== prescribedRpeStr;
  const hasAnyEntry = load.length > 0 || bw || repsOwn || rpeOwn || caloriesEdited || distanceEdited;
  const existingHolds = !!existing && !existing.completed_at && savedBeyondPlan(existing, prescribedRepsStr, prescribedRpeStr);
  const isDraft = !isConfirmed && (hasAnyEntry || existingHolds);

  const isAbortError = (err: unknown) => {
    const e = err as { code?: string; message?: string } | null | undefined;
    if (!e) return false;
    if (e.code === "25P02") return true;
    return String(e.message ?? "").toLowerCase().includes("current transaction is aborted");
  };

  const writeStatusWithAbortRetry = async (fn: () => Promise<any>) => {
    try {
      return await fn();
    } catch (err) {
      if (!isAbortError(err)) throw err;
      await new Promise((r) => setTimeout(r, 200));
      return await fn();
    }
  };

  const withStatusTimeout = async (promise: Promise<any>) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Set status save timed out")), 8000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  // An empty weight box logs at the weight the strip shows (Suggested, or the
  // coach's plan) with one tap on the set's number, so a set the athlete did as
  // suggested is one tap, never a fill and then a tap. The box itself stays blank.
  const quickWeight =
    !isConfirmed && !bw && !hideWeight && loadType === "external" && load === "" && quickLoad != null && quickLoad > 0
      ? fmtLoad(quickLoad)
      : null;

  // Opens this set's weight box from a tap on its number (WeightValueInput editRef).
  const weightEditRef = useRef<(() => void) | null>(null);
  // Open, nothing to log at, and only the weight is missing: the number opens the weight box.
  const weightOnlyMissing =
    !isConfirmed && !hideWeight && !bw && loadType === "external" && load === "" && !quickWeight &&
    (!showReps || !!reps) && !showTimer;
  /**
   * The set's number: done / not done. `weight` logs it at that weight (the
   * strip's chip, through the same path); with none, at the strip's weight
   * while the box is empty (quickWeight). Resolves to how many sets it logged.
   */
  const saveCompletionStatus = async (opts?: { weight?: string }): Promise<number> => {
    if (readonly || !clientId || statusSaving) return 0;
    const nextCompletedAt = isConfirmed ? null : new Date().toISOString();
    const repsNum = reps ? parseInt(reps, 10) : null;
    const rpeNum = rpe ? Number(rpe) : null;
    const quick = nextCompletedAt && !bw && !hideWeight ? (opts?.weight ?? quickWeight) : null;
    const persistedLoad = bw
      ? { value: 0, unit }
      : quick ? persistedLoadForDisplayValue(quick, unit, existing) : persistedLoadForDisplayValue(load, loadUnit, existing);
    const currentHasRequiredValues = isSetLogComplete({
      requireReps: showReps,
      requireTime: showTimer,
      hideWeight,
      loadType,
      load: bw ? 0 : quick ?? load,
      reps: repsNum,
      durationSeconds: durationSec,
    });
    if (nextCompletedAt && !currentHasRequiredValues) {
      // Timed rows never require the timer: tapping the status circle logs the
      // prescribed / adjusted target directly.
      if (isTimeKind && prescribedDurationSeconds && prescribedDurationSeconds > 0) {
        await saveTimeCompletion(prescribedDurationSeconds, { method: "prescribed_quick_confirm" });
        return 1;
      }
      // Only the weight is missing (a range to pick from, no suggestion yet):
      // the tap opens the weight box, and typing it logs the set.
      if (weightOnlyMissing && weightEditRef.current) {
        weightEditRef.current();
        return 0;
      }
      toast.error(isTimeKind ? "Enter a time first" : hideWeight ? "Enter reps before marking complete" : "Enter reps and weight before marking complete (use 0 for bodyweight)");
      return 0;
    }
    if (nextCompletedAt && startsWorkout) beginWorkoutSession(clockScope);
    let payload: Record<string, any> = {
        load_type: loadType,
        row_id: rowId,
        client_id: clientId,
        set_index: setIndex,
        actual_load: persistedLoad.value,
        actual_load_unit: persistedLoad.unit,
        entered_value: persistedLoad.value,
        entered_unit: persistedLoad.unit,
        is_bodyweight: bw,
        actual_reps: repsNum,
        actual_rpe: rpe || null,
        actual_rpe_num: rpeNum,
        ...(showCalories ? { actual_calories: calories ? Number(calories) : null } : {}),
        ...distanceFields(distance, distanceUnit),
      completed_at: nextCompletedAt,
    };
      payload = withMemberWorkoutIndexes(payload, adapter, workoutId);
    setStatusSaving(true);
    setStatusError(null);
    try {
      if (existing?.id) {
        if (adapter) {
          await withStatusTimeout(writeStatusWithAbortRetry(() => adapter.upsertPlRowResultRaw(payload, existing.id)));
        } else {
          await withStatusTimeout(writeStatusWithAbortRetry(async () => {
            const { error } = await sb.from("pl_row_results").update(payload).eq("id", existing.id);
            if (error) throw error;
          }));
        }
      } else if (adapter) {
        await withStatusTimeout(writeStatusWithAbortRetry(() => adapter.upsertPlRowResultRaw(payload, null)));
      } else {
        await withStatusTimeout(writeStatusWithAbortRetry(async () => {
          const { error } = await sb
            .from("pl_row_results")
            .upsert(payload, { onConflict: "client_id,row_id,set_index" });
          if (error) throw error;
        }));
      }
      // Logged at a weight (the strip's, or the chip's): the untouched sets
      // below fill in with it and log too, exactly as if it had been typed (one
      // tap logs the exercise; a set that went differently is changed in its
      // box). Written before the read-back, so the card changes in one step and
      // one Undo takes it all back.
      const below = quick
        ? Number((await onCascadeFromSet?.(setIndex, { load: quick, loadType: "external", unit, reps, rpe }, { announce: true })) ?? 0)
        : 0;
      await qc.refetchQueries({ queryKey: ["pl-day-results", workoutId] });
      onChange();
      // the weight it logged at came back from the server: it's saved, not a new edit
      if (quick) adoptShownAsSaved(true);
      return nextCompletedAt ? 1 + below : 0;
    } catch (err: any) {
      const message = err?.message ?? "Set status failed to save";
      setStatusError(message);
      toast.error("Set status didn’t save — tap the set number to retry");
      return 0;
    } finally {
      setStatusSaving(false);
    }
  };
  // The card's chip logs through this set's own number (its handle).
  const saveStatusRef = useRef(saveCompletionStatus);
  saveStatusRef.current = saveCompletionStatus;
  useEffect(() => {
    if (!registerHandle || readonly) return;
    registerHandle(setIndex, {
      logAt: (w: number) => saveStatusRef.current({ weight: fmtLoad(w) }),
    });
    return () => registerHandle(setIndex, null);
  }, [registerHandle, setIndex, readonly]);

  // Quick-fill helpers — these only update local state, never auto-confirm.
  const applySuggestedWeight = () => { if (suggestedWeight != null) setLoadPaired(fmtNum(suggestedWeight)); };
  const bumpWeight = (delta: number) => {
    const base = load ? Number(load) : (suggestedWeight ?? 0);
    const next = Math.max(0, base + delta);
    setLoadPaired(fmtNum(Math.round(next / weightIncrement(unit)) * weightIncrement(unit)));
  };
  const useTargets = () => {
    if (suggestedWeight != null) setLoadPaired(fmtNum(suggestedWeight));
    if (repTarget?.max != null) setReps(String(repTarget.max));
    else if (repTarget?.exact != null) setReps(String(repTarget.exact));
    else if (repTarget?.min != null) setReps(String(repTarget.min));
    if (rpeTarget?.max != null) setRpe(String(rpeTarget.max));
    else if (rpeTarget?.exact != null) setRpe(String(rpeTarget.exact));
    else if (rpeTarget?.min != null) setRpe(String(rpeTarget.min));
    else if (rirTarget?.exact != null) setRpe(String(Math.min(10, Math.max(0, 10 - rirTarget.exact))));
    else if (rirTarget?.max != null) setRpe(String(Math.min(10, Math.max(0, 10 - rirTarget.max))));
    else if (rirTarget?.min != null) setRpe(String(Math.min(10, Math.max(0, 10 - rirTarget.min))));
  };

  const repChipValues = useMemo(() => (repTarget ? repChips(repTarget) : []), [repTarget]);
  const rpeChipValues = useMemo(() => (rpeTarget ? rpeChips(rpeTarget) : []), [rpeTarget]);
  const rirChipValues = useMemo(() => (rirTarget ? rirChips(rirTarget) : []), [rirTarget]);
  const showRir = !!targetRir && !targetRpe;

  const hasAnyTarget = suggestedWeight != null || repChipValues.length > 0 || rpeChipValues.length > 0 || rirChipValues.length > 0;

  // Selector-facing value: for RIR rows the stored value is RPE (10 − RIR),
  // so the selector displays/picks the RIR number and we convert on pick.
  const effortSelectValue = showRir
    ? (rpe !== "" && Number.isFinite(Number(rpe)) ? String(Math.max(0, 10 - Number(rpe))) : "")
    : rpe;
  // Block the server-hydration effect briefly after a selector pick so a
  // racing refetch can never clobber the value before autosave lands.
  const guardRecentSave = () => {
    recentlySavedRef.current = true;
    if (recentlySavedTimerRef.current) clearTimeout(recentlySavedTimerRef.current);
    recentlySavedTimerRef.current = setTimeout(() => { recentlySavedRef.current = false; }, 8000);
  };
  // A typed reps / RPE is a commit, like a weight pick: save this set now
  // (after the autosave hook has seen the value, see commitFlushToken), then
  // fill down. The sets below are written by the parent; this one only by us.
  const pickReps = (v: string) => {
    const previous = reps;
    setReps(v);
    setRepsEdited(true);
    guardRecentSave();
    setCommitFlushToken((t) => t + 1);
    void onFieldCascade?.(setIndex, "reps", v, previous);
  };
  const pickEffort = (v: string) => {
    const previous = rpe;
    setRpeEdited(true);
    let stored = v;
    if (v === "") {
      stored = "";
      setRpe("");
    } else if (showRir) {
      const n = Number(v);
      if (Number.isFinite(n)) {
        stored = String(Math.max(0, Math.min(10, 10 - n)));
        setRpe(stored);
      }
    } else {
      setRpe(v);
    }
    guardRecentSave();
    setCommitFlushToken((t) => t + 1);
    void onFieldCascade?.(setIndex, "rpe", stored, previous);
  };

  // Reps / RPE fill-down from a set above (planned + persisted by the parent,
  // see planFieldCascade). Applied directly so it shows instantly.
  useEffect(() => {
    if (!fieldCascade || !fieldCascade.targets.includes(setIndex)) return;
    // Marked edited so the prescription pre-fill can't snap it back.
    if (fieldCascade.field === "reps") { setReps(fieldCascade.value); setRepsEdited(true); }
    else { setRpe(fieldCascade.value); setRpeEdited(true); }
    adoptShownAsSaved(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldCascade?.token]);

  // ── Exact rep-max PR badge ────────────────────────────────────────────
  // Compares the confirmed set against the historical best for the same
  // rep count (current session excluded upstream). Ties/lower → no badge.
  const prBadge = useMemo(() => {
    if (!existing?.completed_at) return null;
    const existingType = resolveLoadType((existing as any).load_type, (existing as any).is_bodyweight);
    // Bodyweight sets never produce weight PRs (a 0 lb "PR" is meaningless).
    if (existingType === "bodyweight") return null;
    const setInput = {
      reps: existing.actual_reps != null ? Number(existing.actual_reps) : null,
      load: existing.actual_load != null ? Number(existing.actual_load) : null,
      loadUnit: (existing.actual_load_unit === "kg" || existing.actual_load_unit === "lb"
        ? existing.actual_load_unit
        : unit) as "kg" | "lb",
    };
    // Assisted: LESS assistance at the same reps is the PR.
    if (existingType === "assisted") {
      if (!assistedBests) return null;
      return detectAssistedSetPR(setInput, assistedBests, unit);
    }
    if (!repMaxBests) return null;
    return detectSetPR(
      setInput,
      repMaxBests,
      unit,
    );
  }, [repMaxBests, assistedBests, (existing as any)?.load_type, (existing as any)?.is_bodyweight, existing?.completed_at, existing?.actual_reps, existing?.actual_load, existing?.actual_load_unit, unit]);

  // Client workouts: the server record for this exact set (scope-aware).
  const { hasRecords, record: setRecord, loadRecord: setLoadRecord } = useSetRecord((existing as any)?.id);
  const recordForBadge = hasRecords
    ? (setRecord && existing?.completed_at ? setRecord : null)
    : null;
  const loadRecordForBadge = hasRecords
    ? (setLoadRecord && existing?.completed_at ? setLoadRecord : null)
    : null;

  // The same records the pills showed, as one indicator (set-pr-items.ts): the
  // server's records for this set, else (no records here, or assisted) the on-phone check.
  const assistedSet = (existing as any)?.load_type === "assisted";
  const prItems = useMemo(
    () => setPrItems({
      record: recordForBadge,
      loadRecord: loadRecordForBadge,
      localPr: prBadge && (!hasRecords || assistedSet) ? prBadge : null,
      assisted: assistedSet,
      unit,
      equipment: prOn,
    }),
    [recordForBadge, loadRecordForBadge, prBadge, hasRecords, assistedSet, unit, prOn],
  );
  // It pops in once when it's just been earned, never on reopening an old workout.
  const prFresh = useMemo(() => {
    const at = existing?.completed_at ? Date.parse(existing.completed_at) : NaN;
    return Number.isFinite(at) && Date.now() - at < 2 * 60_000;
  }, [existing?.completed_at]);

  // ── Time-based completion (per-set countdown timer + quick-confirm) ────
  // A genuine PR (isGenuineSetPr: an all-time record at 10 reps or fewer, or the
  // heaviest weight yet) gets its celebration, the PR chip's pop and the success
  // tap together: once per set (keyed by when it was logged, so a re-render,
  // the server's record arriving after the phone's check, or a remount never
  // repeats it), only while it's just been earned (opening an old workout never
  // replays its PRs), never in a coach's read-only view. A block or program
  // best, or a 15-rep accessory record, keeps its chip and the set's own pop.
  const genuinePr = isGenuineSetPr({
    record: recordForBadge,
    loadRecord: loadRecordForBadge,
    localPr: prBadge && (!hasRecords || assistedSet) ? prBadge : null,
  });
  useEffect(() => {
    if (readonly || !existing?.completed_at || !genuinePr) return;
    feedback("pr", { key: `${rowId}:${setIndex}:${existing.completed_at}`, at: existing.completed_at });
  }, [genuinePr, readonly, existing?.completed_at, rowId, setIndex]);

  const prescribedSec = prescribedDurationSeconds ?? null;

  const saveTimeCompletion = async (completedSeconds: number, opts: {
    method: "countdown_timer" | "stopwatch" | "prescribed_quick_confirm" | "manual_entry";
    startedAt?: string | null;
    completedAt?: string;
    finishedEarly?: boolean;
  }) => {
    // Allow saving even when prescribedSec is null (e.g. reps_text-detected time exercises)
    if (readonly || !clientId) return;
    if (startsWorkout) beginWorkoutSession(clockScope);
    const nowIso = opts.completedAt ?? new Date().toISOString();
    setDurationSec(completedSeconds);
    const repsNumNow = reps ? parseInt(reps, 10) : null;
    const rpeNumNow = rpe ? Number(rpe) : null;
    const persistedLoadNow = bw
      ? { value: 0, unit }
      : persistedLoadForDisplayValue(load, loadUnit, existing);
    // Timer is one of several inputs — the set only turns green when every
    // required input for this row has a value.
    const completeNow = isSetLogComplete({
      requireReps: showReps,
      requireTime: showTimer,
      hideWeight,
      loadType,
      load: bw ? 0 : load,
      reps: repsNumNow,
      durationSeconds: completedSeconds,
    });
      const payload: Record<string, any> = withMemberWorkoutIndexes({
      row_id: rowId,
      client_id: clientId,
      set_index: setIndex,
      completed_duration_seconds: completedSeconds,
      timer_started_at: opts.startedAt ?? null,
      timer_completed_at: nowIso,
      completion_method: opts.method,
      load_type: loadType,
      actual_load: persistedLoadNow.value,
      actual_load_unit: persistedLoadNow.unit,
      entered_value: persistedLoadNow.value,
      entered_unit: persistedLoadNow.unit,
      is_bodyweight: bw,
      actual_reps: repsNumNow,
      actual_rpe: rpe || null,
      actual_rpe_num: rpeNumNow,
      ...(showCalories && calories && Number.isInteger(Number(calories)) ? { actual_calories: Number(calories) } : {}),
      ...(showDistance && distance && parseDistanceInput(distance, distanceUnit) != null ? distanceFields(distance, distanceUnit) : {}),
      completed_at: completeNow ? (existing?.completed_at ?? nowIso) : null,
      }, adapter, workoutId);
    try {
      if (existing?.id) {
        if (adapter) {
          await adapter.upsertPlRowResultRaw(payload, existing.id);
        } else {
          const { error } = await sb.from("pl_row_results").update(payload).eq("id", existing.id);
          if (error) throw error;
        }
      } else {
        if (adapter) {
          await adapter.upsertPlRowResultRaw(payload, null);
        } else {
          const { error } = await sb.from("pl_row_results").upsert(payload, { onConflict: "client_id,row_id,set_index" });
          if (error) throw error;
        }
      }
      // it carries the whole set: older queued copies must not replay over it
      supersedeOfflineWrite(`portal_set:${rowId}:${clientId}:${setIndex}`);
      supersedeOfflineWrite(`portal_set_time:${rowId}:${clientId}:${setIndex}`);
      await qc.refetchQueries({ queryKey: ["pl-day-results", workoutId] });
      onChange();
      // The card gives the set's tock and tap (it hears every way a set completes).
      toast.success(
        opts.finishedEarly && prescribedSec
          ? `Saved ${formatDuration(completedSeconds)} of ${formatDuration(prescribedSec)}`
          : `Set ${setIndex} complete · ${formatDuration(completedSeconds)}`,
      );
    } catch (e: any) {
      // Fall through to offline queue so the completion isn't lost.
      enqueueOfflineWrite({
        id: `portal_set_time:${rowId}:${clientId}:${setIndex}`,
        label: `Saved set ${setIndex}`,
        handlerKey: "portal_table_upsert",
        payload: { table: "pl_row_results", id: existing?.id ?? null, payload },
      });
      toast.message(`Saved set ${setIndex} offline — will sync`);
    }
  };

  const onTimerComplete = (p: TimerCompletionPayload) => {
    void saveTimeCompletion(p.completedSeconds, {
      method: p.method === "stopwatch" ? "stopwatch" : "countdown_timer",
      startedAt: p.startedAt,
      completedAt: p.completedAt,
      finishedEarly: p.finishedEarly,
    });
  };

  return (
    <div data-set-row={isConfirmed ? "done" : isDraft ? "draft" : "open"} className={cn(
      "border-t border-builder-card-border/70 transition-colors",
      // done: a whisper of green (the number says it), no left bar shifting the row
      isConfirmed && "bg-success/[0.04]",
      isDraft && "bg-amber-500/[0.07] border-l-2 border-l-amber-500/60",
      statusError && "bg-destructive/10 border-l-2 border-l-destructive ring-1 ring-destructive/40",
    )}>
    <div
      className="grid items-center gap-1.5 px-2 py-1.5"
      style={{ gridTemplateColumns: gridTemplate }}
    >
      {/* The set number is the done button: green when the set is done, tap
          to mark it done / not done (the same save as before), a spinner while
          that saves, red to retry. Logging the set's numbers still completes
          it by itself. */}
      <div className="relative flex justify-center">
        {(() => {
          if (readonly || isConfirmed) return null;
          const dirty = save.hasPending();
          const displayState: typeof save.state =
            save.state === "saving" || save.state === "offline" || save.state === "saved"
              ? save.state
              : dirty
                ? "idle"
                : null as any;
          if (!displayState) return null;
          // A corner badge on the number, so nothing in the row moves mid-save.
          return (
            <SaveStatus
              state={displayState}
              savedAt={save.savedAt}
              compact
              className="pointer-events-none absolute -right-1 -top-1 z-10 rounded-full bg-background p-0.5"
            />
          );
        })()}
        {!readonly ? (
          <button
            type="button"
            onClick={() => void saveCompletionStatus()}
            disabled={statusSaving}
            aria-pressed={isConfirmed}
            data-set-done={isConfirmed ? "true" : "false"}
            title={statusError ? "Status failed to save — tap to retry" : isConfirmed ? "Mark set incomplete" : quickWeight ? `Log this set at ${quickWeight} ${unit} (the sets below fill in with it)` : weightOnlyMissing ? "Type the weight: the set logs once it's in" : "Mark set complete"}
            aria-label={statusError ? `Retry saving set ${setIndex} status` : isConfirmed ? `Mark set ${setIndex} incomplete` : quickWeight ? `Log set ${setIndex} at ${quickWeight} ${unit}` : weightOnlyMissing ? `Type set ${setIndex}'s weight` : `Mark set ${setIndex} complete`}
            className={cn(
              "relative flex h-11 w-full items-center justify-center sm:h-9",
              statusSaving && "cursor-wait",
            )}
          >
            <SetNumberBadge setIndex={setIndex} done={isConfirmed} saving={statusSaving} error={!!statusError} focusMode={focusMode} />
            {/* the iPhone's tap on the finger's own touch (the card's tock and tap follow as it logs) */}
            {!statusSaving && <HapticTap />}
          </button>
        ) : (
          <SetNumberBadge setIndex={setIndex} done={isConfirmed} focusMode={focusMode} />
        )}
      </div>
      {/* Reps start filled in from the prescription, at full strength like a typed
          value: they fill in only the weight, and a tap types over a rep or RPE. */}
      {showReps && (
      <TypedValueInput
        value={reps}
        kind="reps"
        onCommit={pickReps}
        ariaLabel={`Set ${setIndex} reps`}
        disabled={readonly}
        focusMode={focusMode}
      />
      )}
      {/* Timer — just another set input, same size/aesthetic as the others */}
      {showTimer && (
        <SetTimerInput
          timerKey={`${rowId}:${setIndex}`}
          cardio={isTimedCardio(exerciseName) || isRunningExercise(exerciseName ?? "")}
          prescribedSeconds={prescribedSec}
          completedSeconds={durationSec}
          isConfirmed={isConfirmed}
          disabled={readonly}
          focusMode={focusMode}
          ariaLabel={`Set ${setIndex} timer`}
          onTargetChange={onTimerTargetChange}
          onCommit={(secs, method) => {
            void saveTimeCompletion(secs, { method });
            void onTimerCascade?.(setIndex, secs);
          }}
        />
      )}
      {showDistance && (
        <Input
          value={distance}
          onChange={(e) => {
            setDistanceEdited(true);
            setDistance(e.target.value.replace(/[^0-9.,]/g, "").slice(0, 6));
          }}
          onFocus={() => { distanceFocusedRef.current = true; }}
          onBlur={() => { distanceFocusedRef.current = false; flushSaveAfterEdit(); }}
          onKeyDown={onEnter}
          inputMode="decimal"
          enterKeyHint="done"
          placeholder={distanceUnit}
          aria-label={`Set ${setIndex} distance in ${distanceUnit === "km" ? "kilometres" : "miles"} (optional)`}
          disabled={readonly}
          data-set-distance
          data-set-box
          className={cn(
            "px-1.5 text-center tabular-nums placeholder:text-muted-foreground/60",
            focusMode ? "h-12 text-lg sm:h-10 sm:text-base" : "h-11 text-base sm:h-8 sm:text-sm",
          )}
        />
      )}
      {showCalories && (
        <Input
          value={calories}
          onChange={(e) => {
            setCaloriesEdited(true);
            setCalories(e.target.value.replace(/[^0-9]/g, "").slice(0, 4));
          }}
          onFocus={() => { caloriesFocusedRef.current = true; }}
          onBlur={() => { caloriesFocusedRef.current = false; flushSaveAfterEdit(); }}
          onKeyDown={onEnter}
          inputMode="numeric"
          enterKeyHint="done"
          placeholder="kcal"
          aria-label={`Set ${setIndex} calories (optional)`}
          disabled={readonly}
          data-set-calories
          data-set-box
          className={cn(
            "px-1.5 text-center tabular-nums placeholder:text-muted-foreground/60",
            // the same height as the set's other boxes: 44px on a phone
            focusMode ? "h-12 text-lg sm:h-10 sm:text-base" : "h-11 text-base sm:h-8 sm:text-sm",
          )}
        />
      )}
      {/* Fast tap RPE/RIR selector — half-step smart chips from the prescription */}
      <TypedValueInput
          value={effortSelectValue}
          kind={showRir ? "rir" : "rpe"}
          onCommit={pickEffort}
          ariaLabel={`Set ${setIndex} ${showRir ? "RIR" : "RPE"}`}
          disabled={readonly}
          focusMode={focusMode}
      />
      {showVelocity && (
        <div className="relative min-w-0">
          <Input
            value={velocityFocusedRef.current ? velocity : velocity ? Number(velocity).toFixed(2) : ""}
            data-velocity-expected={expectedVelocity ? expectedVelocity.v.toFixed(2) : undefined}
            onChange={(e) => setVelocity(e.target.value.replace(/[^0-9.]/g, "").slice(0, 5))}
            onFocus={() => { velocityFocusedRef.current = true; }}
            onBlur={() => { velocityFocusedRef.current = false; flushSaveAfterEdit(); }}
            onKeyDown={onEnter}
            inputMode="decimal"
            placeholder={expectedVelocity ? `≈${expectedVelocity.v.toFixed(2)}` : "m/s"}
            aria-label={`Set ${setIndex} average concentric velocity in metres per second${velocityFromVideo && !velocityChanged(velocity) ? ", read from the set video" : expectedVelocity ? `, expected about ${expectedVelocity.v.toFixed(2)}` : ""}`}
            title={
              velocityFromVideo && !velocityChanged(velocity)
                ? "Read from the set video (average of every rep)"
                : expectedVelocity
                  ? `Expected ${expectedVelocity.lo.toFixed(2)}–${expectedVelocity.hi.toFixed(2)} m/s, from ${expectedVelocity.sets} of your measured sets${expectedVelocity.today ? " and today's" : ""}. An estimate, not a measurement.`
                  : undefined
            }
            disabled={readonly}
            data-velocity-source={velocityFromVideo && !velocityChanged(velocity) ? "video" : undefined}
            className={cn(
              "min-w-0 px-0.5 text-center tabular-nums",
              focusMode ? "h-12 text-base sm:h-10 sm:text-sm" : "h-11 text-sm sm:h-8 sm:text-xs",
            )}
          />
          {velocityFromVideo && !velocityChanged(velocity) && (
            velocityEstimated ? <span aria-label="Estimated speed" className="pointer-events-none absolute left-0.5 top-0 text-[10px] text-muted-foreground">≈</span> : <Video aria-hidden className="pointer-events-none absolute right-1 top-0 h-2 w-2 text-muted-foreground" />
          )}
        </div>
      )}
      {!hideWeight && (
      <WeightValueInput
        value={load}
        isBodyweight={bw}
        loadType={loadType}
        unit={unit}
        ariaLabel={`Set ${setIndex} ${loadType === "assisted" ? "assistance" : "weight"} in ${unit}`}
        referenceWeight={
          // Prefill priority: current value (handled inside the input) →
          // previous set in this exercise → Last Time → prescribed load.
          (displayLoadInUnit(prevExisting, unit) != null && Number(displayLoadInUnit(prevExisting, unit)) > 0
            ? Number(displayLoadInUnit(prevExisting, unit))
            : null) ?? loadHint?.target ?? lastTimeWeight ?? suggestedWeight ?? null
        }
        // The box stays empty until they act: the weight a tap on the set's
        // number logs is the strip's (Suggested, or the coach's planned weight).
        disabled={readonly}
        focusMode={focusMode}
        canSwitchUnit={!!onSwitchUnit}
        editRef={weightEditRef}
        onPick={(next) => {
          if (next.unit && next.unit !== unit && onSwitchUnit) {
            // Switch the card first; the unit effect saves the number once the
            // switch has rendered, so it's never converted as if it were kg.
            unitPickRef.current = { ...next, unit: next.unit, at: Date.now() };
            onSwitchUnit(next.unit);
            return;
          }
          applyWeightPick(next);
        }}
      />
      )}
      {videoColumn && (
        workoutId ? <SetVideoCell
          clientId={clientId}
          rowId={rowId}
          dayId={workoutId}
          dayTitle={dayTitle}
          exerciseName={exerciseName ?? "Exercise"}
          setIndex={setIndex}
          resultId={existing?.id ?? null}
          logged={!!existing?.id && (isConfirmed || hasLoggedValue || existing?.actual_reps != null || existing?.actual_load != null)}
          done={!!existing?.id && isConfirmed}
          readonly={readonly}
          focusMode={focusMode}
          label={setVideoLabel({
            load: bw ? (load ? Number(load) : 0) : load ? Number(load) : null,
            unit,
            reps: reps ? Number(reps) : null,
            rpe: !showRir && effortSelectValue ? Number(effortSelectValue) : null,
            rir: showRir && effortSelectValue ? Number(effortSelectValue) : null,
            loadType,
            durationSec: showTimer ? durationSec ?? null : null,
          })}
          // what the camera shows while they set up: the weight in the box, else the one a
          // tap on the set's number logs (Suggested / the coach's plan), with its reps and effort
          aim={setVideoLabel({
            load: bw ? (load ? Number(load) : 0) : load ? Number(load) : quickWeight && quickLoad != null ? quickLoad : null,
            unit,
            reps: reps ? Number(reps) : null,
            rpe: !showRir && effortSelectValue ? Number(effortSelectValue) : null,
            rir: showRir && effortSelectValue ? Number(effortSelectValue) : null,
            loadType,
            durationSec: showTimer ? durationSec ?? null : null,
          })}
        /> : <div aria-hidden />
      )}
    </div>
    {/* The set's PRs: one small gold trophy under the set, tap for each record and what it beat */}
    <SetPrIndicator items={prItems} celebrate={prFresh} />
    {!readonly && !isConfirmed && save.state === "error" && (
      <div className="flex items-center justify-between gap-2 px-3 pb-1.5">
        <SaveStatus
          state={save.state}
          savedAt={save.savedAt}
          onRetry={save.retry}
        />
      </div>
    )}
    {statusError && (
      <div className="px-3 pb-1.5 text-[11px] font-medium text-destructive">
        Status failed to save. Tap the set number to retry.
      </div>
    )}

    {/* Next-set helper — only on the set the athlete is about to log:
        "Same as set N" copies the last logged set into every open set below.
        (The suggested load lives in the weight cell itself.) */}
    {!readonly && !isConfirmed && isNextSet && repeat && (
      <div className="flex flex-wrap gap-1.5 px-2 pb-2">
        {repeat && onApplyToRemaining && (
          <button
            type="button"
            onClick={async () => {
              if (repeat.overwrites && typeof window !== "undefined"
                && !window.confirm(`Replace the numbers in the remaining sets with set ${repeat.fromSet} (${repeat.label})?`)) return;
              await onApplyToRemaining(repeat.fromSet, repeat.values);
            }}
            aria-label={`Same as set ${repeat.fromSet}: fill the remaining sets with ${repeat.label}`}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-semibold text-foreground transition-colors hover:bg-secondary active:scale-[0.98]"
          >
            <Repeat className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            Same as set {repeat.fromSet}
          </button>
        )}
      </div>
    )}
    {/* WorkoutTimerSheet replaced by DurationTimerInCard (in-card timer, no overlay) */}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* kg/lb toggle                                                                */
/* -------------------------------------------------------------------------- */

/**
 * The card's unit top right as a small two-way switch, "kg | lb", the one in
 * use filled: both units on show is what says it can be changed (a lone "LB"
 * read as a label; the filled one is neutral like a picked day, never the
 * brand red). A tap on the other one switches every card of the exercise
 * and remembers it for that exercise; the toast has Undo. With weights on
 * the card in the unit it's leaving it asks first (UnitSwitchSheet): they
 * were typed in the other unit (keep the numbers) or convert them.
 */
function UnitSwitch({ unit, onChange }: { unit: "kg" | "lb"; onChange: (u: "kg" | "lb") => void }) {
  const word = (u: "kg" | "lb") => (u === "kg" ? "kilograms" : "pounds");
  return (
    <div
      role="radiogroup"
      aria-label="Weight unit for this exercise"
      data-card-unit={unit}
      className="-my-1.5 -mr-1 inline-flex h-10 shrink-0 items-center rounded-lg border border-border p-0.5"
    >
      {(["kg", "lb"] as const).map((u) => {
        const on = u === unit;
        return (
          <button
            key={u}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={on ? `Weights in ${word(u)}` : `Switch to ${word(u)}`}
            data-unit-option={u}
            onClick={() => { if (!on) onChange(u); }}
            className={cn(
              "inline-flex h-full min-w-[2.5rem] items-center justify-center rounded-md px-2 text-[13px] font-semibold transition-colors active:scale-[0.97]",
              on ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {u}
          </button>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Workout load-failure boundary                                               */
/* -------------------------------------------------------------------------- */

class WorkoutLoadBoundary extends Component<
  {
    children: ReactNode;
    clientId: string | null;
    clientName: string | null;
    dayId: string;
    route: string;
    onCaught?: () => void;
    onRetry?: () => void;
  },
  { hasError: boolean; error: Error | null }
> {
  state = { hasError: false, error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  componentDidCatch(error: Error, info: { componentStack: string }) {
    console.error("[workout-load] error", error, info);
    this.props.onCaught?.();
  }
  reset = () => {
    this.props.onRetry?.();
    this.setState({ hasError: false, error: null });
  };
  render() {
    if (!this.state.hasError) return this.props.children as any;
    return (
      <WorkoutLoadFailureCard
        clientId={this.props.clientId}
        clientName={this.props.clientName}
        dayId={this.props.dayId}
        route={this.props.route}
        error={this.state.error}
        onRetry={this.reset}
      />
    );
  }
}

function WorkoutExerciseCardsSkeleton({ focusMode = false }: { focusMode?: boolean }) {
  return (
    <div
      className={cn("jf-load-reveal grid gap-3.5", focusMode ? "grid-cols-1" : "grid-cols-1 lg:col-span-2 lg:grid-cols-2")}
      aria-busy="true"
      aria-label="Loading workout exercises"
    >
      {[0, 1, 2, 3].map((index) => (
        <Card key={index} className="space-y-3 p-4">
          <div className="h-5 w-2/3 jf-skeleton rounded bg-muted" />
          <div className="h-4 w-1/3 jf-skeleton rounded bg-muted" />
          <div className="h-8 w-full jf-skeleton rounded bg-muted" />
          <div className="h-24 w-full jf-skeleton rounded bg-muted" />
        </Card>
      ))}
    </div>
  );
}

function WorkoutLoadFailureCard({
  clientId, clientName, dayId, route, error, onRetry,
}: {
  clientId: string | null;
  clientName: string | null;
  dayId: string;
  route: string;
  error: Error | null;
  onRetry: () => void;
}) {
  const nav = useWorkoutNavigation();
  const notifyFn = useServerFn(notifyCoachOfWorkoutFailure);
  return (
    <Card className="border-destructive/40 bg-destructive/5 p-6 space-y-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-1 h-6 w-6 shrink-0 text-destructive" />
        <div className="space-y-1">
          <div className="text-base font-bold">Workout didn’t load properly.</div>
          <div className="text-sm text-muted-foreground">Try loading your workout again. You can finish it once the logger recovers.</div>
        </div>
      </div>
      {error?.message && (
        <div className="rounded border border-border/60 bg-background/60 p-2 font-mono text-[11px] text-muted-foreground">
          {error.message}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {nav.hasCoach ? (
          <ActionButton
            jobLabel="Notifying coach"
            jobDescription={clientName ?? undefined}
            loadingLabel="Notifying…"
            successLabel="Coach notified"
            icon={<Send className="h-4 w-4" />}
            onAction={async () => {
              await runJob(
                { title: "Notifying coach", description: clientName ?? "Workout load failure", steps: ["Capturing context", "Creating alert", "Sending SMS", "Done"], successToast: "Coach has been notified" },
                async (job) => {
                  job.completeStep(0);
                  const device = typeof navigator !== "undefined" ? { userAgent: navigator.userAgent } : null;
                  job.completeStep(1);
                  const res: any = await notifyFn({ data: {
                    client_id: clientId ?? undefined,
                    workout_id: dayId,
                    page_route: route,
                    error_type: "workout_load_failure",
                    error_message: error?.message ?? null,
                    device_info: device,
                    details: { stack: error?.stack ?? null },
                  } });
                  job.completeStep(2);
                  job.completeStep(3);
                  return res;
                },
              );
            }}
          >
            Notify Coach
          </ActionButton>
        ) : (
          <Button asChild variant="outline">
            <Link to={nav.messagesPath}>Contact support</Link>
          </Button>
        )}
        <Button variant="outline" onClick={onRetry}>
          <RefreshCw className="mr-2 h-4 w-4" /> Try Again
        </Button>
      </div>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/* Compact top-of-page summary + overflow menu                                 */
/* -------------------------------------------------------------------------- */

/**
 * Scroll to the exercise card for `rowId` once it renders (rows load async) and
 * ring it for a moment so the coach lands on the exact exercise a note is about.
 */
function useFocusExerciseRow(rowId: string | undefined) {
  useEffect(() => {
    if (!rowId || typeof document === "undefined") return;
    let tries = 0;
    let ringTimer: number | undefined;
    const selector = `[data-workout-row="${CSS.escape(rowId)}"]`;
    const timer = window.setInterval(() => {
      const el = document.querySelector<HTMLElement>(selector);
      tries += 1;
      if (!el && tries < 40) return; // ~6s for slow cold loads
      window.clearInterval(timer);
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("ring-2", "ring-primary", "ring-offset-2", "ring-offset-background");
      ringTimer = window.setTimeout(
        () => el.classList.remove("ring-2", "ring-primary", "ring-offset-2", "ring-offset-background"),
        2400,
      );
    }, 150);
    return () => {
      window.clearInterval(timer);
      if (ringTimer) window.clearTimeout(ringTimer);
    };
  }, [rowId]);
}

function scrollToFirstIncompleteExercise() {
  if (typeof document === "undefined") return;
  const target =
    document.querySelector<HTMLElement>("[data-exercise-status='incomplete']") ??
    document.querySelector<HTMLElement>("[data-workout-exercise]");
  if (target && typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

