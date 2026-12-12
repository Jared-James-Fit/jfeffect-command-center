import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertAdminView } from "@/lib/permissions.server";

/**
 * Archive / restore / safe-delete for the exercise library: admins for the App
 * Library, and anyone for their own custom exercises (My exercises, Coach
 * exercises; see drizzle/migrations/0058_custom_exercises.sql).
 *
 * Archive is the normal removal action: it flips `archived` so every picker
 * (which filters `archived = false`) stops offering the exercise while all
 * historical prescriptions, logs, PRs and analytics stay intact.
 *
 * Permanent delete is only permitted when the exercise has zero relational
 * references. Several FKs on `public.exercises` are ON DELETE SET NULL, so an
 * unguarded delete would silently orphan real training history — the guard
 * below runs before any delete is issued.
 */

const IdInput = z.object({ exerciseId: z.string().uuid() });

/** Tables whose rows would be orphaned or blocked by a hard delete. */
const REFERENCE_TABLES: { table: string; column: string }[] = [
  { table: "member_set_logs", column: "exercise_id" },
  { table: "pl_exercise_rows", column: "exercise_id" },
  { table: "pl_client_maxes", column: "exercise_id" },
  { table: "pl_exercise_notes", column: "exercise_id" },
  { table: "member_exercise_notes", column: "exercise_id" },
  { table: "member_exercise_swaps", column: "exercise_id" },
  { table: "warmup_assignments", column: "exercise_id" },
];

async function assertAdmin(ctx: { supabase: any; userId: string }) {
  const { data, error } = await ctx.supabase.rpc("has_role", {
    _user_id: ctx.userId,
    _role: "admin",
  });
  if (error) throw new Error(error.message);
  if (data !== true) throw new Error("Only admins can manage the exercise library.");
}

async function countReferences(exerciseId: string): Promise<Record<string, number>> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const counts: Record<string, number> = {};
  for (const ref of REFERENCE_TABLES) {
    const { count, error } = await supabaseAdmin
      .from(ref.table as any)
      .select("id", { count: "exact", head: true })
      .eq(ref.column, exerciseId);
    // A missing/inaccessible table must never be read as "safe to delete".
    if (error) throw new Error(`Reference check failed on ${ref.table}: ${error.message}`);
    counts[ref.table] = count ?? 0;
  }
  // Programs people build keep their exercises in a JSON list of days
  // (athlete_programs.days[].exercises[].exercise_id); starting one writes
  // pl_exercise_rows from it, so a deleted exercise would break every start.
  {
    const { count, error } = await supabaseAdmin
      .from("athlete_programs" as any)
      .select("id", { count: "exact", head: true })
      .contains("days", JSON.stringify([{ exercises: [{ exercise_id: exerciseId }] }]));
    if (error) throw new Error(`Reference check failed on athlete_programs: ${error.message}`);
    counts.athlete_programs = count ?? 0;
  }
  return counts;
}

export const getExerciseReferenceCounts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => IdInput.parse(data))
  .handler(async ({ data, context }) => {
    await assertAdminView(context as any);
    const counts = await countReferences(data.exerciseId);
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    return { counts, total, safeToDelete: total === 0 };
  });

export const setExerciseArchived = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    IdInput.extend({ archived: z.boolean() }).parse(data),
  )
  .handler(async ({ data, context }) => {
    // Admins archive App Library exercises; anyone archives their own custom
    // ones. RLS decides (an update nobody may make changes no row).
    const { data: row, error } = await context.supabase
      .from("exercises")
      .update({
        archived: data.archived,
        archived_at: data.archived ? new Date().toISOString() : null,
        archived_by: data.archived ? context.userId : null,
      })
      .eq("id", data.exerciseId)
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error("Exercise not found or you do not have permission to change it.");
    return JSON.parse(JSON.stringify(row)) as { id: string; name: string; archived: boolean | null };
  });

export const deleteExercisePermanently = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => IdInput.parse(data))
  .handler(async ({ data, context }) => {
    // A custom exercise: its owner deletes it. Gone if nothing uses it, else
    // hidden for good, so history, PRs and programs keep it.
    const { data: own } = await context.supabase
      .from("exercises")
      .select("id, library, owner_user_id")
      .eq("id", data.exerciseId)
      .maybeSingle();
    if (own && (own as any).library !== "app") {
      const { data: outcome, error } = await context.supabase.rpc("delete_own_exercise" as any, { _exercise: data.exerciseId });
      if (error) throw new Error(error.message);
      return { id: data.exerciseId, outcome: outcome as "deleted" | "hidden" };
    }
    await assertAdmin(context as any);
    const counts = await countReferences(data.exerciseId);
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    if (total > 0) {
      throw new Error("This exercise is already used in training history. Archive it instead.");
    }
    const { data: row, error } = await context.supabase
      .from("exercises")
      .delete()
      .eq("id", data.exerciseId)
      .select("id")
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new Error("Exercise not found or you do not have permission to delete it.");
    return { id: data.exerciseId, outcome: "deleted" as const };
  });
