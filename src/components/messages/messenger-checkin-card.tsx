import { isCompetitionForm } from "@/lib/competition/final-meet-prep";
import { CompetitionPlanSummary } from "@/components/forms/competition-plan-summary";
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useNavigate } from "@tanstack/react-router";
import type { FormPresentation, FormHistoryGroup as FormHistoryGroupData } from "@/lib/form-message-presentation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Progress } from "@/components/ui/progress";
import {
  CalendarRange,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  ClipboardCheck,
  ClipboardList,
  Flag,
  Loader2,
  MessageSquareText,
  RotateCcw,
  Target,
  Trophy,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { CheckinFootageLine } from "@/components/clients/filming-accountability-card";
import { markCheckinReviewed, refreshReviewQueries, reopenCheckinReview, reviewedViaLabel } from "@/lib/checkin-review";
import { ClientFormSheet } from "@/components/forms/client-form-sheet";
import { feedback } from "@/lib/feedback";
import { weekChip } from "@/lib/program-context";
import {
  analyzeMessengerCheckin,
  isStandInRecap,
  getCheckinPlan,
  getMessengerCheckin,
  submitMessengerCheckin,
  type MessengerCheckinTaskType,
} from "@/lib/messenger-checkins.functions";
import { generateNutritionPlanFn } from "@/lib/nutrition-ai-plans.functions";
import { planMissing, requestCardSubmission, updatingCardSubmission } from "@/lib/form-request-state";
import { finalPrepView } from "@/lib/lift-request-template";
import type { NfQuestion } from "@/lib/native-forms";
import { meetSummary, useFormReadiness } from "@/components/forms/readiness-view";
import { readinessLine } from "@/lib/form-checklist";
import { MEET_CHECKLIST_FORM_TYPE, type MeetFacts } from "@/lib/meet-checklist";
import { answeredQuestions, type FormAnswerRow, type FormQuestionRow } from "@/lib/form-answer-text";
import { FormMediaStrip, formFileItems } from "@/components/forms/form-media";
import { DIGESTION_SYMPTOMS, DIGESTION_TIMINGS } from "@/lib/weight-management/digestion";
import type { CheckinExtra, CheckinPlan } from "@/lib/checkin-coordination/plan";
import { addPlanSteps } from "@/lib/checkin-coordination/steps";
import { CleoRecommendationCard } from "@/components/messages/cleo-recommendation-card";
import { ReplyRecreate } from "@/components/autopilot/reply-recreate";
import { CHANGE_FOLLOW_UPS, NU } from "@/lib/checkin-coordination/nutrition-fold";
import { MEAL_CHOICE } from "@/lib/nutrition-history";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";

type Role = "admin" | "client";

type Q = {
  key: string;
  prompt: string;
  helper?: string;
  type: "rating" | "single" | "multi" | "text" | "action";
  options?: string[];
  /** For an "action" step: the progress entry it opens (the same dialogs as the Progress page). */
  action?: "photo" | "measure" | "weight";
  /** Word under each 1–5 rating button. */
  scale?: [string, string, string, string, string];
  /** A multi's option that stands alone (defaults to "All good"). */
  exclusive?: string;
  optional?: boolean;
  showWhen?: (answers: Record<string, any>) => boolean;
  /** The flag that brings it up, for the coach's preview. */
  askedIf?: string;
};

const flagged = (flag: string) => (a: Record<string, any>) => Array.isArray(a.recovery_flags) && a.recovery_flags.includes(flag);
const CARDIO_ISSUES = ["Missed sessions", "Legs tired for lifting", "Too easy", "Too hard", "Joint pain", "No time"] as const;
const WATER_ISSUES = ["Hard to drink enough", "Bathroom too often", "Cramps or headaches", "Forgot to log it"] as const;
/** A flag's follow-up answers, cleared when the flag is. */
const FOLLOW_UPS: Record<string, string[]> = {
  "Pain / injury": ["pain_details"],
  "Digestion / bloating": ["digestion_symptoms", "digestion_timing", "digestion_severity"],
  "Hunger / appetite": ["hunger_level"],
  Cardio: ["cardio_issue"],
  "Water / hydration": ["water_issue"],
};

const WEEKLY: Q[] = [
  {
    key: "week_rating",
    prompt: "How did this week go overall?",
    helper: "Tap a number. 1 = really rough · 5 = amazing.",
    type: "rating",
    scale: ["Rough", "Meh", "Okay", "Good", "Amazing"],
  },
  {
    key: "training_rating",
    prompt: "How did your workouts feel this week?",
    helper: "Think strength, energy and how your sessions went.",
    type: "rating",
    scale: ["Struggled", "Hard", "Okay", "Good", "Great"],
  },
  {
    key: "nutrition_rating",
    prompt: "How well did you stick to your meal plan?",
    helper: "1 = mostly off plan · 5 = on plan almost every day.",
    type: "rating",
    scale: ["Off plan", "Some days", "Half", "Most days", "Every day"],
  },
  {
    key: "recovery_flags",
    prompt: "Anything bugging you this week?",
    helper: "Tap everything that applies — or “All good” if nothing’s wrong.",
    type: "multi",
    options: [
      "All good",
      "Sleep",
      "Stress",
      "Energy",
      "Digestion / bloating",
      "Pain / injury",
      "Hunger / appetite",
      "Cardio",
      "Water / hydration",
    ],
  },
  {
    key: "pain_details",
    prompt: "Where does it hurt, and what makes it worse?",
    helper: "e.g. “Left knee hurts under the kneecap on squats, about a 4. Headaches most mornings.”",
    type: "text",
    showWhen: (a) => Array.isArray(a.recovery_flags) && a.recovery_flags.includes("Pain / injury"),
    askedIf: "Pain / injury",
  },
  // Follow-ups only for what they flagged, so the check-in stays a minute long for
  // everyone who's fine. Read week over week by weight-management/digestion.ts.
  {
    key: "digestion_symptoms",
    prompt: "What's going on with digestion?",
    helper: "Tap everything that applies.",
    type: "multi",
    options: [...DIGESTION_SYMPTOMS],
    showWhen: flagged("Digestion / bloating"),
    askedIf: "Digestion / bloating",
  },
  {
    key: "digestion_timing",
    prompt: "When is it worst?",
    type: "single",
    options: [...DIGESTION_TIMINGS],
    showWhen: flagged("Digestion / bloating"),
    askedIf: "Digestion / bloating",
  },
  {
    key: "digestion_severity",
    prompt: "How bad has it been?",
    helper: "1 = barely noticeable · 5 = it's getting in the way of your day.",
    type: "rating",
    scale: ["Barely", "Mild", "Noticeable", "Bad", "Severe"],
    showWhen: flagged("Digestion / bloating"),
    askedIf: "Digestion / bloating",
  },
  {
    key: "hunger_level",
    prompt: "How hungry have you been?",
    helper: "1 = rarely hungry · 5 = hungry all the time.",
    type: "rating",
    scale: ["Rarely", "A little", "Manageable", "Often", "Always"],
    showWhen: flagged("Hunger / appetite"),
    askedIf: "Hunger / appetite",
  },
  {
    key: "cardio_issue",
    prompt: "What happened with cardio?",
    helper: "Tap everything that applies.",
    type: "multi",
    options: [...CARDIO_ISSUES],
    showWhen: flagged("Cardio"),
    askedIf: "Cardio",
  },
  {
    key: "water_issue",
    prompt: "What's getting in the way with water?",
    type: "single",
    options: [...WATER_ISSUES],
    showWhen: flagged("Water / hydration"),
    askedIf: "Water / hydration",
  },
  {
    key: "win",
    prompt: "What’s one win you’re proud of this week?",
    helper: "Anything counts — a PR, hitting your steps, better sleep. Optional.",
    type: "text",
    optional: true,
  },
  {
    key: "help",
    prompt: "Anything you need help with or want changed?",
    helper: "Workouts, meals, schedule — just tell me. Optional.",
    type: "text",
    optional: true,
  },
  {
    key: "next_week_goal",
    prompt: "What’s your #1 focus for next week?",
    helper: "Keep it simple, e.g. “Hit 8k steps every day.” Optional.",
    type: "text",
    optional: true,
  },
];

/** The exact Weekly Check-In questions, for the admin Requests preview. */
export const WEEKLY_CHECKIN_QUESTIONS = WEEKLY;
export type CheckinQuestion = Q;

/** This week's check-in: the weekly questions plus only what its plan adds (checkin-coordination/steps.ts). */
export function withPlanSteps(base: Q[], plan: CheckinPlan | null): Q[] {
  return addPlanSteps(base, plan) as Q[];
}

const LABELS: Record<MessengerCheckinTaskType, Record<string, string>> = {
  weekly_checkin: {
    week_rating: "Overall week",
    training_rating: "Training",
    nutrition_rating: "Nutrition",
    recovery_flags: "Recovery / issues",
    pain_details: "Pain / injury",
    digestion_symptoms: "Digestion",
    digestion_timing: "Digestion: when",
    digestion_severity: "Digestion: how bad",
    hunger_level: "Hunger",
    cardio_issue: "Cardio",
    water_issue: "Water",
    weight_making: "Making weight",
    tracking_accuracy: "Tracking",
    nutrition_barriers: "What got in the way",
    scale_confounders: "Water on the scale",
    cycle_changes: "Cycle changes",
    training_note: "Heavy lower sessions",
    bodyweight_logged: "Weighed in",
    photos_added: "Progress photos",
    measurements_added: "Measurements",
    nu_meals: "Nutrition update: meals",
    nu_swap: "Foods to change",
    nu_changed: "Changed since last update",
    nu_goal: "Goal now",
    nu_goal_detail: "Goal details",
    nu_allergies: "Allergies / diet",
    nu_health: "Health / medications",
    nu_supplements: "Supplements",
    nu_activity: "Training / activity",
    nu_free_meal: "Free meal",
    profile_ask: "Profile",
    win: "Biggest win",
    help: "Help / changes",
    next_week_goal: "Next-week goal",
  },
};

// Form / check-in cards are always blue so "action required" reads differently
// from coach (red) and client (neutral) bubbles.
const FORM_CARD =
  "w-[min(76vw,310px)] max-w-full rounded-2xl border border-blue-200 bg-blue-50 p-3 text-slate-900 shadow-sm dark:border-blue-400/30 dark:bg-blue-950 dark:text-blue-50";
const FORM_ICON = "bg-blue-600/10 text-blue-600 dark:bg-blue-400/15 dark:text-blue-300";
const FORM_MUTED = "text-blue-900/70 dark:text-blue-100/70";

function taskQuestions(_taskType: MessengerCheckinTaskType) {
  return WEEKLY;
}

function titleFor(_taskType: MessengerCheckinTaskType) {
  return "Weekly Check-In";
}

export function durationFor(_taskType: MessengerCheckinTaskType) {
  return "About 60–90 seconds";
}

function displayAnswer(v: unknown) {
  if (v === true) return "Done, saved to their progress";
  if (v === false) return "Skipped";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "number") return `${v}/5`;
  return String(v ?? "—");
}

