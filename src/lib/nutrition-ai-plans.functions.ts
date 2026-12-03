/**
 * Native Nutrition Update Request: send it, run the AI on submit, read the
 * results.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { NUTRITION_REQUEST_FORM_ID, REVISE_MAX_CHARS, type WorkoutMealsMode } from "@/lib/nutrition-request";
import { NUTRITION_PHASES } from "@/lib/nutrition-cardio";

/** The AI and the answers (server only: loaded inside the handlers). */
const aiPlans = () => import("@/lib/nutrition-ai-plans.server");

const phaseSchema = z.enum(NUTRITION_PHASES.filter((p) => p !== "Custom") as [string, ...string[]]);
const workoutMealsSchema = z.enum(["auto", "pre_post", "post_only", "pre_only", "none"]);

async function admin(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

/** Staff who may act on this client: the admin, or the client's own coach (never another coach's client). */
async function staffForClient(supabase: any, userId: string, clientId: string | null | undefined) {
  const { staffCanReachClient } = await import("@/lib/staff-client-access.server");
  return staffCanReachClient(supabase, userId, clientId);
}

/** The client a submission belongs to (read as the server), or null. */
async function submissionClient(submissionId: string): Promise<string | null> {
  const { data } = await (await admin()).from("nf_submissions").select("client_id").eq("id", submissionId).maybeSingle();
  return (data?.client_id as string | null) ?? null;
}

async function isStaff(supabase: any, userId: string) {
  const [{ data: a }, { data: c }] = await Promise.all([
    supabase.rpc("has_role", { _user_id: userId, _role: "admin" }),
    supabase.rpc("has_role", { _user_id: userId, _role: "coach" }),
  ]);
  return !!a || !!c;
}

/** Coach sends the native Nutrition Update Request to a client (assign + chat card). */
export const sendNutritionRequestFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      clientId: z.string().uuid(),
      note: z.string().max(500).nullish(),
      phase: phaseSchema.nullish(),
      workoutMeals: workoutMealsSchema.nullish(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    if (!(await staffForClient(context.supabase, context.userId, data.clientId))) throw new Error("Coach access required");
    const sb = await admin();
    const formId = NUTRITION_REQUEST_FORM_ID;
    const { data: form } = await sb.from("nf_forms").select("id, title").eq("id", formId).maybeSingle();
    if (!form) throw new Error("Nutrition Update Request form is missing");

    const { error: assignmentError } = await sb.from("nf_assignments").upsert(
      { form_id: formId, client_id: data.clientId, recurrence: "none", assigned_by: context.userId, settings: { phase: data.phase ?? null, workout_meals: data.workoutMeals ?? "auto" } },
      { onConflict: "form_id,client_id" },
    );
    if (assignmentError) throw new Error(assignmentError.message);

    const note = data.note?.trim();
    const body = note || "Time to update your nutrition 🍽️ Fill this out and I'll build your new targets and meal plan.";
    const { data: requestMessage, error } = await sb.from("messages").insert({
      client_id: data.clientId,
      sender_id: context.userId,
      sender_role: "admin",
      body,
      attachments: [{
        type: "link",
        kind: "form_request",
        url: `/portal/check-ins/${formId}`,
        form_id: formId,
        assignment_client_ids: [data.clientId],
        request_title: form.title,
        request_note: note || undefined,
      }],
      message_type: "Form",
      is_internal_note: false,
      delivery_status: "sent",
      sent_at: new Date().toISOString(),
      read_by_admin_at: new Date().toISOString(),
    }).select("id").single();
    if (error || !requestMessage) throw new Error(error?.message ?? "Request message not created");
    const { notifyAppEvent } = await import("@/lib/push/app-events.server");
    await notifyAppEvent(sb, "nutrition_requested", {
      clientId: data.clientId,
      // one push per client per day for this form, however many times it's sent
      sourceId: `${formId}:${data.clientId}:${new Date().toISOString().slice(0, 10)}`,
      actorUserId: context.userId,
    });
    return { ok: true, messageId: requestMessage.id };
  });

