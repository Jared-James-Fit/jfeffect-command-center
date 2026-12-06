/**
 * The Nutrition Update Request's server side: reading a submission's answers
 * and the client's basics, and writing the AI targets and meal plan
 * (runPlan / startNutritionPlan). Server only: the form's submit
 * (notifyAppEventFn) and the coach's panel (nutrition-ai-plans.functions.ts)
 * both come through here.
 */
import {
  MEAL_PLAN_PROMPT,
  NUTRITION_REQUEST_FORM_ID,
  REVISE_TARGETS_PROMPT,
  TARGETS_PROMPT,
  cleanAiText,
  mealPlanUserPrompt,
  mealPrepFixPrompt,
  reviseMealPlanUserPrompt,
  reviseTargetsUserPrompt,
  revisionLooksRight,
  targetsUserPrompt,
  type ClientBasics,
  type QA,
  type WorkoutMealsMode,
} from "@/lib/nutrition-ai-prompts.server";
import { phaseFromText } from "@/lib/nutrition-cardio";
import { hardToFindFoods, introducedHardToFind, planMenus, prepDrift } from "@/lib/nutrition-targets/plan-foods";
import { withHonestTotals } from "@/lib/nutrition-targets/plan-coverage";
import { mealFoodLine, mealsOffTheirFoods } from "@/lib/nutrition-targets/food-values";
import { foodNotes, foodNotesForAi, type FoodNotes } from "@/lib/nutrition-targets/food-notes";
import { allergenConflicts, buildFoodHistory, foodHistoryForAi, introducedAllergens, knownRestrictions, liveAllergens, type FoodHistory } from "@/lib/nutrition-targets/food-history";
import { configuredHighWeekday } from "@/lib/client-nutrition-day";
import { healthProfileForAi, type HealthProfile } from "@/lib/health/health-profile";
import { healthProfileFromRecords, loadHealthRecords, profileItemsForFood } from "@/lib/health/health-load";
import { adviseSupplements, supplementsForAi, type SupplementAdvice, type SupplementInput } from "@/lib/nutrition-targets/supplements";
import { checkinFlags, supplementInput, type CheckinFlags, type MeetInfo } from "@/lib/nutrition-targets/supplement-input";
import { ModelsExhausted, OPENAI_CREDITS_HINT, WaitingForModel, stagedCall, type CallState } from "@/lib/ai/staged-call.server";
import { bodyweightAnswerKg, parseAiTargets, planTotalsIssues, safetyNotes, weeklyAverageKcal, withoutCoachNotes, type DayTargets } from "@/lib/nutrition-targets/nutrition-intel";
import { calcAge, formatHeight, type HeightUnit } from "@/lib/basic-info";
import { sexLabel } from "@/lib/athlete-sex";
import { summarizeTrainingTimes, type TrainingPattern } from "@/lib/nutrition-targets/training-pattern";
import { resolveTiming } from "@/lib/analytics/training-time";
import { programContextText } from "@/lib/program-context";
import { formAnswerText as answerValue } from "@/lib/form-answer-text";
import { answerFor } from "@/lib/nutrition-ai-prompts.server";
import { currentCardioText } from "@/lib/nutrition-cardio-sync";
import {
  pickPreviousPlan,
  planResults,
  previousMealsText,
  previousPlanText,
  type PreviousPlan,
} from "@/lib/nutrition-history";

export async function loadQAs(sb: any, submissionId: string): Promise<{ sub: any; qas: QA[] }> {
  const { data: sub, error } = await sb
    .from("nf_submissions")
    .select("id, form_id, client_id, status, submitted_at, client:client_id(id, full_name, user_id)")
    .eq("id", submissionId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!sub) throw new Error("Submission not found");
  const [{ data: questions }, { data: answers }] = await Promise.all([
    sb.from("nf_questions").select("id, label, order_index, question_type").eq("form_id", sub.form_id).order("order_index"),
    sb.from("nf_answers").select("question_id, value_text, value_number, value_json").eq("submission_id", submissionId),
  ]);
  const byQ = new Map<string, any>((answers ?? []).map((a: any) => [a.question_id, a]));
  const qas: QA[] = (questions ?? [])
    .filter((q: any) => q.question_type !== "file" && q.question_type !== "video")
    .map((q: any) => ({ label: q.label, value: byQ.has(q.id) ? answerValue(byQ.get(q.id)) : "" }));
  return { sub, qas };
}

/** Name, sex, age and height from the client profile, for the AI and the coach's copy. */
export async function loadClientBasics(
  sb: any,
  clientId: string,
): Promise<ClientBasics> {
  const { data: c } = await sb
    .from("clients")
    .select("full_name, sex, date_of_birth, height_cm, preferred_height_unit")
    .eq("id", clientId)
    .maybeSingle();
  const sex = c?.sex === "male" || c?.sex === "female" ? sexLabel(c.sex) : null;
  return {
    name: c?.full_name ?? "Client",
    sex,
    age: calcAge(c?.date_of_birth ?? null),
    height:
      c?.height_cm != null
        ? formatHeight(Number(c.height_cm), (c.preferred_height_unit as HeightUnit) ?? "imperial")
        : null,
  };
}

/** When the client actually trains, from their logged workouts (last 8 weeks). */
export async function loadTrainingPattern(sb: any, clientId: string): Promise<TrainingPattern | null> {
  const since = new Date(Date.now() - 56 * 86_400_000).toISOString();
  const [{ data: client }, { data: rows }] = await Promise.all([
    sb.from("clients").select("timezone").eq("id", clientId).maybeSingle(),
    sb
      .from("pl_day_completions")
      .select("started_at, training_started_at, completed_at, actual_duration_min, logged_sets_count")
      .eq("client_id", clientId)
      .gte("completed_at", since)
      .order("completed_at", { ascending: false })
      .limit(200),
  ]);
  // Same rules as Analytics → Training Time: a confirmed start wins, and a
  // workout typed in after the gym says nothing about when they train.
  const starts = (rows ?? []).map((r: any) => {
    const t = resolveTiming({
      startedAt: r.started_at,
      trainingStartedAt: r.training_started_at ?? null,
      completedAt: r.completed_at,
      durationMin: r.actual_duration_min,
      loggedSets: r.logged_sets_count,
    });
    return t && t.source !== "suspect" ? t.start : null;
  });
  return summarizeTrainingTimes(starts, client?.timezone || "UTC");
}

const LB = 2.2046226;

/**
 * The plan the client was on when they sent this update (the latest one made
 * before it), and how it went: bodyweight trend, weekly check-in adherence
 * and flags. Null for a first plan.
 */
