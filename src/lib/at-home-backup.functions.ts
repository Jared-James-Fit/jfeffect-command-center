import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { singleWorkout } from "@/lib/workouts/single-workout";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  AT_HOME_BACKUP_DEFINITIONS_KEY,
  AT_HOME_BACKUP_SESSIONS_BLOCK_NAME,
  AT_HOME_BACKUP_SESSIONS_KEY,
  AT_HOME_BACKUP_SUBTITLE,
  LOGGED_WORKOUT_NAME_MAX,
  LOGGED_WORKOUT_TITLE,
  normalizeLoggedWorkoutName,
  LOGGED_WORKOUTS_BLOCK_NAME,
  backupSessionDedupeKey,
  backupSessionTitle,
  cloneBackupRow,
  deriveAtHomeBackupLifecycle,
  isAtHomeBackupClient,
  summarizeBackupDefinition,
} from "@/lib/at-home-backup";

// ─────────────────────────────────────────────────────────────────────────────
// At-Home Backup Workouts — server functions.
//
// Reads/writes go through the privileged client AFTER the caller is
// authorized, because the definitions block is client_visible = false and
// therefore invisible to the client's own RLS policies by design.
// Every write is scoped to the authorized client_id.
// ─────────────────────────────────────────────────────────────────────────────

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

/**
 * The athlete, an admin or their own coach. `backup` (the default) also needs
 * the at-home backup rollout; acting on a session day (a logged workout or a
 * backup: state, remove, cancel) and logging a workout don't.
 */
async function authorize(ctx: { supabase: any; userId: string }, clientId: string, opts: { backup?: boolean } = {}) {
  if (opts.backup !== false && !isAtHomeBackupClient(clientId)) {
    throw new Error("At-home backup workouts are not enabled for this client.");
  }
  const { data: client } = await ctx.supabase
    .from("clients")
    .select("id, user_id, assigned_coach_id, full_name")
    .eq("id", clientId)
    .maybeSingle();
  if (!client) throw new Error("Client not found.");

  if (client.user_id === ctx.userId) return client;

  const { data: isAdmin } = await ctx.supabase.rpc("has_role", {
    _user_id: ctx.userId,
    _role: "admin",
  });
  if (isAdmin === true) return client;

  if (client.assigned_coach_id) {
    const { data: coach } = await ctx.supabase
      .from("coaches")
      .select("id, user_id")
      .eq("id", client.assigned_coach_id)
      .maybeSingle();
    if (coach?.user_id === ctx.userId) return client;
  }
  throw new Error("You don't have permission to use these backup workouts.");
}

async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function loadDefinitionsBlock(db: any, clientId: string) {
  const { data: block } = await db
    .from("pl_blocks")
    .select("id")
    .eq("client_id", clientId)
    .eq("source_template_block_key", AT_HOME_BACKUP_DEFINITIONS_KEY)
    .maybeSingle();
  return block ?? null;
}

