/**
 * Quick post-workout review. One compact screen, session questions first:
 *
 *   How hard was it?  — Easy … Max, stored as session RPE (required)
 *   Anything hurt?    — No/Yes; Yes asks where (any number of places, each
 *                       with a side where applicable) + how bad (feeds coach flags)
 *   Sleep last night  — <5h / 5–6h / 6–7h / 7–8h / 8h+ (required)
 *   Energy going in   — 1–5 (required)
 *   Note              — behind "Add a note"
 *
 * Nothing is pre-selected, so every stored answer is one the athlete tapped.
 * All four answers are required; the button directs the athlete to the
 * first missing answer. Notes and film remain optional.
 *
 * These are the markers the recovery score and the load suggestions use.
 * See src/lib/workout-review.ts for the mapping and why v1 was replaced.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Loader2, Plus } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { submitOrEditReview, type WorkoutCompletionCtx } from "@/lib/workout-completion.functions";
import { FilmAudienceChoice } from "@/components/workout/shared/workout-film";
import { useServiceTier } from "@/lib/service-tier";
import { pushWorkoutNote } from "@/lib/workout-notes";
import {
  EFFORT_OPTIONS,
  REVIEW_VERSION,
  SLEEP_OPTIONS,
  deriveOverallRating,
  checkoutCta,
  effortChip,
  initialEffort,
  sleepChip,
} from "@/lib/workout-review";
import type { SleepBucket } from "@/lib/analytics/recovery-score";
import { HapticTap } from "@/components/haptic-tap";
import { PainReporter, type PainContext } from "@/components/pain/pain-reporter";
import { ReviewPainProgress } from "@/components/pain/review-pain-progress";
import { invalidateRecoveryLogs } from "@/lib/activity/queries";
import { getPainReportContextFn } from "@/lib/pain/pain.functions";
import { needsScore, pickGaps, picksFromEntries, picksFromLegacy, picksToReports, type PainPick } from "@/lib/pain/picks";
import { feedback } from "@/lib/feedback";
import { forgetPainDraft, keepPainDraft, painDraftKey, readPainDraft } from "@/lib/pain/pain-draft";
import { legacyColumns } from "@/lib/pain/report";

// ── Types ─────────────────────────────────────────────────────────────────────

export type ReviewInitial = {
  overallRating?: number | null;
  sessionRpe?: number | null;
  pain?: boolean | null;
  painLevel?: number | null;
  painArea?: string | null;
  painNote?: string | null;
  clientNote?: string | null;
  editCount?: number | null;
  submittedAt?: string | null;
  strengthFeel?: string | null;
  fatigueFeel?: string | null;
  hitTarget?: string | null;
  recoveryToday?: number | null;
  sleepBucket?: SleepBucket | null;
  sleepNotes?: string | null;
  reviewVersion?: number | null;
};

export type { SleepBucket };

const RECOVERY_OPTIONS: { v: number; emoji: string; label: string }[] = [
  { v: 1, emoji: "😫", label: "Drained" },
  { v: 2, emoji: "🙁", label: "Low" },
  { v: 3, emoji: "😐", label: "Okay" },
  { v: 4, emoji: "🙂", label: "Good" },
  { v: 5, emoji: "💪", label: "Fresh" },
];

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ctx: WorkoutCompletionCtx;
  hasCoach?: boolean;
  initial?: ReviewInitial | null;
  onSaved?: () => Promise<void> | void;
  onBeforeSubmit?: () => void;
  /**
   * Opens the workout recap. Called only after this sheet has fully closed,
   * so two overlays never animate at once (that left the page frozen), and
   * only for a first review: saving an edit just closes.
   */
  onViewScore?: (rating: number | null) => void;
  /** Show the recap even when the save was an edit (the finish-by-review flow). */
  scoreAfterEdit?: boolean;
  actAsClientId?: string | null;
};

// ── Component ─────────────────────────────────────────────────────────────────