export function MessengerCheckinRequestCard({
  submissionId,
  taskType,
  role,
  clientId,
  onSubmitted,
}: {
  submissionId: string;
  taskType: MessengerCheckinTaskType;
  role: Role;
  clientId: string;
  onSubmitted?: () => void;
}) {
  const get = useServerFn(getMessengerCheckin);
  const { data, isLoading } = useQuery({
    queryKey: ["messenger-checkin", submissionId],
    queryFn: () => get({ data: { submissionId } }),
    staleTime: 15_000,
  });
  const [open, setOpen] = useState(false);

  const done = data?.status === "completed";
  const superseded = data?.status === "superseded";

  return (
    <>
      <div className={FORM_CARD}>
        <div className="flex items-start gap-3">
          <span className={cn(
            "grid h-9 w-9 shrink-0 place-items-center rounded-full",
            done ? "bg-emerald-500/10 text-emerald-600" : FORM_ICON,
          )}>
            {done ? <CheckCircle2 className="h-5 w-5" /> : <ClipboardCheck className="h-5 w-5" />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-bold">{titleFor(taskType)}</div>
            <div className={cn("mt-0.5 text-xs", FORM_MUTED)}>
              {isLoading ? "Loading…" : done ? "Submitted" : superseded ? "Replaced by a newer check-in" : durationFor(taskType)}
            </div>
          </div>
        </div>

        {!isLoading && !done && !superseded && role === "client" && (
          <Button
            className="mt-3 h-10 w-full bg-blue-600 font-semibold text-white hover:bg-blue-700"
            onClick={() => setOpen(true)}
          >
            Start check-in <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        )}
        {!isLoading && !done && !superseded && role === "admin" && (
          <div className="mt-3 rounded-xl bg-blue-600/10 px-3 py-2 text-xs font-medium text-blue-700 dark:bg-blue-400/15 dark:text-blue-200">
            Waiting for client
          </div>
        )}
        {done && role === "admin" && (
          <Button
            type="button"
            variant="outline"
            className="mt-3 h-10 w-full border-emerald-500/25 bg-emerald-500/10 font-semibold text-emerald-700 hover:bg-emerald-500/15 hover:text-emerald-800"
            onClick={() => setOpen(true)}
          >
            <CheckCircle2 className="mr-2 h-4 w-4" />
            View Check-In
          </Button>
        )}
        {done && role === "client" && (
          <div className="mt-3 rounded-xl bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700">
            ✓ Complete
          </div>
        )}
      </div>

      {role === "admin" && done && (
        <AdminCompletedCheckinSheet
          open={open}
          onOpenChange={setOpen}
          taskType={taskType}
          answers={(data?.answers ?? {}) as Record<string, any>}
        />
      )}

      {role === "client" && (
        <CheckinWizard
          open={open}
          onOpenChange={setOpen}
          submissionId={submissionId}
          taskType={taskType}
          clientId={clientId}
          initialAnswers={(data?.answers ?? {}) as Record<string, any>}
          onSubmitted={onSubmitted}
        />
      )}
    </>
  );
}

function AdminCompletedCheckinSheet({
  open,
  onOpenChange,
  taskType,
  answers,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  taskType: MessengerCheckinTaskType;
  answers: Record<string, any>;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto rounded-t-3xl p-0">
        <div className="mx-auto max-w-lg">
          <SheetHeader className="min-h-0 border-b border-border px-5 py-4 text-left">
            <SheetTitle>{titleFor(taskType)}</SheetTitle>
            <p className="text-sm text-muted-foreground">Client submission</p>
          </SheetHeader>
          <div className="space-y-3 px-5 py-5">
            {Object.entries(answers)
              .filter(([, v]) => v !== undefined && v !== null && v !== "" && (!Array.isArray(v) || v.length > 0))
              .map(([k, v]) => (
                <div key={k} className="rounded-2xl border border-border bg-card p-3">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    {LABELS[taskType][k] ?? k}
                  </div>
                  <div className="mt-1 text-sm font-medium">{displayAnswer(v)}</div>
                </div>
              ))}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function CheckinWizard({
  open,
  onOpenChange,
  submissionId,
  taskType,
  clientId,
  initialAnswers,
  onSubmitted,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  submissionId: string;
  taskType: MessengerCheckinTaskType;
  clientId: string;
  onSubmitted?: () => void;
  initialAnswers: Record<string, any>;
}) {
  const qc = useQueryClient();
  const submit = useServerFn(submitMessengerCheckin);
  const navigate = useNavigate();
  const analyze = useServerFn(analyzeMessengerCheckin);
  const [answers, setAnswers] = useState<Record<string, any>>(initialAnswers);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);

  // This week's plan (what it adds and why), worked out once on the server and kept on the check-in.
  const readPlan = useServerFn(getCheckinPlan);
  const planQ = useQuery({
    queryKey: ["checkin-plan", submissionId],
    queryFn: () => readPlan({ data: { submissionId } }),
    enabled: open && taskType === "weekly_checkin",
    staleTime: 5 * 60_000,
  });
  const plan = (planQ.data?.plan ?? null) as CheckinPlan | null;
  // a Nutrition Update they've never sent is the form itself; one they have is answered right here (inline)
  const nutritionWaiting = !!plan?.extras.some((e) => e.key === "nutrition_update" && !e.inline);
  const visible = useMemo(
    () => withPlanSteps(taskQuestions(taskType), plan).filter((q) => !q.showWhen || q.showWhen(answers)),
    [taskType, answers, plan],
  );
  const [progressAction, setProgressAction] = useState<null | { key: string; action: "photo" | "measure" | "weight" }>(null);
  const { user } = useAuth();
  const progressCtxQ = useQuery({
    queryKey: ["checkin-progress-ctx", clientId],
    enabled: !!progressAction && !!user?.id,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data } = await supabase.from("clients").select("id, preferred_weight_unit, assigned_coach_id").eq("id", clientId).maybeSingle();
      return data as { id: string; preferred_weight_unit: string | null; assigned_coach_id: string | null } | null;
    },
  });
  /** After the entry closes: did it actually land in their records today? */
  async function afterProgressAction(key: string, action: "photo" | "measure" | "weight") {
    setProgressAction(null);
    if (!user?.id) return;
    const since = new Date(Date.now() - 2 * 3600_000).toISOString();
    const table = action === "photo" ? "progress_submissions" : action === "measure" ? "progress_measurements" : "progress_bodyweight";
    const { count } = await (supabase as any).from(table).select("id", { count: "exact", head: true }).eq("user_id", user.id).gte("created_at", since);
    if ((count ?? 0) > 0) {
      setAnswer(true, true);
      void qc.invalidateQueries({ queryKey: ["checkin-plan", submissionId] });
    } else {
      toast("Nothing saved. You can add it later from Progress.");
    }
    void key;
  }
  const q = visible[Math.min(step, Math.max(0, visible.length - 1))];
  const current = q ? answers[q.key] : undefined;
  const isLast = step >= visible.length - 1;
  const answered =
    q?.optional ||
    (q?.type === "multi"
      ? Array.isArray(current) && current.length > 0
      : current !== undefined && current !== null && String(current).trim() !== "");

  function setAnswer(value: any, autoAdvance = false) {
    setAnswers((prev) => {
      let next = { ...prev, [q.key]: value };
      if (q.key === "recovery_flags" && Array.isArray(value)) {
        if (value.includes("All good") && value.length > 1) next = { ...next, recovery_flags: ["All good"] };
        const flags: string[] = next.recovery_flags ?? [];
        for (const [flag, keys] of Object.entries(FOLLOW_UPS)) {
          if (!flags.includes(flag)) for (const k of keys) next = { ...next, [k]: undefined };
        }
      }
      // the monthly nutrition section: a change unticked drops its answer, and so does a swap that isn't one any more
      if (q.key === NU.changed && Array.isArray(value)) {
        for (const [change, keys] of Object.entries(CHANGE_FOLLOW_UPS)) {
          if (!value.includes(change)) for (const k of keys) next = { ...next, [k]: undefined };
        }
      }
      if (q.key === NU.meals && value !== MEAL_CHOICE.swap) next = { ...next, [NU.swap]: undefined };
      return next;
    });
    if (autoAdvance) {
      window.setTimeout(() => setStep((s) => Math.min(s + 1, visible.length - 1)), 120);
    }
  }

  async function finish() {
    setSaving(true);
    try {
      const sent = (await submit({ data: { submissionId, answers } })) as { nutrition_submission_id?: string | null } | null;
      feedback("success");
      // Close right away — refresh and the AI recap happen in the background.
      onOpenChange(false);
      setStep(0);
      if (sent?.nutrition_submission_id) {
        // this month's Nutrition Update went with it: one submit, one confirmation
        toast.success("Sent to your coach ✅ Your nutrition update is in too.", { duration: 6000 });
        void qc.invalidateQueries({ queryKey: ["nf-submissions-for-client", clientId] });
      } else {
        // Photos go in the progress library (one place, never uploaded twice); offered, never required.
        toast.success("Sent to your coach ✅", {
          action: { label: "Add progress photos", onClick: () => void navigate({ to: "/portal/progress", search: { action: "photo" } as never }) },
          duration: 8000,
        });
      }
      void qc.invalidateQueries({ queryKey: ["messenger-checkin", submissionId] });
      void qc.invalidateQueries({ queryKey: ["messages", clientId, "client"] });
      void qc.invalidateQueries({ queryKey: ["action-centre", clientId] });
      void qc.invalidateQueries({ queryKey: ["athlete-rankings-monthly-view"] });
      void qc.invalidateQueries({ queryKey: ["workout-recap-league"] });
      onSubmitted?.();
      void analyze({ data: { submissionId } }).catch(() => {});
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't send — check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  function toggleOption(option: string) {
    const arr: string[] = Array.isArray(current) ? current : [];
    const solo = q?.exclusive ?? "All good";
    if (option === solo) {
      setAnswer(arr.includes(solo) ? [] : [solo]);
      return;
    }
    const withoutAllGood = arr.filter((x) => x !== solo);
    setAnswer(
      withoutAllGood.includes(option)
        ? withoutAllGood.filter((x) => x !== option)
        : [...withoutAllGood, option],
    );
  }

  if (!q) return null;
  const pct = Math.round(((step + 1) / visible.length) * 100);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        hideCloseButton
        className="max-h-[92dvh] rounded-t-3xl p-0"
      >
        <div className="mx-auto max-w-lg">
          <SheetHeader className="min-h-0 space-y-0 border-b border-border px-5 pb-4 pt-4 text-left">
            <div className="mb-3 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
              <SheetClose
                aria-label="Back"
                className="inline-flex h-10 min-w-[78px] shrink-0 items-center justify-center gap-1 rounded-full border border-border bg-background/95 px-3 text-sm font-semibold text-foreground shadow-sm transition hover:bg-secondary active:bg-secondary/80 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Back</span>
              </SheetClose>
              <SheetTitle className="min-w-0 truncate text-base">
                {titleFor(taskType)}
              </SheetTitle>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {step + 1} / {visible.length}
              </span>
            </div>
            <Progress value={pct} className="h-1.5" />
          </SheetHeader>

          <div className="px-5 py-6">
            <div className="min-h-[230px]">
              <h3 className="text-xl font-bold leading-tight">{q.prompt}</h3>
              {q.helper && <p className="mt-2 text-sm text-muted-foreground">{q.helper}</p>}

              {q.type === "rating" && (
                <div className="mt-7 grid grid-cols-5 gap-2">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setAnswer(n, true)}
                      className={cn(
                        "flex min-h-16 flex-col items-center justify-center gap-0.5 rounded-2xl border px-0.5 transition active:scale-95",
                        current === n
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-card hover:bg-secondary/50",
                      )}
                    >
                      <span className="text-lg font-bold leading-none">{n}</span>
                      {q.scale && (
                        <span className={cn(
                          "text-[10px] font-semibold leading-tight",
                          current === n ? "text-primary-foreground/90" : "text-muted-foreground",
                        )}>
                          {q.scale[n - 1]}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}

              {q.type === "single" && (
                <div className="mt-6 space-y-2">
                  {(q.options ?? []).map((o) => (
                    <button
                      key={o}
                      type="button"
                      onClick={() => setAnswer(o, true)}
                      className={cn(
                        "flex min-h-14 w-full items-center justify-between rounded-2xl border px-4 text-left text-sm font-semibold transition active:scale-[0.99]",
                        current === o
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-card",
                      )}
                    >
                      {o}
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    </button>
                  ))}
                </div>
              )}

              {q.type === "multi" && (() => {
                const picked: string[] = Array.isArray(current) ? current : [];
                const solo = q.exclusive ?? "All good";
                const flags = picked.filter((x) => x !== solo);
                return (
                  <div className="mt-6 space-y-2" data-no-doubletap>
                    <div className="grid grid-cols-2 gap-2">
                      {(q.options ?? []).map((o) => {
                        const selected = picked.includes(o);
                        const isAllGood = o === solo;
                        return (
                          <button
                            key={o}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => toggleOption(o)}
                            className={cn(
                              "relative flex min-h-14 touch-manipulation select-none items-center justify-center gap-1.5 rounded-2xl border px-3 py-2 text-sm font-semibold transition active:scale-[0.98]",
                              isAllGood && "col-span-2",
                              selected
                                ? isAllGood
                                  ? "border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                                  : "border-primary bg-primary/10 text-primary"
                                : "border-border bg-card",
                            )}
                          >
                            {selected && <CheckCircle2 className="h-4 w-4 shrink-0" />}
                            {o === "All good" ? "All good — nothing to flag" : o}
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-center text-xs text-muted-foreground">
                      {flags.length > 0
                        ? `${flags.length} selected · tap more to add`
                        : picked.includes(solo)
                          ? solo === "All good" ? "Nothing to flag this week 👍" : "Nothing else to update 👍"
                          : "Tap every one that applies"}
                    </p>
                  </div>
                );
              })()}

              {q.type === "action" && q.action && (
                <div className="mt-6 space-y-3" data-checkin-action={q.action}>
                  {current === true ? (
                    <div className="flex items-center gap-2 rounded-2xl border border-success/40 px-4 py-3 text-sm font-semibold text-success">
                      <CheckCircle2 className="h-4 w-4" /> Saved
                    </div>
                  ) : (
                    <Button type="button" variant="outline" className="h-12 w-full rounded-2xl text-base" onClick={() => setProgressAction({ key: q.key, action: q.action! })}>
                      {q.action === "photo" ? "Add photos" : q.action === "measure" ? "Add measurements" : "Log weight"}
                    </Button>
                  )}
                  <p className="text-center text-xs text-muted-foreground">Optional. Tap Next to skip.</p>
                </div>
              )}

              {q.type === "text" && (
                <Textarea
                  autoFocus
                  rows={4}
                  value={current ?? ""}
                  onChange={(e) => setAnswer(e.target.value)}
                  placeholder="Type here…"
                  className="mt-6 min-h-[130px] resize-none rounded-2xl text-base"
                />
              )}
            </div>

            {isLast && nutritionWaiting && (
              <button
                type="button"
                onClick={() => { onOpenChange(false); void navigate({ to: "/portal/check-ins/$formId", params: { formId: NUTRITION_FORM_ID } as never }); }}
                className="mt-4 w-full rounded-2xl bg-muted/60 px-4 py-3 text-left text-xs text-muted-foreground"
                data-checkin-nutrition-waiting
              >
                Your Nutrition Update is waiting too, and this is the only reminder. <span className="font-semibold text-foreground">Open it ›</span>
              </button>
            )}

            <div className="mt-5 flex gap-2">
              {step > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  className="h-12 px-5"
                  onClick={() => setStep((s) => Math.max(0, s - 1))}
                  disabled={saving}
                >
                  Back
                </Button>
              )}
              <Button
                type="button"
                className="h-12 flex-1 font-bold"
                disabled={!answered || saving}
                onClick={() => {
                  if (isLast) void finish();
                  else setStep((s) => Math.min(s + 1, visible.length - 1));
                }}
              >
                {saving ? (
                  <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Sending…</>
                ) : isLast ? (
                  "Send to Coach"
                ) : q.optional && !current ? (
                  "Skip"
                ) : (
                  "Next"
                )}
              </Button>
            </div>
          </div>
        </div>
      </SheetContent>
      {/* The Progress page's own entry, over the check-in: saved to the same records, never uploaded twice. */}
      {progressAction && user?.id && progressCtxQ.data && (
        <Suspense fallback={null}>
          <ProgressSectionLazy
            actionOnly
            initialAction={progressAction.action}
            onActionClose={() => void afterProgressAction(progressAction.key, progressAction.action)}
            ctx={{
              userId: user.id,
              ownerType: "client",
              clientId: progressCtxQ.data.id,
              memberId: null,
              assignedCoachId: progressCtxQ.data.assigned_coach_id ?? null,
              viewerRole: "owner",
              preferredWeightUnit: (progressCtxQ.data.preferred_weight_unit as "kg" | "lb" | null) ?? "lb",
              canRequestReview: true,
            }}
          />
        </Suspense>
      )}
    </Sheet>
  );
}

const ProgressSectionLazy = lazyWithRetry(() => import("@/components/progress/progress-section").then((m) => ({ default: m.ProgressSection })));

const EXTRA_LABEL: Record<CheckinExtra, string> = {
  bodyweight: "Weigh-in",
  weight_making: "Making weight",
  photos: "Progress photos",
  measurements: "Measurements",
  nutrition_update: "Nutrition Update",
  roadmap: "Nutrition roadmap",
  profile: "Profile question",
};

/** What this week's check-in added and what it left out, and why (the plan kept on the check-in). */
function CheckinPlanNote({ plan }: { plan: CheckinPlan | null }) {
  if (!plan || (!plan.extras.length && !plan.skipped.length)) return null;
  return (
    <details className="rounded-xl border border-border bg-muted/20 px-3 py-2" data-checkin-plan>
      <summary className="cursor-pointer text-xs font-semibold">
        This week's check-in{plan.extras.length ? `: also asked for ${plan.extras.map((e) => EXTRA_LABEL[e.key].toLowerCase()).join(", ")}` : ""}
      </summary>
      <ul className="mt-2 space-y-1 text-xs">
        {plan.extras.map((e) => (
          <li key={`a-${e.key}`}>
            <span className="font-medium">{EXTRA_LABEL[e.key]}:</span> {e.reason}
          </li>
        ))}
        {plan.skipped.map((e) => (
          <li key={`s-${e.key}`} className="text-muted-foreground">
            <span className="font-medium">Not asked, {EXTRA_LABEL[e.key].toLowerCase()}:</span> {e.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function MessengerCheckinSubmissionCard({
  submissionId,
  taskType,
  role,
  onUseReply,
}: {
  submissionId: string;
  taskType: MessengerCheckinTaskType;
  role: Role;
  onUseReply?: (text: string) => void;
}) {
  const get = useServerFn(getMessengerCheckin);
  const analyze = useServerFn(analyzeMessengerCheckin);
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["messenger-checkin", submissionId],
    queryFn: () => get({ data: { submissionId } }),
    staleTime: 30_000,
    // Coach view: the AI recap fills in a few seconds after submit.
    // only while it's being written: a recap that failed says so and waits for Try again
    refetchInterval: (q) =>
      role === "admin" && (q.state.data as any)?.status === "completed" && (q.state.data as any)?.ai_status === "pending"
        ? 4000
        : false,
  });
  // If the recap never ran (client closed the app right after sending),
  // the coach's view finishes it.
  const kicked = useRef(false);
  useEffect(() => {
    if (role !== "admin" || kicked.current || !data) return;
    if ((data as any).status !== "completed" || (data as any).ai_status !== "pending") return;
    kicked.current = true;
    void analyze({ data: { submissionId } })
      .then(() => qc.invalidateQueries({ queryKey: ["messenger-checkin", submissionId] }))
      .catch(() => {});
  }, [role, data, analyze, submissionId, qc]);

  // Coach re-roll of the recap + suggested reply (e.g. after the voice changed).
  const [redoing, setRedoing] = useState(false);
  const redoSuggestion = async () => {
    setRedoing(true);
    try {
      await analyze({ data: { submissionId, force: true } });
      await qc.invalidateQueries({ queryKey: ["messenger-checkin", submissionId] });
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't write a new suggestion. Try again.");
      await qc.invalidateQueries({ queryKey: ["messenger-checkin", submissionId] });
    } finally {
      setRedoing(false);
    }
  };

  // Reviewed state. A staff reply in the chat closes it automatically (database trigger);
  // these are the one-tap paths: "Mark reviewed" and "Use reply".
  const reviewedAt = ((data as any)?.reviewed_at ?? null) as string | null;
  const reviewedVia = (data as any)?.reviewed_via as string | null | undefined;
  const setReviewedLocally = (iso: string | null, via: string | null) =>
    qc.setQueryData(["messenger-checkin", submissionId], (prev: any) =>
      prev ? { ...prev, reviewed_at: iso, reviewed_via: via } : prev);
  const markReviewed = async (via: "manual" | "use_reply" = "manual") => {
    if (reviewedAt) return;
    setReviewedLocally(new Date().toISOString(), via);
    try {
      await markCheckinReviewed(submissionId, via);
      refreshReviewQueries(qc, submissionId);
      if (via === "manual") toast.success("Marked reviewed");
    } catch (e: any) {
      setReviewedLocally(null, null);
      toast.error(e?.message ?? "Couldn't mark this reviewed");
    }
  };
  const reopen = async () => {
    const prevAt = reviewedAt; const prevVia = reviewedVia ?? null;
    setReviewedLocally(null, null);
    try {
      await reopenCheckinReview(submissionId);
      refreshReviewQueries(qc, submissionId);
      toast.success("Back in your to-review list");
    } catch (e: any) {
      setReviewedLocally(prevAt, prevVia);
      toast.error(e?.message ?? "Couldn't reopen this");
    }
  };

  if (isLoading || !data) {
    return (
      <div className={cn(FORM_CARD, "flex items-center gap-2 text-xs")}>
        <Loader2 className="h-4 w-4 animate-spin" /> Loading check-in…
      </div>
    );
  }

  const answers = (data.answers ?? {}) as Record<string, any>;
  const analysis = data.ai_analysis as any;
  const inAppRecap = analysis?.source === "in_app";
  const privateReply = inAppRecap || analysis?.reply_source === "in_app";
  // Pending and failed model recaps have no usable reply.
  const recapMissing = (data as any).ai_status !== "ready" || isStandInRecap(analysis) || !String(analysis?.suggested_response ?? "").trim();

  if (role === "client") {
    return (
      <div className={FORM_CARD}>
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-5 w-5 text-emerald-600" />
          <div>
            <div className="text-sm font-bold">{titleFor(taskType)} sent</div>
            <div className={cn("text-xs", FORM_MUTED)}>Your coach has the full update.</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={cn(FORM_CARD, "w-[min(78vw,390px)]")}>
      <div className="flex items-center gap-2">
        <span className={cn("grid h-9 w-9 place-items-center rounded-full", FORM_ICON)}>
          <ClipboardList className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-sm font-bold">
            {titleFor(taskType)} recap
            {reviewedAt ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" aria-label="Reviewed" /> : null}
          </div>
          <div className={cn("text-xs", FORM_MUTED)}>{inAppRecap ? "From check-in answers" : "Summary"}</div>
        </div>
      </div>

      {(() => {
        // What the AI knew about the program when it wrote this.
        const program = (data as any)?.context_snapshot?.program;
        const next = program?.next_week;
        if (!next && !program?.this_week) return null;
        return (
          <div className="mt-2 flex items-start gap-1.5 rounded-lg bg-muted/40 px-2.5 py-1.5 text-[11px] leading-snug">
            <CalendarRange className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0">
              {next ? (
                <>
                  <span className="font-semibold">Up next:</span> {next.block} · {weekChip(next)}
                  {program?.next_block ? <span className={FORM_MUTED}> (new block)</span> : null}
                </>
              ) : (
                <>
                  <span className="font-semibold">Just trained:</span> {program.this_week.block} · {weekChip(program.this_week)}
                  <span className={FORM_MUTED}> · nothing programmed after this</span>
                </>
              )}
              {program?.meet ? <span className={FORM_MUTED}> · meet in {program.meet.days_out}d</span> : null}
            </span>
          </div>
        );
      })()}

      {role === "admin" && (data as any)?.client_id ? <CheckinFootageLine clientId={(data as any).client_id} /> : null}

      {analysis ? (
        <div className="mt-3 space-y-2">
          <RecapRow icon={Trophy} label="Win" items={analysis.wins} empty="No clear win flagged" />
          <RecapRow icon={Target} label="Focus" items={analysis.focus} empty="No major focus flagged" />
          <RecapRow icon={CheckCircle2} label="Goals" items={analysis.goals} empty="No goal entered" />
          <RecapRow
            icon={Flag}
            label="Red flags"
            items={analysis.red_flags}
            empty="None"
            danger={(analysis.red_flags ?? []).length > 0}
          />

          <CheckinPlanNote plan={(data as any).plan ?? null} />
          {/* one coordinated read across nutrition, cardio and training: private to the coach */}
          {taskType === "weekly_checkin" && (data as any).status === "completed" && <CleoRecommendationCard checkinId={submissionId} />}
          {(data as any).nutrition_submission_id && role === "admin" && (
            <a
              href={`/admin/clients/${(data as any).client_id}?tab=nutrition`}
              className="block rounded-xl border border-border px-3 py-2 text-xs font-medium hover:bg-muted/40"
              data-checkin-nutrition-folded
            >
              This month's Nutrition Update came in with this check-in. Its plan is on their Nutrition tab ›
            </a>
          )}

          <details className="rounded-xl border border-border bg-muted/20 px-3 py-2">
            <summary className="cursor-pointer text-xs font-semibold">All answers</summary>
            <div className="mt-2 space-y-2">
              {Object.entries(answers)
                .filter(([, v]) => v !== undefined && v !== null && v !== "" && (!Array.isArray(v) || v.length > 0))
                .map(([k, v]) => (
                  <div key={k}>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {LABELS[taskType][k] ?? k}
                    </div>
                    <div className="text-xs">{displayAnswer(v)}</div>
                  </div>
                ))}
            </div>
          </details>

          {recapMissing ? (
            <div className="rounded-xl border border-warning/40 bg-warning/5 p-3" data-recap-missing>
              <div className="text-xs font-semibold">
                {(data as any).ai_status === "pending" ? "Writing the recap…" : "No recap for this one"}
              </div>
              <p className={cn("mt-1 text-xs leading-relaxed", FORM_MUTED)}>
                {(data as any).ai_status === "pending"
                  ? "It usually takes a few seconds. The wins and focus above are their own answers."
                  : `${(data as any).ai_error ? `Why: ${(data as any).ai_error}. ` : ""}The wins and focus above are their own answers, not a summary. Nothing was written for you to send.`}
              </p>
              {role === "admin" && (data as any).ai_status !== "pending" && (
                <Button type="button" size="sm" variant="outline" className="mt-2 w-full" onClick={() => void redoSuggestion()} disabled={redoing}>
                  <RotateCcw className={cn("mr-1.5 h-3.5 w-3.5", redoing && "animate-spin")} /> {redoing ? "Writing…" : "Try again"}
                </Button>
              )}
            </div>
          ) : (
          <div className="rounded-xl border border-primary/20 bg-primary/5 p-3">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-primary">
              <MessageSquareText className="h-3.5 w-3.5" /> {privateReply ? "Reply starter" : "Suggested response"}
              {/* Re-create: new wording from the stored assessment (never a new recap), with a style menu and every version kept */}
              {role === "admin" && <ReplyRecreate key={submissionId} checkinId={submissionId} current={String(analysis.suggested_response ?? "")} inAppStarter={privateReply} />}
            </div>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">
              {analysis.suggested_response}
            </p>
            {onUseReply && analysis.suggested_response && (
              <Button
                type="button"
                size="sm"
                className="mt-3 w-full"
                onClick={() => {
                  if (!inAppRecap) void markReviewed("use_reply");
                  onUseReply(String(analysis.suggested_response));
                }}
              >
                {inAppRecap ? "Edit reply" : "Use reply"}
              </Button>
            )}
          </div>
          )}
        </div>
      ) : (
        <div className="mt-3 text-xs text-muted-foreground">
          Recap unavailable. Open all answers below.
          <details className="mt-2 rounded-xl border border-border p-3">
            <summary className="cursor-pointer font-semibold">All answers</summary>
            <div className="mt-2 space-y-2">
              {Object.entries(answers).map(([k, v]) => (
                <div key={k}>
                  <div className="text-[10px] uppercase text-muted-foreground">
                    {LABELS[taskType][k] ?? k}
                  </div>
                  <div className="text-xs">{displayAnswer(v)}</div>
                </div>
              ))}
            </div>
          </details>
        </div>
      )}

      {/* One-tap close. Replying in the chat also closes it by itself. */}
      {reviewedAt ? (
        <div className="mt-3 flex items-center justify-between gap-2 text-xs">
          <span className="text-emerald-600">
            Reviewed {fmtDateTime(reviewedAt)} · {reviewedViaLabel(reviewedVia as any)}
          </span>
          <button type="button" onClick={() => void reopen()} className="font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Undo
          </button>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" className="mt-3 w-full" onClick={() => void markReviewed("manual")}>
          <CheckCircle2 className="mr-1.5 h-4 w-4" aria-hidden /> Mark reviewed
        </Button>
      )}
    </div>
  );
}

function RecapRow({
  icon: Icon,
  label,
  items,
  empty,
  danger = false,
}: {
  icon: any;
  label: string;
  items?: string[];
  empty: string;
  danger?: boolean;
}) {
  const vals = Array.isArray(items) ? items.filter(Boolean) : [];
  return (
    <div className={cn(
      "rounded-xl border px-3 py-2",
      danger ? "border-destructive/30 bg-destructive/5" : "border-border bg-muted/20",
    )}>
      <div className={cn(
        "flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider",
        danger ? "text-destructive" : "text-muted-foreground",
      )}>
        <Icon className="h-3.5 w-3.5" /> {label}
      </div>
      {vals.length ? (
        <ul className="mt-1 space-y-0.5 text-xs">
          {vals.slice(0, 3).map((x, i) => <li key={i}>• {x}</li>)}
        </ul>
      ) : (
        <div className="mt-1 text-xs text-muted-foreground">{empty}</div>
      )}
    </div>
  );
}


function fmtShortDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
function fmtDateTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/**
 * Compact history row for a recurring chat form that is no longer the
 * current action (older, superseded, or completed). Roughly the height of a
 * normal chat line; tap to reveal timestamps and open the submitted answers.
 */
export function FormHistoryRow({ p, role }: { p: FormPresentation; role: Role }) {
  const [expanded, setExpanded] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const completed = p.state === "completed";
  const statusLine = completed
    ? p.submittedAt ? `Submitted ${fmtShortDate(p.submittedAt)}` : "Submitted"
    : role === "admin"
    ? `Not completed · ${p.readAt ? `Read ${fmtShortDate(p.readAt)}` : "Unread"}`
    : "Not completed";

  return (
    <div className="mx-auto w-full max-w-sm" data-form-history-row>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition hover:bg-secondary/60 active:bg-secondary"
      >
        <span
          className={cn(
            "grid h-6 w-6 shrink-0 place-items-center rounded-full",
            completed ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400" : "bg-muted text-muted-foreground",
          )}
        >
          {completed ? <CheckCircle2 className="h-3.5 w-3.5" /> : <CircleDashed className="h-3.5 w-3.5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold leading-tight text-foreground">
            {titleFor(p.taskType)} · {fmtShortDate(p.sentAt)}
          </span>
          <span className="block truncate text-[11px] leading-tight text-muted-foreground">{statusLine}</span>
        </span>
        <ChevronDown
          className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200", expanded ? "rotate-0" : "-rotate-90")}
        />
      </button>

      {expanded && (
        <div className="mx-3 mb-1 mt-0.5 space-y-1 border-l-2 border-border pl-4 text-[11px] text-muted-foreground">
          <div>Sent {fmtDateTime(p.sentAt)}</div>
          {role === "admin" && <div>{p.readAt ? `Read ${fmtDateTime(p.readAt)}` : "Not opened"}</div>}
          {p.submittedAt ? (
            <div>Submitted {fmtDateTime(p.submittedAt)}</div>
          ) : (
            <div>Replaced by a newer {titleFor(p.taskType).toLowerCase()}</div>
          )}
          {completed && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-1.5 h-8 rounded-full px-3 text-xs font-semibold"
              onClick={() => setSheetOpen(true)}
            >
              View check-in
            </Button>
          )}
        </div>
      )}

      {completed && (
        <CheckinAnswersSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          submissionId={p.submissionId}
          taskType={p.taskType}
          role={role}
          submittedAt={p.submittedAt}
        />
      )}
    </div>
  );
}

/**
 * One row for ALL older requests of a form type: "Weekly Check-In history ·
 * 6 filled · 2 missed". Tap to open the individual rows. The point is tracking
 * (anything missed?), not a log of every old request.
 */
export function FormHistoryGroup({ group, role }: { group: FormHistoryGroupData; role: Role }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mx-auto w-full max-w-sm" data-form-history-group>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition hover:bg-secondary/60 active:bg-secondary"
      >
        <span
          className={cn(
            "grid h-6 w-6 shrink-0 place-items-center rounded-full",
            group.missed > 0 ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
          )}
        >
          {group.missed > 0 ? <CircleDashed className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold leading-tight text-foreground">
            Earlier {titleFor(group.taskType).toLowerCase()}s
          </span>
          <span className="block truncate text-[11px] leading-tight text-muted-foreground">
            {group.filled} filled
            {group.missed > 0 && (
              <span className="font-semibold text-amber-600 dark:text-amber-400"> · {group.missed} missed</span>
            )}
          </span>
        </span>
        <ChevronDown
          className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200", open ? "rotate-0" : "-rotate-90")}
        />
      </button>
      {open && (
        <div className="mt-0.5 space-y-0.5">
          {group.units.map((p) => (
            <FormHistoryRow key={p.submissionId} p={p} role={role} />
          ))}
        </div>
      )}
    </div>
  );
}

export function CheckinAnswersSheet({
  open,
  onOpenChange,
  submissionId,
  taskType,
  role,
  submittedAt,
  footer,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  submissionId: string;
  taskType: MessengerCheckinTaskType;
  role: Role;
  submittedAt: string | null;
  /** Actions pinned under the answers when it's opened outside the chat (Open in chat, Mark reviewed). */
  footer?: ReactNode;
}) {
  const get = useServerFn(getMessengerCheckin);
  const { data, isLoading } = useQuery({
    queryKey: ["messenger-checkin", submissionId],
    queryFn: () => get({ data: { submissionId } }),
    staleTime: 30_000,
    enabled: open,
  });
  const answers = (data?.answers ?? {}) as Record<string, any>;
  const analysis = role === "admin" ? (data?.ai_analysis as any) : null;
  const when = (data?.submitted_at as string | null) ?? submittedAt;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto rounded-t-3xl p-0">
        <div className="mx-auto max-w-lg">
          <SheetHeader className="min-h-0 border-b border-border px-5 py-4 text-left">
            <SheetTitle>{titleFor(taskType)}</SheetTitle>
            <p className="text-sm text-muted-foreground">
              {when ? `Submitted ${fmtDateTime(when)}` : "Submitted"}
            </p>
          </SheetHeader>
          <div className="space-y-3 px-5 py-5">
            {isLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : (
              <>
                {analysis && (
                  <div className="space-y-2">
                    <RecapRow icon={Trophy} label="Win" items={analysis.wins} empty="No clear win flagged" />
                    <RecapRow icon={Target} label="Focus" items={analysis.focus} empty="No major focus flagged" />
                    <RecapRow icon={CheckCircle2} label="Goals" items={analysis.goals} empty="No goal entered" />
                    <RecapRow
                      icon={Flag}
                      label="Red flags"
                      items={analysis.red_flags}
                      empty="None"
                      danger={(analysis.red_flags ?? []).length > 0}
                    />
                  </div>
                )}
                {Object.entries(answers)
                  .filter(([, v]) => v !== undefined && v !== null && v !== "" && (!Array.isArray(v) || v.length > 0))
                  .map(([k, v]) => (
                    <div key={k} className="rounded-2xl border border-border bg-card p-3">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                        {LABELS[taskType][k] ?? k}
                      </div>
                      <div className="mt-1 text-sm font-medium">{displayAnswer(v)}</div>
                    </div>
                  ))}
              </>
            )}
          </div>
          {footer && (
            <div className="sticky bottom-0 border-t border-border bg-background px-5 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3" data-checkin-sheet-actions>
              {footer}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * Native form request (e.g. Nutrition Update Request) styled like the
 * Weekly Check-In card. Clients fill it in-app in a sheet; coaches see the
 * status and jump to the result.
 */
export function FormRequestChatCard({
  formId,
  competitionId,
  competitionName,
  competitionDate,
  title,
  note,
  clientId,
  role,
  sentAt,
}: {
  formId: string;
  competitionId?: string|null;
  competitionName?: string|null;
  competitionDate?: string|null;
  title?: string | null;
  note?: string | null;
  clientId: string;
  role: Role;
  sentAt?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const { data: status, isLoading } = useQuery({
    queryKey: ["chat-form-request-status", formId, clientId, sentAt ?? null,competitionId===undefined?"default":competitionId],
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { supabase } = await import("@/integrations/supabase/client");
      const db = supabase as any;
      let subsQuery=db.from("nf_submissions").select("id, status, submitted_at, reviewed_at, created_at, answers_updated_at").eq("form_id",formId).eq("client_id",clientId);
      if(competitionId!==undefined)subsQuery=competitionId?subsQuery.eq("competition_id",competitionId):subsQuery.is("competition_id",null);
      const [{ data }, { data: form }, { data: asg }] = await Promise.all([
        subsQuery.order("created_at",{ascending:false}).limit(12),
        db.from("nf_forms").select("form_type, allow_updates, settings, title, description").eq("id", formId).maybeSingle(),
        db.from("nf_assignments").select("settings").eq("form_id", formId).eq("client_id", clientId).maybeSingle(),
      ]);
      const subs = (data ?? []) as Array<{ id: string; status: string; submitted_at: string | null; reviewed_at: string | null; created_at: string; answers_updated_at: string | null }>;
      const keepsUpdating = !!form?.allow_updates;
      const sub = keepsUpdating || competitionId ? updatingCardSubmission(subs) : requestCardSubmission(subs, sentAt);
      const liftRequest=form?.settings?.lift_request===true;
      const prepForm = isCompetitionForm(form?.settings);
      let liftProgress:{done:number;total:number;expandable:boolean}|null=null;
      if(liftRequest){
        const {data:questions}=await db.from("nf_questions").select("id,validation,question_type,required,help_text,conditional_logic").eq("form_id",formId).is("archived_at",null);
        const prepView=finalPrepView(form,(questions??[]) as NfQuestion[]);
        const map=new Map<string,string>((questions??[]).filter((q:any)=>q.validation?.lift_request?.item_id&&q.question_type!=="info"&&!prepView?.hidden.has(q.id)).map((q:any)=>[q.id,q.validation.lift_request.item_id]));
        const total=new Set(map.values()).size;
        const provided=new Set<string>();
        if(sub&&(role==="client"||sub.status!=="in_progress")){
          const [a,v]=await Promise.all([db.from("nf_answers").select("question_id,value_text,value_number").eq("submission_id",sub.id),db.from("nf_files").select("question_id").eq("submission_id",sub.id)]);
          for(const answer of a.data??[]){if(answer.value_number!==null||String(answer.value_text??"").trim()){const item=map.get(answer.question_id);if(item)provided.add(item);}}
          for(const file of v.data??[]){const item=map.get(file.question_id);if(item)provided.add(item);}
        }
        if(total)liftProgress={done:provided.size,total,expandable:!!prepView};
      }
      return {
        prepForm,liftRequest,liftProgress,
        // The answer to THIS request is one sent after it, whenever its draft
        // was started (requestCardSubmission); else a draft being filled in. A
        // form they keep updating is one copy across nudges.
        sub,
        keepsUpdating,
        isMeet: form?.form_type === MEET_CHECKLIST_FORM_TYPE,
        sentMeet: (competitionId!==undefined ? (competitionId?{name:competitionName??null,date:competitionDate??null}:null) : (asg?.settings as any)?.meet ?? null) as { name?: string | null; date?: string | null } | null,
      };
    },
  });
  const sub = status?.sub ?? null;
  const keepsUpdating = !!status?.keepsUpdating;
  const { data: ready } = useFormReadiness(sub?.id, formId, { enabled: !status?.prepForm && (keepsUpdating || !!status?.isMeet) });
  const done = !!sub && sub.status !== "in_progress";
  const started = !!sub && sub.status === "in_progress";
  const isNutrition = formId === NUTRITION_FORM_ID;
  const heading = title || (isNutrition ? "Nutrition Update" : "Form");
  const reviewed = !!sub && (!!(sub as any).reviewed_at || sub.status === "reviewed");
  const [viewing, setViewing] = useState(false);
  // The coach's line under the title: when it came in and whether it's been reviewed;
  // before that, where it stands (never a nested status box).
  const coachLine = isLoading
    ? "Loading…"
    : done
      ? `${sub?.submitted_at ? `Sent ${fmtDateTime(sub.submitted_at)}` : "Sent"}`
      : started
        ? "They're filling it in"
        : `Waiting on them${sentAt ? ` · sent ${fmtShortDate(sentAt)}` : ""}`;
  return (
    <>
      <div className={cn(FORM_CARD, done && role === "admin" && "w-[min(82vw,400px)]")} data-form-request-card>
        <div className="flex items-start gap-3">
          <span className={cn(
            "grid h-9 w-9 shrink-0 place-items-center rounded-full",
            done ? "bg-emerald-500/10 text-emerald-600" : FORM_ICON,
          )}>
            {done ? <CheckCircle2 className="h-5 w-5" /> : <ClipboardCheck className="h-5 w-5" />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 text-[15px] font-semibold leading-snug">{heading}</div>
              {role === "admin" && done && !keepsUpdating && (
                <span
                  className={cn(
                    "mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                    reviewed ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-blue-600/10 text-blue-700 dark:bg-blue-400/15 dark:text-blue-200",
                  )}
                  data-card-review-state
                >
                  {reviewed ? "Reviewed" : "To review"}
                </span>
              )}
            </div>
            <div className={cn("mt-0.5 text-[13px]", FORM_MUTED)}>
              {status?.liftProgress && (role==="client"||done) ? (status.liftProgress.expandable ? `${status.liftProgress.done} ${status.liftProgress.done===1?"lift":"lifts"} added` : `${status.liftProgress.done} of ${status.liftProgress.total} lifts provided`) : role === "admin"
                ? ready && (done || started)
                  ? readinessLine(ready.readiness)
                  : coachLine
                : isLoading
                  ? "Loading…"
                  : ready && (done || started)
                    ? readinessLine(ready.readiness)
                    : done
                      ? sub?.submitted_at ? `Submitted ${fmtDateTime(sub.submitted_at)}` : "Submitted"
                      : started ? "In progress" : isNutrition ? "About 3–4 minutes" : status?.isMeet ? "Not started" : "A few minutes"}
            </div>
            {(meetLineFor(ready?.facts ?? null) ?? sentMeetLine(status?.sentMeet)) && (
              <div className={cn("mt-0.5 text-[13px] font-medium", FORM_MUTED)} data-card-meet>
                Competition: {meetLineFor(ready?.facts ?? null) ?? sentMeetLine(status?.sentMeet)}
              </div>
            )}
          </div>
        </div>
        {/* The coach's note is the message's own words, right above the card (message-thread formCardSaysIt). */}
        {!isLoading && !done && role === "client" && (
          <Button
            className="mt-3 h-10 w-full bg-blue-600 font-semibold text-white hover:bg-blue-700"
            onClick={() => setOpen(true)}
          >
            {started ? "Continue" : isNutrition ? "Start nutrition update" : status?.isMeet ? "Start checklist" : "Start form"} <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        )}
        {done && role === "admin" && sub && ready && (keepsUpdating || status?.isMeet) && (
          <CriticalNeeds ready={ready} />
        )}
        {done && role === "admin" && sub && !(keepsUpdating || status?.isMeet) && (
          <SubmittedFormGlance submissionId={sub.id} formId={formId} isNutrition={isNutrition} clientId={clientId} />
        )}
        {done && role === "admin" && sub && (
          <Button
            className="mt-3 h-10 w-full bg-blue-600 font-semibold text-white hover:bg-blue-700"
            onClick={() => setViewing(true)}
            data-view-full-response
          >
            {status?.liftRequest ? "Review lifts & videos" : "View full response"} <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        )}
        {done && role === "client" && !keepsUpdating && (
          <div className="mt-3 rounded-xl bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700">
            ✓ Sent to your coach{isNutrition ? " — your new plan is on the way" : ""}
          </div>
        )}
        {done && role === "client" && keepsUpdating && (
          <Button
            className="mt-3 h-10 w-full bg-blue-600 font-semibold text-white hover:bg-blue-700"
            onClick={() => setOpen(true)}
            data-card-update
          >
            {status?.prepForm ? (status.liftRequest?"Update lifts":"Update cue profile") : ready && ready.readiness.issues.some((i) => i.kind === "need") ? "Update checklist · still to sort" : "Update checklist"} <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        )}
      </div>
      {role === "admin" && viewing && sub && (
        <Suspense fallback={null}>
          <FormResponsesSheetLazy
            formId={formId}
            title={heading}
            submissionId={sub.id}
            open
            onOpenChange={(v) => {
              if (v) return;
              setViewing(false);
              qc.invalidateQueries({ queryKey: ["chat-form-request-status", formId] });
            }}
          />
        </Suspense>
      )}
      {role === "client" && open && (
        <ClientFormSheet
          formId={formId}
          clientId={clientId}
          competitionId={competitionId}
          title={heading}
          open={open}
          onOpenChange={(v) => {
            setOpen(v);
            if (!v) {
              qc.invalidateQueries({ queryKey: ["chat-form-request-status", formId] });
              qc.invalidateQueries({ queryKey: ["form-readiness"] });
            }
          }}
        />
      )}
    </>
  );
}

const NUTRITION_FORM_ID = "b7a1f0c2-5d3e-4c8a-9f21-6e0d4a1b2c3d";

function meetLineFor(f: MeetFacts | null): string | null {
  return meetSummary(f);
}
function sentMeetLine(m: { name?: string | null; date?: string | null } | null | undefined): string | null {
  if (!m || (!m.name && !m.date)) return null;
  return meetSummary({ meetName: m.name ?? null, meetDate: m.date ?? null } as MeetFacts);
}

/** How many answers the coach's card shows before "View full response". */
const ANSWERS_PREVIEW = 3;

type ChatPlan = { status: string; error: string | null; updated_at: string | null; applied_at: string | null } | null;

/** The response viewer (Summary · Individual · Table), loaded the first time a coach opens one. */
const FormResponsesSheetLazy = lazyWithRetry(() =>
  import("@/components/forms/form-responses").then((m) => ({ default: m.FormResponsesSheet })),
);

/** A checklist kept up to date: only what's still critical, the rest is in the full response. */
function CriticalNeeds({ ready }: { ready: NonNullable<ReturnType<typeof useFormReadiness>["data"]> }) {
  const critical = ready.readiness.issues.filter((i) => i.kind !== "unconfirmed" && i.severity === "critical");
  if (!critical.length) return null;
  return (
    <p className="mt-2 text-[13px] font-medium text-rose-700 dark:text-rose-300" data-card-critical>
      Still need: {critical.map((i) => i.label).join(", ")}
    </p>
  );
}

/**
 * The coach's side of a sent form in the chat, at a glance: the competition
 * plan's approval when it's that form, the AI plan's state for a Nutrition
 * Update (opening the chat writes a plan that never got written, like the
 * Nutrition panel), else the first few answers. Every answer is one tap away
 * in the full response.
 */
function SubmittedFormGlance({
  submissionId,
  formId,
  clientId,
  isNutrition,
}: {
  submissionId: string;
  formId: string;
  clientId: string;
  isNutrition: boolean;
}) {
  const qc = useQueryClient();
  const genFn = useServerFn(generateNutritionPlanFn);
  const key = ["chat-form-answers", submissionId];
  const { data, isLoading, isError } = useQuery({
    queryKey: key,
    staleTime: 30_000,
    queryFn: async () => {
      const db = supabase as any;
      const [q, a, p, f] = await Promise.all([
        db.from("nf_questions").select("id, label, order_index, question_type").eq("form_id", formId),
        db.from("nf_answers").select("question_id, value_text, value_number, value_json").eq("submission_id", submissionId),
        isNutrition
          ? db.from("nutrition_ai_plans").select("status, error, updated_at, applied_at").eq("submission_id", submissionId).maybeSingle()
          : Promise.resolve({ data: null }),
        db.from("nf_forms").select("form_type").eq("id", formId).maybeSingle(),
      ]);
      if (q.error) throw q.error;
      if (a.error) throw a.error;
      // its photos and videos, playable right in the card (form-media.tsx)
      const files = await db.from("nf_files").select("id, question_id, storage_path, original_name, mime_type, created_at").eq("submission_id", submissionId);
      const labels = new Map(((q.data ?? []) as FormQuestionRow[]).map((x) => [x.id, x.label]));
      return {
        media: formFileItems((files.data ?? []) as any[], (id) => labels.get(id) ?? "Upload"),
        rows: answeredQuestions((q.data ?? []) as FormQuestionRow[], (a.data ?? []) as FormAnswerRow[]),
        plan: (p.data ?? null) as ChatPlan,
        competition: f.data?.form_type === "competition_strategy",
      };
    },
    refetchInterval: (query) => {
      const plan = (query.state.data as { plan: ChatPlan } | undefined)?.plan;
      return isNutrition && (!plan || plan.status === "pending" || plan.status === "generating") ? 5000 : false;
    },
  });

  const plan = data?.plan ?? null;
  // Sent, but no plan being written (or one that stalled): write it now, once.
  const kicked = useRef(false);
  useEffect(() => {
    if (!isNutrition || !data || kicked.current || !planMissing(plan)) return;
    kicked.current = true;
    void genFn({ data: { submissionId } })
      .catch(() => {})
      .finally(() => qc.invalidateQueries({ queryKey: key }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNutrition, data, plan?.status, plan?.updated_at, submissionId]);

  const rows = data?.rows ?? [];
  const planLine = !isNutrition
    ? null
    : !plan || plan.status === "pending" || plan.status === "generating"
      ? { text: "Writing the targets and meal plan…", tone: "busy" as const }
      : plan.status === "error"
        ? { text: "The plan didn't finish. Open it to try again.", tone: "error" as const }
        : plan.applied_at
          ? { text: "Plan applied to their targets", tone: "done" as const }
          : { text: "Targets and meal plan are ready to review", tone: "done" as const };

  if (isLoading) {
    return (
      <div className={cn("mt-2 flex items-center gap-2 text-[13px]", FORM_MUTED)}>
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading answers…
      </div>
    );
  }
  if (isError) return <div className={cn("mt-2 text-[13px]", FORM_MUTED)}>Couldn't load the answers here. Open the full response.</div>;

  return (
    <div className="mt-2 space-y-2" data-card-glance>
      {data?.competition ? (
        <CompetitionPlanSummary submissionId={submissionId} formId={formId} compact />
      ) : planLine ? (
        <a
          href={`/admin/clients/${clientId}?tab=nutrition`}
          className={cn(
            "flex items-center gap-2 border-t border-blue-200/70 pt-2 text-[13px] font-medium dark:border-blue-400/15",
            planLine.tone === "busy" && "text-amber-800 dark:text-amber-200",
            planLine.tone === "error" && "text-rose-700 dark:text-rose-200",
            planLine.tone === "done" && "text-emerald-700 dark:text-emerald-300",
          )}
          data-card-plan
        >
          {planLine.tone === "busy" ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          ) : planLine.tone === "error" ? (
            <Flag className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="min-w-0 flex-1">{planLine.text}</span>
          {planLine.tone !== "busy" && <ChevronRight className="h-4 w-4 shrink-0" />}
        </a>
      ) : rows.length === 0 ? (
        data?.media?.length ? null : <div className={cn("text-[13px]", FORM_MUTED)}>No answers were filled in.</div>
      ) : (
        <dl className="divide-y divide-blue-200/70 border-t border-blue-200/70 dark:divide-blue-400/15 dark:border-blue-400/15" data-card-answers>
          {rows.slice(0, ANSWERS_PREVIEW).map((r) => (
            <div key={r.id} className="py-1.5">
              <dt className={cn("text-[12px] leading-snug", FORM_MUTED)}>{r.label}</dt>
              <dd className="line-clamp-2 break-words text-[14px] font-medium leading-snug">{r.value}</dd>
            </div>
          ))}
          {rows.length > ANSWERS_PREVIEW && (
            <p className={cn("pt-1.5 text-[12px]", FORM_MUTED)}>+{rows.length - ANSWERS_PREVIEW} more in the full response</p>
          )}
        </dl>
      )}
      {!data?.competition && !planLine && (data?.media?.length ?? 0) > 0 && <FormMediaStrip items={data?.media ?? []} compact />}
    </div>
  );
}