/**
 * Run (or re-run) the AI for a submission. Clients may trigger it once for
 * their own fresh submission; staff can regenerate anytime.
 */
export const generateNutritionPlanFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      submissionId: z.string().uuid(),
      force: z.boolean().optional(),
      phase: phaseSchema.nullish(),
      workoutMeals: workoutMealsSchema.nullish(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const sb = await admin();
    const { data: sub } = await sb
      .from("nf_submissions")
      .select("id, form_id, status, client_id, client:client_id(user_id)")
      .eq("id", data.submissionId)
      .maybeSingle();
    if (!sub) throw new Error("Submission not found");
    // Staff powers (regenerate, pick the phase) only on a client they coach.
    const staff = await staffForClient(context.supabase, context.userId, (sub as any).client_id);
    if (sub.form_id !== NUTRITION_REQUEST_FORM_ID) throw new Error("Not a nutrition request");
    if (!staff && sub.client?.user_id !== context.userId) throw new Error("Not allowed");
    if (sub.status === "in_progress") throw new Error("Submit the form first");

    const { data: existing } = await sb
      .from("nutrition_ai_plans")
      .select("status, updated_at")
      .eq("submission_id", data.submissionId)
      .maybeSingle();
    const { planBusy, planQueued, queueNutritionPlan } = await aiPlans();
    if (planBusy(existing)) return { status: "generating" as const };
    if (planQueued(existing) && !(staff && data.force)) return { status: "pending" as const };
    if (existing?.status === "ready" && !(staff && data.force)) return { status: "ready" as const };
    if (!staff && existing && existing.status !== "error") return { status: existing.status };

    // Written in the background (nutrition-plans-tick), never inside this
    // request: leaving the screen would cut the AI off mid-plan.
    return queueNutritionPlan(sb, data.submissionId, {
      phase: staff ? data.phase ?? null : null,
      workoutMeals: staff ? data.workoutMeals ?? null : null,
      // Regenerate replaces the plan, and any coach update waiting on it.
      fresh: staff && !!data.force,
    });
  });

/**
 * Coach: change a written plan by telling the AI what to change ("swap the
 * beef for salmon on rest days", "4 meals instead of 5"). Queued for the
 * background writer like a whole plan; Undo puts back the plan before it.
 */
export const reviseNutritionPlanFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      submissionId: z.string().uuid(),
      instructions: z.string().trim().min(3, "Say what to change").max(REVISE_MAX_CHARS),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const clientId = await submissionClient(data.submissionId);
    if (!(await staffForClient(context.supabase, context.userId, clientId))) throw new Error("Coach access required");
    // the coach's own words to the AI (a platform feature; the admin always has it)
    await (await import("@/lib/features/gate.server")).requireFeature(context, "cleo.nutrition_adjust");
    if (clientId) await (await import("@/lib/ai-consent/consent.server")).requireClientAiConsent(clientId);
    return (await aiPlans()).queueNutritionRevision(await admin(), data.submissionId, data.instructions);
  });

export const undoNutritionRevisionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ submissionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    if (!(await staffForClient(context.supabase, context.userId, await submissionClient(data.submissionId)))) throw new Error("Coach access required");
    return (await aiPlans()).undoNutritionRevision(await admin(), data.submissionId);
  });

