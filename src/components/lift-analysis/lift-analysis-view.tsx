import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ChevronDown,
  ChevronLeft,
  Crosshair,
  Loader2,
  MoreHorizontal,
  RotateCcw,
  Ruler,
  Trash2,
  Video,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  BarPathPlayer,
  type Marker,
  type PickSuggestion,
  type PlayerApi,
} from "@/components/lift-analysis/bar-path-player";
import {
  TechniquePanel,
  useNoteDraft,
  useTechnique,
} from "@/components/lift-analysis/technique-panel";
import { useFilmNotes } from "@/lib/lift-analysis/film-notes";
import { FilmingGuide } from "@/components/lift-analysis/filming-guide";
import { LoadVelocityChart, RepSpeedBars, RepSpeedCurve } from "@/components/lift-analysis/velocity-charts";
import { useClientWeightUnit } from "@/hooks/use-client-weight-unit";
import type { LiftAnalysis } from "@/lib/lift-analysis/analyze";
import {
  analysableExercise,
  guideLift,
  movementOf,
  repDirection,
} from "@/lib/lift-analysis/exercise";
import { FOOTAGE_WORDS, type FootageIssue } from "@/lib/lift-analysis/footage";
import {
  cm,
  noteWords,
  percent,
  seconds,
  shownNotes,
  speed,
  speedMargin,
  tierWord,
  whyWords,
  withinNoise,
} from "@/lib/lift-analysis/format";
import type { Metric } from "@/lib/lift-analysis/kinematics";
import type { LvPoint, LvProfile } from "@/lib/lift-analysis/profile";
import {
  compareToExpected,
  fitLoadVelocity,
  predictVelocity,
  whyNoPrediction,
} from "@/lib/lift-analysis/velocity-model";
import {
  analysesKey,
  deleteAnalysis,
  isRead,
  preselectOf,
  saveAnalysis,
  type Suggestion,
  useVelocityHistory,
  useSetForVideo,
  useVelocityJob,
  useSetVideoAnalyses,
} from "@/lib/lift-analysis/queries";
import { loggedState, type LoggedSet } from "@/lib/lift-analysis/verdict";
import {
  locatePlate,
  overallProgress,
  toShownKey,
  type RunProgress,
  type ShownProposal,
  type ShownSeed,
} from "@/lib/lift-analysis/run";
import { readInWorker as analyzeVideo } from "@/lib/lift-analysis/worker-client";
import { useRunningAnalysis } from "@/lib/lift-analysis/store";
import { oneRing } from "@/lib/lift-analysis/suggestions";
import { rereadPlan } from "@/lib/lift-analysis/reread";
import { automaticTarget, needsTargetReview } from "@/lib/lift-analysis/target-review";
import { completePathAwaitingDiameter, isLegacyAutomaticEstimate } from "@/lib/lift-analysis/worker-result";
import { queueLiftAnalysis, queueLiftReread } from "@/lib/lift-analysis/auto";
import { useServerFn } from "@tanstack/react-start";
import { useLinkedVideoAccess } from "@/lib/lift-analysis/linked-video";
import { changeLinkedVideo, saveLinkedVideoAnalysis } from "@/lib/lift-analysis/linked-video.functions";
import { announceChanged } from "@/lib/lift-analysis/store";
import { ENGINE_VERSION } from "@/lib/lift-analysis/analyze";
import { canEditReps, readWithout, toggleRep } from "@/lib/lift-analysis/reps-edit";
import { cn } from "@/lib/utils";
import { VelocityControls } from "./velocity-controls";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  setVideoId: string;
  /** The video's signed link (and poster). */
  src?: string;
  poster?: string;
  exerciseName: string;
  /** "Top set · 455 lb × 1", or "". */
  setLabel?: string;
  /** Start finding the bar straight away when there's no analysis yet. */
  startOnOpen?: boolean;
  /** Open on Technique at this moment (a film note from the chat), with that note picked. */
  openAt?: { t: number; noteId?: string | null; layers?: Record<string, boolean> } | null;
};

type Mode = "velocity" | "technique";

/** Each stage as it really is (progress.ts): what's happening, never a timer. */
const STAGE_WORDS: Record<RunProgress["stage"], string> = {
  opening: "Preparing video",
  finding: "Identifying the barbell",
  tracking: "Tracking repetitions",
  recovering: "Recovering frames where the bar was lost",
  // the plate's outer edge read in the still frames: its shape is how far the camera is turned or tilted
  measuring: "Adapting to the camera angle",
  reading: "Calculating velocity",
};

/** The plates a bar can carry, by diameter. */
const PLATE_SIZES = [450, 400, 325] as const;

type Step = "idle" | "detecting" | "confirm" | "analyzing" | "results" | "fix" | "retarget" | "failed";

export default function LiftAnalysisView(props: Props) {
  const { open, onOpenChange } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showBackButton={false}
        className="fixed inset-0 left-0 top-0 flex h-[100dvh] max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 bg-background p-0 sm:left-1/2 sm:top-1/2 sm:h-[min(96dvh,920px)] sm:max-w-[520px] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[28px] outline-none focus:outline-none focus-visible:outline-none"
        onOpenAutoFocus={(e) => e.preventDefault()}
        data-lift-analysis-view
      >
        <DialogTitle className="sr-only">Bar path and speed</DialogTitle>
        <DialogDescription className="sr-only">
          The set video with its bar path, and each rep's speed.
        </DialogDescription>
        {open && <Body {...props} />}
      </DialogContent>
    </Dialog>
  );
}