async function loadBackupSessionSnapshot(db: any, clientId: string, dayId: string) {
  const { data: day, error: dayReadError } = await db
    .from("pl_days")
    .select("id, week_id, title, scheduled_date, archived, archived_at")
    .eq("id", dayId)
    .maybeSingle();
  if (dayReadError) throw new Error(dayReadError.message);
  if (!day) throw new Error("Workout not found.");

  const { data: week, error: weekReadError } = await db
    .from("pl_weeks")
    .select("block_id")
    .eq("id", day.week_id)
    .maybeSingle();
  if (weekReadError) throw new Error(weekReadError.message);
  if (!week) throw new Error("Backup workout week is missing.");

  const { data: block, error: blockReadError } = await db
    .from("pl_blocks")
    .select("id, client_id, source_template_block_key")
    .eq("id", week.block_id)
    .maybeSingle();
  if (blockReadError) throw new Error(blockReadError.message);
  if (
    !block ||
    block.client_id !== clientId ||
    block.source_template_block_key !== AT_HOME_BACKUP_SESSIONS_KEY
  ) {
    throw new Error("This workout isn't a session you can change here.");
  }

  const { data: instance, error: instanceReadError } = await db
    .from("pl_scheduled_workouts")
    .select("id")
    .eq("client_id", clientId)
    .eq("source_day_id", day.id)
    .maybeSingle();
  if (instanceReadError) throw new Error(instanceReadError.message);

  // A session day is unique to this backup instance. Scope by client + day so
  // a legacy/null instance link can never make a meaningful backup appear empty.
  const { data: completion, error: completionReadError } = await db
    .from("pl_day_completions")
    .select("id, completed_at, client_notes, actual_duration_min, logged_sets_count")
    .eq("client_id", clientId)
    .eq("day_id", day.id)
    .maybeSingle();
  if (completionReadError) throw new Error(completionReadError.message);

  const { data: rows, error: rowsReadError } = await db
    .from("pl_exercise_rows")
    .select("id")
    .eq("day_id", day.id);
  if (rowsReadError) throw new Error(rowsReadError.message);
  const rowIds = (rows ?? []).map((row: any) => row.id);
  const resultsResponse = rowIds.length
    ? await db
        .from("pl_row_results")
        .select("actual_load, actual_reps, actual_rpe, actual_rir, completed_duration_seconds")
        .eq("client_id", clientId)
        .in("row_id", rowIds)
    : { data: [] as any[], error: null };
  if (resultsResponse.error) throw new Error(resultsResponse.error.message);
  const notesResponse = rowIds.length
    ? await db
        .from("pl_exercise_notes")
        .select("id")
        .eq("client_id", clientId)
        .eq("day_id", day.id)
        .limit(1)
    : { data: [] as any[], error: null };
  if (notesResponse.error) throw new Error(notesResponse.error.message);
  const feedbackResponse = completion?.id
    ? await db
        .from("pl_workout_feedback")
        .select("id")
        .eq("completion_id", completion.id)
        .limit(1)
    : { data: [] as any[], error: null };
  if (feedbackResponse.error) throw new Error(feedbackResponse.error.message);
  const results = resultsResponse.data;
  const notes = notesResponse.data;
  const feedback = feedbackResponse.data;

  const hasMeaningfulResult = (results ?? []).some((result: any) => {
    const positive = (value: unknown) => value != null && Number.isFinite(Number(value)) && Number(value) > 0;
    return positive(result.actual_load) || positive(result.actual_reps) ||
      positive(result.actual_rpe) || positive(result.actual_rir) ||
      positive(result.completed_duration_seconds);
  });
  const hasMeaningfulCompletion = !!(
    completion?.client_notes?.trim?.() ||
    Number(completion?.actual_duration_min ?? 0) > 0 ||
    Number(completion?.logged_sets_count ?? 0) > 0 ||
    (notes ?? []).length ||
    (feedback ?? []).length
  );
  const lifecycle = deriveAtHomeBackupLifecycle({
    archived: !!day.archived,
    completedAt: completion?.completed_at ?? null,
    hasMeaningfulData: hasMeaningfulResult || hasMeaningfulCompletion,
  });

  return { day, instance: instance ?? null, completion: completion ?? null, lifecycle };
}

/**
 * The client's sessions block and its one week, made once (race-safe on the
 * block's unique key). Holds at-home backups and workouts logged off-program.
 */