/** Coach view: a client's nutrition requests with answers + AI output. */
export const listNutritionRequestsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    if (!(await staffForClient(context.supabase, context.userId, data.clientId))) throw new Error("Coach access required");
    const sb = await admin();
    const { data: subs } = await sb
      .from("nf_submissions")
      .select("id, status, submitted_at, created_at")
      .eq("form_id", NUTRITION_REQUEST_FORM_ID)
      .eq("client_id", data.clientId)
      .order("created_at", { ascending: false })
      .limit(10);
    const ids = (subs ?? []).map((s: any) => s.id);
    const { data: plans } = ids.length
      ? await sb.from("nutrition_ai_plans").select("*").in("submission_id", ids)
      : { data: [] };
    const { loadClientBasics, loadQAs, loadTrainingPattern, loadCardioRows, loadTrainingDays, loadFoodContext } = await aiPlans();
    const { loadProgramContext } = await import("@/lib/program-context.server");
    const { programContextText } = await import("@/lib/program-context");
    const { currentCardioText } = await import("@/lib/nutrition-cardio-sync");
    const [client, program, cardioRows, trainingDays, food] = await Promise.all([
      loadClientBasics(sb, data.clientId),
      loadProgramContext(sb, data.clientId).catch(() => null),
      loadCardioRows(sb, data.clientId).catch(() => []),
      loadTrainingDays(sb, data.clientId).catch(() => [] as string[]),
      loadFoodContext(sb, data.clientId),
    ]);
    const { data: assignment } = await sb
      .from("nf_assignments")
      .select("created_at, updated_at, settings")
      .eq("form_id", NUTRITION_REQUEST_FORM_ID)
      .eq("client_id", data.clientId)
      .maybeSingle();
    // A plan being written says where it is (nutrition-run-progress.ts), from its own run record
    // and measured past calls; the run record itself (prompts, answers) never leaves the server.
    const { nutritionRun, NUTRITION_CALL_KEYS } = await import("@/lib/nutrition-run-progress");
    const writing = (plans ?? []).some((p: any) => p.status === "pending" || p.status === "generating");
    const samples: Record<string, number[]> = {};
    if (writing) {
      const { data: calls } = await sb
        .from("ai_call_log")
        .select("feature, ms")
        .in("task", ["nutrition", "nutrition_write"])
        .in("feature", [...NUTRITION_CALL_KEYS])
        .eq("ok", true)
        .gte("at", new Date(Date.now() - 60 * 86_400_000).toISOString())
        .order("at", { ascending: false })
        .limit(400);
      for (const c of (calls ?? []) as any[]) if (c.feature && c.ms > 0) (samples[c.feature] ??= []).push(Number(c.ms));
    }
    const out = [];
    for (const s of subs ?? []) {
      const row = (plans ?? []).find((p: any) => p.submission_id === s.id) ?? null;
      const plan = row ? (({ progress, ...rest }: any) => ({ ...rest, run: nutritionRun(rest.status, progress, samples, !!rest.revise_instructions) }))(row) : null;
      const qas = s.status === "in_progress" ? [] : (await loadQAs(sb, s.id)).qas;
      out.push({ ...s, plan, answers: qas });
    }
    return {
      requests: out,
      // the latest time it was sent (sending it again updates the assignment)
      requestedAt: assignment?.updated_at ?? assignment?.created_at ?? null,
      requestedPhase: ((assignment?.settings as any)?.phase as string | null) ?? null,
      requestedWorkoutMeals: ((assignment?.settings as any)?.workout_meals as WorkoutMealsMode | null) ?? null,
      clientName: client.name,
      client,
      trainingPattern: await loadTrainingPattern(sb, data.clientId).catch(() => null),
      // The same context the AI gets, for the coach's copy-paste prompts.
      programText: programContextText(program, { readout: false }) || null,
      cardioText: currentCardioText(cardioRows, { trainingDays }) || null,
      // Goals & Setup's restrictions and the coach's nutrition notes, as the AI reads them.
      foodNotes: food.text,
      foodRestrictions: food.restrictions,
    };
  });

/** Coach view: when this client actually trains, from their logged workouts. */
export const getClientTrainingPatternFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    if (!(await staffForClient(context.supabase, context.userId, data.clientId))) throw new Error("Coach access required");
    return (await aiPlans()).loadTrainingPattern(await admin(), data.clientId);
  });

/** Mark a plan as applied to the client's targets (for the coach's history). */
export const markNutritionPlanAppliedFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ submissionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    if (!(await staffForClient(context.supabase, context.userId, await submissionClient(data.submissionId)))) throw new Error("Coach access required");
    const sb = await admin();
    const now = new Date().toISOString();
    await sb.from("nutrition_ai_plans").update({ applied_at: now, applied_by: context.userId, updated_at: now }).eq("submission_id", data.submissionId);
    await sb.from("nf_submissions").update({ status: "reviewed", reviewed_at: now, reviewed_by: context.userId }).eq("id", data.submissionId);
    return { ok: true };
  });