function Chip({
  active,
  onClick,
  label,
  children,
  className,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      className={cn(
        "flex min-h-[44px] flex-col items-center justify-center rounded-xl border-2 px-1 py-1.5 text-xs font-bold leading-tight transition-all active:scale-95",
        active
          ? "border-primary bg-primary/10 text-primary"
          : "border-border bg-card text-foreground hover:bg-secondary/30",
        className,
      )}
    >
      {children}
    </button>
  );
}

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-bold">{title}</span>
        {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

export function WorkoutReviewEditor({
  open,
  onOpenChange,
  ctx,
  hasCoach,
  initial,
  onSaved,
  onBeforeSubmit,
  onViewScore,
  scoreAfterEdit,
  actAsClientId,
}: Props) {
  const submit = useServerFn(submitOrEditReview);
  const painContextFn = useServerFn(getPainReportContextFn);
  const qc = useQueryClient();
  // A member has no coach: nothing here says it goes to one (their notes stay theirs).
  const { isCoaching, clientId: ownClientId } = useServiceTier();
  const painClientId = actAsClientId ?? ownClientId;
  const coached = hasCoach && isCoaching;
  // Fixed for the whole open → save → close cycle: saving writes the review,
  // which flips `initial.submittedAt` before the sheet has finished closing.
  const [isEdit, setIsEdit] = useState(!!initial?.submittedAt);
  const savingRef = useRef(false);
  // Runs once the sheet has fully closed (onCloseAutoFocus below).
  const afterCloseRef = useRef<(() => void) | null>(null);

  const [effort, setEffort] = useState<number | null>(() => initialEffort(initial));
  const [sleepBucket, setSleepBucket] = useState<SleepBucket | null>(initial?.sleepBucket ?? null);
  const [recoveryToday, setRecoveryToday] = useState<number | null>(initial?.recoveryToday ?? null);
  // null = not answered. Edits show the stored value; new reviews start blank.
  const savedPain = initial?.submittedAt ? initial.pain ?? null : null;
  const [pain, setPain] = useState<boolean | null>(savedPain);
  // Each place that hurt, with its own answers (src/lib/pain/). An older review
  // opens on its pain_area places; its saved places replace them once loaded.
  const initialPain = () => (initial?.pain ? picksFromLegacy(initial?.painArea ?? null, initial?.painLevel ?? null) : []);
  const [painPicks, setPainPicksState] = useState<PainPick[]>(initialPain);
  const painTouched = useRef(false);
  const setPainPicks = (next: PainPick[]) => {
    painTouched.current = true;
    setPainPicksState(next);
  };
  const [askDiscard, setAskDiscard] = useState(false);
  const [note, setNote] = useState<string>(initial?.clientNote ?? "");
  const [noteOpen, setNoteOpen] = useState<boolean>(!!(initial?.clientNote ?? "").trim());

  useEffect(() => {
    if (!open || savingRef.current) return;
    setIsEdit(!!initial?.submittedAt);
    setEffort(initialEffort(initial));
    setSleepBucket(initial?.sleepBucket ?? null);
    setRecoveryToday(initial?.recoveryToday ?? null);
    setPain(savedPain);
    painTouched.current = false;
    setPainPicksState(initialPain());
    setNote(initial?.clientNote ?? "");
    setNoteOpen(!!(initial?.clientNote ?? "").trim());
  }, [open, initial?.submittedAt]);

  // Their recent places (for "since Nov 16?") and this workout's exercises:
  // read as the sheet opens, so they're there by the time "Yes" is tapped.
  const clientCtx = ctx.kind === "client" ? ctx : null;
  const painQuery = useQuery({
    queryKey: ["pain-report-context", painClientId, "review", clientCtx?.dayId ?? null, clientCtx?.scheduledWorkoutId ?? null, actAsClientId ?? null],
    enabled: open && !!painClientId,
    staleTime: 60_000,
    queryFn: () =>
      painContextFn({ data: { dayId: clientCtx?.dayId ?? null, scheduledWorkoutId: clientCtx?.scheduledWorkoutId ?? null, actAsClientId: actAsClientId ?? null } }),
  });
  const painCtx = painQuery.data?.clientId === painClientId ? painQuery.data : undefined;
  const painContext: PainContext | null = painCtx?.clientId
    ? { today: painCtx.today, entries: painCtx.entries, exercises: painCtx.exercises, recentExercises: (painCtx as any).recentExercises ?? [], feedbackId: painCtx.feedbackId }
    : null;
  // editing: the review's saved places, unless they've already started changing them
  useEffect(() => {
    if (!open || painTouched.current || !painCtx?.feedbackId) return;
    const saved = picksFromEntries(painCtx.entries, painCtx.feedbackId);
    if (saved.length) setPainPicksState(saved);
  }, [open, painCtx?.feedbackId, painCtx?.entries]);

  // a pain report an interruption cut short (the app closed, a reload) comes back on a new review
  const draftKey = ctx.kind === "client" ? painDraftKey(ctx.dayId, (ctx as any)?.scheduledWorkoutId ?? null, actAsClientId ?? null) : null;
  useEffect(() => {
    if (!open || !draftKey || initial?.submittedAt || savingRef.current) return;
    const kept = readPainDraft(draftKey);
    if (!kept || painTouched.current || !kept.picks.length) return;
    setPain(true);
    setPainPicksState(kept.picks);
    painTouched.current = true;
    toast("Your pain report from before is back.");
  }, [open, draftKey, initial?.submittedAt]);
  useEffect(() => {
    if (!open || !draftKey || initial?.submittedAt || savingRef.current || !painTouched.current) return;
    if (pain && painPicks.length) keepPainDraft(draftKey, painPicks);
    else forgetPainDraft(draftKey);
  }, [open, draftKey, pain, painPicks, initial?.submittedAt]);

  // anything answered that isn't saved yet: closing asks first
  const dirty =
    effort !== initialEffort(initial) ||
    sleepBucket !== (initial?.sleepBucket ?? null) ||
    recoveryToday !== (initial?.recoveryToday ?? null) ||
    pain !== savedPain ||
    painTouched.current ||
    note.trim() !== (initial?.clientNote ?? "").trim();
  const requestClose = () => {
    if (savingRef.current || mutation.isPending) return;
    if (dirty) {
      setAskDiscard(true);
      return;
    }
    onOpenChange(false);
  };

  const painReports = picksToReports(painPicks);
  const storedArea = legacyColumns(painReports).painArea ?? (painPicks.length ? "…" : null);
  const cta = checkoutCta({
    isEdit,
    effort,
    pain,
    painArea: painPicks.length ? storedArea : null,
    sleepBucket,
    recoveryToday,
    painUnrated: painPicks.some((p) => needsScore(p)),
    painUnnamed: painPicks.some((p) => p.region === "other" && !p.note?.trim()),
    painNoSide: painPicks.some((p) => pickGaps(p).includes("side")),
  });

  // The button says what's still needed; a tap on it goes there and lights it (never a surprise step after it).
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const showMissing = () => {
    const root = bodyRef.current;
    if (!root || !cta.missing) return;
    const gap = cta.missing === "pain-side" ? "side" : cta.missing === "pain-score" ? "score" : cta.missing === "pain-where" ? "where" : null;
    const el = gap
      ? root.querySelector<HTMLElement>(`[data-pain-gaps~="${gap}"]`) || root.querySelector<HTMLElement>("[data-pain-reporter]") || root.querySelector<HTMLElement>("[data-review-pain]")
      : root.querySelector<HTMLElement>(`[data-review-${cta.missing}]`);
    if (!el) return;
    feedback("warning");
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.remove("jf-pain-flash");
    void el.offsetWidth;
    el.classList.add("jf-pain-flash");
    window.setTimeout(() => el.classList.remove("jf-pain-flash"), 1200);
  };

  const mutation = useMutation({
    mutationFn: async () => {
      if (!cta.enabled) throw new Error(cta.label);
      if (effort == null || pain == null || sleepBucket == null || recoveryToday == null) throw new Error("Complete all four review answers");
      if (pain && !painReports.length) throw new Error("Say where it hurts");
      const painCols = legacyColumns(painReports);
      savingRef.current = true;
      const wasEdit = isEdit;
      const overallRating = deriveOverallRating({
        pain,
        sessionRpe: effort,
        recoveryToday,
      });
      onBeforeSubmit?.();
      const res = await submit({
        data: {
          ...ctx,
          overallRating,
          sessionRpe: effort,
          pain,
          // Constraint pl_workout_feedback_pain_consistency requires:
          // pain=true → pain_level IS NOT NULL AND pain_area IS NOT NULL
          painLevel: pain ? painCols.painLevel : null,
          painArea: pain ? painCols.painArea : null,
          painNote: null,
          painReports: pain ? painReports : [],
          clientNote: note.trim() ? note.trim() : null,
          // Legacy optional fields: preserved in DB, no longer asked.
          strengthFeel: initial?.strengthFeel ?? null,
          fatigueFeel: initial?.fatigueFeel ?? null,
          hitTarget: initial?.hitTarget ?? null,
          recoveryToday,
          sleepBucket,
          sleepNotes: initial?.sleepNotes ?? null,
          reviewVersion: REVIEW_VERSION,
          actAsClientId: actAsClientId ?? null,
        },
      });
      return { res, overallRating, wasEdit };
    },
    onSuccess: async ({ res, overallRating, wasEdit }: any) => {
      if (draftKey) forgetPainDraft(draftKey);
      // Some flows use the review itself as the final completion action.
      // Wait for that parent finalization before showing "Workout complete"
      // or closing the sheet, so the UI never claims success early.
      try {
        await onSaved?.();
      } catch (e: any) {
        toast.error("Review saved, but the workout still needs finishing.", {
          description: e?.message,
        });
        return;
      }

      // a note or pain went to the coach's Messages (made by the database): tell them, push the coach
      const toCoach = coached && !actAsClientId && !!res?.coachMessageId;
      if (toCoach) void pushWorkoutNote(res.coachMessageId);
      toast.success(res?.edited ? "Review updated." : "Workout complete.", toCoach ? { description: "Your coach has your note in Messages." } : undefined);
      // Review answers feed the Training Readiness ring and tomorrow's load
      // suggestions — refresh both.
      if (painClientId) invalidateRecoveryLogs(qc, painClientId);
      qc.invalidateQueries({ queryKey: ["training-readiness"] });
      qc.invalidateQueries({ queryKey: ["load-readiness"] });
      qc.invalidateQueries({
        predicate: (q) => {
          const k = q.queryKey?.[0];
          return typeof k === "string" && (k.startsWith("recovery") || k === "readiness");
        },
      });
      if (onViewScore && (!wasEdit || scoreAfterEdit)) {
        afterCloseRef.current = () => onViewScore(overallRating ?? null);
      }
      onOpenChange(false);
    },
    onError: (e: any) => toast.error(e?.message || "Couldn't save review"),
    onSettled: () => {
      savingRef.current = false;
    },
  });

  return (
    <Sheet open={open} onOpenChange={(o) => (o ? onOpenChange(true) : requestClose())}>
      <SheetContent
        side="bottom"
        hideCloseButton
        onCloseAutoFocus={(e) => {
          const next = afterCloseRef.current;
          if (!next) return;
          afterCloseRef.current = null;
          e.preventDefault();
          next();
        }}
        className="z-[70] flex max-h-[92svh] flex-col gap-0 rounded-t-3xl p-0"
      >
        <div
          className="sticky top-0 z-10 border-b border-border/60 bg-background/95 backdrop-blur"
          // The sheet is capped at 92svh, so its top edge already sits 8svh
          // below the viewport top. Pad only by the part of the safe area
          // (status bar / Dynamic Island) the sheet actually overlaps.
          style={{ paddingTop: "max(calc(env(safe-area-inset-top) - 8svh), 0px)" }}
        >
          <SheetHeader className="min-h-0 space-y-0.5 px-5 pb-3 pt-4 text-left">
            <SheetTitle className="text-lg font-bold leading-tight">
              {isEdit ? "Edit your review" : "How'd it go?"}
            </SheetTitle>
            <SheetDescription className="text-xs">
              {coached ? (pain ? "Your coach sees this." : "4 quick taps. Your coach sees this.") : "Record how this workout felt."}
            </SheetDescription>
          </SheetHeader>
        </div>

        <div ref={bodyRef} className="flex-1 space-y-4 overflow-y-auto px-5 pb-5 pt-4">
          <div className="rounded-xl" data-review-effort>
          <Row title="How hard was it?" hint={effort == null ? "Required" : undefined}>
            <div className="grid grid-cols-5 gap-1.5">
              {EFFORT_OPTIONS.map((o, i) => (
                <Chip
                  key={o.v}
                  active={effortChip(effort) === o.v}
                  onClick={() => setEffort(o.v)}
                  label={`Effort: ${o.label}`}
                  className="gap-1"
                >
                  {/* Rising bars show the order without numbers. */}
                  <span className="flex h-3.5 items-end gap-[2px]" aria-hidden="true">
                    {[0, 1, 2, 3, 4].map((b) => (
                      <span
                        key={b}
                        className={cn("w-1 rounded-sm bg-current", b > i && "opacity-20")}
                        style={{ height: 6 + b * 2 }}
                      />
                    ))}
                  </span>
                  <span className="text-[11px] font-bold">{o.label}</span>
                </Chip>
              ))}
            </div>
          </Row>
          </div>

          <div className="rounded-xl" data-review-pain>
          <Row title="Anything hurt during this workout?" hint={pain == null ? "Required" : undefined}>
            <div className="grid grid-cols-2 gap-1.5">
              <Chip active={pain === false} onClick={() => setPain(false)} label="No pain">
                No
              </Chip>
              <Chip
                active={pain === true}
                onClick={() => setPain(true)}
                label="Yes, pain"
              >
                Yes
              </Chip>
            </div>
            {pain && (
              <div className="pt-1">
                <PainReporter picks={painPicks} onChange={setPainPicks} ctx={painContext} />
              </div>
            )}
          </Row>
          {open && painCtx?.clientId && (
            <ReviewPainProgress key={painCtx.clientId} clientId={painCtx.clientId}
              entries={painCtx.entries} today={painCtx.today} timezone={painCtx.timezone}
              feedbackId={painCtx.feedbackId} />
          )}
          {painQuery.isError && (
            <button type="button" className="mt-1 min-h-11 text-xs font-semibold text-primary"
              onClick={() => void painQuery.refetch()}>Retry loading recent pain</button>
          )}
          </div>
          <div className="rounded-xl" data-review-sleep>
          <Row title="Sleep last night" hint={sleepChip(sleepBucket) == null ? "Required" : undefined}>
            <div className="grid grid-cols-5 gap-1.5">
              {SLEEP_OPTIONS.map((o) => {
                // An older review may hold 8_9 / 9h+; it shows as "8h+" and
                // keeps its stored value unless the athlete changes it.
                const active = sleepChip(sleepBucket) === o.v;
                return (
                  <Chip
                    key={o.v}
                    active={active}
                    onClick={() => setSleepBucket(o.v)}
                    label={`Sleep ${o.label}`}
                    className="text-sm"
                  >
                    {o.label}
                  </Chip>
                );
              })}
            </div>
          </Row>

          </div>
          <div className="rounded-xl" data-review-energy>
          <Row title="Energy going in" hint={recoveryToday == null ? "Required" : undefined}>
            <div className="grid grid-cols-5 gap-1.5">
              {RECOVERY_OPTIONS.map((o) => (
                <Chip
                  key={o.v}
                  active={recoveryToday === o.v}
                  onClick={() => setRecoveryToday(o.v)}
                  label={`Energy ${o.label}`}
                >
                  <span className="text-xl leading-none" aria-hidden="true">
                    {o.emoji}
                  </span>
                  <span className="text-[10px] font-semibold opacity-80">{o.label}</span>
                </Chip>
              ))}
            </div>
          </Row>

          </div>

          {noteOpen ? (
            <div>
              <Textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={coached ? (pain ? "Anything else your coach should know?" : "Anything your coach should know?") : "Anything to remember about today?"}
                rows={2}
                maxLength={600}
                className="resize-none"
                aria-label="Note"
              />
              {/* say where it goes, so nobody wonders if the coach saw it */}
              {coached && (
                <p className="mt-1 text-[11px] text-muted-foreground" data-review-to-coach>
                  {pain ? "This and your pain report go to your coach in Messages." : "Goes to your coach in Messages."}
                </p>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setNoteOpen(true)}
              className="inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              {coached ? "Add a note for your coach" : "Add a note"}
            </button>
          )}

          {/* no save-video card here: the review is for the review; saving is the recap's one small line */}
          {/* their film: Crew (posts by itself) or Coach only (saved on the account) */}
          {ctx.kind === "client" && !actAsClientId && <FilmAudienceChoice dayId={ctx.dayId} />}

          {isEdit && initial?.editCount != null && initial.editCount > 0 && (
            <p className="text-[11px] text-muted-foreground">
              Edited {initial.editCount} time{initial.editCount === 1 ? "" : "s"}.
            </p>
          )}
        </div>

        <SheetFooter
          className="flex-row gap-2 border-t bg-background/95 px-5 py-3 backdrop-blur sm:flex-row"
          style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 0.75rem)" }}
        >
          <Button variant="ghost" className="flex-1" onClick={requestClose} disabled={mutation.isPending}>
            Close
          </Button>
          <Button
            type="button"
            className={cn("relative flex-1", !cta.enabled && "opacity-60")}
            onClick={() => (cta.enabled ? mutation.mutate() : showMissing())}
            aria-disabled={!cta.enabled || undefined}
            disabled={mutation.isPending}
            data-review-cta={cta.missing ?? "ready"}
          >
            {mutation.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            {cta.label}
            {/* the iPhone's tap as the workout is finished (haptic-tap.tsx) */}
            {cta.enabled && !mutation.isPending && <HapticTap />}
          </Button>
        </SheetFooter>
        <AlertDialog open={askDiscard} onOpenChange={setAskDiscard}>
          <AlertDialogContent className="z-[100] w-[calc(100%-2rem)] rounded-2xl" overlayClassName="z-[95]" data-review-discard>
            <AlertDialogHeader>
              <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
              <AlertDialogDescription>Your answers{pain && painPicks.length ? " and where it hurts" : ""} aren't saved yet.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="flex-col gap-2 sm:flex-col">
              <Button
                type="button"
                className="w-full"
                disabled={!cta.enabled || mutation.isPending}
                onClick={() => {
                  setAskDiscard(false);
                  mutation.mutate();
                }}
                data-review-discard-save
              >
                {cta.enabled ? "Save it" : cta.label}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="w-full text-destructive"
                onClick={() => {
                  setAskDiscard(false);
                  if (draftKey) forgetPainDraft(draftKey);
                  onOpenChange(false);
                }}
                data-review-discard-confirm
              >
                Discard
              </Button>
              <Button type="button" variant="ghost" className="w-full" onClick={() => setAskDiscard(false)} data-review-discard-keep>
                Keep editing
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}