async function ensureSessionsWeek(db: any, clientId: string, nameIfNew: string): Promise<{ blockId: string; weekId: string }> {
  const findBlock = async () => {
    const { data } = await db
      .from("pl_blocks")
      .select("id")
      .eq("client_id", clientId)
      .eq("source_template_block_key", AT_HOME_BACKUP_SESSIONS_KEY)
      .maybeSingle();
    return data as { id: string } | null;
  };
  let sessBlock = await findBlock();
  if (!sessBlock) {
    const { data: created, error } = await db
      .from("pl_blocks")
      .insert({
        client_id: clientId,
        name: nameIfNew,
        // See src/lib/at-home-backup.ts for why sessions are visible.
        client_visible: true,
        status: "Active",
        weeks: 1,
        sort_order: 901,
        source_template_block_key: AT_HOME_BACKUP_SESSIONS_KEY,
        goal: nameIfNew === LOGGED_WORKOUTS_BLOCK_NAME ? "Logged workouts" : "At-home backup",
      })
      .select("id")
      .single();
    if (error) {
      if ((error as any).code !== "23505") throw error;
      sessBlock = await findBlock();
      if (!sessBlock) throw error;
    } else {
      sessBlock = created;
    }
  }
  const { data: week } = await db
    .from("pl_weeks")
    .select("id")
    .eq("block_id", sessBlock!.id)
    .eq("week_index", 1)
    .maybeSingle();
  if (week) return { blockId: sessBlock!.id, weekId: week.id };
  const { data: createdWeek, error: weekErr } = await db
    .from("pl_weeks")
    .insert({ block_id: sessBlock!.id, week_index: 1, notes: "Off-program sessions" })
    .select("id")
    .single();
  if (weekErr) {
    // a concurrent first log made it
    const { data: raced } = await db.from("pl_weeks").select("id").eq("block_id", sessBlock!.id).eq("week_index", 1).maybeSingle();
    if (raced) return { blockId: sessBlock!.id, weekId: raced.id };
    throw weekErr;
  }
  return { blockId: sessBlock!.id, weekId: createdWeek.id };
}

/** List the coach-authored at-home backup templates for a client. */
export const listAtHomeBackupDefinitions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ clientId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await authorize(context as any, data.clientId);
    const db = await admin();

    const block = await loadDefinitionsBlock(db, data.clientId);
    if (!block) return { definitions: [] as any[] };

    const { data: weeks } = await db.from("pl_weeks").select("id").eq("block_id", block.id);
    const weekIds = (weeks ?? []).map((w: any) => w.id);
    if (!weekIds.length) return { definitions: [] as any[] };

    const { data: days } = await db
      .from("pl_days")
      .select("id, day_index, title, subtitle, notes")
      .in("week_id", weekIds)
      .eq("archived", false)
      .order("day_index");
    const dayIds = (days ?? []).map((d: any) => d.id);
    if (!dayIds.length) return { definitions: [] as any[] };

    const { data: rows } = await db
      .from("pl_exercise_rows")
      .select("id, day_id, sort_order, exercise_id, exercise_name_override, sets, reps_text, duration_seconds, measurement_type, notes")
      .in("day_id", dayIds)
      .order("sort_order");

    const exerciseIds = Array.from(
      new Set((rows ?? []).map((r: any) => r.exercise_id).filter(Boolean)),
    ) as string[];
    const nameById = new Map<string, string>();
    if (exerciseIds.length) {
      const { data: exercises } = await db.from("exercises").select("id, name").in("id", exerciseIds);
      for (const e of (exercises ?? []) as any[]) nameById.set(e.id, e.name);
    }

    const rowsByDay = new Map<string, any[]>();
    for (const r of (rows ?? []) as any[]) {
      const list = rowsByDay.get(r.day_id) ?? [];
      list.push(r);
      rowsByDay.set(r.day_id, list);
    }

    return {
      definitions: (days ?? []).map((d: any) => {
        const dayRows = rowsByDay.get(d.id) ?? [];
        return {
          dayId: d.id as string,
          blockId: block.id as string,
          title: backupSessionTitle(d.title),
          notes: (d.notes ?? null) as string | null,
          summary: summarizeBackupDefinition(dayRows),
          exercises: dayRows.map((r: any) => ({
            id: r.id as string,
            name: (r.exercise_name_override ?? nameById.get(r.exercise_id) ?? "Exercise") as string,
            sets: (r.sets ?? null) as number | null,
            reps: (r.reps_text ?? null) as string | null,
            durationSeconds: (r.duration_seconds ?? null) as number | null,
          })),
        };
      }),
    };
  });