function Body({
  onOpenChange,
  setVideoId,
  src,
  poster,
  exerciseName,
  setLabel,
  startOnOpen,
  openAt,
}: Props) {
  const qc = useQueryClient();
  const { data: storedMap, isLoading } = useSetVideoAnalyses([setVideoId]);
  const jobQuery = useVelocityJob(setVideoId, true);
  const job = jobQuery.data;
  const jobActive = job?.status === "queued" || job?.status === "running";
  const wasJobActive = useRef(false);
  useEffect(() => {
    if (wasJobActive.current && !jobActive) {
      void qc.invalidateQueries({ queryKey: analysesKey([setVideoId]) });
      void qc.invalidateQueries({ queryKey: ["lift-analysis-set", setVideoId] });
    }
    wasJobActive.current = jobActive;
  }, [jobActive, qc, setVideoId]);
  const stored = storedMap?.[setVideoId] ?? null;
  const saved = isRead(stored) ? stored : null;
  // tried by itself after it was sent: the bar needs confirming (with where it thinks it is), or it couldn't be read
  const notRead = stored && !saved ? stored : null;
  const setQuery = useSetForVideo(setVideoId);
  const loggedSet = setQuery.data;
  const verifyOldTarget = needsTargetReview(saved, loggedSet);
  const linked = useLinkedVideoAccess();
  const linkedSave = useServerFn(saveLinkedVideoAnalysis);
  const linkedChange = useServerFn(changeLinkedVideo);
  const saveRead = async (result: LiftAnalysis) => {
    if (!linked) {
      await saveAnalysis(setVideoId, result, { expected: stored?.updated_at ?? null, loggedReps: loggedSet?.actual_reps });
      return;
    }
    await linkedSave({ data: { ...linked, result, expected: stored?.updated_at ?? null } });
    announceChanged(setVideoId);
  };
  const autoRun = useRunningAnalysis(setVideoId);
  const [fresh, setFresh] = useState<LiftAnalysis | null>(null);
  const [step, setStep] = useState<Step>("idle");
  const [guide, setGuide] = useState(false);
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [proposal, setProposal] = useState<ShownProposal | null>(null);
  const [candidates, setCandidates] = useState<PickSuggestion[]>([]);
  const [marker, setMarker] = useState<Marker | null>(null);
  const [locating, setLocating] = useState(false);
  /** Bumped whenever the ring is moved, so a snap that lands later never moves it back. */
  const ringMoves = useRef(0);
  /** The clip's width ÷ height (a ring's height as a share of the frame follows from its width). */
  const [aspect, setAspect] = useState(9 / 16);
  const [corrections, setCorrections] = useState<Marker[]>([]);
  const [failure, setFailure] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [detailed, setDetailed] = useState(false);
  const [plateMm, setPlateMm] = useState<number | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const analysis = fresh ?? (verifyOldTarget ? null : saved?.result) ?? null;
  const retargetTime = useRef(0);
  const returnAfterCancel = useRef<Step>("idle");
  const dirHint = repDirection(exerciseName) ?? undefined;
  const lift = guideLift(exerciseName);
  // Velocity (the bar) or Technique (the body, overlays, film notes): the bar's read never waits on the body's
  const [mode, setMode] = useState<Mode>(openAt ? "technique" : "velocity");
  const api = useRef<PlayerApi | null>(null);
  const tech = useTechnique({
    active: mode === "technique",
    src,
    analysis,
    lift,
    initialLayers: openAt?.layers as never,
    setVideoId,
  });
  const { data: notes = [] } = useFilmNotes(setVideoId);
  const noteDraft = useNoteDraft(api);
  const [focusNote, setFocusNote] = useState<string | null>(openAt?.noteId ?? null);
  const [seekTo, setSeekTo] = useState<{ t: number; n: number } | null>(null);
  // a rep picked and a moment in it, in one render: the player shows the rep, then lands on the moment
  const jumpTo = (t: number, rep: number | null) => {
    if (rep != null) setSelected(rep);
    setSeekTo((s) => ({ t, n: (s?.n ?? 0) + 1 }));
  };

  useEffect(() => () => {
    ctrl.current?.abort();
    ringMoves.current++;
  }, []);
  // each step (and the guide) starts at its own top
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [step, guide]);

  const plateFor = (mm: number | null) =>
    mm == null ? undefined : { mm, rel: 0.005, confirmed: true };
  const knownPlate = plateMm ?? (analysis?.plate.confirmed ? analysis.plate.mm : null);

  const abortable = () => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    return c;
  };

  /** Read automatically, or let the athlete place a fresh marker explicitly. */
  const detect = async (detectOnly = false) => {
    if (!src) return;
    const c = abortable();
    returnAfterCancel.current = analysis ? "results" : "idle";
    setStep("detecting");
    setProgress({ stage: "opening", progress: 0 });
    const res = await analyzeVideo({
      source: src,
      detectOnly,
      plate: plateFor(knownPlate),
      dirHint,
      lift,
      movement: movementOf(exerciseName),
      expectedReps: loggedSet?.actual_reps,
      signal: c.signal,
      onProgress: setProgress,
    });
    if (c.signal.aborted) return;
    setProgress(null);
    if (res.ok) {
      try {
        await saveRead(res.analysis);
        setFresh(res.analysis);
        setStep("results");
      } catch (e) {
        setStep(analysis ? "results" : "idle");
        toast.error(e instanceof Error ? e.message : "Couldn't save the analysis.");
      }
      return;
    }
    if (res.why === "cancelled") return setStep(analysis ? "results" : "idle");
    if (res.why === "unreadable" || res.why === "too_short") {
      setFailure(
        res.why === "too_short"
          ? "This clip is too short to read a rep from."
          : "This video couldn't be opened on this device.",
      );
      return setStep("failed");
    }
    const shape = res.clip ? res.clip.width / Math.max(1, res.clip.height) : aspect;
    setAspect(shape);
    setProposal(res.proposal);
    setCandidates(res.proposal?.candidates ?? []);
    const k = res.proposal?.key;
    openOnRing(
      k ? { t: k.t, fx: k.fx, fy: k.fy, fa: k.fa, fb: k.fb } : null,
      res.proposal?.candidates ?? [],
      shape,
    );
    setStep("confirm");
  };

  /** Confirm's one ring: the best guess, snapped to the plate's rim when it's only a circle the finder saw. */
  const openOnRing = (pre: Marker | null, circles: PickSuggestion[], shape: number) => {
    const one = oneRing(pre, circles, shape);
    ringMoves.current++;
    setMarker(one?.ring ?? null);
    if (one?.fromCircle) void snapRing(one.ring);
  };

  const snapRing = async (ring: Marker) => {
    if (!src) return;
    const move = ++ringMoves.current;
    setLocating(true);
    const found = await locatePlate({ source: src, t: ring.t, fx: ring.fx, fy: ring.fy }).catch(
      () => null,
    );
    if (move !== ringMoves.current) return; // moved meanwhile: theirs wins
    setLocating(false);
    if (found)
      setMarker({
        t: found.key.t,
        fx: found.key.fx,
        fy: found.key.fy,
        fa: found.key.fa,
        fb: found.key.fb,
      });
  };

  /** The athlete dragged or resized the ring. */
  const moveRing = (m: Marker) => {
    ringMoves.current++;
    setLocating(false);
    setMarker(m);
  };

  /** 3. Follow it through the set and read it. */
  const analyze = async (
    seed: ShownSeed,
    extra: Marker[] = [],
    diameter = knownPlate,
  ) => {
    if (!src) return;
    const c = abortable();
    returnAfterCancel.current = step;
    setStep("analyzing");
    setSelected(null);
    setProgress({ stage: "opening", progress: 0 });
    const res = await analyzeVideo({
      source: src,
      seed,
      corrections: extra,
      plate: plateFor(diameter),
      dirHint,
      movement: movementOf(exerciseName),
      expectedReps: loggedSet?.actual_reps,
      // read again from the same keys: what the athlete took out of the reps stays out
      exclude: seed.kind === "keys" || step === "retarget" ? analysis?.exclude : undefined,
      signal: c.signal,
      onProgress: setProgress,
    });
    if (c.signal.aborted) return;
    setProgress(null);
    if (res.ok) {
      try {
        await saveRead(res.analysis);
        setFresh(res.analysis);
        setCorrections([]);
        setStep("results");
      } catch (e) {
        setStep(analysis ? "results" : "idle");
        toast.error(e instanceof Error && e.message ? e.message : "Couldn't save the analysis.");
      }
      return;
    }
    if (res.why === "cancelled") return setStep(returnAfterCancel.current);
    if (res.why === "unreadable" || res.why === "too_short") {
      setFailure("This video couldn't be read on this device.");
      return setStep("failed");
    }
    // never a dead end: back to the marker, with what the plate looked like
    toast.message(
      res.why === "no_plate_at_tap"
        ? "No plate under the marker. Put the ring on the end of the bar."
        : "The plate couldn't be followed from there. Put the ring on the plate where it's easy to see.",
    );
    if (step === "retarget") return setStep("retarget");
    if (res.proposal) setCandidates(res.proposal.candidates);
    if (!marker && res.proposal) openOnRing(res.proposal.key, res.proposal.candidates, aspect);
    setStep("confirm");
  };

  // opening: results if there's a read; confirm straight away when it was found by itself but needs a look
  const started = useRef(false);
  useEffect(() => {
    if (started.current || isLoading || autoRun || jobQuery.isPending || jobActive) return;
    if (saved) {
      if (verifyOldTarget) {
        if (!src || setQuery.isPending) return;
        started.current = true;
        const attemptKey = ["bar-target-reviewed", setVideoId, saved.updated_at];
        if (!openAt && !setQuery.isError && !jobQuery.isError && job?.enabled !== false &&
            !qc.getQueryData(attemptKey)) {
          qc.setQueryData(attemptKey, true);
          void detect();
        }
        return;
      }
      started.current = true;
      setStep("results");
      return;
    }
    // opened on a film note: the note and the body, never the bar's confirm step
    if (openAt) {
      started.current = true;
      return;
    }
    if (!src) return;
    if (notRead?.status === "needs_tap") {
      started.current = true;
      const s = (notRead.result as unknown as { suggestions?: Suggestion[] })?.suggestions ?? [];
      const pre = preselectOf(s);
      // a read stored before Nov 22 2026 kept the other circles but not its best guess: find it again
      // (a second or two) rather than open on a circle that isn't the plate
      if (!pre) {
        void detect(true);
        return;
      }
      setCandidates(s.filter((x) => !x.preselect));
      openOnRing(pre, [], aspect);
      setStep("confirm");
      return;
    }
    if (!startOnOpen || notRead || job || !analysableExercise(exerciseName)) return;
    started.current = true;
    // Older eligible videos can predate the upload trigger. Claim creates the
    // missing job idempotently and shares the same lease as current uploads.
    if (linked) void detect();
    else queueLiftAnalysis({ setVideoId, file: src, exerciseName });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    startOnOpen,
    isLoading,
    !!saved,
    verifyOldTarget,
    setQuery.isPending,
    notRead?.status,
    autoRun,
    src,
    jobQuery.isPending,
    jobActive,
    job,
  ]);

  // a read an older engine refused or left partial: read again by this one in the background, the
  // old results on screen meanwhile (reread.ts; the new read replaces it only when it stands up)
  useEffect(() => {
    // Legacy estimates are checked once in the foreground. Preserve reviewed
    // reads and avoid two concurrent rereads when this dialog opens.
    if (!src || !saved || linked || isLegacyAutomaticEstimate(saved.result)) return;
    const plan = rereadPlan(saved as Parameters<typeof rereadPlan>[0], ENGINE_VERSION);
    if (plan) queueLiftReread({ setVideoId, file: src, exerciseName, plan });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, saved?.updated_at]);

  // a read by itself landed while this was open
  useEffect(() => {
    if (saved && !verifyOldTarget && step === "idle") setStep("results");
  }, [saved, verifyOldTarget, step]);

  const placeAt = async (t: number, fx: number, fy: number) => {
    if (!src) return;
    // a ringed circle: take it as it is
    const hit = candidates.find((c) => Math.abs(c.t - t) < 0.05 &&
      Math.hypot(c.fx - fx, (c.fy - fy) / aspect) <= c.fr * 1.1);
    const move = ++ringMoves.current;
    setLocating(true);
    const found = await locatePlate({ source: src, t, fx: hit?.fx ?? fx, fy: hit?.fy ?? fy }).catch(
      () => null,
    );
    if (move !== ringMoves.current) return; // moved again meanwhile
    setLocating(false);
    if (found) {
      const { t, fx, fy, fa, fb } = found.key;
      const ring = { t, fx, fy, fa, fb };
      setMarker(ring);
      if (step === "retarget") void analyze({ kind: "marker", ...ring });
      return;
    }
    // nothing round there: the ring goes where the finger was, for the athlete to size
    const size = marker
      ? { fa: marker.fa, fb: marker.fb }
      : hit
        ? { fa: hit.fr, fb: hit.fr * aspect }
        : { fa: 0.09, fb: 0.09 * aspect };
    setMarker({ t, fx, fy, ...size });
    toast.message(
      "Couldn't find the plate's edge there. Drag the ring's dot out to the plate's rim.",
    );
  };

  const changeTarget = () => {
    api.current?.pause();
    retargetTime.current = api.current?.time() ?? 0;
    ringMoves.current++;
    setLocating(false);
    setMarker(null);
    setCandidates([]);
    setProposal(null);
    setSelected(null);
    setCorrections([]);
    setStep("retarget");
  };
  const cancelTarget = () => {
    ringMoves.current++;
    setLocating(false);
    setStep(analysis ? "results" : "idle");
  };

  const startFix = () => {
    if (!analysis) return;
    setCorrections([]);
    setSelected(null);
    setStep("fix");
  };

  const reanalyzeWithFixes = (diameter = knownPlate, edits = corrections) => {
    if (!analysis) return;
    const w = analysis.frame.w;
    const h = analysis.frame.h;
    const keys = analysis.track?.keys?.length
      ? analysis.track.keys.map((k) => toShownKey(k, w, h))
      : [
          {
            t: analysis.plate.t,
            fx: analysis.plate.x / w,
            fy: analysis.plate.y / h,
            fa: analysis.plate.r / w,
            fb: analysis.plate.r / h,
            source: "confirmed" as const,
          },
        ];
    void analyze(
      { kind: "keys", keys },
      edits,
      diameter,
    );
  };

  const calibrate = async (mm: number) => {
    setCalibrating(false);
    if (!analysis) {
      setPlateMm(mm);
      void detect(true);
      return;
    }
    const result = readWithout(analysis, analysis.exclude ?? [], mm);
    if (!result) {
      reanalyzeWithFixes(mm);
      return;
    }
    try {
      await saveRead(result);
      setFresh(result);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save the calibration.");
    }
  };

  /** "Not a rep" or put one back: the read done again from its own track, here, in an instant. */
  const editRep = async (conStart: number, out: boolean) => {
    if (!analysis) return;
    const next = toggleRep(analysis, conStart, out);
    if (!next) return;
    try {
      await saveRead(next);
      setFresh(next);
      setSelected(null);
      toast.success(out ? "Taken out of the reps" : "Put back");
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : "Couldn't save that.");
    }
  };

  /** Re-detect an automatic read with the current tracker. Preserve any hand-placed ring or rep edits. */
  const readAgain = () => {
    if (!analysis) return;
    setCorrections([]);
    if (automaticTarget(analysis)) {
      void detect();
      return;
    }
    reanalyzeWithFixes(knownPlate, []);
  };

  const remove = async () => {
    try {
      if (linked) {
        await linkedChange({ data: { ...linked, action: "exclude", reason: "Removed from use" } });
        announceChanged(setVideoId);
      } else {
        await deleteAnalysis(setVideoId);
      }
      setFresh(null);
      toast.success("Analysis removed");
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : "Couldn't remove it.");
    }
  };

  const running = step === "detecting" || step === "analyzing" || (!!autoRun && !saved);
  const shownProgress = progress ?? autoRun;
  const fixSize = useMemo(() => {
    if (!analysis) return undefined;
    const k = analysis.track?.keys?.[0];
    const w = analysis.frame.w;
    const h = analysis.frame.h;
    return k
      ? { fa: k.a / w, fb: k.b / h }
      : { fa: analysis.plate.r / w, fb: analysis.plate.r / h };
  }, [analysis]);
  const lostStretches = analysis?.track?.lost ?? [];

  // Technique is offered wherever the clip is just being watched (never over Find, Confirm or Fix)
  const watching = step === "results" || step === "idle" || step === "failed";
  const showModes = watching && !guide && !!src;
  const techniqueOn = mode === "technique" && watching;
  const shownNotes = useMemo(() => notes.filter((n) => !n.hidden_at), [notes]);

  const correctFrame = (m: Marker) => {
    setCorrections((previous) => [
      ...previous.filter((c) => Math.abs(c.t - m.t) > 0.6 / Math.max(1, analysis?.fps ?? 30)),
      m,
    ]);
  };

  const playerMarker =
    step === "confirm" || step === "retarget"
      ? {
          value: marker,
          onChange: moveRing,
          onTap: (t: number, fx: number, fy: number) => void placeAt(t, fx, fy),
          busy: locating,
        }
      : step === "fix"
        ? {
            value: null,
            corrections,
            size: fixSize,
            onChange: correctFrame,
            onTap: (t: number, fx: number, fy: number) => {
              if (fixSize) correctFrame({ t, fx, fy, ...fixSize });
            },
          }
        : null;

  return (
    <>
      <header
        className="flex shrink-0 items-center gap-1 px-2 pb-1.5"
        style={{ paddingTop: "max(env(safe-area-inset-top), 0.6rem)" }}
      >
        <button
          type="button"
          onClick={() => {
            if (guide) return setGuide(false);
            if (step === "fix") return setStep("results");
            if (step === "retarget") return cancelTarget();
            onOpenChange(false);
          }}
          className="grid h-11 w-11 place-items-center rounded-full hover:bg-muted"
          aria-label="Back"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold">{exerciseName}</div>
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="truncate">
              {setLabel
                ? `${setLabel} · ${mode === "technique" ? "technique" : "bar path & speed"}`
                : mode === "technique"
                  ? "Technique"
                  : "Bar path & speed"}
            </span>
          </div>
        </div>
        {watching && !guide && mode === "velocity" && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="grid h-11 w-11 place-items-center rounded-full hover:bg-muted"
                aria-label="More"
                data-lift-analysis-more
              >
                <MoreHorizontal className="h-5 w-5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[14rem]">
              {analysis && (
                <DropdownMenuItem className="h-11 gap-2" onSelect={startFix}>
                  <Crosshair className="h-4 w-4" /> Fix tracking
                </DropdownMenuItem>
              )}
              <DropdownMenuItem className="h-11 gap-2" onSelect={() => setCalibrating(true)}>
                <Ruler className="h-4 w-4" /> Set plate diameter
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!src || jobActive}
                className="h-11 gap-2"
                onSelect={changeTarget}
              >
                <Crosshair className="h-4 w-4" /> Change tracked plate
              </DropdownMenuItem>
              <DropdownMenuItem disabled={jobActive || !src} className="h-11 gap-2" onSelect={() => analysis ? readAgain() : void detect()}>
                <RotateCcw className="h-4 w-4" /> Analyze again
              </DropdownMenuItem>
              <DropdownMenuItem className="h-11 gap-2" onSelect={() => setOptionsOpen(true)}>
                Set options and history
              </DropdownMenuItem>
              <DropdownMenuItem className="h-11 gap-2" onSelect={() => setGuide(true)}>
                <Video className="h-4 w-4" /> How to film it
              </DropdownMenuItem>
              {analysis && (
                <DropdownMenuItem
                  className="h-11 gap-2 text-destructive focus:text-destructive"
                  onSelect={() => void remove()}
                >
                  <Trash2 className="h-4 w-4" /> Remove analysis
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>

      <Dialog open={calibrating} onOpenChange={setCalibrating}>
        <DialogContent className="w-[calc(100%_-_2rem)] max-w-sm rounded-2xl">
          <DialogTitle>Plate diameter</DialogTitle>
          <DialogDescription>
            Use the verified outside diameter of the plate being tracked.
          </DialogDescription>
          <PlateDiameter mm={knownPlate} onSelect={(mm) => void calibrate(mm)} />
        </DialogContent>
      </Dialog>
      <Dialog open={optionsOpen} onOpenChange={setOptionsOpen}>
        <DialogContent className="max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-md overflow-y-auto rounded-2xl">
          <DialogTitle>Set options and history</DialogTitle>
          <DialogDescription>
            Manage automatic reading and the speed used for this set.
          </DialogDescription>
          <VelocityControls
            videoId={setVideoId}
            analysis={analysis}
            exerciseName={exerciseName}
            onCalibrate={() => {
              setOptionsOpen(false);
              setCalibrating(true);
            }}
          />
        </DialogContent>
      </Dialog>

      <BarPathPlayer
        src={src}
        poster={poster}
        analysis={step === "results" || step === "fix" ? analysis : null}
        selectedRep={selected}
        onSelectRep={setSelected}
        showRepPicker={techniqueOn}
        showPhases={detailed || techniqueOn}
        marker={playerMarker}
        lost={step === "results" || step === "fix" ? lostStretches : undefined}
        onVideoSize={(w, h) => setAspect(w / Math.max(1, h))}
        initialTime={
          step === "retarget"
            ? retargetTime.current
            : step === "confirm"
            ? (marker?.t ?? candidates[0]?.t ?? null)
            : step === "fix"
              ? (lostStretches[0]?.start ?? analysis?.window.start ?? null)
              : (openAt?.t ?? null)
        }
        technique={techniqueOn ? tech.scene : null}
        notes={techniqueOn ? shownNotes : undefined}
        focusNote={techniqueOn ? focusNote : null}
        draw={techniqueOn ? noteDraft.draw : null}
        apiRef={api}
        seekTo={seekTo}
        className="h-[min(56dvh,520px)] shrink-0"
      />

      <div
        ref={panel}
        className="min-h-0 flex-1 overflow-y-auto px-4 pb-[max(env(safe-area-inset-bottom),1rem)] pt-3"
      >
        {showModes && (
          <div
            className="mb-3 grid grid-cols-2 gap-1 rounded-full bg-secondary p-1"
            role="tablist"
            aria-label="Analysis"
            data-analysis-modes
          >
            {(["velocity", "technique"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => {
                  setMode(m);
                  if (m === "velocity") noteDraft.end();
                }}
                className={cn(
                  "h-9 rounded-full text-[14px] font-medium",
                  mode === m ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
                )}
                data-mode={m}
              >
                {m === "velocity" ? "Velocity" : "Technique"}
              </button>
            ))}
          </div>
        )}
        {guide ? (
          <section data-guide-panel>
            <h3 className="text-[16px] font-semibold">
              {mode === "technique"
                ? "How to film a set for technique"
                : "How to film a set for bar speed"}
            </h3>
            <div className="mt-3">
              <FilmingGuide lift={lift} mode={mode} />
            </div>
            <Button variant="outline" className="mt-4 h-11 w-full" onClick={() => setGuide(false)}>
              Done
            </Button>
          </section>
        ) : techniqueOn ? (
          <TechniquePanel
            tech={tech}
            analysis={step === "results" ? analysis : null}
            setVideoId={setVideoId}
            src={src}
            exerciseName={exerciseName}
            selected={selected}
            onSelectRep={setSelected}
            onJump={jumpTo}
            api={api}
            notes={notes}
            focusNote={focusNote}
            onFocusNote={setFocusNote}
            noteDraft={noteDraft}
            onNeedBar={() => {
              setMode("velocity");
              void detect();
            }}
          />
        ) : running && shownProgress ? (
          <ProgressPanel
            progress={shownProgress}
            onCancel={
              step === "detecting" || step === "analyzing"
                ? () => {
                    ctrl.current?.abort();
                    setProgress(null);
                    setStep(returnAfterCancel.current);
                  }
                : undefined
            }
          />
        ) : step === "retarget" ? (
          <div className="space-y-3" data-change-target>
            <p className="text-[16px] font-semibold">Tap the plate on the video</p>
            <p className="text-sm text-muted-foreground" role="status">
              {locating ? "Finding the plate…" : marker
                ? "Adjust the ring to fit the plate’s edge, then track it."
                : "Choose a clear frame and tap the centre of the plate you want to follow."}
            </p>
            {marker && <Button disabled={locating} className="h-11 w-full"
              onClick={() => void analyze({ kind: "marker", ...marker })}>Track this plate</Button>}
            <Button variant="ghost" className="h-10 w-full" onClick={cancelTarget}>Cancel</Button>
          </div>
        ) : step === "confirm" ? (
          <ConfirmPanel
            marker={marker}
            proposal={proposal}
            locating={locating}
            plateMm={knownPlate}
            onPlate={setPlateMm}
            onAnalyze={() =>
              marker &&
              void analyze({
                kind: "marker",
                t: marker.t,
                fx: marker.fx,
                fy: marker.fy,
                fa: marker.fa,
                fb: marker.fb,
              })
            }
          />
        ) : step === "fix" ? (
          <FixPanel
            count={corrections.length}
            lost={lostStretches.length}
            onUndo={() => setCorrections((cs) => cs.slice(0, -1))}
            onCancel={() => setStep("results")}
            onAnalyze={() => reanalyzeWithFixes()}
          />
        ) : step === "failed" ? (
          <div className="rounded-2xl border border-border p-4">
            <p className="text-sm">{failure}</p>
            <Button variant="outline" className="mt-3 h-10" onClick={() => void detect()}>
              Try again
            </Button>
          </div>
        ) : step === "results" && analysis ? (
          <>
            {autoRun && saved && !fresh && (
              <p
                className="mb-2 flex items-center gap-2 text-xs text-muted-foreground tabular-nums"
                data-lift-analysis-rereading
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                Reading it again with the improved tracker…{" "}
                {Math.round(100 * overallProgress(autoRun))}%
              </p>
            )}
            <Results
              analysis={analysis}
              selected={selected}
              detailed={detailed}
              onDetailed={setDetailed}
              onSelect={setSelected}
              setVideoId={setVideoId}
              clientId={saved?.client_id ?? null}
              exerciseId={saved?.exercise_id ?? null}
              loggedSet={loggedSet ?? null}
              fresh={!!fresh}
              onFix={startFix}
              onChangeTarget={src && !jobActive ? changeTarget : undefined}
              onCalibrate={() => setCalibrating(true)}
              exerciseName={exerciseName}
              onEditRep={editRep}
              onReadAgain={readAgain}
            />
          </>
        ) : jobActive ? (
          <p className="py-3 text-sm text-muted-foreground" role="status">
            {job?.status === "running" ? "Analyzing bar path…" : "Bar path analysis queued"}
          </p>
        ) : !isLoading && !jobQuery.isPending ? (
          <div className="space-y-2">
            {verifyOldTarget && (
              <p className="text-sm text-muted-foreground">Choose the plate to verify this set’s bar path.</p>
            )}
            {notRead?.status === "failed" && (
              <p className="text-sm text-muted-foreground">This video couldn’t be read.</p>
            )}
            <Button
              className="h-11 w-full"
              onClick={verifyOldTarget ? changeTarget : () => void detect()}
              disabled={!src || jobActive}
              data-lift-analysis-start
            >
              {verifyOldTarget ? "Choose tracked plate" : "Analyze video"}
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}

function ProgressPanel({ progress, onCancel }: { progress: RunProgress; onCancel?: () => void }) {
  return (
    <div className="rounded-2xl border border-border p-4" data-lift-analysis-progress>
      <div className="flex items-center justify-between text-sm">
        <span className="min-w-0 flex-1 font-medium">
          {STAGE_WORDS[progress.stage]}…{" "}
          <span className="tabular-nums text-muted-foreground">
            {Math.round(100 * overallProgress(progress))}%
          </span>
        </span>
        {onCancel && (
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground"
            onClick={onCancel}
          >
            Cancel
          </button>
        )}
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-foreground transition-[width] duration-300"
          style={{ width: `${Math.round(100 * overallProgress(progress))}%` }}
        />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Read on this device. Nothing is uploaded.
      </p>
    </div>
  );
}

function ConfirmPanel({
  marker,
  proposal,
  locating,
  plateMm,
  onPlate,
  onAnalyze,
}: {
  marker: Marker | null;
  proposal: ShownProposal | null;
  locating: boolean;
  plateMm: number | null;
  onPlate: (mm: number | null) => void;
  onAnalyze: () => void;
}) {
  const issues: FootageIssue[] = proposal?.footage ?? [];
  const sure = proposal?.confidence === "high" && !!marker;
  return (
    <div className="space-y-3" data-lift-analysis-confirm>
      <div>
        <p className="text-[16px] font-semibold">
          {marker
            ? sure
              ? "Is the ring on the end of the bar?"
              : "Check the ring"
            : "Tap the end of the bar"}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {locating
            ? "Finding the plate there…"
            : marker
              ? "Drag it onto the plate if it's off, and its dot out to the plate's rim. Or tap the plate anywhere."
              : "Pause where the plate is easy to see, then tap the plate on the end of the bar."}
        </p>
      </div>

      {issues.length > 0 && (
        <div className="rounded-xl bg-muted/50 p-3" data-footage-issues>
          <p className="text-sm font-medium">This video will be less exact</p>
          <ul className="mt-1.5 space-y-1.5">
            {issues.map((k) => (
              <li key={k} className="text-xs leading-snug text-muted-foreground">
                <span className="font-medium text-foreground">{FOOTAGE_WORDS[k].title}.</span>{" "}
                {FOOTAGE_WORDS[k].fix}
              </li>
            ))}
          </ul>
        </div>
      )}

      <details className="text-sm text-muted-foreground" data-plate-size>
        <summary className="cursor-pointer py-2">
          Plate diameter{plateMm ? ` · ${plateMm} mm` : " (optional)"}
        </summary>
        <PlateDiameter mm={plateMm} onSelect={onPlate} />
      </details>

      <Button
        className="h-12 w-full"
        disabled={!marker || locating}
        onClick={onAnalyze}
        data-lift-analysis-analyze
      >
        Analyze
      </Button>
    </div>
  );
}

function PlateDiameter({ mm, onSelect }: { mm: number | null; onSelect: (mm: number) => void }) {
  const [value, setValue] = useState(mm?.toString() ?? "");
  const diameter = Number(value);
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSelect(diameter);
      }}
    >
      <div className="flex gap-2">
        {PLATE_SIZES.map((size) => (
          <Button
            key={size}
            type="button"
            variant={diameter === size ? "secondary" : "outline"}
            onClick={() => setValue(String(size))}
          >
            {size} mm
          </Button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm">
        Diameter
        <input
          className="h-10 w-24 rounded-lg border bg-transparent px-2 text-base"
          type="number"
          min={150}
          max={500}
          step="any"
          inputMode="decimal"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        mm
      </label>
      <Button
        className="w-full"
        disabled={!Number.isFinite(diameter) || diameter < 150 || diameter > 500}
      >
        Use this diameter
      </Button>
    </form>
  );
}

function FixPanel({
  count,
  lost,
  onUndo,
  onCancel,
  onAnalyze,
}: {
  count: number;
  lost: number;
  onUndo: () => void;
  onCancel: () => void;
  onAnalyze: () => void;
}) {
  return (
    <div className="space-y-3" data-lift-analysis-fix>
      <div>
        <p className="text-[16px] font-semibold">Fix tracking</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {lost
            ? "Amber marks a tracking gap. Pause where the plate is visible again and tap its centre."
            : "Pause where the path is off and tap the centre of the plate."}{" "}
          Drag the ring to fine-tune it.
        </p>
      </div>
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">
          {count ? `${count} ${count === 1 ? "frame" : "frames"} fixed` : "No frames fixed yet"}
        </span>
        {count > 0 && (
          <button
            type="button"
            className="h-10 px-2 text-muted-foreground hover:text-foreground"
            onClick={onUndo}
          >
            Undo
          </button>
        )}
      </div>
      <Button
        className="h-12 w-full"
        disabled={!count}
        onClick={onAnalyze}
        data-lift-analysis-reanalyze
      >
        Analyze again
      </Button>
      <button
        type="button"
        className="h-10 w-full text-sm text-muted-foreground hover:text-foreground"
        onClick={onCancel}
      >
        Cancel
      </button>
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  testId,
}: {
  label: string;
  value: string;
  sub?: string;
  testId?: string;
}) {
  return (
    <div className="min-w-0" data-stat={testId}>
      <div className="text-[12px] text-muted-foreground">{label}</div>
      <div className="text-[17px] font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-[11px] leading-snug text-muted-foreground">{sub}</div>}
    </div>
  );
}

function Results({
  analysis: a,
  selected,
  onSelect,
  detailed,
  onDetailed,
  setVideoId,
  clientId,
  exerciseId,
  loggedSet,
  fresh,
  onFix,
  onChangeTarget,
  onCalibrate,
  exerciseName,
  onEditRep,
  onReadAgain,
}: {
  exerciseName: string;
  analysis: LiftAnalysis;
  selected: number | null;
  onSelect: (i: number | null) => void;
  detailed: boolean;
  onDetailed: (open: boolean) => void;
  setVideoId: string;
  clientId: string | null;
  exerciseId: string | null;
  loggedSet: LoggedSet | null;
  /** Read just now, on this device (the set is read again once the save lands). */
  fresh: boolean;
  onFix: () => void;
  onChangeTarget?: () => void;
  onCalibrate: () => void;
  /** "Not a rep" / put it back (by the rep's concentric start). */
  onEditRep: (conStart: number, out: boolean) => void;
  /** Read it again from its keys (an older read that kept no track to edit). */
  onReadAgain: () => void;
}) {
  const calibrated = a.units === "mm";
  const mismatched = !!loggedSet?.actual_reps && a.set.completeReps !== loggedSet.actual_reps;
  const boundaryHidden = a.quality.notes.includes("rep_boundary_hidden");
  const partial = boundaryHidden || mismatched || a.quality.notes.some((note) =>
    note === "rep_left_out" || note === "clip_truncated" || note === "rep_count_mismatch");
  const headline = partial ? { ...a.set.meanMcv, tier: "unavailable" as const } : a.set.meanMcv;
  const repIdx =
    selected ??
    Math.max(
      0,
      a.reps.findIndex((r) => r.mcv.v === a.set.bestMcv.v),
    );
  const rep = a.reps[repIdx];
  const measuredReps = a.reps.filter((item) => item.complete && item.mcv.v != null);
  const ranked = [...measuredReps].sort((left, right) => left.mcv.v! - right.mcv.v!);
  const slowest = ranked[0];
  const fastest = ranked.at(-1);
  const notes = shownNotes(a);
  const incomplete = a.reps.filter((r) => !r.complete).length;
  // an older read (before set velocities were logged) has no verdict: nothing said
  const logged = a.velocity ? loggedState(a, loggedSet, setVideoId) : null;
  const notLogged = logged && !logged.logged ? logged.text : null;

  const lost = a.track?.lost?.length ?? 0;
  const olderTracker = a.engine !== ENGINE_VERSION;
  const needsDiameter = completePathAwaitingDiameter(a, loggedSet?.actual_reps ?? null);
  const trackingAction = (
    <Button variant="outline" className="h-10 gap-2" onClick={olderTracker ? onReadAgain : onFix}>
      {olderTracker ? <RotateCcw className="h-4 w-4" /> : <Crosshair className="h-4 w-4" />}
      {olderTracker ? "Analyze again" : "Fix tracking"}
    </Button>
  );
  if (!a.reps.length) {
    return (
      <div className="rounded-2xl border border-border p-4">
        <p className="text-sm font-semibold">No reps found</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {olderTracker
            ? "Run the updated tracker on this clip."
            : "Pause where the plate is visible and place the ring on its centre."}
        </p>
        <div className="mt-3">{onChangeTarget ? (
          <Button variant="outline" onClick={onChangeTarget}>Change tracked plate</Button>
        ) : trackingAction}</div>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-lift-analysis-results>
      {/* the set at a glance */}
      <section>
        {!partial && a.velocity?.accepted && a.velocity.value != null ? (
          <SetAverage analysis={a} setVideoId={setVideoId} loggedSet={loggedSet} fresh={fresh} />
        ) : calibrated && headline.tier !== "unavailable" ? (
          <>
            <div className="text-[12px] text-muted-foreground">Mean concentric velocity</div>
            <div className="flex items-baseline gap-2">
              <span
                className="text-[32px] font-semibold leading-tight tabular-nums"
                data-headline-speed
              >
                {speed(headline)}
              </span>
            </div>
            {notLogged && (
              <p className="mt-1 text-xs text-muted-foreground" data-velocity-not-logged>
                {notLogged.replace("Not logged:", "Set velocity not logged:")}
              </p>
            )}
          </>
        ) : (
          <>
            <div className="text-sm text-muted-foreground">Mean concentric velocity</div>
            <div className="text-2xl font-semibold" data-headline-speed>
              —
            </div>
            {needsDiameter ? (
              <button type="button" className="min-h-9 text-sm font-medium underline underline-offset-4"
                onClick={onCalibrate}>Set plate diameter to calculate m/s</button>
            ) : boundaryHidden ? (
              <p className="text-xs text-muted-foreground">Tracking stopped near a rep. The full-set speed is unavailable.</p>
            ) : partial ? (
              <p className="text-xs text-muted-foreground">Partial set · full-set speed unavailable</p>
            ) : a.quality.notes.includes("timing_uncertain") ? (
              <p className="text-xs text-muted-foreground">{whyWords("timing_uncertain")}</p>
            ) : a.quality.notes.includes("camera_moved") ? (
              <p className="text-xs text-muted-foreground">{noteWords("camera_moved").tip}</p>
            ) : !a.plate.confirmed ? (
              <button
                type="button"
                className="min-h-9 text-sm underline underline-offset-4"
                onClick={onCalibrate}
              >
                Add plate diameter for m/s
              </button>
            ) : (
              <p className="text-xs text-muted-foreground">{whyWords(headline.why)}</p>
            )}
          </>
        )}
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Stat
            label="Reps"
            value={String(a.set.reps)}
            sub={incomplete ? `${incomplete} not finished` : undefined}
            testId="reps"
          />
          <Stat
            label="Velocity loss"
            value={!partial && a.set.reps > 1 ? percent(a.set.velocityLoss) : "—"}
            sub={
              partial ? "requires a full-set read" : a.set.reps > 1
                ? a.set.velocityLoss.tier === "unavailable"
                  ? whyWords(a.set.velocityLoss.why)
                  : "fastest rep to last"
                : "needs 2+ reps"
            }
            testId="velocity-loss"
          />
        </div>
      </section>

      {onChangeTarget && <button type="button" className="inline-flex min-h-10 items-center gap-1.5 text-sm font-medium"
        onClick={onChangeTarget}><Crosshair className="h-4 w-4" />Change tracked plate</button>}
      {(lost > 0 || boundaryHidden) && trackingAction}
      {loggedSet?.actual_reps != null &&
        loggedSet.actual_reps > 0 &&
        a.set.completeReps !== loggedSet.actual_reps && (
          <div className="rounded-xl bg-muted/50 p-3 text-sm" data-reps-mismatch>
            <p>
              You logged {loggedSet.actual_reps} rep{loggedSet.actual_reps === 1 ? "" : "s"}; the
              video shows {a.set.completeReps} full lift{a.set.completeReps === 1 ? "" : "s"}.
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {canEditReps(a)
                ? "If one isn't a rep (a setup pull, moving the bar after the set), select it and open Detailed analysis."
                : "Read it again to edit the reps."}
            </p>
            {!canEditReps(a) && (
              <button
                type="button"
                className="mt-1.5 h-9 text-sm font-medium underline-offset-2 hover:underline"
                onClick={onReadAgain}
              >
                Read it again
              </button>
            )}
          </div>
        )}

      <section aria-label="Velocity by rep">
        <div className="flex flex-wrap gap-2">
          {a.reps.map((r, i) => (
            <button
              key={r.con.start}
              type="button"
              aria-pressed={selected === i}
              className={cn(
                "flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm tabular-nums",
                selected === i ? "bg-foreground text-background" : "bg-secondary",
              )}
              onClick={() => onSelect(selected === i ? null : i)}
            >
              <span className="text-xs">Rep {i + 1}</span>
              <span className="font-medium">{speed(r.mcv)}</span>
            </button>
          ))}
        </div>
      </section>

      <MoreDetail open={detailed} onOpenChange={onDetailed}>
        <p className="text-xs text-muted-foreground">
          White · concentric. Blue · eccentric. Timing uses the video’s playback clock.
        </p>
        {calibrated && (
          <RepSpeedBars
            analysis={a}
            selected={selected}
            onSelect={(i) => onSelect(selected === i ? null : i)}
          />
        )}
        {fastest && slowest && fastest.mcv.v !== slowest.mcv.v && ranked.length === a.reps.length && !partial && (
          <div className="grid grid-cols-2 gap-3">
            <Stat label={`Fastest · rep ${fastest.n}`} value={speed(fastest.mcv)} />
            <Stat label={`Slowest · rep ${slowest.n}`} value={speed(slowest.mcv)} />
          </div>
        )}
        {!partial && a.velocity?.accepted && a.velocity.uncertainty != null && (
          <p className="text-xs text-muted-foreground">
            Set speed uncertainty ±{a.velocity.uncertainty.toFixed(2)} m/s
          </p>
        )}
        {rep && (
          <RepDetail
            analysis={a}
            index={repIdx}
            lift={guideLift(exerciseName)}
            onNotARep={canEditReps(a) ? () => onEditRep(rep.con.start, true) : undefined}
          />
        )}
        {(a.exclude?.length ?? 0) > 0 && (
          <div
            className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
            data-reps-excluded
          >
            <span>
              {a.exclude!.length === 1 ? "1 rise" : `${a.exclude!.length} rises`} taken out
            </span>
            {a.exclude!.map((t) => (
              <button
                key={t}
                type="button"
                className="h-8 rounded-full bg-secondary px-3 font-medium text-foreground"
                onClick={() => onEditRep(t, false)}
              >
                Put back the one at {t.toFixed(1)} s
              </button>
            ))}
          </div>
        )}

        {notes.length > 0 && (
          <section className="space-y-2" data-quality-notes>
            {notes.map((n) => (
              <div key={n} className="rounded-xl bg-muted/50 p-3">
                <div className="text-sm font-medium">{noteWords(n).title}</div>
                <div className="mt-0.5 text-xs leading-snug text-muted-foreground">
                  {noteWords(n).tip}
                </div>
                {!lost && !boundaryHidden && n === "plate_hidden" && (
                  <button
                    type="button"
                    className="mt-1.5 h-9 text-sm font-medium underline-offset-2 hover:underline"
                    onClick={onFix}
                  >
                    Fix tracking
                  </button>
                )}
              </div>
            ))}
          </section>
        )}

        <Consistency analysis={a} />
        {clientId && exerciseId && calibrated && (
          <Compare
            setVideoId={setVideoId}
            clientId={clientId}
            exerciseId={exerciseId}
            analysis={a}
          />
        )}
        <HowMeasured analysis={a} />
      </MoreDetail>
    </div>
  );
}

function MoreDetail({
  children,
  open,
  onOpenChange,
}: {
  children: React.ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger
        className="flex h-11 w-full items-center justify-between border-t border-border text-sm font-medium"
        data-more-detail
      >
        Detailed analysis
        <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4 pb-2">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** The set's average of every rep, and whether it's the set's velocity in the logger. */
function SetAverage({
  analysis: a,
  setVideoId,
  loggedSet,
  fresh,
}: {
  analysis: LiftAnalysis;
  setVideoId: string;
  loggedSet: LoggedSet | null;
  fresh: boolean;
}) {
  const state = loggedState(a, loggedSet, setVideoId);
  const reps = a.velocity.reps;
  return (
    <div data-set-average>
      <div className="text-[12px] text-muted-foreground">
        {a.velocity.metric === "peak"
          ? reps > 1
            ? `Average peak bar speed · all ${reps} reps`
            : "Peak bar speed"
          : reps > 1
            ? `Average velocity · all ${reps} reps`
            : "Mean velocity up"}
      </div>
      <div className="text-[32px] font-semibold leading-tight tabular-nums" data-headline-speed>
        {a.velocity.tier === "estimated" ? "≈" : ""}
        {a.velocity.value?.toFixed(2)} m/s
      </div>
      <p
        className="text-xs text-muted-foreground"
        data-logged-state={state.logged ? "logged" : state.why}
      >
        {state.logged
          ? "Logged to the set"
          : fresh && state.why === "other"
            ? "Saving to the set…"
            : state.text}
      </p>
    </div>
  );
}

/** Each phase of a rep in the lift's own words. */
const PHASE_WORDS: Record<
  ReturnType<typeof guideLift>,
  { down: string; pause: string; up: string; lowering: string }
> = {
  bench: {
    down: "Down to the chest",
    pause: "Pause on the chest",
    up: "Press up",
    lowering: "Lowering",
  },
  squat: { down: "Down", pause: "Pause at the bottom", up: "Up", lowering: "Lowering" },
  deadlift: {
    down: "Down",
    pause: "Pause at the bottom",
    up: "Pull up",
    lowering: "Lowering to the floor",
  },
  other: {
    down: "Down (eccentric)",
    pause: "Pause at the bottom",
    up: "Up (concentric)",
    lowering: "Lowering",
  },
};

function RepDetail({
  analysis: a,
  index,
  lift,
  onNotARep,
}: {
  analysis: LiftAnalysis;
  index: number;
  lift: ReturnType<typeof guideLift>;
  onNotARep?: () => void;
}) {
  const r = a.reps[index];
  const calibrated = a.units === "mm";
  const lowerFirst = r.dir === "lower_first";
  const words = PHASE_WORDS[lift];
  const stick = r.sticking;
  // a sticking point is said only when a dip could have been seen: the peak read, at 50 fps or more
  const stickReadable = !!stick || (r.peak.tier !== "unavailable" && a.fps >= 50);
  return (
    <div className="mt-2 border-t border-border/60 pt-3" data-rep-detail={index + 1}>
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <span>Rep {index + 1}</span>
        {!r.complete && (
          <span className="text-xs font-normal text-muted-foreground">didn't reach the top</span>
        )}
        {onNotARep && (
          <button
            type="button"
            className="ml-auto h-8 rounded-full px-3 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={onNotARep}
            data-not-a-rep
          >
            Not a rep
          </button>
        )}
      </div>
      {calibrated && <RepSpeedCurve analysis={a} rep={index} />}
      <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-3">
        <Stat
          label="Mean velocity up"
          value={speed(r.mcv)}
          sub={
            r.mcv.tier === "unavailable"
              ? whyWords(r.mcv.why)
              : `${tierWord(r.mcv.tier)} ${speedMargin(r.mcv)}`
          }
          testId="mcv"
        />
        <Stat
          label="Peak velocity"
          value={speed(r.peak)}
          sub={
            r.peak.tier === "unavailable"
              ? whyWords(r.peak.why)
              : r.peak.at != null
                ? `${Math.round(r.peak.at * 100)}% of the way up`
                : undefined
          }
          testId="peak"
        />
        {/* the propulsive phase: a heavy rep's whole press, so shown only when it says something the mean doesn't */}
        {r.mpv.tier !== "unavailable" &&
          r.mpv.v != null &&
          r.mcv.v != null &&
          Math.abs(r.mpv.v - r.mcv.v) >= 0.01 && (
            <Stat
              label="Mean propulsive velocity"
              value={speed(r.mpv)}
              sub="up to where the bar slows faster than gravity"
              testId="mpv"
            />
          )}
        {r.verticalTravel && (
          <Stat
            label="Total vertical travel"
            value={cm(r.verticalTravel)}
            testId="vertical-travel"
          />
        )}
        {lowerFirst && <Stat label={words.down} value={seconds(r.eccDur)} testId="ecc" />}
        {lowerFirst && r.pause.v != null && r.pause.tier !== "unavailable" && (
          <Stat
            label={words.pause}
            value={r.pause.v < 0.08 ? "None" : seconds(r.pause)}
            testId="pause"
          />
        )}
        <Stat label={words.up} value={seconds(r.conDur)} testId="con" />
        {!lowerFirst && <Stat label={words.lowering} value={seconds(r.eccDur)} testId="ecc" />}
        <Stat label="Range of motion" value={cm(r.rom)} testId="rep-rom" />
        <Stat
          label="Bar drift (up)"
          value={withinNoise(r.xDev) ? "None" : cm(r.xDev)}
          sub={r.xDev.tier !== "unavailable" ? "most the bar moved sideways" : undefined}
          testId="drift"
        />
        {stickReadable && (
          <Stat
            label="Sticking point"
            value={stick ? `${Math.round(stick.at * 100)}% up` : "None"}
            sub={
              stick
                ? `${stick.height.tier !== "unavailable" ? `${cm(stick.height)} off the bottom · ` : ""}${Math.round(stick.dip * 100)}% slower`
                : "speed built without a dip"
            }
            testId="sticking"
          />
        )}
      </div>
    </div>
  );
}

function Consistency({ analysis: a }: { analysis: LiftAnalysis }) {
  if (a.units !== "mm" || a.set.completeReps < 2) return null;
  const complete = a.reps.filter((r) => r.complete);
  const lines: string[] = [];
  if (a.dir === "lower_first" && a.set.depthSpread.v != null) {
    const spread = a.set.depthSpread;
    if (withinNoise(spread) || spread.v! < 20)
      lines.push(
        `Same depth every rep (bar within ${Math.max(1, Math.round(Math.max(spread.v!, spread.u ?? 0) / 10))} cm).`,
      );
    else {
      const deepest = Math.min(...complete.map((r) => r.bottom));
      const shallow = complete.reduce((b, r) => (r.bottom > b.bottom ? r : b));
      lines.push(
        `Rep ${shallow.n}'s bar stopped ${Math.round((shallow.bottom - deepest) / 10)} cm higher than your deepest.`,
      );
    }
  }
  if (a.set.pathSpread.v != null) {
    const p = a.set.pathSpread;
    lines.push(
      p.v! <= Math.max(15, p.u ?? 0)
        ? "Every rep followed the same bar path."
        : `The bar's path varied by about ${Math.round(p.v! / 10)} cm between reps.`,
    );
  }
  if (!lines.length) return null;
  return (
    <section className="rounded-2xl border border-border p-3" data-consistency>
      <h3 className="text-[15px] font-semibold">Rep to rep</h3>
      <ul className="mt-1 space-y-1 text-sm">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </section>
  );
}

function Compare({
  setVideoId,
  clientId,
  exerciseId,
  analysis,
}: {
  setVideoId: string;
  clientId: string;
  exerciseId: string;
  analysis: LiftAnalysis;
}) {
  // one definition throughout: each measured set's average speed (the logger's), the athlete's own line
  const { data: rows } = useVelocityHistory(clientId, exerciseId);
  const { data: set } = useSetForVideo(setVideoId);
  const { unit } = useClientWeightUnit(clientId);
  const others = useMemo(() => (rows ?? []).filter((r) => r.id !== setVideoId), [rows, setVideoId]);
  const model = useMemo(() => fitLoadVelocity(others.map((r) => r.sample)), [others]);
  if (!rows) return null;
  const fmtLoad = (kg: number) =>
    unit === "lb" ? `${Math.round(kg * 2.20462)} lb` : `${Math.round(kg * 2) / 2} kg`;
  const kg = set?.actual_load_kg != null ? Number(set.actual_load_kg) : null;
  const reps = set?.actual_reps ?? analysis.reps.length;
  const measured = analysis.velocity?.accepted ? analysis.velocity.value : null;
  const pred = kg && kg > 0 && !set?.is_bodyweight ? predictVelocity(model, kg, reps) : null;
  let line: string;
  if (pred) {
    const range = `${pred.lo.toFixed(2)}–${pred.hi.toFixed(2)}`;
    const basis = `from ${pred.sets} of your measured sets`;
    if (measured != null) {
      const call = compareToExpected(measured, pred);
      line = `At ${fmtLoad(kg!)} you were expected to move ${pred.v.toFixed(2)} m/s (${range}, ${basis}). Measured ${measured.toFixed(2)}: ${
        call === "as_expected"
          ? "about as expected"
          : call === "faster"
            ? "faster than expected"
            : "slower than expected"
      }.`;
    } else {
      line = `At ${fmtLoad(kg!)} you're expected to move ${pred.v.toFixed(2)} m/s (${range}, ${basis}). This video's average wasn't measured closely enough to compare.`;
    }
  } else {
    line = `No expected speed yet. ${whyNoPrediction(model)}`;
  }
  const points: LvPoint[] = (rows ?? []).map((r) => ({
    id: r.id,
    kg: r.sample.loadKg,
    v: r.sample.mcv,
    tier: "measured",
    at: r.sample.at,
  }));
  const profile: LvProfile | null =
    model.ok && model.kind === "line"
      ? {
          slope: model.b,
          intercept: model.a - model.b * model.meanLoad,
          r2: 1,
          n: model.n,
          minKg: model.loadRange[0],
          maxKg: model.loadRange[1],
        }
      : null;
  return (
    <section className="rounded-2xl border border-border p-3" data-load-velocity>
      <h3 className="text-[15px] font-semibold">Expected and measured</h3>
      <p className="mt-1 text-sm" data-expected-velocity={pred ? pred.v.toFixed(2) : undefined}>
        {line}
      </p>
      {points.length >= 2 && (
        <>
          <LoadVelocityChart points={points} profile={profile} todayId={setVideoId} unit={unit} />
          <p className="text-[11px] text-muted-foreground">
            Each measured set's average speed by load. This set filled. Expected speeds are worked
            out from your own sets only, never a chart for everyone.
          </p>
        </>
      )}
    </section>
  );
}

function HowMeasured({ analysis: a }: { analysis: LiftAnalysis }) {
  const [open, setOpen] = useState(false);
  const fps = Math.round(a.fps);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        className="flex h-11 w-full items-center justify-between text-sm font-medium"
        data-how-measured
      >
        How it's measured
        <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 pb-2 text-[13px] leading-snug text-muted-foreground">
        <p>
          The plate on the end of the bar is found and followed through every frame ({fps} fps
          here), on this device. Its rim is measured to a fraction of a pixel, and its size (
          {Math.round(a.plate.mm ?? 0)} mm{a.plate.confirmed ? "" : ", the standard plate"}) is the
          ruler: no sensor on the bar.
        </p>
        <p>
          A rep's velocity up runs from when the bar starts moving up to when it stops at the top.
          Peak velocity is the fastest moment; the sticking point is the slowest moment after the
          first burst of speed, when the bar speeds up again after it.
        </p>
        <p>
          Every number carries a 95% margin worked out from this footage (tracking noise, frame
          timing, the plate's size). Measured means within ±8%; an estimate (≈) has a wider margin;
          anything the footage can't support isn't shown.
        </p>
        <p>
          Camera:{" "}
          {a.plate.view === "side"
            ? "side-on"
            : a.plate.view === "front"
              ? "front-on (the plates seen edge-on: their height is the ruler)"
              : `about ${Math.round(a.plate.offDeg)}° off side-on (corrected from the plate's shape)`}
          . Bar found {a.plate.source === "tap" ? "from your tap" : "on its own"}. Plate followed in{" "}
          {Math.round(a.quality.tracked * 100)}% of frames.
        </p>
        <p>
          Best results: phone propped (not held), level, 2–3 m away, straight at the end of the bar,
          the whole plate in view, 60 fps.
        </p>
        <p>
          New (beta): checked against test clips with known bar speeds. If a number looks wrong, use
          ⋯ to read it again or pick the bar yourself, and tell your coach.
        </p>
      </CollapsibleContent>
    </Collapsible>
  );
}
