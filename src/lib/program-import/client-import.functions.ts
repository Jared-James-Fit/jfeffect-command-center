/**
 * A coach's (or an admin's) program import, saved into a client's account
 * (Dec 12 2026). The import is read and reviewed exactly as a member's; Save
 * writes it as hidden draft blocks for the client instead of a program in the
 * coach's own My programs. The draft is the same kind the program builder and
 * Program Intelligence save (client_visible false, no dates, a ready
 * program_intel_jobs row), so the client's Training tab offers it under
 * Schedule, with its overlap check and dates, and nothing the client runs is
 * touched here.
 *
 * Every week is written out as the import had it (the plan is cleaned by the
 * same SQL as a member's save, and its rows by the same function that starts a
 * member's program), so nothing is collapsed to week 1.
 *
 * Who: the client's assigned coach, or an admin. The import must be the
 * caller's own and not saved yet. An exercise must be one the client may use:
 * the app library, the coach's own, or the client's own; never another
 * coach's private exercise.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const Input = z.object({
  importId: z.string().uuid(),
  clientId: z.string().uuid(),
  title: z.string().trim().max(80),
  plan: z.object({ v: z.literal(1), blocks: z.array(z.unknown()).min(1).max(8) }).passthrough(),
});

type CleanExercise = { exercise_id: string } & Record<string, unknown>;
type CleanPlan = {
  v: 1;
  blocks: Array<{ key: string; name: string; weeks: Array<{ key: string; days: Array<{ key: string; title: string; focus?: string; exercises: CleanExercise[] }> }> }>;
};

async function assertCanProgram(ctx: { supabase: unknown; userId: string }, clientId: string): Promise<void> {
  const db = ctx.supabase as any;
  const { data: admin } = await db.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (admin) return;
  const { data: assigned } = await db.rpc("is_assigned_coach", { _client_id: clientId });
  if (assigned) return;
  throw new Error("Only this client's coach can import a program for them.");
}

/** The exercises a plan uses that its client may not: another coach's (or member's) own. */
export function foreignExercises(
  rows: Array<{ id: string; name: string; owner_user_id: string | null }>,
  allowed: Array<string | null | undefined>,
): string[] {
  const ok = new Set(allowed.filter(Boolean));
  return rows.filter((r) => r.owner_user_id && !ok.has(r.owner_user_id)).map((r) => r.name);
}

export const importProgramForClient = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => Input.parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context as any;
    await assertCanProgram(context as any, data.clientId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as any;

    const { data: imp } = await admin
      .from("program_imports")
      .select("id, user_id, status, file_name, file_paths, files_deleted_at")
      .eq("id", data.importId)
      .maybeSingle();
    if (!imp || imp.user_id !== userId) throw new Error("Import not found.");
    if (imp.status === "saved") throw new Error("This import is already saved.");
    if (imp.status !== "ready") throw new Error("This import isn't ready to save.");

    const { data: client } = await admin.from("clients").select("id, user_id, full_name").eq("id", data.clientId).maybeSingle();
    if (!client) throw new Error("Client not found.");

    // checked and cleaned exactly as a member's save is (limits, numbers, archived exercises)
    const { data: cleaned, error: cleanError } = await admin.rpc("athlete_program_clean_plan", { _plan: data.plan });
    if (cleanError) throw new Error(cleanError.message);
    const plan = cleaned as CleanPlan;

    const ids = [...new Set(plan.blocks.flatMap((b) => b.weeks.flatMap((w) => w.days.flatMap((d) => d.exercises.map((e) => e.exercise_id)))))];
    const used: Array<{ id: string; name: string; owner_user_id: string | null }> = [];
    for (let i = 0; i < ids.length; i += 150) {
      const { data: rows, error } = await admin.from("exercises").select("id, name, owner_user_id").in("id", ids.slice(i, i + 150));
      if (error) throw new Error(error.message);
      used.push(...(rows ?? []));
    }
    const foreign = foreignExercises(used, [userId, client.user_id]);
    if (foreign.length)
      throw new Error(
        `${foreign[0]}${foreign.length > 1 ? ` and ${foreign.length - 1} more` : ""} ${foreign.length === 1 ? "is" : "are"} in someone else's private library. Swap for yours or an app exercise.`,
      );

    const title = data.title || "Imported program";
    const { draftBlockName } = await import("@/lib/program-intel/pipeline.server");
    const created: string[] = [];
    try {
      for (const [bi, b] of plan.blocks.entries()) {
        const { data: block, error } = await admin
          .from("pl_blocks")
          .insert({
            client_id: data.clientId,
            name: draftBlockName(plan.blocks.length > 1 ? b.name : title, bi, plan.blocks.length),
            weeks: b.weeks.length,
            status: "Draft",
            client_visible: false,
            start_date: null,
            end_date: null,
            coach_notes: `Imported${imp.file_name ? ` from ${String(imp.file_name).slice(0, 120)}` : ""} (${title}). Not visible to the client until you schedule it.`,
            created_by: userId,
            sort_order: 1000 + bi,
          })
          .select("id")
          .single();
        if (error) throw new Error(error.message);
        created.push(block.id);
        // a day in a later week points at the same day in week 1 (found by its key, never its place)
        const firstDay = new Map<string, string>();
        for (const [wi, w] of b.weeks.entries()) {
          const { data: week, error: we } = await admin.from("pl_weeks").insert({ block_id: block.id, week_index: wi + 1 }).select("id").single();
          if (we) throw new Error(we.message);
          for (const [di, d] of w.days.entries()) {
            const { data: day, error: de } = await admin
              .from("pl_days")
              .insert({
                week_id: week.id,
                day_index: di + 1,
                title: d.title,
                focus: d.focus ?? null,
                source_day_id: wi > 0 ? firstDay.get(d.key) ?? null : null,
                is_custom: false,
              })
              .select("id")
              .single();
            if (de) throw new Error(de.message);
            if (wi === 0) firstDay.set(d.key, day.id);
            const { error: re } = await admin.rpc("athlete_program_insert_rows", { _day: day.id, _exercises: d.exercises });
            if (re) throw new Error(re.message);
          }
        }
      }
    } catch (e) {
      for (const id of created) await admin.from("pl_blocks").delete().eq("id", id);
      throw e;
    }

    const { data: job, error: jobError } = await admin
      .from("program_intel_jobs")
      .insert({
        client_id: data.clientId,
        created_by: userId,
        kind: "generate",
        status: "ready",
        brain: "powerlifting",
        scope: { kind: "builder" },
        options: { source: "program_import", importId: imp.id },
        result: {
          blockIds: created,
          program: { program_name: title },
          audit: { overall: "passed", source: "program_import" },
          setup: { startDate: new Date().toISOString().slice(0, 10) },
        },
        finished_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    if (jobError || !job) {
      for (const id of created) await admin.from("pl_blocks").delete().eq("id", id);
      throw new Error(jobError?.message ?? "Couldn't save the draft");
    }

    await admin.from("program_imports").update({ status: "saved", progress: null, updated_at: new Date().toISOString() }).eq("id", imp.id);
    if (!imp.files_deleted_at) {
      const { deleteImportFiles } = await import("./import.server");
      await deleteImportFiles(admin, imp.id, imp.file_paths ?? []);
    }
    return { ok: true as const, jobId: job.id as string, blockIds: created, clientName: (client.full_name as string | null) ?? null };
  });