/**
 * Instantiate a backup definition as a dated, loggable session.
 *
 * Idempotent: any session for the same definition + date is reused instead
 * of creating a duplicate, including a completed historical session.
 */
export const startAtHomeBackupSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        clientId: z.string().uuid(),
        definitionDayId: z.string().uuid(),
        date: isoDate,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await authorize(context as any, data.clientId);
    const db = await admin();

    // 1) Validate the definition belongs to THIS client's definitions block.
    const defBlock = await loadDefinitionsBlock(db, data.clientId);
    if (!defBlock) throw new Error("No at-home backup workouts are set up yet.");
    const { data: defDay } = await db
      .from("pl_days")
      .select("id, title, notes, week_id, pl_weeks!inner(block_id)")
      .eq("id", data.definitionDayId)
      .maybeSingle();
    if (!defDay || (defDay as any).pl_weeks?.block_id !== defBlock.id) {
      throw new Error("That backup workout is not available.");
    }

    // 2) Ensure the sessions block + week exist (created lazily, once).
    const { weekId: sessWeekId } = await ensureSessionsWeek(db, data.clientId, AT_HOME_BACKUP_SESSIONS_BLOCK_NAME);
    const sessWeek = { id: sessWeekId };

    // 3) Reuse any existing session for the same definition+date. The
    // database key also makes this race-safe across tabs and devices.
    const sessionKey = backupSessionDedupeKey(data.definitionDayId, data.date);
    const findExistingSession = async () => {
      const { data: existingDays } = await db
        .from("pl_days")
        .select("id")
        .eq("at_home_backup_session_key", sessionKey)
        .eq("archived", false)
        .order("created_at", { ascending: true })
        .limit(1);
      return (existingDays ?? [])[0] as any;
    };
    const existing = await findExistingSession();
    if (existing) {
      const { data: inst } = await db
        .from("pl_scheduled_workouts")
        .select("id")
        .eq("client_id", data.clientId)
        .eq("source_day_id", existing.id)
        .maybeSingle();
      return { dayId: existing.id as string, scheduledWorkoutId: (inst?.id ?? null) as string | null, reused: true };
    }

    // 4) Create the session day.
    const { data: lastDay } = await db
      .from("pl_days")
      .select("day_index")
      .eq("week_id", sessWeek!.id)
      .order("day_index", { ascending: false })
      .limit(1)
      .maybeSingle();
    const nextIndex = ((lastDay?.day_index as number | undefined) ?? 0) + 1;

    const { data: newDay, error: dayErr } = await db
      .from("pl_days")
      .insert({
        week_id: sessWeek!.id,
        day_index: nextIndex,
        title: backupSessionTitle((defDay as any).title),
        subtitle: AT_HOME_BACKUP_SUBTITLE,
        notes: (defDay as any).notes ?? null,
        notes_client_visible: true,
        is_custom: true,
        scheduled_date: data.date,
        schedule_source: "manual",
        source_day_id: data.definitionDayId,
        at_home_backup_session_key: sessionKey,
      })
      .select("id")
      .single();
    if (dayErr) {
      // A concurrent request won the unique-key race. Reuse that session
      // rather than creating another calendar item or workout log.
      if ((dayErr as any).code === "23505") {
        const raced = await findExistingSession();
        if (raced) {
          const { data: inst } = await db
            .from("pl_scheduled_workouts")
            .select("id")
            .eq("client_id", data.clientId)
            .eq("source_day_id", raced.id)
            .maybeSingle();
          return { dayId: raced.id as string, scheduledWorkoutId: (inst?.id ?? null) as string | null, reused: true };
        }
      }
      throw dayErr;
    }

    // 5) Clone prescription rows (never any logged result).
    const { data: defRows } = await db
      .from("pl_exercise_rows")
      .select("*")
      .eq("day_id", data.definitionDayId)
      .order("sort_order");
    const payload = (defRows ?? []).map((r: any, i: number) => ({
      day_id: newDay!.id,
      ...cloneBackupRow(r, i),
    }));
    if (payload.length) {
      const { error: rowsErr } = await db.from("pl_exercise_rows").insert(payload);
      if (rowsErr) {
        // Roll back the half-created day so the client never sees an empty session.
        await db.from("pl_days").delete().eq("id", newDay!.id);
        throw rowsErr;
      }
    }

    // 6) Place it on the calendar as a normal scheduled instance.
    const { data: instance, error: instErr } = await db
      .from("pl_scheduled_workouts")
      .insert({
        client_id: data.clientId,
        source_day_id: newDay!.id,
        scheduled_date: data.date,
        schedule_source: "manual",
        note: AT_HOME_BACKUP_SUBTITLE,
      })
      .select("id")
      .single();
    if (instErr) throw instErr;

    return { dayId: newDay!.id as string, scheduledWorkoutId: instance!.id as string, reused: false };
  });

