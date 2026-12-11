/**
 * The coach's program builder, server side: the plan the coach built and
 * swapped becomes the client's program. Admin or the client's assigned coach.
 * Each exercise's week-1 sets, reps and RPE (or RIR) are the coach's: the
 * page fills in the optimal ones for this client and the coach can change any.
 * The weeks after are worked out here from them; exercise names come from the
 * library row each id points at.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { BLOCK_FOCUSES, LIFTS, LIMITS, cleanReps, planToBuiltProgram, type AthleteProfile, type CoachPlan } from "./build";

const exerciseSchema = z.object({
  exerciseId: z.string().uuid().nullable(),
  name: z.string().trim().min(1).max(120),
  role: z.enum(["Competition", "Variation", "Accessory"]),
  lift: z.enum(LIFTS).nullable(),
  rx: z
    .object({
      sets: z.number().int().min(1).max(10),
      reps: z.string().transform((r, c) => cleanReps(r) ?? (c.addIssue({ code: "custom", message: "Reps are a number or a range like 8-10" }), z.NEVER)),
      rpe: z.number().min(5).max(10).multipleOf(0.5).nullable(),
      rir: z.string().regex(/^[0-5]$/).nullable(),
      edited: z.boolean(),
    })
    .optional(),
});

const planSchema = z.object({
  programName: z.string().trim().max(80),
  blocks: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        weeks: z.number().int().min(LIMITS.weeks[0]).max(LIMITS.weeks[1]),
        focus: z.enum(BLOCK_FOCUSES),
        deloadLastWeek: z.boolean(),
        days: z
          .array(z.object({ title: z.string().trim().min(1).max(80), exercises: z.array(exerciseSchema).min(1).max(12) }))
          .min(LIMITS.days[0])
          .max(LIMITS.days[1]),
      }),
    )
    .min(1)
    .max(LIMITS.blocks),
});

/**
 * What the client's account says that sets the optimal prescriptions: Goals &
 * Setup (experience, goal, session length, days, injuries), age, the next
 * meet, and pain reported in the last three weeks. Read with the coach's own
 * session; a part that can't be read is left out.
 */
export const coachGeneratorProfileFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<AthleteProfile> => {
    await assertCanBuild(context, data.clientId);
    const sb = context.supabase as any;
    const today = new Date().toISOString().slice(0, 10);
    const since = new Date(Date.now() - 21 * 86_400_000).toISOString().slice(0, 10);
    const safe = async <T,>(q: PromiseLike<{ data: T | null; error: unknown }>): Promise<T | null> => {
      try {
        const { data, error } = await q;
        return error ? null : data;
      } catch {
        return null;
      }
    };
    const [client, goals, preps, pain] = await Promise.all([
      safe<any>(sb.from("clients").select("full_name, date_of_birth, intake_training_experience, is_powerlifter, committed_training_frequency").eq("id", data.clientId).maybeSingle()),
      safe<any>(sb.from("client_goals_setup").select("main_goal, main_goal_other, goal_target, training_styles, training_experience, workout_length_minutes, training_days_per_week, injuries_has, injuries_details").eq("client_id", data.clientId).maybeSingle()),
      safe<any[]>(sb.from("pl_preps").select("event_name, title, event_date, status").eq("client_id", data.clientId).gte("event_date", today).order("event_date").limit(5)),
      safe<any[]>(sb.from("pain_reports").select("region, score").eq("client_id", data.clientId).gte("reported_on", since).limit(200)),
    ]);
    const { experienceLevel, goalBrain } = await import("@/lib/program-intel/first-program");
    const level = experienceLevel(goals?.training_experience ?? client?.intake_training_experience ?? null);
    const brain = goals ? goalBrain({ main: goals.main_goal, other: goals.main_goal_other, target: goals.goal_target, styles: goals.training_styles ?? [] }, level) : null;
    const goal: AthleteProfile["goal"] = brain
      ? brain.brain === "bodybuilding" ? "muscle" : brain.brain === "powerbuilding" ? "both" : brain.brain === "general_fitness" ? "general" : "strength"
      : client?.is_powerlifter ? "strength" : null;
    const dob = client?.date_of_birth ? Date.parse(client.date_of_birth) : NaN;
    const age = Number.isFinite(dob) ? Math.floor((Date.now() - dob) / (365.25 * 86_400_000)) : null;
    const meet = (preps ?? []).find((p) => !/archiv/i.test(String(p.status ?? "")));
    const painAreas = [...new Set((pain ?? []).filter((p) => p.region && p.region !== "general" && (p.score == null || Number(p.score) >= 3)).map((p) => String(p.region)))].slice(0, 4);
    const minutes = Number(goals?.workout_length_minutes);
    const days = Number(goals?.training_days_per_week ?? client?.committed_training_frequency);
    return {
      firstName: String(client?.full_name ?? "").trim().split(/\s+/)[0] || null,
      level,
      goal,
      goalWhy: brain?.why ?? (client?.is_powerlifter ? "they're a powerlifter" : null),
      age: age != null && age > 10 && age < 100 ? age : null,
      sessionMinutes: Number.isFinite(minutes) && minutes >= 20 && minutes <= 240 ? minutes : null,
      daysPerWeek: Number.isInteger(days) && days >= 1 && days <= 7 ? days : null,
      weeksToMeet: meet?.event_date ? Math.max(0, Math.round((Date.parse(meet.event_date) - Date.parse(today)) / (7 * 86_400_000))) : null,
      meetName: meet ? String(meet.event_name ?? meet.title ?? "Meet") : null,
      painAreas,
      injuries: goals?.injuries_has && goals?.injuries_details ? String(goals.injuries_details).slice(0, 200) : null,
    };
  });