/* ------------------------------------------------------------------------ */
/* "Change it with AI" on a client's current plan (nutrition-plan-edits.server.ts) */

const planEdits = () => import("@/lib/nutrition-plan-edits.server");

/** Staff who can see this plan through their own login (RLS decides, like the screen they're on). */
async function canSeePlan(supabase: any, userId: string, targetId: string) {
  if (!(await isStaff(supabase, userId))) return false;
  const { data } = await supabase.from("nutrition_targets").select("id").eq("id", targetId).maybeSingle();
  return !!data;
}

/** Staff who can see this change through their own login. */
async function canSeeEdit(supabase: any, userId: string, editId: string) {
  if (!(await isStaff(supabase, userId))) return false;
  const { data } = await supabase.from("nutrition_plan_edits").select("id").eq("id", editId).maybeSingle();
  return !!data;
}

/** Seeing, applying, undoing or discarding a plan change needs one of the two nutrition features (the admin has both). */
async function requirePlanAi(ctx: { supabase: unknown; userId: string }) {
  const { requireAnyFeature } = await import("@/lib/features/gate.server");
  const { adjustKeys } = await import("@/lib/features/gating");
  await requireAnyFeature(ctx, adjustKeys("nutrition"));
}

/**
 * Ask the AI to change the client's current plan; it's written in the background and nothing
 * reaches the client until applied. In your own words needs cleo.nutrition_adjust; a coach with
 * only cleo.nutrition_scoring sends `scoring` (recommendations picked from the plan's score) and
 * the server writes the instruction from the score as it is now.
 */
export const askPlanEditFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        clientId: z.string().uuid(),
        targetId: z.string().uuid(),
        instructions: z.string().trim().min(3, "Say what to change").max(REVISE_MAX_CHARS).optional(),
        scoring: z
          .object({
            ids: z.array(z.string().min(1).max(120)).min(1, "Pick at least one recommendation.").max(50),
            notes: z.record(z.string().max(120), z.string().max(2000)).optional(),
          })
          .optional(),
      })
      .refine((d) => !!d.scoring || !!d.instructions, { message: "Say what to change" })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    if (!(await canSeePlan(context.supabase, context.userId, data.targetId))) throw new Error("Coach access required");
    // the plan belongs to the client named (never another client's plan under this one's consent)
    const { data: plan } = await (await admin()).from("nutrition_targets").select("client_id").eq("id", data.targetId).maybeSingle();
    if (!plan || plan.client_id !== data.clientId) throw new Error("That plan isn't this client's.");
    const { requireAdjustAsk } = await import("@/lib/features/gate.server");
    await requireAdjustAsk(context, "nutrition", data.scoring ? "scoring" : "free");
    let instructions = data.instructions ?? "";
    if (data.scoring) {
      const { nutritionQualityFor } = await import("@/lib/nutrition-targets/plan-quality.server");
      const { scoringAskFrom } = await import("@/lib/plan-quality");
      const { quality, planId } = await nutritionQualityFor(await admin(), data.clientId);
      if (planId && planId !== data.targetId) throw new Error("Their plan changed since it was scored. Look at the score again and pick from what's there now.");
      const built = quality ? scoringAskFrom("nutrition", "nutrition plan", quality, data.scoring.ids, data.scoring.notes ?? {}) : null;
      if (!built) throw new Error("Those recommendations aren't on the plan's score any more. Look at the score again and pick from what's there now.");
      instructions = built.ask.slice(0, REVISE_MAX_CHARS);
    }
    await (await import("@/lib/ai-consent/consent.server")).requireClientAiConsent(data.clientId);
    return (await planEdits()).queuePlanEdit(await admin(), { clientId: data.clientId, targetId: data.targetId, instructions, userId: context.userId });
  });