const LoggedWorkoutInput = z.object({ clientId: z.string().uuid(), date: isoDate });

/**
 * Open the client's own workout on a date: the one already there (an unfinished one first,
 * else the newest), or a new empty one. One own workout a day, never a second.
 */
async function openOwnWorkoutOnDate(db: any, clientId: string, date: string) {
  const { weekId } = await ensureSessionsWeek(db, clientId, LOGGED_WORKOUTS_BLOCK_NAME);

  // One logged workout a day (Dec 12 2026): a workout already logged on that date is opened
  // again (an unfinished one first, else the newest), never a second one; more exercises go
  // into it with Add exercise.
  const { data: sameDay, error: sameErr } = await db
    .from("pl_days")
    .select("id, day_index")
    .eq("week_id", weekId)
    .eq("scheduled_date", date)
    .eq("archived", false)
    .is("deleted_at", null)
    .is("at_home_backup_session_key", null)
    .order("day_index", { ascending: false });
  if (sameErr) throw sameErr;
  const existing = ((sameDay ?? []) as any[]).map((d) => d.id as string);
  if (existing.length) {
    const { data: done } = await db
      .from("pl_day_completions")
      .select("day_id")
      .eq("client_id", clientId)
      .in("day_id", existing)
      .not("completed_at", "is", null);
    const finished = new Set(((done ?? []) as any[]).map((c) => c.day_id));
    const reuse = existing.find((id) => !finished.has(id)) ?? existing[0];
    const { data: inst } = await db
      .from("pl_scheduled_workouts")
      .select("id")
      .eq("client_id", clientId)
      .eq("source_day_id", reuse)
      .maybeSingle();
    return { dayId: reuse, scheduledWorkoutId: (inst?.id ?? null) as string | null, reused: true, finished: finished.has(reuse) };
  }

  const { data: lastDay } = await db
    .from("pl_days")
    .select("day_index")
    .eq("week_id", weekId)
    .order("day_index", { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data: newDay, error: dayErr } = await db
    .from("pl_days")
    .insert({
      week_id: weekId,
      day_index: ((lastDay?.day_index as number | undefined) ?? 0) + 1,
      title: LOGGED_WORKOUT_TITLE,
      is_custom: true,
      // Off-program: done it counts, left empty it's never a missed workout.
      is_optional: true,
      scheduled_date: date,
      schedule_source: "manual",
      schedule_locked: true,
    })
    .select("id")
    .single();
  if (dayErr) throw dayErr;
  const { data: instance, error: instErr } = await db
    .from("pl_scheduled_workouts")
    .insert({
      client_id: clientId,
      source_day_id: newDay!.id,
      scheduled_date: date,
      schedule_source: "manual",
    })
    .select("id")
    .single();
  if (instErr) {
    await db.from("pl_days").delete().eq("id", newDay!.id);
    throw instErr;
  }
  return { dayId: newDay!.id as string, scheduledWorkoutId: instance!.id as string, reused: false, finished: false };
}

/**
 * Log a workout off-program: a dated day in the client's sessions block,
 * opened in the logger with no exercises (they add what they did). One a day:
 * a workout already logged on that date is opened instead, so the day never
 * holds two. Any date: today or a past day it is logged, a day ahead it is planned.
 */
export const startLoggedWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => LoggedWorkoutInput.parse(d))
  .handler(async ({ data, context }) => {
    await authorize(context as any, data.clientId, { backup: false });
    // Any date: logged on today or a day that's passed, planned on a day ahead (Dec 12 2026), up to a year out.
    const latest = new Date(Date.now() + 366 * 86_400_000).toISOString().slice(0, 10);
    if (data.date > latest) throw new Error("You can plan a workout up to a year ahead.");
    const db = await admin();
    const { finished: _f, ...opened } = await openOwnWorkoutOnDate(db, data.clientId, data.date);
    return opened;
  });