export async function loadPreviousPlan(sb: any, sub: { id: string; client_id: string; submitted_at?: string | null }, qas: QA[]): Promise<PreviousPlan | null> {
  const before = sub.submitted_at ?? new Date().toISOString();
  const { data: targets } = await sb
    .from("nutrition_targets")
    .select("id, phase, custom_phase, goal, custom_goal, start_date, created_at, nutrition_target_days(day_label, calories, protein, carbs, fats, fibre, notes, sort_order)")
    .eq("client_id", sub.client_id)
    .lt("created_at", before)
    .order("created_at", { ascending: false })
    .limit(5);
  const t = pickPreviousPlan(
    ((targets ?? []) as any[]).map((x) => ({ ...x, days: x.nutrition_target_days ?? [] })),
    before,
  );
  if (!t) return null;

  const start = String(t.start_date ?? t.created_at).slice(0, 10);
  const end = before.slice(0, 10);
  const [{ data: client }, { data: prevSubs }] = await Promise.all([
    sb.from("clients").select("user_id, preferred_weight_unit, timezone, committed_training_days, preferred_high_days").eq("id", sub.client_id).maybeSingle(),
    sb
      .from("nf_submissions")
      .select("id, submitted_at")
      .eq("form_id", NUTRITION_REQUEST_FORM_ID)
      .eq("client_id", sub.client_id)
      .neq("id", sub.id)
      .lt("submitted_at", before)
      .order("submitted_at", { ascending: false })
      .limit(1),
  ]);
  const unit: "lb" | "kg" = client?.preferred_weight_unit === "kg" ? "kg" : "lb";
  // Log Food keeps a client's entries on their member row (made the first time they log).
  const { data: member } = client?.user_id
    ? await sb.from("app_members").select("id").eq("user_id", client.user_id).maybeSingle()
    : { data: null };
  const [{ data: weights }, { data: checkins }, { data: food }] = await Promise.all([
    client?.user_id
      ? sb
          .from("progress_bodyweight")
          .select("logged_date, weight_value, weight_unit")
          .eq("user_id", client.user_id)
          .gte("logged_date", start)
          .lte("logged_date", end)
      : Promise.resolve({ data: [] }),
    sb
      .from("messenger_checkins")
      .select("answers")
      .eq("client_id", sub.client_id)
      .eq("task_type", "weekly_checkin")
      .eq("status", "completed")
      .gte("submitted_at", `${start}T00:00:00Z`)
      .lt("submitted_at", before),
    member?.id
      ? sb
          .from("member_meal_logs")
          .select("logged_at, calories, protein_g, carbs_g, fat_g")
          .eq("member_id", member.id)
          .gte("logged_at", `${start}T00:00:00Z`)
          .lt("logged_at", before)
          .limit(5000)
      : Promise.resolve({ data: [] }),
  ]);

  // Fallback trend: the last Nutrition Update's bodyweight answer vs this one.
  let formFallback: { fromKg: number; toKg: number; days: number } | null = null;
  const prev = (prevSubs ?? [])[0];
  const nowKg = bodyweightAnswerKg(answerFor(qas, "bodyweight"));
  if (prev?.submitted_at && nowKg) {
    const { qas: prevQas } = await loadQAs(sb, prev.id).catch(() => ({ qas: [] as QA[] }));
    const fromKg = bodyweightAnswerKg(answerFor(prevQas, "bodyweight"));
    const days = (Date.parse(before) - Date.parse(prev.submitted_at)) / 86_400_000;
    if (fromKg) formFallback = { fromKg, toKg: nowKg, days };
  }

  const days = ((t as any).days as any[])
    .slice()
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((d) => ({
      label: String(d.day_label ?? "Day"),
      calories: d.calories ?? null,
      protein: d.protein ?? null,
      carbs: d.carbs ?? null,
      fats: d.fats ?? null,
      fibre: d.fibre ?? null,
      meals: d.notes ?? null,
    }));
  const weeksOn = Math.round(((Date.parse(before) - Date.parse(`${start}T00:00:00Z`)) / (7 * 86_400_000)) * 10) / 10;
  return {
    target_id: (t as any).id,
    phase: (t as any).phase === "Custom" ? (t as any).custom_phase ?? "Custom" : (t as any).phase ?? null,
    goal: (t as any).goal === "Custom" ? (t as any).custom_goal ?? null : (t as any).goal ?? null,
    start_date: start,
    weeks_on: weeksOn >= 0 ? weeksOn : null,
    days,
    results: planResults({
      start,
      end,
      unit,
      weights: ((weights ?? []) as any[]).map((w) => ({
        date: String(w.logged_date),
        kg: String(w.weight_unit ?? "").toLowerCase().startsWith("lb") ? Number(w.weight_value) / LB : Number(w.weight_value),
      })),
      checkins: ((checkins ?? []) as any[]).map((c) => ({ answers: c.answers ?? null })),
      formFallback,
      food: ((food ?? []) as any[]).map((f) => ({ at: String(f.logged_at), kcal: f.calories, protein: f.protein_g, carbs: f.carbs_g, fat: f.fat_g })),
      tz: client?.timezone || "America/Winnipeg",
      planKcal: weeklyAverageKcal(
        days,
        ((client?.committed_training_days ?? []) as string[]).filter(Boolean),
        configuredHighWeekday(client?.preferred_high_days ?? null).weekday,
      ),
    }),
  };
}

/** The client's cardio targets (all statuses; the cardio helpers skip archived ones). */
export async function loadCardioRows(sb: any, clientId: string): Promise<any[]> {
  const { data } = await sb
    .from("cardio_targets")
    // every column: a session the Cardio tab published (plan_version_id) tells the AI the cardio is the coach's to change
    .select("*")
    .eq("client_id", clientId);
  return (data ?? []) as any[];
}

/** The days the client trains (their committed schedule), for the cardio the AI writes. */
export async function loadTrainingDays(sb: any, clientId: string): Promise<string[]> {
  const { data } = await sb.from("clients").select("committed_training_days").eq("id", clientId).maybeSingle();
  return ((data?.committed_training_days ?? []) as string[]).filter(Boolean);
}

async function coachSettings(sb: any, clientId: string): Promise<{ phase: string | null; workoutMeals: WorkoutMealsMode | null }> {
  const { data } = await sb
    .from("nf_assignments")
    .select("settings")
    .eq("form_id", NUTRITION_REQUEST_FORM_ID)
    .eq("client_id", clientId)
    .maybeSingle();
  const st = (data?.settings as any) ?? {};
  return { phase: st.phase ?? null, workoutMeals: st.workout_meals ?? null };
}

/**
 * A run in flight (`nutrition_ai_plans.progress`): the prompts, built once (the
 * targets prompt reads the athlete's whole history), the answers it already has
 * and the OpenAI call it's waiting on (stagedCall).
 */
type PlanProgress = CallState & {
  kind: "plan" | "update";
  targetsPrompt?: string;
  /** What the meal plan prompt needs once the targets are in. */
  meals?: { qas: QA[]; phase: string | null; workoutMeals: WorkoutMealsMode; history: TrainingPattern | null; previousMeals: string; foodNotes?: string | null; foodRestrictions?: string | null; foodAllergens?: string[]; supplementInput?: SupplementInput };
};