/** Put the AI's change on the plan (in place, with Undo). */
export const applyPlanEditFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        editId: z.string().uuid(),
        /** Only these days (by their place on the plan) take the change; the rest stay as they are. */
        days: z.array(z.number().int().min(0).max(30)).max(31).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await requirePlanAi(context);
    if (!(await canSeeEdit(context.supabase, context.userId, data.editId))) throw new Error("Coach access required");
    return (await planEdits()).applyPlanEdit(await admin(), data.editId, context.userId, data.days);
  });

/** Put the plan back as it was before the AI's change. */
export const undoPlanEditFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ editId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await requirePlanAi(context);
    if (!(await canSeeEdit(context.supabase, context.userId, data.editId))) throw new Error("Coach access required");
    return (await planEdits()).undoPlanEdit(await admin(), data.editId, context.userId);
  });

/** Put a written or failed change away without applying it. */
export const discardPlanEditFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ editId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await requirePlanAi(context);
    if (!(await canSeeEdit(context.supabase, context.userId, data.editId))) throw new Error("Coach access required");
    return (await planEdits()).discardPlanEdit(await admin(), data.editId);
  });

/**
 * Coach view: a client's food on file across their whole account (the Food &
 * diet card), the same read every nutrition AI path uses (`loadFoodContext`),
 * for staff who can see the client through their own login.
 */
export const getFoodHistoryFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    if (!(await isStaff(context.supabase, context.userId))) throw new Error("Coach access required");
    const { data: visible } = await context.supabase.from("clients").select("id").eq("id", data.clientId).maybeSingle();
    if (!visible) throw new Error("Client not found");
    const food = await (await aiPlans()).loadFoodContext(await admin(), data.clientId);
    return { history: food.history, current: food.current, latestAt: food.latestAt, unit: food.unit, health: food.health };
  });

/**
 * Supplement advice from the client's record now (supplements.ts): the plan
 * editor's "Suggest from their record", with the foods of the plan being
 * edited (else their current plan's).
 */
export const suggestSupplementsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ clientId: z.string().uuid(), foods: z.string().max(60_000).nullable().optional(), kcal: z.number().min(0).max(10_000).nullable().optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    if (!(await isStaff(context.supabase, context.userId))) throw new Error("Coach access required");
    const { data: visible } = await context.supabase.from("clients").select("id").eq("id", data.clientId).maybeSingle();
    if (!visible) throw new Error("Client not found");
    return (await aiPlans()).supplementAdviceFor(await admin(), data.clientId, { foods: data.foods ?? null, kcal: data.kcal ?? null });
  });

const pickSchema = z.object({
  key: z.string().max(40),
  name: z.string().trim().min(1).max(120),
  dose: z.string().max(300),
  timing: z.string().max(300),
  why: z.string().max(600).nullable().optional(),
  note: z.string().max(1200).nullable().optional(),
  tier: z.enum(["core", "consider", "check"]),
  cost: z.enum(["$", "$$", "$$$"]),
  already: z.boolean(),
  reason: z.string().max(400),
  foodFirst: z.string().max(400).nullable().optional(),
});

