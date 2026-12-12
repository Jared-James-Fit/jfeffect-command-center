import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { notesForReplacement, replacementNoteParts } from "@/lib/exercise-replacement-notes";
import type { SwapFields, SwapReceiptRow } from "@/lib/exercise-swap-receipt.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { moveExerciseInFutureDays } from "@/lib/exercise-move-db";

const ImpactInput = z.object({ rowId: z.string().uuid() });
const ApplyInput = z.object({
  rowId: z.string().uuid(),
  newExerciseId: z.string().uuid(),
  scope: z.enum(["today", "future"]),
});

type RowCtx = {
  rowId: string;
  dayId: string;
  weekIndex: number;
  dayIndex: number;
  date: string | null;
  blockId: string;
  clientId: string | null;
  exerciseId: string | null;
  exerciseNameOverride: string | null;
};

async function loadRowContext(supabase: any, rowId: string): Promise<RowCtx> {
  const { data: row, error } = await supabase
    .from("pl_exercise_rows")
    .select("id, day_id, exercise_id, exercise_name_override, pl_days!inner(day_index, scheduled_date, pl_weeks!inner(block_id, week_index, pl_blocks!inner(client_id)))")
    .eq("id", rowId)
    .maybeSingle();
  if (error) throw error;
  if (!row) throw new Error("Row not found");
  const week = (row as any).pl_days?.pl_weeks;
  const block = week?.pl_blocks;
  return {
    rowId: row.id,
    dayId: row.day_id,
    weekIndex: week?.week_index,
    dayIndex: (row as any).pl_days?.day_index,
    date: (row as any).pl_days?.scheduled_date ?? null,
    blockId: week?.block_id,
    clientId: block?.client_id ?? null,
    exerciseId: row.exercise_id ?? null,
    exerciseNameOverride: row.exercise_name_override ?? null,
  };
}

/**
 * Find sibling rows in the same block that:
 *   - reference the same exercise_id as the source row,
 *   - sit on a different day than the source row,
 *   - belong to a day with no completion record (day not started/finished).
 * Template blocks (client_id IS NULL) are excluded — never mutate templates.
 */
