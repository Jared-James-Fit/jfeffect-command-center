import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertAdminView } from "@/lib/permissions.server";

/**
 * Admin archive / restore / safe-delete for the exercise library.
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

/** An admin, or the coach who owns this exercise (My exercises). */
async function assertAdminOrOwner(ctx: { supabase: any; userId: string }, exerciseId: string) {
  const { data: isAdmin } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (isAdmin === true) return;
  const { data: row, error } = await ctx.supabase.from("exercises").select("owner_user_id").eq("id", exerciseId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row || row.owner_user_id !== ctx.userId) {
    throw new Error("You can change your own exercises. The global library is managed by an admin.");
  }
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
    await assertAdminOrOwner(context as any, data.exerciseId);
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
    // Your own exercise (My exercises): gone if nothing uses it, else archived so
    // history, PRs and programs keep it (0062 delete_own_exercise).
    const { data: own } = await context.supabase
      .from("exercises").select("owner_user_id").eq("id", data.exerciseId).maybeSingle();
    if (own?.owner_user_id && own.owner_user_id === context.userId) {
      const { data: outcome, error } = await (context.supabase as any).rpc("delete_own_exercise", { _exercise: data.exerciseId });
      if (error) throw new Error(error.message);
      return { id: data.exerciseId, outcome: outcome as "deleted" | "archived" };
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

/**
 * Move a coach's exercise into the global library. Admin only, always explicit:
 * a coach's exercise never becomes global on its own. The database refuses it
 * (23505) when the global library already has the same exercise; merge it
 * there instead ("Make alias").
 */
export const promoteExerciseToGlobal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => IdInput.parse(data))
  .handler(async ({ data, context }) => {
    await assertAdmin(context as any);
    const { data: before, error: readError } = await context.supabase
      .from("exercises").select("id, name, owner_user_id").eq("id", data.exerciseId).maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!before) throw new Error("Exercise not found.");
    if (!before.owner_user_id) return { id: before.id, name: before.name, alreadyGlobal: true };
    const { data: row, error } = await context.supabase
      .from("exercises")
      .update({ owner_user_id: null })
      .eq("id", data.exerciseId)
      .select("id, name, owner_user_id, promoted_at")
      .maybeSingle();
    if (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new Error(`The global library already has "${before.name}". Make this one an alias of it instead.`);
      }
      throw new Error(error.message);
    }
    if (!row || row.owner_user_id) throw new Error("The exercise didn't move. Reload and try again.");
    return { id: row.id as string, name: row.name as string, alreadyGlobal: false };
  });
