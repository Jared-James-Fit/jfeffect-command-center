/**
 * The finished workout's one card, at the top of the log: its status
 * (Completed, or completed with the review still to do) on one line with when
 * the session ran (`status`, the logger's session time line), and its film.
 * Nothing else: the recap (its score is on it) and Edit review are in the
 * page's ⋯, and in Workout details.
 *   - No review yet: one "Finish review" button (the one step left).
 *   - Editing (Edit workout): the card is only "Editing this workout · Done";
 *     the rest is a swipe-down sheet, Workout details (`detailsOpen`): when it
 *     ran (changeable), the recap, the review and the film.
 *   - "Finish review" / "Edit review" → the shared `WorkoutReviewEditor`,
 *     prefilled with the existing review when one exists (`reviewOpen` lets
 *     the page's ⋯ open it too).
 *
 * `ctx` is the same discriminated context used by `submitOrEditReview`,
 * so the editor writes to the correct backing table (pl_workout_feedback
 * for clients, member_workout_reviews for members).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Check, CheckCircle2, Loader2, MessageSquare, Pencil, Trophy } from "lucide-react";
import type { FinishedSyncState } from "@/hooks/use-finished-workout-sync";
import {
  WorkoutReviewEditor,
  type ReviewInitial,
} from "@/components/workout/shared/workout-review-editor";
import type { WorkoutCompletionCtx } from "@/lib/workout-completion.functions";
import { FILM_REVIEW_WAIT_MS } from "@/lib/workout-film";
import { WorkoutFilmRow } from "@/components/workout/shared/workout-film";

type Props = {
  ctx: WorkoutCompletionCtx;
  hasCoach?: boolean;
  initialReview?: ReviewInitial | null;
  onReviewSaved?: () => void;
  onViewScore?: (rating: number | null) => void;
  /** Optional: id of an element to scroll to when "View Log" is clicked. */
  logAnchorId?: string;
  /** Admin/coach POV: submit on behalf of this client id. */
  actAsClientId?: string | null;
  /**
   * Auto-open the shared review editor once when this flips truthy.
   * Used by the Finish Workout flow to hand the athlete directly into
   * the full review immediately after their completion is persisted —
   * so the initial review and Edit Review reuse the same component.
   */
  autoOpenReview?: boolean;
  onAutoOpenReviewConsumed?: () => void;
  /** Opens the workout recap (Workout details' button). */
  onOpenRecap?: () => void;
  /** The review editor, open (the page's ⋯ opens it too). Uncontrolled without it. */
  reviewOpen?: boolean;
  onReviewOpenChange?: (open: boolean) => void;
  /** Workout details: the finished workout's brief in its own sheet (the page's ⋯). */
  detailsOpen?: boolean;
  onDetailsOpenChange?: (open: boolean) => void;
  /** e.g. "1h 5m", after the status. */
  meta?: string | null;
  /**
   * Draws the status row around its label (the logger puts the session time
   * beside "Completed", one tappable line). Without it the label stands alone.
   */
  status?: (label: ReactNode) => ReactNode;
  /** More of the same card under the actions. */
  children?: ReactNode;
  /** The athlete's own finished workout: its film (set videos) shows here, to post or see in the feed. */
  filmCompletionId?: string | null;
  /** When it finished: a film whose review never came posts by itself after FILM_REVIEW_WAIT_MS. */
  completedAt?: string | null;
  /**
   * Edit workout (the Workouts card's ⋯, the recap's pencil): the card says
   * it's being edited and Done leaves (after anything waiting is sent).
   */
  editing?: boolean;
  onDoneEditing?: () => void;
  /** Where the re-sync of an edited finished workout is (use-finished-workout-sync.ts). */
  syncState?: FinishedSyncState;
};

/** What the card says while a finished workout is edited, in plain words. */
export function finishedEditLine(state: FinishedSyncState | undefined, editing: boolean): string | null {
  switch (state) {
    case "pending":
    case "syncing":
      return "Saving your changes…";
    case "synced":
      return editing ? "Saved. Records, analytics and points are up to date." : "Changes saved. Records and analytics are up to date.";
    case "error":
      return "Couldn't update everything yet. It tries again when you're done.";
    default:
      return editing ? "Change any set, add one or take one out. It saves as you go." : null;
  }
}