async function findFutureSiblings(supabase: any, ctx: RowCtx): Promise<{ id: string; day_id: string }[]> {
  if (!ctx.clientId) return [];
  if (!ctx.exerciseId && !ctx.exerciseNameOverride) return [];
  // 1) all week_ids in this block, then day_ids in those weeks. We
  // resolve in two steps because filtering on an embedded resource
  // (pl_weeks.block_id) silently returns no rows on some PostgREST
  // setups — which surfaced as "0 uncompleted workouts affected".
  const { data: weeks, error: weeksErr } = await supabase
    .from("pl_weeks")
    .select("id, week_index")
    .eq("block_id", ctx.blockId)
    .gte("week_index", ctx.weekIndex)
    .eq("manually_completed", false)
    .eq("archived", false)
    .is("deleted_at", null);
  if (weeksErr) throw weeksErr;
  const weekOrder = new Map<string, number>((weeks ?? []).map((w: any) => [w.id, Number(w.week_index)]));
  const weekIds = Array.from(weekOrder.keys());
  if (weekIds.length === 0) return [];
  const { data: days, error: daysErr } = await supabase
    .from("pl_days")
    .select("id, week_id, day_index, scheduled_date")
    .in("week_id", weekIds)
    .eq("archived", false)
    .is("deleted_at", null);
  if (daysErr) throw daysErr;
  const dayIds = (days ?? [])
    .filter((day: any) => {
      if (day.id === ctx.dayId) return false;
      if (day.scheduled_date && ctx.date) {
        if (day.scheduled_date !== ctx.date) return day.scheduled_date > ctx.date;
      }
      const week = weekOrder.get(day.week_id) ?? 0;
      return week > ctx.weekIndex || (week === ctx.weekIndex && day.day_index > ctx.dayIndex);
    })
    .map((day: any) => day.id);
  if (dayIds.length === 0) return [];

  // 2) drop any day that has a completion record
  const { data: completions, error: cErr } = await supabase
    .from("pl_day_completions")
    .select("day_id")
    .in("day_id", dayIds);
  if (cErr) throw cErr;
  const completedSet = new Set((completions ?? []).map((c: any) => c.day_id));
  const openDayIds = dayIds.filter((id: string) => !completedSet.has(id));
  if (openDayIds.length === 0) return [];

  // 3) matching rows on those days — match by exercise_id when we have
  // one, but ALSO fall back to name matching (linked exercise name or
  // free-text override). Coaches often duplicate an exercise across
  // weeks with the same name but different exercise records, which
  // previously reported "0 uncompleted workouts affected" and blocked
  // the "Future workouts in this block" option entirely.
  let srcName: string | null = ctx.exerciseNameOverride;
  if (!srcName && ctx.exerciseId) {
    const { data: srcEx, error } = await supabase
      .from("exercises")
      .select("name")
      .eq("id", ctx.exerciseId)
      .maybeSingle();
    if (error) throw error;
    srcName = (srcEx as any)?.name ?? null;
  }
  const { data: rows, error: rErr } = await supabase
    .from("pl_exercise_rows")
    .select("id, day_id, exercise_id, exercise_name_override, exercises(name)")
    .in("day_id", openDayIds);
  if (rErr) throw rErr;
  const normalizedSrc = (srcName ?? "").trim().toLowerCase();
  // A workout that's been started has sets on it: those are history and keep
  // the exercise they were logged as, whatever the day's completion says.
  const candidateIds = ((rows ?? []) as any[]).map((r) => r.id);
  const logged = await rowsWithLoggedSets(supabase, candidateIds);
  const matches: { id: string; day_id: string }[] = [];
  for (const r of (rows ?? []) as any[]) {
    if (logged.has(r.id)) continue;
    if (ctx.exerciseId && r.exercise_id === ctx.exerciseId) {
      matches.push({ id: r.id, day_id: r.day_id });
      continue;
    }
    if (normalizedSrc) {
      const rowName = ((r.exercise_name_override ?? r.exercises?.name) ?? "")
        .trim()
        .toLowerCase();
      if (rowName && rowName === normalizedSrc) matches.push({ id: r.id, day_id: r.day_id });
    }
  }
  return matches;
}

/** The rows among `rowIds` that already have a set saved on them. */
async function rowsWithLoggedSets(supabase: any, rowIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < rowIds.length; i += 150) {
    const { data, error } = await supabase
      .from("pl_row_results")
      .select("row_id")
      .in("row_id", rowIds.slice(i, i + 150));
    if (error) throw error;
    for (const r of (data ?? []) as any[]) out.add(r.row_id);
  }
  return out;
}

const SWAP_LOGGED_MESSAGE =
  "This exercise already has logged work. Add the replacement to the workout to keep that history.";

type SwapRow = SwapFields & { id: string; day_id: string; updated_at: string };

async function completedDays(supabase: any, ids: string[]) {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase.from("pl_day_completions").select("day_id")
      .in("day_id", ids.slice(i, i + 150)).not("completed_at", "is", null);
    if (error) throw error;
    for (const row of data ?? []) out.add(row.day_id);
  }
  return out;
}

/** Check again on the writer's session. Progress or completion may have arrived since preview. */
async function protectedRows(supabase: any, rows: { id: string; dayId: string }[]) {
  const [logged, completed] = await Promise.all([
    rowsWithLoggedSets(supabase, rows.map((row) => row.id)),
    completedDays(supabase, [...new Set(rows.map((row) => row.dayId))]),
  ]);
  return new Set(rows.filter((row) => logged.has(row.id) || completed.has(row.dayId)).map((row) => row.id));
}

async function writeSwap(supabase: any, rows: { id: string; version: string }[], fields: SwapFields) {
  const { data, error } = await supabase.from("pl_exercise_rows").update(fields)
    .or(rows.map(({ id, version }) => `and(id.eq.${id},updated_at.eq.${version})`).join(","))
    .select("id, updated_at");
  if (error) throw error;
  return (data ?? []) as { id: string; updated_at: string }[];
}