/** The coach's edit of an AI plan's supplements before publishing: which picks stay, which extras go on. */
export const setAiPlanSupplementsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        submissionId: z.string().uuid(),
        picks: z.array(pickSchema).max(20),
        extras: z.array(pickSchema).max(20),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    if (!(await staffForClient(context.supabase, context.userId, await submissionClient(data.submissionId)))) throw new Error("Coach access required");
    // staff who can see this plan through their own login
    const { data: row } = await (context.supabase as any).from("nutrition_ai_plans").select("supplements").eq("submission_id", data.submissionId).maybeSingle();
    if (!row) throw new Error("Plan not found");
    const prev = (row.supplements ?? {}) as Record<string, unknown>;
    const next = { ...prev, picks: data.picks, extras: data.extras };
    const { error } = await (await admin()).from("nutrition_ai_plans").update({ supplements: next }).eq("submission_id", data.submissionId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/* ── The coach's "run it yourself" prompts ─────────────────────────────────
 * The nutrition AI's prompts are the coach's method and stay on the server
 * (nutrition-ai-prompts.server.ts): screens ask for a finished prompt here,
 * built from what the coach has on screen, and only staff get one. */

const QaList = z.array(z.object({ label: z.string().max(2_000), value: z.string().max(20_000) })).max(200);
const LongText = z.string().max(60_000).nullable().optional();
const ClientBasicsSchema = z.union([
  z.string().max(200),
  z.object({
    name: z.string().max(200),
    sex: z.string().max(40).nullable().optional(),
    age: z.number().nullable().optional(),
    height: z.string().max(40).nullable().optional(),
  }),
]);

const ManualPromptInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("blank_targets") }),
  z.object({ kind: z.literal("blank_meals") }),
  z.object({
    kind: z.literal("targets"),
    client: ClientBasicsSchema,
    qas: QaList,
    phase: z.string().max(80).nullable().optional(),
    previous: LongText,
    program: LongText,
    cardio: LongText,
    foodNotes: LongText,
  }),
  z.object({
    kind: z.literal("meals"),
    qas: QaList,
    targetsText: z.string().max(60_000),
    phase: z.string().max(80).nullable().optional(),
    workoutMeals: workoutMealsSchema.nullable().optional(),
    history: z.any().nullable().optional(),
    currentMeals: LongText,
    foodNotes: LongText,
    restrictions: LongText,
  }),
  z.object({
    kind: z.literal("revise"),
    qas: QaList,
    targetsText: z.string().max(60_000),
    mealPlanText: z.string().max(60_000),
    instructions: z.string().max(REVISE_MAX_CHARS),
    phase: z.string().max(80).nullable().optional(),
    workoutMeals: workoutMealsSchema.nullable().optional(),
    history: z.any().nullable().optional(),
    foodNotes: LongText,
    foodRestrictions: LongText,
  }),
  z.object({
    kind: z.literal("quick_paste"),
    client: ClientBasicsSchema.nullable().optional(),
    qas: QaList.nullable().optional(),
    targetsText: LongText,
    phase: z.string().max(80).nullable().optional(),
    workoutMeals: workoutMealsSchema.nullable().optional(),
    history: z.any().nullable().optional(),
  }),
]);

export type ManualNutritionPromptRequest = z.input<typeof ManualPromptInput>;

export const getManualNutritionPromptFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ManualPromptInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    if (!(await isStaff(supabase, userId))) throw new Error("Only your coach can copy these prompts.");
    const P = await import("@/lib/nutrition-ai-prompts.server");
    let text: string;
    switch (data.kind) {
      case "blank_targets":
        text = P.TARGETS_PROMPT;
        break;
      case "blank_meals":
        text = P.MEAL_PLAN_PROMPT;
        break;
      case "targets":
        text = P.manualTargetsPrompt(data.client as any, data.qas, data.phase ?? null, data.previous ?? null, {
          program: data.program ?? null,
          cardio: data.cardio ?? null,
          foodNotes: data.foodNotes ?? null,
        });
        break;
      case "meals":
        text = P.manualMealPlanPrompt(
          data.qas,
          data.targetsText,
          data.phase ?? null,
          (data.workoutMeals ?? null) as WorkoutMealsMode | null,
          data.history ?? null,
          data.currentMeals ?? null,
          data.foodNotes ?? null,
          data.restrictions ?? null,
        );
        break;
      case "revise":
        text = P.manualRevisePrompt({
          qas: data.qas,
          targetsText: data.targetsText,
          mealPlanText: data.mealPlanText,
          instructions: data.instructions,
          phase: data.phase ?? null,
          workoutMeals: (data.workoutMeals ?? null) as WorkoutMealsMode | null,
          history: data.history ?? null,
          foodNotes: data.foodNotes ?? null,
          foodRestrictions: data.foodRestrictions ?? null,
        });
        break;
      case "quick_paste":
        text = P.quickPastePrompt({
          client: (data.client ?? null) as any,
          qas: data.qas ?? null,
          targetsText: data.targetsText ?? null,
          phase: data.phase ?? null,
          workoutMeals: (data.workoutMeals ?? null) as WorkoutMealsMode | null,
          history: data.history ?? null,
        });
        break;
    }
    return { text };
  });