/**
 * Put a one-workout program (pasted, uploaded or built) on a day (Dec 12 2026):
 * the member's own workout on that date is opened (one a day, the same rule as
 * the + menu) and the program's exercises are copied into it. A day that
 * already has their workout gets them added after what's there; a day whose
 * workout is finished is left alone. Today or a past day it is logged, a day
 * ahead it is planned. The program stays in My programs, unchanged.
 */
export const addProgramWorkoutToDay = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ clientId: z.string().uuid(), programId: z.string().uuid(), date: isoDate }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const client = await authorize(context as any, data.clientId, { backup: false });
    const latest = new Date(Date.now() + 366 * 86_400_000).toISOString().slice(0, 10);
    if (data.date > latest) throw new Error("You can plan a workout up to a year ahead.");
    const db = await admin();
    // only the athlete's own program (a copy of someone else's is theirs once saved)
    const { data: prog, error: progErr } = await db
      .from("athlete_programs")
      .select("id, owner_id, title, plan, archived_at")
      .eq("id", data.programId)
      .maybeSingle();
    if (progErr) throw new Error(progErr.message);
    if (!prog || prog.archived_at || !client.user_id || prog.owner_id !== client.user_id) {
      throw new Error("That program isn't in your programs.");
    }
    const one = singleWorkout(prog.plan, prog.title ?? "");
    if (!one) throw new Error("This program has more than one workout. Start it from its page instead.");

    const opened = await openOwnWorkoutOnDate(db, data.clientId, data.date);
    if (opened.finished) throw new Error("You've finished your workout that day. Pick another day.");
    const { data: added, error } = await db.rpc("athlete_program_fill_logged_day", {
      _program: prog.id,
      _day: opened.dayId,
    });
    if (error) {
      // a workout made just for this goes again, so the day isn't left with an empty one
      if (!opened.reused) {
        if (opened.scheduledWorkoutId) await db.from("pl_scheduled_workouts").delete().eq("id", opened.scheduledWorkoutId);
        await db.from("pl_days").delete().eq("id", opened.dayId);
      }
      throw new Error(error.message);
    }
    // still called "Workout": it takes the workout's name; a name they gave it stays
    const title = normalizeLoggedWorkoutName(one.title);
    if (title) {
      await db.from("pl_days").update({ title }).eq("id", opened.dayId).eq("title", LOGGED_WORKOUT_TITLE);
    }
    return {
      dayId: opened.dayId,
      scheduledWorkoutId: opened.scheduledWorkoutId,
      reused: opened.reused,
      added: Number(added ?? 0),
    };
  });

/**
 * Name a workout logged off-program ("Upper Pump", "Hotel gym"). An empty name
 * hands it back to the automatic one (its focus, e.g. "Push"). Only a logged
 * workout of this client: a program's or an at-home backup's name is the coach's.
 */