export const getSwapImpact = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => ImpactInput.parse(data))
  .handler(async ({ data, context }) => {
    const ctx = await loadRowContext(context.supabase, data.rowId);
    const [futureRowIds, blocked] = await Promise.all([
      findFutureSiblings(context.supabase, ctx),
      protectedRows(context.supabase, [{ id: ctx.rowId, dayId: ctx.dayId }]),
    ]);
    return {
      blockId: ctx.blockId,
      isTemplate: ctx.clientId === null,
      futureCount: new Set(futureRowIds.map((row) => row.day_id)).size,
      todayLogged: blocked.has(ctx.rowId),
    };
  });

export const applySwap = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => ApplyInput.parse(data))
  .handler(async ({ data, context }) => {
    const ctx = await loadRowContext(context.supabase, data.rowId);
    if (data.scope === "future" && ctx.clientId === null) {
      throw new Error("Cannot swap future workouts on a template block");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { createSwapReceipt } = await import("@/lib/exercise-swap-receipt.server");
    const { data: exercise, error: exerciseError } = await context.supabase
      .from("exercises").select("id").eq("id", data.newExerciseId).eq("archived", false).maybeSingle();
    if (exerciseError) throw exerciseError;
    if (!exercise) throw new Error("That exercise is unavailable.");

    // The caller's own reads authorize the exact rows the server may write.
    const siblingIds = data.scope === "future" ? await findFutureSiblings(context.supabase, ctx) : [];
    const rowIds = [ctx.rowId, ...siblingIds.map((row) => row.id)];
    const rows: SwapRow[] = [];
    for (let i = 0; i < rowIds.length; i += 100) {
      const { data, error } = await context.supabase.from("pl_exercise_rows")
        .select("id, day_id, exercise_id, exercise_name_override, movement_family, notes, updated_at").in("id", rowIds.slice(i, i + 100));
      if (error) throw error;
      rows.push(...(data ?? []));
    }
    const blocked = await protectedRows(supabaseAdmin, rows.map((row) => ({ id: row.id, dayId: row.day_id })));
    const keptToday = blocked.has(ctx.rowId);
    if (keptToday && data.scope === "today") throw new Error(SWAP_LOGGED_MESSAGE);

    // Group identical patches to keep a multi-week swap to a few writes. The
    // version filter leaves a concurrent edit intact, including on Undo.
    const groups = new Map<string, { fields: SwapFields; rows: SwapRow[] }>();
    for (const row of rows) {
      if (blocked.has(row.id) || row.exercise_id === exercise.id) continue;
      const fields = { exercise_id: exercise.id, exercise_name_override: null, movement_family: null, notes: notesForReplacement(row.notes) };
      const key = JSON.stringify(fields);
      const group = groups.get(key) ?? { fields, rows: [] };
      group.rows.push(row);
      groups.set(key, group);
    }
    const receipt: SwapReceiptRow[] = [];
    const workouts = new Set<string>();
    let notesNeedReview = false;
    let skipped = 0;
    for (const { fields, rows: group } of groups.values()) {
      for (let i = 0; i < group.length; i += 30) {
        const batch = group.slice(i, i + 30);
        try {
          const protectedNow = await protectedRows(supabaseAdmin, batch.map((row) => ({ id: row.id, dayId: row.day_id })));
          const writable = batch.filter((row) => !protectedNow.has(row.id));
          const updated = writable.length
            ? await writeSwap(supabaseAdmin, writable.map((row) => ({ id: row.id, version: row.updated_at })), fields)
            : [];
          const versions = new Map(updated.map((row) => [row.id, row.updated_at]));
          skipped += batch.length - updated.length;
          for (const row of writable) {
            const version = versions.get(row.id);
            if (!version) continue;
            const { id, day_id, exercise_id, exercise_name_override, movement_family, notes } = row;
            receipt.push({ id, dayId: day_id, version, before: { exercise_id, exercise_name_override, movement_family, notes } });
            workouts.add(day_id);
            notesNeedReview ||= !!replacementNoteParts(fields.notes).review;
          }
        } catch {
          skipped += batch.length;
        }
      }
    }
    if (!receipt.length && skipped) throw new Error("The workout changed or could not be saved. Refresh and try again.");
    return {
      updatedRowIds: receipt.map(({ id }) => id),
      count: workouts.size,
      keptToday,
      notesNeedReview,
      skipped,
      undoToken: receipt.length ? createSwapReceipt(context.userId, ctx.blockId, receipt) : null,
    };
  });

export const undoExerciseSwap = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ token: z.string().min(1).max(1_000_000) }).parse(data))
  .handler(async ({ data, context }) => {
    const { readSwapReceipt } = await import("@/lib/exercise-swap-receipt.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const receipt = readSwapReceipt(data.token, context.userId);
    const groups = new Map<string, SwapReceiptRow[]>();
    for (const row of receipt.rows) {
      const key = JSON.stringify(row.before);
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
    let restored = 0;
    for (const batch of groups.values()) {
      for (let i = 0; i < batch.length; i += 30) {
        const rows = batch.slice(i, i + 30);
        try {
          const { data: visible, error } = await context.supabase.from("pl_exercise_rows")
            .select("id, day_id, pl_days!inner(pl_weeks!inner(block_id))")
            .in("id", rows.map(({ id }) => id))
            .eq("pl_days.pl_weeks.block_id", receipt.blockId);
          if (error) continue;
          const visibleIds = new Map((visible ?? []).map((r) => [r.id, r.day_id]));
          const blocked = await protectedRows(supabaseAdmin, rows);
          const eligible = rows.filter((r) => visibleIds.get(r.id) === r.dayId && !blocked.has(r.id));
          if (eligible.length) restored += (await writeSwap(supabaseAdmin, eligible, batch[0].before)).length;
        } catch {
          // A failed group leaves its rows untouched. Report exactly how much was restored.
        }
      }
    }
    return { restored, skipped: receipt.rows.length - restored };
  });

const AddExerciseInput = z.object({
  dayId: z.string().uuid(),
  exerciseId: z.string().uuid(),
});

const ReorderExerciseInput = z.object({
  dayId: z.string().uuid(),
  orderedRowIds: z.array(z.string().uuid()).min(1),
});

const MoveInFutureInput = z.object({
  dayId: z.string().uuid(),
  rowId: z.string().uuid(),
  /** Rows directly above / below the moved row, as they were when it was moved. */
  prevRowId: z.string().uuid().nullable(),
  nextRowId: z.string().uuid().nullable(),
});

const RemoveExerciseInput = z.object({
  dayId: z.string().uuid(),
  rowId: z.string().uuid(),
});

async function assertVisibleDay(supabase: any, dayId: string) {
  // Caller-scoped read intentionally authorizes the day through existing RLS.
  const { data, error } = await supabase
    .from("pl_days")
    .select("id")
    .eq("id", dayId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Workout not found");
}

/**
 * Client/coach quick-edit helpers for an in-progress workout. The caller must
 * already be able to read the day through RLS; only the write itself escalates
 * because trainee RLS intentionally keeps prescription rows read-only.
 */
export const addExerciseToWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => AddExerciseInput.parse(data))
  .handler(async ({ data, context }) => {
    await assertVisibleDay(context.supabase, data.dayId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: ex, error: exErr } = await supabaseAdmin
      .from("exercises")
      .select("id, default_measurement_type")
      .eq("id", data.exerciseId)
      .eq("archived", false)
      .maybeSingle();
    if (exErr) throw exErr;
    if (!ex) throw new Error("Exercise not found");

    const { data: existing, error: rowsErr } = await supabaseAdmin
      .from("pl_exercise_rows")
      .select("sort_order")
      .eq("day_id", data.dayId)
      .order("sort_order", { ascending: false })
      .limit(1);
    if (rowsErr) throw rowsErr;
    const nextOrder = Number(existing?.[0]?.sort_order ?? -1) + 1;
    const isTime = (ex as any).default_measurement_type === "time";

    const { data: row, error } = await supabaseAdmin
      .from("pl_exercise_rows")
      .insert({
        day_id: data.dayId,
        exercise_id: data.exerciseId,
        sort_order: nextOrder,
        sets: 1,
        reps_text: isTime ? null : "8–12",
        measurement_type: isTime ? "time" : "reps",
        tracking_type: isTime ? "time" : "reps_weight",
        time_profile: "accessory_compound",
      })
      .select("id")
      .single();
    if (error) throw error;
    return { rowId: row.id };
  });

const ImportedExercise = z
  .object({
    exercise_id: z.string().uuid(),
    sets: z.number().int().min(1).max(20),
    reps: z.string().trim().min(1).max(30),
  })
  .passthrough();
const AddImportedInput = z.object({
  dayId: z.string().uuid(),
  exercises: z.array(ImportedExercise).min(1).max(20),
});

/**
 * A pasted or uploaded workout, added to this workout in one go (Smart
 * Import, Dec 12 2026): each exercise with the sets, reps, RPE / RIR, load or
 * %, rest, tempo and notes it was written with, after the day's own exercises.
 * Cleaned by the same SQL as a member's program save and written by the same
 * row function a started program uses, so the logger, analytics and history
 * read it like any other row. Every exercise must be one the caller can read
 * (the app library, their own, their coach's): checked with their own session.
 */
export const addImportedExercisesToWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => AddImportedInput.parse(data))
  .handler(async ({ data, context }) => {
    await assertVisibleDay(context.supabase, data.dayId);
    const ids = [...new Set(data.exercises.map((e) => e.exercise_id))];
    const { data: readable, error: readErr } = await (context.supabase as any).from("exercises").select("id, archived").in("id", ids);
    if (readErr) throw readErr;
    const ok = new Set(((readable ?? []) as any[]).filter((r) => !r.archived).map((r) => r.id as string));
    if (ids.some((id) => !ok.has(id))) throw new Error("One of those exercises isn't available to you. Pick another.");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as any;
    const plan = { v: 1, blocks: [{ name: "Imported", weeks: [{ days: [{ title: "Imported", exercises: data.exercises }] }] }] };
    const { data: cleaned, error: cleanErr } = await admin.rpc("athlete_program_clean_plan", { _plan: plan });
    if (cleanErr) throw new Error(cleanErr.message);
    const exercises = cleaned.blocks[0].weeks[0].days[0].exercises;

    const { data: before, error: beforeErr } = await admin.from("pl_exercise_rows").select("id, sort_order").eq("day_id", data.dayId);
    if (beforeErr) throw beforeErr;
    const had = new Set(((before ?? []) as any[]).map((r) => r.id as string));
    const offset = Math.max(-1, ...((before ?? []) as any[]).map((r) => Number(r.sort_order ?? 0))) + 1;
    const { error: insErr } = await admin.rpc("athlete_program_insert_rows", { _day: data.dayId, _exercises: exercises });
    if (insErr) throw new Error(insErr.message);
    // the new rows go after the day's own (the row function numbers them from 0)
    const { data: after, error: afterErr } = await admin.from("pl_exercise_rows").select("id, sort_order").eq("day_id", data.dayId).order("sort_order");
    if (afterErr) throw afterErr;
    const added = ((after ?? []) as any[]).filter((r) => !had.has(r.id));
    for (const r of added) {
      const { error } = await admin.from("pl_exercise_rows").update({ sort_order: Number(r.sort_order) + offset }).eq("id", r.id).eq("day_id", data.dayId);
      if (error) throw error;
    }
    return { rowIds: added.map((r) => r.id as string) };
  });

export const reorderWorkoutExercises = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => ReorderExerciseInput.parse(data))
  .handler(async ({ data, context }) => {
    await assertVisibleDay(context.supabase, data.dayId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error: readErr } = await supabaseAdmin
      .from("pl_exercise_rows")
      .select("id")
      .eq("day_id", data.dayId);
    if (readErr) throw readErr;
    const actual = new Set((rows ?? []).map((r: any) => r.id));
    if (data.orderedRowIds.length !== actual.size || data.orderedRowIds.some((id) => !actual.has(id))) {
      throw new Error("Workout order changed. Refresh and try again.");
    }

    for (let i = 0; i < data.orderedRowIds.length; i += 1) {
      const { error } = await supabaseAdmin
        .from("pl_exercise_rows")
        .update({ sort_order: i })
        .eq("id", data.orderedRowIds[i])
        .eq("day_id", data.dayId);
      if (error) throw error;
    }
    return { count: data.orderedRowIds.length };
  });