export async function runPlan(
  sb: any,
  submissionId: string,
  phaseOverride?: string | null,
  notifyStaff = false,
  workoutMealsOverride?: WorkoutMealsMode | null,
) {
  // The row goes in first, so the coach's panel shows it building, and
  // anything that goes wrong after this (a lookup, the AI) is on the row as
  // the error instead of leaving no trace.
  const startedAt = new Date().toISOString();
  const { data: subRow } = await sb.from("nf_submissions").select("client_id").eq("id", submissionId).maybeSingle();
  if (!subRow) throw new Error("Submission not found");
  const { data: current } = await sb.from("nutrition_ai_plans").select("progress").eq("submission_id", submissionId).maybeSingle();
  const { error: rowError } = await sb.from("nutrition_ai_plans").upsert(
    { submission_id: submissionId, client_id: subRow.client_id, status: "generating", error: null, updated_at: startedAt },
    { onConflict: "submission_id" },
  );
  if (rowError) throw new Error(rowError.message);
  // A run already in flight carries on where the last request stopped.
  const progress: PlanProgress = current?.progress?.kind === "plan" ? current.progress : { kind: "plan", calls: {}, pending: {} };
  const save = async () => {
    await sb.from("nutrition_ai_plans").update({ progress }).eq("submission_id", submissionId);
  };
  try {
    if (!progress.targetsPrompt || !progress.meals) {
      const { sub, qas } = await loadQAs(sb, submissionId);
      const { loadProgramContext } = await import("@/lib/program-context.server");
      // The plan they were on, snapshotted the first time so a regenerate after
      // it was replaced or deleted still sees it.
      const { data: planRow } = await sb.from("nutrition_ai_plans").select("previous_plan").eq("submission_id", submissionId).maybeSingle();
      let previous = (planRow?.previous_plan ?? null) as PreviousPlan | null;
      if (!previous) {
        previous = await loadPreviousPlan(sb, sub, qas).catch(() => null);
        if (previous) await sb.from("nutrition_ai_plans").update({ previous_plan: previous }).eq("submission_id", submissionId);
      }
      const [coach, basics, history, program, cardioRows, trainingDays, athlete, food, meet, weight, forms] = await Promise.all([
        coachSettings(sb, sub.client_id),
        loadClientBasics(sb, sub.client_id),
        // Never let a history lookup block the plan.
        loadTrainingPattern(sb, sub.client_id).catch(() => null),
        // Which block / week they're in, so fuel matches training demand.
        loadProgramContext(sb, sub.client_id),
        // Their cardio now: the AI adjusts it with the calories.
        loadCardioRows(sb, sub.client_id),
        loadTrainingDays(sb, sub.client_id).catch(() => [] as string[]),
        // Their records as Program Intelligence reads them (never blocks the plan).
        loadNutritionAthlete(sb, sub.client_id),
        // Their food on file across the whole account: allergies, diets and health said on any
        // Nutrition Update, Goals & Setup, the coach's notes, past changes and plans (never blocks the plan).
        loadFoodContext(sb, sub.client_id),
        // powerlifter / next meet and its weight class, for the supplement advice
        loadMeetInfo(sb, sub.client_id),
        // the weight-management read (trajectory, the goal's pace, cardio, water, digestion), never blocking the plan
        loadWeightText(sb, sub.client_id),
        import("@/lib/client-intel/form-context.server").then((m) => m.completedFormContextText(sb, sub.client_id, { focus: "nutrition", primarySubmissionId: submissionId })).catch(() => null),
      ]);
      const selected = phaseOverride ?? coach.phase;
      const workoutMeals = workoutMealsOverride ?? coach.workoutMeals ?? "auto";
      const goalAnswer = qas.find((q) => /^goal$/i.test(q.label.trim()))?.value ?? "";
      const phase = selected ?? phaseFromText(goalAnswer);
      await sb.from("nutrition_ai_plans").update({ phase, workout_meals: workoutMeals }).eq("submission_id", submissionId);
      // Supplements are decided in code from their record (supplements.ts); the targets AI reads them
      // so its reasoning agrees, and they're decided again with the meal plan's foods once it's written.
      const supplementIn = supplementInput({
        health: food.health,
        history: food.history,
        sex: basics.sex,
        age: basics.age,
        weightKg: bodyweightAnswerKg(answerFor(qas, "bodyweight")),
        lifts: !!program || trainingDays.length > 0,
        meet,
        flags: food.flags,
      });
      progress.targetsPrompt = targetsUserPrompt(basics, qas, selected, programContextText(program, { readout: false }), previousPlanText(previous), currentCardioText(cardioRows, { trainingDays }), {
        athlete: [athlete?.text, weight, forms].filter(Boolean).join("\n\n") || null,
        safety: safetyNotes([...qas, ...healthQAs(food.health)]),
        foodNotes: food.text,
        supplements: supplementsForAi(adviseSupplements(supplementIn)),
      });
      progress.meals = { qas, phase, workoutMeals, history, previousMeals: previousMealsText(previous), foodNotes: food.text, foodRestrictions: food.restrictions, foodAllergens: food.allergens, supplementInput: supplementIn };
      await save();
    }

    // The targets are the coaching decision (the strong tier); the meal plan is writing to them.
    const t = await nutritionCall(sb, progress, save, "nutrition", "targets", TARGETS_PROMPT, progress.targetsPrompt, subRow.client_id);
    const targetsText = cleanAiText(t.text);
    const mi = progress.meals;
    // The meal plan is the client's: the targets' COACH NOTES (reasoning, health flags) stay out of it.
    const mealPrompt = mealPlanUserPrompt(mi.qas, withoutCoachNotes(targetsText) ?? "", mi.phase ?? phaseFromText(targetsText.match(/^Goal:\s*(.+)$/m)?.[1]), mi.workoutMeals, mi.history, mi.previousMeals, mi.foodNotes, mi.foodRestrictions);
    const m = await nutritionCall(sb, progress, save, "nutrition_write", "meals", MEAL_PLAN_PROMPT, mealPrompt, subRow.client_id);
    let mealPlanText = await withPrepFix(
      cleanAiText(m.text),
      mealPrompt,
      // each round its own key, so a resumed run reuses the answers it already has
      (prompt, round) => nutritionCall(sb, progress, save, "nutrition_write", round ? `fix${round + 1}` : "fix", MEAL_PLAN_PROMPT, prompt, subRow.client_id).then((r) => r.text),
      parseAiTargets(targetsText),
      2,
      // a food the coach's notes name is theirs to use
      mi.foodNotes ? [...mi.qas, { label: "Coach's food notes", value: mi.foodNotes }] : mi.qas,
      mi.foodAllergens ?? [],
    );
    // every Daily Total is the sum of its meals as written: the text can never claim what the meals don't give
    mealPlanText = withHonestTotals(mealPlanText);
    const modelId = `targets ${t.model} · meals ${m.model}`;
    // The supplements, now with the plan's own foods (fish, whey) and its calories.
    const supplements = mi.supplementInput ? adviseSupplements({ ...mi.supplementInput, foods: [mealPlanText, mi.supplementInput.foods].filter(Boolean).join("\n"), planGiven: !!mealPlanText.trim(), kcal: averageKcal(targetsText) }) : null;

    await sb.from("nutrition_ai_plans").update({
      status: "ready",
      targets_text: targetsText,
      meal_plan_text: mealPlanText,
      supplements,
      model: modelId,
      progress: null,
      generated_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("submission_id", submissionId);
    if (notifyStaff) {
      const { notifyAppEvent } = await import("@/lib/push/app-events.server");
      await notifyAppEvent(sb, "nutrition_plan_ready", { clientId: subRow.client_id, sourceId: submissionId });
    }
    return { status: "ready" as const };
  } catch (e: any) {
    // Still thinking: back in line (which calls the hook again), carrying on from `progress`.
    if (e instanceof WaitingForModel) {
      await sb.from("nutrition_ai_plans").update({ status: "pending", updated_at: new Date().toISOString() }).eq("submission_id", submissionId);
      return { status: "pending" as const };
    }
    await sb.from("nutrition_ai_plans").update({
      status: "error",
      error: String(e?.message ?? e).slice(0, 500),
      progress: null,
      updated_at: new Date().toISOString(),
    }).eq("submission_id", submissionId);
    return { status: "error" as const, error: String(e?.message ?? e) };
  }
}

/**
 * A written plan is checked in code, not trusted to the model: main meals that
 * aren't one container at the same grams, or a weighed food at different
 * amounts between meals or day types (prepDrift), a hard-to-find food the
 * client didn't ask for (hardToFindFoods: cassava for an AIP client when
 * sweet potatoes fit), a menu whose
 * Daily Total is off its targets or whose meals don't add up to it
 * (planTotalsIssues, which reads the meals themselves, never only the
 * Daily Total), or a meal whose macros aren't what its foods give
 * (mealsOffTheirFoods). Each draft is judged with its Daily Totals written
 * from its meals (withHonestTotals), so a model's arithmetic is never a round.
 * One that fails gets a targeted fix (two rounds at most), each kept only when it
 * still reads as the same plan (same menus, a Daily Total) with fewer
 * problems. A failed fix never costs the plan already written. Exported for tests.
 */
export async function withPrepFix(
  draft: string,
  userPrompt: string,
  ask: (prompt: string, round: number) => Promise<string>,
  targets: DayTargets[] = [],
  rounds = 2,
  answers: QA[] = [],
  /** liveAllergens(): the allergens on file across their whole account. */
  allergens: string[] = [],
): Promise<string> {
  const issues = (draftText: string) => {
    // the Daily Totals are the code's to write (withHonestTotals, after this loop), so a model's
    // arithmetic never costs a round: what goes back is what only the model can fix
    const text = withHonestTotals(draftText);
    const menus = planMenus(text);
    return {
      drift: prepDrift(menus),
      totals: targets.length ? planTotalsIssues(text, targets) : [],
      shelf: hardToFindFoods(menus, answers),
      allergy: allergenConflicts(menus, allergens),
      // a meal whose Approximate macros aren't what its foods give (food-values.ts: the plain staples only)
      macros: menus.flatMap((m) => mealsOffTheirFoods(m.notes).map((c) => `${m.label} ${mealFoodLine(c)}`)),
    };
  };
  // an allergen on file comes first, then prep and shelf staples: a fix that gets those right but leaves a total a little off still wins
  const count = (x: ReturnType<typeof issues>) => x.allergy.length * 10 + x.drift.length * 3 + x.shelf.length * 3 + x.totals.length + x.macros.length;
  let current = draft;
  for (let round = 0; round < rounds; round++) {
    const before = issues(current);
    if (!count(before)) break;
    const fixed = cleanAiText(
      await ask(mealPrepFixPrompt(userPrompt, current, before.drift, before.totals, before.shelf, before.allergy, before.macros), round).catch((e) => {
        // still thinking: the run carries on next request; any other failure keeps the draft
        if (e instanceof WaitingForModel) throw e;
        return "";
      }),
    );
    if (!fixed || !revisionLooksRight("meals", current, fixed)) break;
    if (planMenus(fixed).length !== planMenus(current).length) break;
    const after = issues(fixed);
    if (after.allergy.length > before.allergy.length || after.drift.length > before.drift.length || after.shelf.length > before.shelf.length || count(after) >= count(before)) break;
    current = fixed;
  }
  return current;
}

/**
 * A coach's change (Change something, Change it with AI) wins, but what the
 * AI brought in on its own doesn't: a hard-to-find food or a food carrying an
 * allergen on file that wasn't in the plan before and that neither the
 * coach's words nor the client's answers named (`introducedHardToFind`,
 * `introducedAllergens`) goes back once. Kept only when it reads as the same
 * plan with fewer of them; a failed fix never costs the change. Exported for tests.
 */
export async function withShelfFix(
  before: string,
  draft: string,
  userPrompt: string,
  ask: (prompt: string) => Promise<string>,
  said: Array<{ value?: string | null }>,
  /** liveAllergens(): the allergens on file across their whole account. */
  allergens: string[] = [],
): Promise<string> {
  const found = (text: string) => ({
    shelf: introducedHardToFind(planMenus(before), planMenus(text), said),
    allergy: introducedAllergens(planMenus(before), planMenus(text), allergens, said),
  });
  const first = found(draft);
  if (!first.shelf.length && !first.allergy.length) return draft;
  const fixed = cleanAiText(
    await ask(mealPrepFixPrompt(userPrompt, draft, [], [], first.shelf, first.allergy)).catch((e) => {
      if (e instanceof WaitingForModel) throw e;
      return "";
    }),
  );
  if (!fixed || !revisionLooksRight("meals", draft, fixed)) return draft;
  if (planMenus(fixed).length !== planMenus(draft).length) return draft;
  const after = found(fixed);
  if (after.allergy.length > first.allergy.length) return draft;
  return after.shelf.length + after.allergy.length < first.shelf.length + first.allergy.length ? fixed : draft;
}

/* ------------------------------------------------------------------------ */
/* Which model answers                                                       */

/** How long one request polls an OpenAI background call before handing back (like the generator's). */
export const nutritionPollConfig = { ms: 45_000, every: 4000 };
/** A background call that hasn't answered by now is given up on (and the next model tried). */
const BACKGROUND_LIMIT_MS = 20 * 60_000;
/** A gateway model (only when an admin override names one) is waited on in the request. */
const SYNC_TIMEOUT_MS = 240_000;

/**
 * One nutrition call, routed like the training AI (src/lib/ai/routing.ts: "nutrition" for the
 * targets, the strong tier only; "nutrition_write" for meal plans and updates; an admin override
 * in app_settings.ai_routes wins), on the OpenAI key in background mode: the answer, or the call
 * it's waiting on, is kept in `state` under `key` (stagedCall), so a request never waits more
 * than ~45 s and a resumed run never asks twice. Throws WaitingForModel while it thinks.
 */
export async function nutritionCall(
  sb: any,
  state: CallState,
  save: () => Promise<void>,
  task: "nutrition" | "nutrition_write",
  key: string,
  system: string,
  prompt: string,
  clientId: string,
): Promise<{ text: string; model: string }> {
  const { resolveRoute } = await import("@/lib/ai/routing");
  const { data } = await sb.from("app_settings").select("value").eq("key", "ai_routes").maybeSingle();
  let override: any = null;
  try {
    override = data?.value ? JSON.parse(data.value) : null;
  } catch {
    override = null;
  }
  // OpenAI key only: an override naming a `gateway:` model never spends Lovable credits
  const route = resolveRoute(task, override, { openaiOnly: true });
  try {
    return await stagedCall({
      state,
      key,
      route,
      scope: { clientId },
      req: { system, prompt, effort: route.effort, maxOutputTokens: route.maxOutputTokens, temperature: 0.3 },
      save,
      poll: nutritionPollConfig,
      backgroundLimitMs: BACKGROUND_LIMIT_MS,
      syncTimeoutMs: SYNC_TIMEOUT_MS,
    });
  } catch (e) {
    if (!(e instanceof ModelsExhausted)) throw e;
    throw new Error(
      (route.strongOnly
        ? `The coaching model didn't answer (tried ${e.tried.join(", ")}). Nutrition targets aren't handed to a weaker model; Regenerate in a few minutes.`
        : `No model answered (tried ${e.tried.join(", ")}). Try again in a few minutes.`) + (e.noOpenAiCredits ? OPENAI_CREDITS_HINT : ""),
    );
  }
}

export type FoodContext = {
  /** What every nutrition AI path reads: the coach's food notes and the client's whole food history. */
  text: string | null;
  /** Allergies and medical diets on file, for the meal plan's allergy line and the free meal. */
  restrictions: string | null;
  /** The allergens a plan must never hold (liveAllergens), checked in code on every written plan. */
  allergens: string[];
  history: FoodHistory;
  /** What they say now (their latest Nutrition Update, Goals & Setup, the coach's notes). */
  current: FoodNotes;
  /** When their latest Nutrition Update was sent. */
  latestAt: string | null;
  unit: "lb" | "kg";
  /** Their health profile (health-profile.ts): injuries, conditions, medications, supplements, drug-tested, budget. */
  health: HealthProfile;
  /** Their last weekly check-ins' sleep / digestion / energy flags (for the supplement advice). */
  flags: CheckinFlags;
};

const EMPTY_HISTORY: FoodHistory = { allergies: [], diets: [], health: [], changes: [], preferences: [], plans: [], updates: 0 };

/**
 * A client's food on file, across their whole account (food-history.ts): every
 * Nutrition Update they sent, Goals & Setup, the coach's nutrition notes
 * (client_file_notes, topic 'nutrition'), the coach's past AI changes, every
 * plan with how it went, and what the coach marked as no longer applying.
 * One read for the coach's Food & diet card and for every nutrition AI path,
 * so they always agree. Never blocks a plan: anything unreadable is left out.
 */
export async function loadFoodContext(sb: any, clientId: string, today = new Date().toISOString().slice(0, 10)): Promise<FoodContext> {
  const ok = <T,>(r: { data: T | null; error?: unknown } | null | undefined, fallback: T): T => (r && !r.error && r.data != null ? r.data : fallback);
  try {
    const [clientR, subsR, questionsR, goalsR, notesR, plansR, checkinsR, editsR, dismissedR, healthRec] = await Promise.all([
      sb.from("clients").select("user_id, preferred_weight_unit, committed_training_days, preferred_high_days").eq("id", clientId).maybeSingle(),
      sb
        .from("nf_submissions")
        .select("id, submitted_at")
        .eq("client_id", clientId)
        .eq("form_id", NUTRITION_REQUEST_FORM_ID)
        .neq("status", "in_progress")
        .not("submitted_at", "is", null)
        .order("submitted_at", { ascending: true })
        .limit(200),
      sb.from("nf_questions").select("id, label, question_type, order_index").eq("form_id", NUTRITION_REQUEST_FORM_ID).order("order_index"),
      sb
        .from("client_goals_setup")
        .select("nutrition_goal, nutrition_preference, food_restrictions_has, food_restrictions_details, food_dislikes, nutrition_challenges, cooking_skill, updated_at")
        .eq("client_id", clientId)
        .maybeSingle(),
      sb
        .from("client_file_notes")
        .select("title, body, created_at, updated_at")
        .eq("client_id", clientId)
        .eq("topic", "nutrition")
        .is("archived_at", null)
        .order("pinned", { ascending: false })
        .order("updated_at", { ascending: false })
        .limit(50),
      sb
        .from("nutrition_targets")
        .select("id, start_date, end_date, status, phase, custom_phase, nutrition_target_days(day_label, calories)")
        .eq("client_id", clientId)
        .order("start_date", { ascending: false })
        .limit(100),
      sb
        .from("messenger_checkins")
        .select("submitted_at, answers")
        .eq("client_id", clientId)
        .eq("task_type", "weekly_checkin")
        .eq("status", "completed")
        .order("submitted_at", { ascending: false })
        .limit(500),
      sb.from("nutrition_plan_edits").select("instructions, applied_at").eq("client_id", clientId).eq("status", "applied").limit(200),
      sb.from("client_food_history_dismissals").select("kind, key, created_at").eq("client_id", clientId),
      // injuries, conditions, medications and supplements the coach or client added, the coach's settings, pain after workouts
      loadHealthRecords(sb, clientId, { today }),
    ]);
    const client = ok<any>(clientR, null);
    const subs = ok<any[]>(subsR, []);
    const questions = ok<any[]>(questionsR, []).filter((q) => q.question_type !== "file" && q.question_type !== "video");
    const ids = subs.map((s) => s.id);

    const answers: any[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const r = await sb.from("nf_answers").select("submission_id, question_id, value_text, value_number, value_json").in("submission_id", ids.slice(i, i + 100));
      answers.push(...ok<any[]>(r, []));
    }
    const updates = subs.map((s) => {
      const mine = new Map(answers.filter((a) => a.submission_id === s.id).map((a) => [a.question_id, a]));
      return { at: String(s.submitted_at), answers: questions.map((q) => ({ label: q.label, value: mine.has(q.id) ? answerValue(mine.get(q.id)) : "" })) as QA[] };
    });

    // the coach's past "Change something" updates on these requests
    const revisions = ids.length ? ok<any[]>(await sb.from("nutrition_ai_plans").select("revisions").in("submission_id", ids), []) : [];
    const coachChanges = [
      ...revisions.flatMap((r) => ((r.revisions ?? []) as Array<{ at: string; instructions: string }>).map((x) => ({ at: x.at, text: x.instructions }))),
      ...ok<any[]>(editsR, []).filter((e) => e.applied_at).map((e) => ({ at: e.applied_at, text: e.instructions })),
    ];

    const weights = client?.user_id
      ? ok<any[]>(
          await sb
            .from("progress_bodyweight")
            .select("logged_date, weight_value, weight_unit")
            .eq("user_id", client.user_id)
            .order("logged_date", { ascending: false })
            .limit(1500),
          [],
        ).map((w) => ({
          date: String(w.logged_date),
          kg: String(w.weight_unit ?? "").toLowerCase().startsWith("lb") ? Number(w.weight_value) / LB : Number(w.weight_value),
        }))
      : [];

    const goals = ok<any>(goalsR, null);
    const notes = ok<any[]>(notesR, []).map((n) => ({
      at: String(n.updated_at ?? n.created_at),
      text: [n.title, n.body].filter((v: unknown) => String(v ?? "").trim()).join("\n"),
    }));
    const unit: "lb" | "kg" = client?.preferred_weight_unit === "kg" ? "kg" : "lb";
    const history = buildFoodHistory({
      updates,
      goals,
      notes,
      coachChanges,
      plans: ok<any[]>(plansR, []).map((p) => ({
        id: p.id,
        start_date: p.start_date,
        end_date: p.end_date,
        status: p.status,
        phase: p.phase === "Custom" ? p.custom_phase : p.phase,
        days: (p.nutrition_target_days ?? []).map((d: any) => ({ label: String(d.day_label ?? ""), calories: d.calories ?? null })),
      })),
      weights,
      checkins: ok<any[]>(checkinsR, []),
      dismissed: ok<any[]>(dismissedR, []).map((d) => ({ kind: d.kind, key: d.key, at: d.created_at })),
      profileItems: profileItemsForFood(healthRec.items),
      trainingDays: ((client?.committed_training_days ?? []) as string[]).filter(Boolean),
      highWeekday: configuredHighWeekday(client?.preferred_high_days ?? null).weekday,
      today,
    });
    const latest = updates[updates.length - 1] ?? null;
    const current = foodNotes({ answers: latest?.answers ?? null, answersAt: latest?.at ?? null, goals, coachNotes: notes.map((n) => n.text) });
    const health = healthProfileFromRecords(healthRec, today, { food: history, latest });
    // health is read from the health profile (forms, the coach's and client's entries, Goals & Setup), not twice
    const text =
      [foodNotesForAi(goals, notes.map((n) => n.text)), foodHistoryForAi(history, unit, { health: false }), healthProfileForAi(health, "nutrition")].filter(Boolean).join("\n\n") || null;
    const flags = checkinFlags(ok<any[]>(checkinsR, []));
    return { text, restrictions: knownRestrictions(history), allergens: liveAllergens(history), history, current, latestAt: latest?.at ?? null, unit, health, flags };
  } catch {
    const health = healthProfileFromRecords({ items: [], settings: null, goals: null, clientInjuries: [], pain: [], updates: [], dismissed: [] }, today, { food: EMPTY_HISTORY, latest: null });
    return { text: null, restrictions: null, allergens: [], history: EMPTY_HISTORY, current: foodNotes({}), latestAt: null, unit: "lb", health, flags: { total: 0, sleep: 0, digestion: 0, energy: 0 } };
  }
}

/** Powerlifter, and their next meet (pl_preps) with whether it has a weight class. Never throws. */
export async function loadMeetInfo(sb: any, clientId: string, today = new Date().toISOString().slice(0, 10)): Promise<MeetInfo> {
  try {
    const [{ data: c }, { data: preps }] = await Promise.all([
      sb.from("clients").select("is_powerlifter").eq("id", clientId).maybeSingle(),
      sb.from("pl_preps").select("event_date, weight_class, status").eq("client_id", clientId).gte("event_date", today).order("event_date").limit(5),
    ]);
    const next = (preps ?? []).find((x: any) => !/cancel|archiv/i.test(String(x.status ?? "")));
    const days = next?.event_date ? Math.round((Date.parse(`${next.event_date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : null;
    return { isPowerlifter: !!c?.is_powerlifter, meetInDays: days, weightClass: !!String(next?.weight_class ?? "").trim() };
  } catch {
    return { isPowerlifter: false, meetInDays: null, weightClass: false };
  }
}

/** The health profile as answers, so safetyNotes() reads conditions and medications recorded outside the form. */
export function healthQAs(h: HealthProfile): QA[] {
  return [...h.conditions, ...h.medications].map((e) => ({ label: "Health profile", value: [e.label, e.details].filter(Boolean).join(": ") }));
}

/** Calories a day, averaged over the targets' day types (for the supplement advice's low-calorie check). */
function averageKcal(targetsText: string | null): number | null {
  const days = parseAiTargets(targetsText).map((d) => d.kcal).filter((k): k is number => k != null && k > 0);
  return days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null;
}

/**
 * Supplement advice for a client from what's on file now (the coach's "Suggest
 * from their record" in the plan editor): the same input as a new AI plan, with
 * the foods given (the plan being edited) or their current plan's meals.
 */
export async function supplementAdviceFor(sb: any, clientId: string, opts: { foods?: string | null; kcal?: number | null } = {}): Promise<SupplementAdvice> {
  const [food, basics, meet, trainingDays, program, latestWeight] = await Promise.all([
    loadFoodContext(sb, clientId),
    loadClientBasics(sb, clientId),
    loadMeetInfo(sb, clientId),
    loadTrainingDays(sb, clientId).catch(() => [] as string[]),
    sb.from("pl_blocks").select("id").eq("client_id", clientId).eq("archived", false).limit(1).then((r: any) => (r?.data ?? []).length > 0, () => false),
    sb.from("clients").select("user_id").eq("id", clientId).maybeSingle().then(async (r: any) => {
      const uid = r?.data?.user_id;
      if (!uid) return null;
      const { data } = await sb.from("progress_bodyweight").select("weight_value, weight_unit").eq("user_id", uid).order("logged_date", { ascending: false }).limit(1);
      const w = data?.[0];
      return w ? (String(w.weight_unit ?? "").toLowerCase().startsWith("lb") ? Number(w.weight_value) / LB : Number(w.weight_value)) : null;
    }, () => null),
  ]);
  let foods = opts.foods ?? null;
  let kcal = opts.kcal ?? null;
  if (foods == null) {
    const { data: plans } = await sb
      .from("nutrition_targets")
      .select("nutrition_target_days(notes, calories)")
      .eq("client_id", clientId)
      .neq("status", "Archived")
      .order("start_date", { ascending: false })
      .limit(1);
    const days = (plans?.[0]?.nutrition_target_days ?? []) as Array<{ notes: string | null; calories: number | null }>;
    foods = days.map((d) => d.notes ?? "").join("\n");
    const k = days.map((d) => Number(d.calories)).filter((v) => v > 0);
    if (kcal == null && k.length) kcal = Math.round(k.reduce((a, b) => a + b, 0) / k.length);
  }
  return adviseSupplements(
    supplementInput({
      health: food.health,
      history: food.history,
      sex: basics.sex,
      age: basics.age,
      weightKg: latestWeight,
      lifts: program || trainingDays.length > 0,
      meet,
      foods,
      kcal,
      flags: food.flags,
    }),
  );
}

/**
 * The athlete as Program Intelligence reads them (nutrition-athlete.ts): their whole history,
 * read once. Null when it can't be read in time; a plan is never held up by it.
 */
export async function loadNutritionAthlete(sb: any, clientId: string): Promise<{ text: string } | null> {
  const read = (async () => {
    const [{ loadIntelRecords }, { buildGeneratorIntel }, { nutritionAthleteText }] = await Promise.all([
      import("@/lib/program-intel/load"),
      import("@/lib/program-intel/intelligence"),
      import("@/lib/nutrition-targets/nutrition-athlete"),
    ]);
    const rec = await loadIntelRecords(sb, clientId, { kind: "history" } as any);
    const intel = buildGeneratorIntel(rec);
    return { text: nutritionAthleteText(intel.ctx, intel.development) };
  })();
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 30_000));
  return Promise.race([read, timeout]).catch(() => null);
}

/**
 * The weight-management read as the targets AI sees it (weight-management/assessment.ts): the
 * engine's numbers and its recommendation, so the plan follows them. Null in 20 s or on any error.
 */
export async function loadWeightText(sb: any, clientId: string): Promise<string | null> {
  const read = (async () => {
    const [{ loadRoadmap }, { assessmentText }, { buildRoadmap }, { roadmapText }] = await Promise.all([
      import("@/lib/nutrition-roadmap/load.server"),
      import("@/lib/weight-management/assessment"),
      import("@/lib/nutrition-roadmap/build"),
      import("@/lib/nutrition-roadmap/text"),
    ]);
    const loaded = await loadRoadmap(sb, clientId);
    if (!loaded) {
      const { loadWeightManagement } = await import("@/lib/weight-management/load.server");
      return assessmentText((await loadWeightManagement(sb, clientId)).assessment);
    }
    const parts = [assessmentText(loaded.wm.assessment)];
    // the roadmap the coach approved: the plan follows its current block
    if (loaded.active) parts.push(roadmapText(buildRoadmap(loaded.ctx).read, { approved: true }));
    return parts.join("\n\n");
  })();
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000));
  return Promise.race([read, timeout]).catch(() => null);
}

/** A plan for this submission is already being written (started under 3 minutes ago). */
export function planBusy(existing: { status?: string | null; updated_at?: string | null } | null | undefined, now = Date.now()): boolean {
  return existing?.status === "generating" && !!existing.updated_at && now - new Date(existing.updated_at).getTime() < 3 * 60_000;
}

/** Queued for the background writer in the last 3 minutes (asking again would only queue it twice). */
export function planQueued(existing: { status?: string | null; updated_at?: string | null } | null | undefined, now = Date.now()): boolean {
  return existing?.status === "pending" && !!existing.updated_at && now - new Date(existing.updated_at).getTime() < 3 * 60_000;
}

/** A "generating" run this old was cut off (its request ended before the AI finished). */
export const STALE_RUN_MS = 10 * 60_000;

/**
 * Hand a plan to the background writer: the row goes to "pending" (with the
 * coach's phase / workout-meals choice for this run, or null for the
 * defaults), and the database's `nutrition_ai_plans_queue_run` trigger calls
 * the nutrition-plans-tick hook at once (pg_cron's run of the same hook every
 * 5 minutes catches anything that slipped). Never written inside the
 * caller's request: a phone or a tab that closes would cut the AI off
 * mid-plan and leave it "generating" forever.
 */
export async function queueNutritionPlan(
  sb: any,
  submissionId: string,
  opts: { phase?: string | null; workoutMeals?: WorkoutMealsMode | null; fresh?: boolean } = {},
) {
  const { data: subRow } = await sb.from("nf_submissions").select("client_id").eq("id", submissionId).maybeSingle();
  if (!subRow) throw new Error("Submission not found");
  const now = new Date().toISOString();
  // The client's form, targets and food history go to OpenAI only with their permission
  // (5.1.2(i), src/lib/ai-consent): without it the plan isn't drafted and the coach reads why.
  const [{ clientAllowsAi }, { coachConsentMessage }] = await Promise.all([import("@/lib/ai-consent/consent.server"), import("@/lib/ai-consent/consent")]);
  const consent = await clientAllowsAi(subRow.client_id);
  if (!consent.ok) {
    const { error } = await sb.from("nutrition_ai_plans").upsert(
      { submission_id: submissionId, client_id: subRow.client_id, status: "error", error: coachConsentMessage(consent.name), progress: null, updated_at: now },
      { onConflict: "submission_id" },
    );
    if (error) throw new Error(error.message);
    return { status: "error" as const };
  }
  // A coach update that's waiting (or was cut off) is put back in line as the
  // same update, never turned into a whole new plan. Only Regenerate
  // (`fresh`) replaces it.
  if (!opts.fresh) {
    const { data: row } = await sb.from("nutrition_ai_plans").select("revise_instructions, status").eq("submission_id", submissionId).maybeSingle();
    if (row?.revise_instructions && (row.status === "pending" || row.status === "generating")) {
      const { error } = await sb.from("nutrition_ai_plans").update({ status: "pending", error: null, updated_at: now }).eq("submission_id", submissionId);
      if (error) throw new Error(error.message);
      return { status: "pending" as const };
    }
  }
  const { error } = await sb.from("nutrition_ai_plans").upsert(
    {
      submission_id: submissionId,
      client_id: subRow.client_id,
      status: "pending",
      error: null,
      phase: opts.phase ?? null,
      workout_meals: opts.workoutMeals ?? null,
      // A whole new plan: earlier updates (and their Undo) belong to the old one.
      revise_instructions: null,
      revisions: [],
      // and a run starts from the beginning
      progress: null,
      updated_at: now,
    },
    { onConflict: "submission_id" },
  );
  if (error) throw new Error(error.message);
  return { status: "pending" as const };
}

/** Coach updates kept for Undo (the newest last). */
export const REVISIONS_KEPT = 5;

export type PlanRevision = {
  at: string;
  instructions: string;
  before: { targets_text: string | null; meal_plan_text: string | null };
};

/**
 * The coach's "Change something": queue an update of a written plan for the
 * background writer (same queue and trigger as a whole plan). The plan stays
 * as it is until the update is written; a failed one leaves it untouched.
 */
export async function queueNutritionRevision(sb: any, submissionId: string, instructions: string) {
  const { data: row } = await sb
    .from("nutrition_ai_plans")
    .select("status, updated_at, meal_plan_text")
    .eq("submission_id", submissionId)
    .maybeSingle();
  if (!row?.meal_plan_text) throw new Error("There's no plan to update yet");
  if (planBusy(row) || planQueued(row)) return { status: row.status as "pending" | "generating" };
  if (row.status !== "ready") throw new Error("The plan isn't ready to update");
  const { error } = await sb
    .from("nutrition_ai_plans")
    .update({ status: "pending", revise_instructions: instructions.trim(), error: null, progress: null, updated_at: new Date().toISOString() })
    .eq("submission_id", submissionId);
  if (error) throw new Error(error.message);
  return { status: "pending" as const };
}

/** Undo the latest coach update: the plan as it was before it. */
export async function undoNutritionRevision(sb: any, submissionId: string) {
  const { data: row } = await sb.from("nutrition_ai_plans").select("status, revisions").eq("submission_id", submissionId).maybeSingle();
  const revisions = (row?.revisions ?? []) as PlanRevision[];
  const last = revisions[revisions.length - 1];
  if (!row || row.status !== "ready" || !last) throw new Error("Nothing to undo");
  const { error } = await sb
    .from("nutrition_ai_plans")
    .update({
      targets_text: last.before.targets_text,
      meal_plan_text: last.before.meal_plan_text,
      revisions: revisions.slice(0, -1),
      revise_instructions: null,
      error: null,
      updated_at: new Date().toISOString(),
    })
    .eq("submission_id", submissionId)
    .eq("status", "ready");
  if (error) throw new Error(error.message);
  return { ok: true, instructions: last.instructions };
}

/**
 * Write a coach update (the background writer, never a request): pass 1
 * gives the targets back, changed only if the instructions are about
 * numbers; pass 2 changes the meal plan as asked and keeps the rest. Output
 * that doesn't read as a plan is thrown away, and any failure leaves the plan
 * as it was ("ready", with the error and the instructions kept for Try again).
 */
export async function runRevision(sb: any, submissionId: string, instructions: string, notifyStaff = false) {
  const { data: row } = await sb
    .from("nutrition_ai_plans")
    .select("client_id, targets_text, meal_plan_text, phase, workout_meals, revisions, progress")
    .eq("submission_id", submissionId)
    .maybeSingle();
  if (!row?.meal_plan_text) {
    // Nothing written to update: write the whole plan instead.
    await sb.from("nutrition_ai_plans").update({ revise_instructions: null }).eq("submission_id", submissionId);
    return runPlan(sb, submissionId, row?.phase ?? null, notifyStaff, (row?.workout_meals as WorkoutMealsMode | null) ?? null);
  }
  // An update already in flight carries on where the last request stopped.
  const progress: PlanProgress = row.progress?.kind === "update" ? row.progress : { kind: "update", calls: {}, pending: {} };
  const save = async () => {
    await sb.from("nutrition_ai_plans").update({ progress }).eq("submission_id", submissionId);
  };
  try {
    const { qas } = await loadQAs(sb, submissionId);
    const [history, food] = await Promise.all([
      loadTrainingPattern(sb, row.client_id).catch(() => null),
      loadFoodContext(sb, row.client_id),
    ]);
    const foodNotes = food.text;
    const models: string[] = [];

    const oldTargets = String(row.targets_text ?? "");
    let targetsText = oldTargets;
    if (oldTargets.trim()) {
      const t = await nutritionCall(sb, progress, save, "nutrition_write", "update_targets", REVISE_TARGETS_PROMPT, reviseTargetsUserPrompt(oldTargets, instructions), row.client_id);
      models.push(`targets ${t.model}`);
      const next = cleanAiText(t.text);
      if (revisionLooksRight("targets", oldTargets, next)) targetsText = next;
    }
    const phase = row.phase ?? phaseFromText(targetsText.match(/^Goal:\s*(.+)$/m)?.[1]);
    const mealPrompt = reviseMealPlanUserPrompt({
      qas,
      targetsText: withoutCoachNotes(targetsText) ?? "",
      mealPlanText: row.meal_plan_text,
      instructions,
      phase,
      workoutMeals: (row.workout_meals as WorkoutMealsMode | null) ?? null,
      history,
      foodNotes,
      foodRestrictions: food.restrictions,
    });
    const m = await nutritionCall(sb, progress, save, "nutrition_write", "update_meals", MEAL_PLAN_PROMPT, mealPrompt, row.client_id);
    models.push(`meals ${m.model}`);
    const modelId = `update · ${models.join(" · ")}`;
    const answered = cleanAiText(m.text);
    if (!revisionLooksRight("meals", row.meal_plan_text, answered)) {
      throw new Error("The answer didn't come back as a meal plan. Try wording the change differently");
    }
    // the coach's words win, but a specialty food the AI brought in on its own goes back once;
    // and every Daily Total is what its meals add up to
    const mealPlanText = withHonestTotals(await withShelfFix(
      row.meal_plan_text,
      answered,
      mealPrompt,
      (prompt) => nutritionCall(sb, progress, save, "nutrition_write", "update_shelf", MEAL_PLAN_PROMPT, prompt, row.client_id).then((r) => r.text),
      [...qas, { value: instructions }, ...(foodNotes ? [{ value: foodNotes }] : [])],
      food.allergens,
    ));

    const now = new Date().toISOString();
    const revisions: PlanRevision[] = [
      ...((row.revisions ?? []) as PlanRevision[]),
      { at: now, instructions, before: { targets_text: row.targets_text ?? null, meal_plan_text: row.meal_plan_text } },
    ].slice(-REVISIONS_KEPT);
    await sb.from("nutrition_ai_plans").update({
      status: "ready",
      targets_text: targetsText,
      meal_plan_text: mealPlanText,
      revise_instructions: null,
      revisions,
      error: null,
      model: modelId,
      progress: null,
      generated_at: now,
      updated_at: now,
    }).eq("submission_id", submissionId);
    if (notifyStaff) {
      const { notifyAppEvent } = await import("@/lib/push/app-events.server");
      await notifyAppEvent(sb, "nutrition_plan_ready", { clientId: row.client_id, sourceId: submissionId });
    }
    return { status: "ready" as const };
  } catch (e: any) {
    // Still thinking: back in line as the same update, carrying on from `progress`.
    if (e instanceof WaitingForModel) {
      await sb.from("nutrition_ai_plans").update({ status: "pending", updated_at: new Date().toISOString() }).eq("submission_id", submissionId);
      return { status: "pending" as const };
    }
    const msg = String(e?.message ?? e);
    await sb.from("nutrition_ai_plans").update({
      status: "ready",
      error: msg.slice(0, 500),
      progress: null,
      updated_at: new Date().toISOString(),
    }).eq("submission_id", submissionId);
    return { status: "error" as const, error: msg };
  }
}

/**
 * The background writer (nutrition-plans-tick hook): claim a queued plan, or
 * one whose run was cut off, and write it. The claim is one conditional
 * update, so two runs never write the same plan. Without an id it takes the
 * oldest waiting plan from the last 2 days.
 */
/** Cut-off runs taken over in a row before a plan stops (each one resumes, never re-asks). */
export const MAX_CUTOFFS = 5;

export async function runQueuedPlan(sb: any, submissionId?: string | null) {
  let id = submissionId ?? null;
  if (!id) {
    const since = new Date(Date.now() - 2 * 24 * 3600_000).toISOString();
    const stale = new Date(Date.now() - STALE_RUN_MS).toISOString();
    const { data } = await sb
      .from("nutrition_ai_plans")
      .select("submission_id")
      .gte("updated_at", since)
      .or(`status.eq.pending,and(status.eq.generating,updated_at.lt."${stale}")`)
      .order("updated_at", { ascending: true })
      .limit(1);
    id = data?.[0]?.submission_id ?? null;
  }
  if (!id) return { status: "idle" as const };
  const stale = new Date(Date.now() - STALE_RUN_MS).toISOString();
  // a run cut off mid-request is taken over, but never forever: after MAX_CUTOFFS cut-offs it
  // stops and says so (a WaitingForModel hand-back is `pending`, never counted)
  const { data: before } = await sb.from("nutrition_ai_plans").select("status, progress").eq("submission_id", id).maybeSingle();
  const cutoffs = before?.status === "generating" ? Number((before.progress as any)?.cutoffs ?? 0) + 1 : Number((before?.progress as any)?.cutoffs ?? 0);
  if (cutoffs > MAX_CUTOFFS) {
    await sb
      .from("nutrition_ai_plans")
      .update({ status: "error", error: `The writer was cut off ${MAX_CUTOFFS} times, so it stopped. Tap Regenerate to start again.`, progress: null, updated_at: new Date().toISOString() })
      .eq("submission_id", id)
      .eq("status", "generating")
      .lt("updated_at", stale);
    return { status: "error" as const, submissionId: id };
  }
  const { data: claimed } = await sb
    .from("nutrition_ai_plans")
    .update({ status: "generating", error: null, updated_at: new Date().toISOString(), ...(before?.status === "generating" ? { progress: { ...((before.progress as any) ?? {}), cutoffs } } : {}) })
    .eq("submission_id", id)
    .or(`status.eq.pending,and(status.eq.generating,updated_at.lt."${stale}")`)
    .select("phase, workout_meals, revise_instructions")
    .maybeSingle();
  if (!claimed) return { status: "skipped" as const, submissionId: id };
  const res = claimed.revise_instructions
    ? await runRevision(sb, id, claimed.revise_instructions, true)
    : await runPlan(sb, id, claimed.phase ?? null, true, (claimed.workout_meals as WorkoutMealsMode | null) ?? null);
  return { ...res, submissionId: id };
}

/**
 * A client just sent their Nutrition Update Request: queue their AI targets
 * and meal plan for the background writer, so it never depends on their
 * phone staying open (the coach is told the request is in before this runs,
 * and again when the plan is ready). Once per submission: one already
 * queued, being written, or written, is left alone.
 */
export async function startNutritionPlan(sb: any, submissionId: string) {
  const { data: existing } = await sb.from("nutrition_ai_plans").select("status, updated_at").eq("submission_id", submissionId).maybeSingle();
  if (planBusy(existing)) return { status: "generating" as const };
  if (planQueued(existing)) return { status: "pending" as const };
  if (existing && existing.status !== "error" && existing.status !== "generating" && existing.status !== "pending") {
    return { status: existing.status };
  }
  return queueNutritionPlan(sb, submissionId);
}