export const renameLoggedWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        clientId: z.string().uuid(),
        dayId: z.string().uuid(),
        // generous here: the name is cleaned and capped below
        name: z.string().max(LOGGED_WORKOUT_NAME_MAX * 4),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await authorize(context as any, data.clientId, { backup: false });
    const db = await admin();
    // ownership: a day in this client's sessions block
    await loadBackupSessionSnapshot(db, data.clientId, data.dayId);
    const { data: day, error: readErr } = await db
      .from("pl_days")
      .select("id, at_home_backup_session_key")
      .eq("id", data.dayId)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!day || day.at_home_backup_session_key) throw new Error("Only a workout you logged yourself can be renamed.");
    const title = normalizeLoggedWorkoutName(data.name) || LOGGED_WORKOUT_TITLE;
    const { error } = await db.from("pl_days").update({ title }).eq("id", data.dayId);
    if (error) throw new Error(error.message);
    return { ok: true as const, title };
  });

/** Client-safe state for an instantiated backup. The server remains authoritative. */
export const getAtHomeBackupSessionState = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ clientId: z.string().uuid(), dayId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await authorize(context as any, data.clientId, { backup: false });
    const snapshot = await loadBackupSessionSnapshot(await admin(), data.clientId, data.dayId);
    return {
      lifecycle: snapshot.lifecycle,
      scheduledWorkoutId: snapshot.instance?.id ?? null,
      title: snapshot.day.title as string | null,
    };
  });

/** Remove an unlogged disposable backup session without touching source definitions. */
export const removeEmptyAtHomeBackupSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ clientId: z.string().uuid(), dayId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await authorize(context as any, data.clientId, { backup: false });
    const db = await admin();
    const snapshot = await loadBackupSessionSnapshot(db, data.clientId, data.dayId);
    if (snapshot.lifecycle !== "empty") {
      throw new Error("This workout has logged sets, so it can't be removed.");
    }

    // Empty completion shells are disposable, but result/note/feedback data is
    // refused above and therefore can never be deleted by this client action.
    const { error: completionError } = await db
      .from("pl_day_completions")
      .delete()
      .eq("client_id", data.clientId)
      .eq("day_id", snapshot.day.id);
    if (completionError) throw completionError;
    if (snapshot.instance?.id) {
      const { error: instanceError } = await db
        .from("pl_scheduled_workouts")
        .delete()
        .eq("id", snapshot.instance.id)
        .eq("client_id", data.clientId);
      if (instanceError) throw instanceError;
    }
    const { error: dayError } = await db
      .from("pl_days")
      .delete()
      .eq("id", snapshot.day.id);
    if (dayError) throw dayError;
    return { ok: true as const, lifecycle: "removed" as const };
  });

/**
 * Delete a workout the athlete logged themselves, whatever is in it (Dec 10
 * 2026). The database never deletes a day holding logged training
 * (pl_guard_history_delete): that guard keeps program edits from wiping
 * history. Deleting your own off-program workout is the deliberate case, so its
 * logged sets and its finish go first (neither is guarded), then the day, which
 * takes its rows, warm-ups, notes, review and Crew post with it. Set videos stay
 * in the athlete's library (their link is set null). Each step only removes
 * more, so a failure part way leaves less behind and Delete can simply be
 * tapped again. Program workouts and at-home backups are refused.
 */
export const deleteLoggedWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ clientId: z.string().uuid(), dayId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await authorize(context as any, data.clientId, { backup: false });
    const db = await admin();
    // ownership: a day in this client's sessions block
    const snapshot = await loadBackupSessionSnapshot(db, data.clientId, data.dayId);
    const { data: day, error: readErr } = await db
      .from("pl_days")
      .select("id, at_home_backup_session_key")
      .eq("id", data.dayId)
      .maybeSingle();
    if (readErr) throw new Error(readErr.message);
    if (!day || day.at_home_backup_session_key) throw new Error("Only a workout you logged yourself can be deleted here.");

    const { data: rows, error: rowsErr } = await db.from("pl_exercise_rows").select("id").eq("day_id", data.dayId);
    if (rowsErr) throw new Error(rowsErr.message);
    const rowIds = ((rows ?? []) as any[]).map((r) => r.id as string);
    let deletedSets = 0;
    if (rowIds.length) {
      const { data: gone, error } = await db.from("pl_row_results").delete().in("row_id", rowIds).select("id");
      if (error) throw new Error(error.message);
      deletedSets = (gone ?? []).length;
    }
    const { error: completionErr } = await db.from("pl_day_completions").delete().eq("day_id", data.dayId);
    if (completionErr) throw new Error(completionErr.message);
    const { error: instanceErr } = await db
      .from("pl_scheduled_workouts")
      .delete()
      .eq("client_id", data.clientId)
      .eq("source_day_id", data.dayId);
    if (instanceErr) throw new Error(instanceErr.message);
    const { error: dayErr } = await db.from("pl_days").delete().eq("id", snapshot.day.id);
    if (dayErr) throw new Error(dayErr.message);
    return { ok: true as const, deletedSets };
  });