/**
 * Carry one exercise move to the same workout in later weeks of the block.
 *
 * "Same workout" = same day slot (day_index) in a later week of this client's
 * own block. Workouts with a completion record are left alone (history stays
 * as it was), and template blocks are refused. Only the moved exercise is
 * repositioned — see planMove — and only sort_order is written.
 */
export const moveExerciseInFutureWorkouts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => MoveInFutureInput.parse(data))
  .handler(async ({ data, context }) => {
    await assertVisibleDay(context.supabase, data.dayId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return moveExerciseInFutureDays(supabaseAdmin, data);
  });

/**
 * Remove one exercise from this workout only, reversibly. The row and
 * everything tied to it (logged sets and their reviews, notes, warm-ups, set
 * blocks, % references) moves to pl_exercise_row_trash in one transaction
 * (pl_trash_exercise_row), so Undo / Restore puts it back exactly. Sibling
 * days, other weeks, the program template and the exercise library are never
 * touched.
 */
export const removeExerciseFromWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => RemoveExerciseInput.parse(data))
  .handler(async ({ data, context }) => {
    await assertVisibleDay(context.supabase, data.dayId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: trashId, error } = await (supabaseAdmin as any).rpc("pl_trash_exercise_row", {
      _day_id: data.dayId,
      _row_id: data.rowId,
      _by: (context as any).userId ?? null,
    });
    if (error) throw new Error(error.message || "Could not remove exercise");
    return { removedRowId: data.rowId, dayId: data.dayId, trashId: String(trashId) };
  });