export function CompletedWorkoutActions({
  ctx,
  hasCoach,
  initialReview,
  onReviewSaved,
  onViewScore,
  actAsClientId,
  autoOpenReview,
  onAutoOpenReviewConsumed,
  onOpenRecap,
  reviewOpen: reviewOpenProp,
  onReviewOpenChange,
  detailsOpen = false,
  onDetailsOpenChange,
  meta,
  status,
  children,
  filmCompletionId,
  completedAt,
  editing = false,
  onDoneEditing,
  syncState = "idle",
}: Props) {
  const [reviewOpenOwn, setReviewOpenOwn] = useState(false);
  const reviewOpen = reviewOpenProp ?? reviewOpenOwn;
  const setReviewOpen = (open: boolean) => {
    setReviewOpenOwn(open);
    onReviewOpenChange?.(open);
  };
  const hasReview = !!initialReview?.submittedAt;
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (!autoOpenReview) return;
    if (autoOpenedRef.current) return;
    autoOpenedRef.current = true;
    setReviewOpen(true);
    onAutoOpenReviewConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenReview, onAutoOpenReviewConsumed]);

  const label = (
    <span className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold">
      {hasReview ? (
        <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden />
      ) : (
        <MessageSquare className="h-4 w-4 shrink-0 text-warning" aria-hidden />
      )}
      <span>{hasReview ? "Completed" : "Completed · review pending"}</span>
      {meta ? <span className="font-normal tabular-nums text-muted-foreground">· {meta}</span> : null}
    </span>
  );
  const statusRow = status ? status(label) : <div className="flex min-h-10 items-center">{label}</div>;
  const syncLine = (line: string | null) =>
    line ? (
      <div className="flex items-start gap-1.5 text-[13px] leading-snug text-muted-foreground" aria-live="polite" data-finished-sync={syncState}>
        {(syncState === "pending" || syncState === "syncing") && <Loader2 className="mt-[2px] h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />}
        {syncState === "synced" && <Check className="mt-[2px] h-3.5 w-3.5 shrink-0 text-success" aria-hidden />}
        <span>{line}</span>
      </div>
    ) : null;
  const showFilm = !!filmCompletionId && ctx.kind === "client";
  const film = (className: string) =>
    showFilm && ctx.kind === "client" ? (
      <WorkoutFilmRow
        completionId={filmCompletionId}
        dayId={ctx.dayId}
        // after the review (their switch is in it), or once they've clearly skipped it
        auto={hasReview || (!!completedAt && Date.now() - Date.parse(completedAt) > FILM_REVIEW_WAIT_MS)}
        className={className}
      />
    ) : null;
  const reviewButton = (variant: "default" | "outline") => (
    <Button
      variant={variant}
      onClick={() => {
        onDetailsOpenChange?.(false);
        setReviewOpen(true);
      }}
      className="h-11"
      data-testid="completed-review"
    >
      {hasReview ? (
        <>
          <Pencil className="h-4 w-4" />
          Edit review
        </>
      ) : (
        <>
          <MessageSquare className="h-4 w-4" />
          Finish review
        </>
      )}
    </Button>
  );

  return (
    <>
      {editing ? (
        // Edit workout opens straight onto the sets: one line saying so, and Done.
        <Card className="px-3 py-2.5" data-testid="completed-workout-card" data-editing>
          <div className="flex items-center gap-3" data-finished-editing>
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-muted" aria-hidden>
              <Pencil className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[15px] font-semibold leading-tight">Editing this workout</div>
              <div className="mt-0.5 flex items-start gap-1.5 text-[13px] leading-snug text-muted-foreground" aria-live="polite" data-finished-sync={syncState}>
                {(syncState === "pending" || syncState === "syncing") && <Loader2 className="mt-[2px] h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />}
                {syncState === "synced" && <Check className="mt-[2px] h-3.5 w-3.5 shrink-0 text-success" aria-hidden />}
                <span>{finishedEditLine(syncState, true)}</span>
              </div>
            </div>
            {onDoneEditing && (
              <Button type="button" className="h-10 shrink-0 px-5" onClick={onDoneEditing} data-testid="finished-edit-done">
                Done
              </Button>
            )}
          </div>
        </Card>
      ) : (
        <Card className="space-y-2 px-3 pb-3 pt-2" data-testid="completed-workout-card">
          {statusRow}
          {/* the one step left, said once; a finished review is changed from the ⋯ */}
          {!hasReview && <div className="grid grid-cols-1">{reviewButton("default")}</div>}
          {syncLine(finishedEditLine(syncState, false))}
          {children}
          {film("border-t border-border/70 pt-2.5")}
        </Card>
      )}

      {/* Workout details: the finished workout's brief, over the page, swiped away */}
      <Sheet open={detailsOpen} onOpenChange={(o) => onDetailsOpenChange?.(o)}>
        <SheetContent
          side="bottom"
          hideCloseButton
          swipeToClose
          className="rounded-t-[24px] px-4 pb-[max(env(safe-area-inset-bottom),20px)] pt-2 data-[state=closed]:duration-150 data-[state=open]:duration-200 sm:mx-auto sm:max-w-[520px]"
          onOpenAutoFocus={(e) => e.preventDefault()}
          data-testid="workout-details-sheet"
        >
          <div aria-hidden className="mx-auto mb-2 h-1 w-10 rounded-full bg-muted-foreground/30" />
          <SheetTitle className="px-1 text-lg">Workout details</SheetTitle>
          <SheetDescription className="sr-only">When it ran, the recap, the review and the film.</SheetDescription>
          <div className="mt-2 space-y-3">
            <div className="rounded-2xl bg-muted/40 px-3 py-1.5">{statusRow}</div>
            <div className={onOpenRecap ? "grid grid-cols-2 gap-2" : "grid grid-cols-1"}>
              {onOpenRecap && (
                <Button
                  variant="outline"
                  className="h-11"
                  onClick={() => {
                    onDetailsOpenChange?.(false);
                    onOpenRecap();
                  }}
                  data-testid="completed-recap"
                >
                  <Trophy className="h-4 w-4" />
                  Workout recap
                </Button>
              )}
              {reviewButton(hasReview ? "outline" : "default")}
            </div>
            {editing && syncLine(finishedEditLine(syncState, false))}
            {/* the page's card carries the film except while editing (never two of it at once) */}
            {editing && film("border-t border-border/70 pt-3")}
          </div>
        </SheetContent>
      </Sheet>

      <WorkoutReviewEditor
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        ctx={ctx}
        hasCoach={hasCoach}
        initial={initialReview ?? null}
        onSaved={onReviewSaved}
        onViewScore={onViewScore}
        actAsClientId={actAsClientId ?? null}
      />
    </>
  );
}