async function assertCanBuild(ctx: { supabase: unknown; userId: string }, clientId: string): Promise<"admin" | "coach"> {
  const db = ctx.supabase as any;
  const { data: admin } = await db.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (admin) return "admin";
  const { data: assigned } = await db.rpc("is_assigned_coach", { _client_id: clientId });
  if (assigned) return "coach";
  throw new Error("Only this client's coach can build their program.");
}

export const coachBuildProgramFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        clientId: z.string().uuid(),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        allowOverlap: z.boolean().default(false),
        plan: planSchema,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const role = await assertCanBuild(context, data.clientId);
    const sb = context.supabase as any;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as any;

    // every exercise named as the library has it; an id that isn't in the library is kept as a plain name
    const ids = [...new Set(data.plan.blocks.flatMap((b) => b.days.flatMap((d) => d.exercises.map((e) => e.exerciseId))).filter(Boolean))] as string[];
    const names = new Map<string, string>();
    for (let i = 0; i < ids.length; i += 150) {
      const { data: rows, error } = await admin.from("exercises").select("id, name").in("id", ids.slice(i, i + 150));
      if (error) throw new Error(error.message);
      for (const r of rows ?? []) names.set(r.id, r.name);
    }
    const plan: CoachPlan = {
      programName: data.plan.programName,
      blocks: data.plan.blocks.map((b) => ({
        ...b,
        days: b.days.map((d) => ({
          ...d,
          exercises: d.exercises.map((e) => (e.exerciseId && names.has(e.exerciseId) ? { ...e, name: names.get(e.exerciseId)! } : { ...e, exerciseId: null })),
        })),
      })),
    };
    const program = planToBuiltProgram(plan, "Training program");
    const counts = plan.blocks.map((b) => b.weeks);
    const { draftBlockDates } = await import("@/lib/program-intel/next-program");
    const dates = draftBlockDates(data.startDate, counts);
    const end = dates[dates.length - 1].end;

    // never two programs on the same days by accident
    if (!data.allowOverlap) {
      const { data: running } = await sb
        .from("pl_blocks")
        .select("id, name, start_date, end_date, status")
        .eq("client_id", data.clientId)
        .eq("client_visible", true)
        .eq("archived", false)
        .gte("end_date", data.startDate)
        .lte("start_date", end);
      const clash = (running ?? []).filter((b: any) => !/^(draft|archived|completed)$/i.test(String(b.status ?? "")));
      if (clash.length) {
        const last = clash.map((b: any) => b.end_date as string).sort().slice(-1)[0];
        return { ok: false as const, overlap: { name: clash[0].name as string, until: last as string } };
      }
    }

    const { insertDraftProgram } = await import("@/lib/program-intel/pipeline.server");
    const blockIds = await insertDraftProgram(admin, {
      clientId: data.clientId,
      createdBy: context.userId,
      program,
      jobId: null,
      note: `Built with the program builder (${program.program_name}).`,
    });
    try {
      for (const [i, id] of blockIds.entries()) {
        const { error } = await sb.from("pl_blocks").update({ start_date: dates[i].start, end_date: dates[i].end, client_visible: true, status: "Active" }).eq("id", id);
        if (error) throw new Error(error.message);
        const { data: weeks, error: we } = await sb.from("pl_weeks").select("id, week_index").eq("block_id", id).order("week_index");
        if (we) throw new Error(we.message);
        for (const [wi, w] of (weeks ?? []).entries()) {
          const d = dates[i].weeks[wi];
          if (!d) continue;
          const { error: ue } = await sb.from("pl_weeks").update({ start_date: d.start, end_date: d.end }).eq("id", w.id);
          if (ue) throw new Error(ue.message);
        }
      }
    } catch (e) {
      for (const id of blockIds) await admin.from("pl_blocks").delete().eq("id", id);
      throw e;
    }

    const { nameAssignedProgram } = await import("@/lib/program-intel/intel.functions");
    const prepId = await nameAssignedProgram(sb, {
      clientId: data.clientId,
      userId: context.userId,
      name: data.plan.programName.trim() || null,
      blocks: blockIds.map((id) => ({ id, prep_id: null })),
      start: dates[0].start,
      end,
      weeks: counts.reduce((n, c) => n + c, 0),
    });

    // onto the client's committed training days, as when any program is assigned
    let placed = false;
    try {
      const { realignClientToCommittedDays } = await import("@/lib/schedule-bulk.functions");
      const r = await realignClientToCommittedDays({ clientId: data.clientId, userId: context.userId, role, includePinned: false });
      placed = !r.noop;
    } catch (e) {
      console.warn("[coach-builder] realign after build failed", e);
    }
    try {
      await admin.rpc("program_cardio_sync", { p_client: data.clientId });
    } catch (e) {
      console.warn("[coach-builder] cardio sync failed", e);
    }
    return { ok: true as const, blockIds, prepId, start: dates[0].start, end, placedOnTrainingDays: placed };
  });