const RestoreExerciseInput = z.object({
  dayId: z.string().uuid(),
  trashId: z.string().uuid(),
});

/** Put a removed exercise back in its workout, sets and all (Undo / Restore). */
export const restoreExerciseToWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => RestoreExerciseInput.parse(data))
  .handler(async ({ data, context }) => {
    await assertVisibleDay(context.supabase, data.dayId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rowId, error } = await (supabaseAdmin as any).rpc("pl_restore_exercise_row", {
      _trash_id: data.trashId,
      _day_id: data.dayId,
    });
    if (error) throw new Error(error.message || "Could not restore exercise");
    return { rowId: String(rowId), dayId: data.dayId };
  });

const ListRemovedInput = z.object({ dayId: z.string().uuid() });

export type RemovedExercise = { trashId: string; rowId: string; name: string; setsLogged: number; removedAt: string };

/** Exercises removed from this workout that can still be put back (newest first). */
export const listRemovedExercises = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => ListRemovedInput.parse(data))
  .handler(async ({ data, context }): Promise<RemovedExercise[]> => {
    await assertVisibleDay(context.supabase, data.dayId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await (supabaseAdmin as any)
      .from("pl_exercise_row_trash")
      .select("id, row_id, removed_at, row_data, results")
      .eq("day_id", data.dayId)
      .is("restored_at", null)
      .order("removed_at", { ascending: false })
      .limit(20);
    if (error) throw error;
    const list = (rows ?? []) as Array<{ id: string; row_id: string; removed_at: string; row_data: any; results: any[] }>;
    const exerciseIds = [...new Set(list.map((t) => t.row_data?.exercise_id).filter(Boolean))];
    const names = new Map<string, string>();
    if (exerciseIds.length) {
      const { data: ex } = await (supabaseAdmin as any).from("exercises").select("id, name").in("id", exerciseIds);
      for (const e of ex ?? []) names.set(e.id, e.name);
    }
    return list.map((t) => ({
      trashId: t.id,
      rowId: t.row_id,
      name: names.get(t.row_data?.exercise_id) ?? t.row_data?.exercise_name_override ?? "Exercise",
      setsLogged: (t.results ?? []).filter((r: any) => r?.completed_at).length,
      removedAt: t.removed_at,
    }));
  });