/** Archive a logged backup so its history remains while it stops being active today. */
export const cancelAtHomeBackupSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ clientId: z.string().uuid(), dayId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await authorize(context as any, data.clientId, { backup: false });
    const db = await admin();
    const snapshot = await loadBackupSessionSnapshot(db, data.clientId, data.dayId);
    if (snapshot.lifecycle === "completed") {
      throw new Error("Completed backup workouts are historical training and cannot be cancelled here.");
    }
    if (snapshot.lifecycle !== "in_progress") {
      throw new Error("Only a backup with logged training data can be cancelled.");
    }

    const { error: archiveError } = await db
      .from("pl_days")
      .update({
        archived: true,
        archived_at: new Date().toISOString(),
        archived_by: context.userId,
      })
      .eq("id", snapshot.day.id)
      .eq("archived", false);
    if (archiveError) throw archiveError;
    if (snapshot.instance?.id) {
      const { error: instanceError } = await db
        .from("pl_scheduled_workouts")
        .delete()
        .eq("id", snapshot.instance.id)
        .eq("client_id", data.clientId);
      if (instanceError) throw instanceError;
    }
    return { ok: true as const, lifecycle: "cancelled" as const };
  });

/** Coach view: recent instantiated backup sessions with completion state. */
export const listAtHomeBackupSessions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ clientId: z.string().uuid(), limit: z.number().int().min(1).max(50).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await authorize(context as any, data.clientId);
    const db = await admin();

    const { data: block } = await db
      .from("pl_blocks")
      .select("id")
      .eq("client_id", data.clientId)
      .eq("source_template_block_key", AT_HOME_BACKUP_SESSIONS_KEY)
      .maybeSingle();
    if (!block) return { sessions: [] as any[] };

    const { data: weeks } = await db.from("pl_weeks").select("id").eq("block_id", block.id);
    const weekIds = (weeks ?? []).map((w: any) => w.id);
    if (!weekIds.length) return { sessions: [] as any[] };

    const { data: days } = await db
      .from("pl_days")
      .select("id, title, scheduled_date, archived, archived_at")
      .in("week_id", weekIds)
      .order("scheduled_date", { ascending: false })
      .limit(data.limit ?? 10);
    const dayIds = (days ?? []).map((d: any) => d.id);
    if (!dayIds.length) return { sessions: [] as any[] };

    const { data: completions } = await db
      .from("pl_day_completions")
      .select("day_id, completed_at")
      .eq("client_id", data.clientId)
      .in("day_id", dayIds);
    const doneById = new Map<string, string>();
    for (const c of (completions ?? []) as any[]) {
      if (c.completed_at) doneById.set(c.day_id, c.completed_at);
    }

    return {
      sessions: (days ?? []).map((d: any) => ({
        dayId: d.id as string,
        title: d.title as string,
        date: (d.scheduled_date ?? null) as string | null,
        completedAt: doneById.get(d.id) ?? null,
        lifecycle: deriveAtHomeBackupLifecycle({
          archived: !!d.archived,
          completedAt: doneById.get(d.id) ?? null,
          hasMeaningfulData: false,
        }),
        cancelledAt: (d.archived_at ?? null) as string | null,
      })),
    };
  });