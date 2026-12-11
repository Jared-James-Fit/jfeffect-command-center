/**
 * Shared workout completion / review server functions.
 *
 * One implementation, two storage backends. Each function accepts a
 * `ctx` discriminated by `kind`:
 *   - kind: "client" → writes pl_day_completions / pl_workout_feedback /
 *           pl_row_results, scoped to clients.id resolved from auth.uid.
 *   - kind: "member" → writes member_workout_completions /
 *           member_workout_reviews / member_set_logs, scoped to the
 *           enrollment owned by auth.uid.
 *
 * All writes are idempotent. Rapid taps, retries, and offline-queue
 * replays update or return the existing record rather than creating
 * duplicates. Idempotency is enforced by the DB unique constraints
 * applied in the Phase 1 migration; this layer uses UPSERTs and explicit
 * existence checks to surface the existing row.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { cleanReports, legacyColumns, painReportsSchema, reportsForOlderSchema } from "@/lib/pain/report";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  completenessPatch,
  requiredRowsFromExerciseRows,
  summarizeCompleteness,
  type LoggedSetSpec,
  type RequiredRowSpec,
} from "./workout-completeness";
import { filmLabels, filmSetValues } from "./workout-film";
import {
  computeElapsedSeconds,
  computeActiveSeconds,
} from "./workout-duration";
import { sessionDuration, type DurationInput } from "@/lib/workouts/session-duration";

/* -------------------------------------------------------------------------- */
/*  Shared schemas                                                            */
/* -------------------------------------------------------------------------- */

const ClientCtx = z.object({
  kind: z.literal("client"),
  dayId: z.string().uuid(),
  /**
   * Slice 2b: when present, completions are scoped to this
   * pl_scheduled_workouts.id so two calendar instances of the same
   * source day (day_id) keep independent completion state.
   */
  scheduledWorkoutId: z.string().uuid().nullable().optional(),
});
const MemberCtx = z.object({
  kind: z.literal("member"),
  enrollmentId: z.string().uuid(),
  weekIndex: z.number().int().nonnegative(),
  dayIndex: z.number().int().nonnegative(),
});
const Ctx = z.discriminatedUnion("kind", [ClientCtx, MemberCtx]);
type CtxT = z.infer<typeof Ctx>;

/**
 * Slice 2b helper — apply the (client_id, day_id, [scheduled_workout_id])
 * scoping to a pl_day_completions query builder. When `scheduledWorkoutId`
 * is provided, the row is uniquely identified by that column alone
 * (partial-unique from Phase 2 migration). Otherwise the legacy path is
 * used: rows where scheduled_workout_id IS NULL.
 */
function scopeCompletion(
  q: any,
  clientId: string,
  dayId: string,
  scheduledWorkoutId: string | null | undefined,
): any {
  // client_id always: a scheduled instance's id alone must never reach another client's row
  if (scheduledWorkoutId) return q.eq("client_id", clientId).eq("scheduled_workout_id", scheduledWorkoutId);
  return q
    .eq("client_id", clientId)
    .eq("day_id", dayId)
    .is("scheduled_workout_id", null);
}

/** Resolve clients.id for the signed-in user, throwing if not a client. */
async function resolveClientId(supabase: any, userId: string): Promise<string> {
  const { data, error } = await supabase
    .from("clients")
    .select("id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data?.id) throw new Error("No client record for current user");
  return data.id as string;
}

/**
 * Resolve the target clients.id, allowing admins/coaches to act on
 * behalf of a client via POV mode by passing `actAsClientId`. Returns
 * the id plus a `usedOverride` flag so callers can swap to the
 * service-role writer (RLS on pl_* tables is scoped to the client's own
 * auth.uid, so admin-POV writes must bypass it).
 */
async function resolveScopedClientId(
  supabase: any,
  userId: string,
  actAsClientId?: string | null,
): Promise<{ clientId: string; usedOverride: boolean }> {
  if (actAsClientId) {
    const [{ data: isAdmin }, { data: isAssigned }] = await Promise.all([
      supabase.rpc("has_role", { _user_id: userId, _role: "admin" }),
      supabase.rpc("is_assigned_coach_for_client", { _client_id: actAsClientId }),
    ]);
    if (!isAdmin && !isAssigned) {
      throw new Error("Only admins or the client's assigned coach can act on their behalf");
    }
    return { clientId: actAsClientId, usedOverride: true };
  }
  return { clientId: await resolveClientId(supabase, userId), usedOverride: false };
}

/**
 * A coach or admin acting for a client writes with the service role, so check the workout is
 * that client's own first: its scheduled instance and its day's program. Without it, another
 * client's instance id would move their completion, review or sets onto this one.
 */
async function assertWorkoutOwnedBy(
  clientId: string,
  dayId: string | null | undefined,
  scheduledWorkoutId: string | null | undefined,
): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const wrong = () => new Error("That workout isn't on this client's program");
  if (scheduledWorkoutId) {
    const { data, error } = await (supabaseAdmin as any)
      .from("pl_scheduled_workouts").select("client_id").eq("id", scheduledWorkoutId).maybeSingle();
    if (error) throw error;
    if (!data || data.client_id !== clientId) throw wrong();
  }
  if (dayId) {
    const { data: day, error } = await (supabaseAdmin as any).from("pl_days").select("week_id").eq("id", dayId).maybeSingle();
    if (error) throw error;
    if (!day?.week_id) throw wrong();
    const { data: week, error: wErr } = await (supabaseAdmin as any).from("pl_weeks").select("block_id").eq("id", day.week_id).maybeSingle();
    if (wErr) throw wErr;
    const { data: block, error: bErr } = week?.block_id
      ? await (supabaseAdmin as any).from("pl_blocks").select("client_id").eq("id", week.block_id).maybeSingle()
      : { data: null, error: null };
    if (bErr) throw bErr;
    if (!block || block.client_id !== clientId) throw wrong();
  }
}

async function getWriter(usedOverride: boolean, supabase: any) {
  if (!usedOverride) return supabase;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

/** Ensure the signed-in user owns the enrollment. */
async function assertOwnsEnrollment(supabase: any, enrollmentId: string) {
  const { data, error } = await supabase
    .from("member_plan_enrollments")
    .select("id")
    .eq("id", enrollmentId)
    .maybeSingle();
  if (error) throw error;
  if (!data?.id) throw new Error("Enrollment not found or access denied");
}

/* -------------------------------------------------------------------------- */
/*  startWorkout — idempotent "start" upsert                                  */
/* -------------------------------------------------------------------------- */

export const startWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.intersection(Ctx, z.object({ actAsClientId: z.string().uuid().nullable().optional() })).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const nowIso = new Date().toISOString();

    if (data.kind === "client") {
      const { clientId, usedOverride } = await resolveScopedClientId(supabase, userId, (data as any).actAsClientId);
      const writer = await getWriter(usedOverride, supabase);
      const scheduledWorkoutId = (data as any).scheduledWorkoutId ?? null;
      if (usedOverride) await assertWorkoutOwnedBy(clientId, data.dayId, scheduledWorkoutId);
      let existingQ = writer
        .from("pl_day_completions")
        .select("id, started_at, last_activity_at, completed_at");
      if (scheduledWorkoutId) {
        existingQ = existingQ.eq("scheduled_workout_id", scheduledWorkoutId);
      } else {
        existingQ = existingQ
          .eq("client_id", clientId)
          .eq("day_id", data.dayId)
          .is("scheduled_workout_id", null);
      }
      const { data: existing } = await existingQ.maybeSingle();
      if (existing?.id) {
        const patch: any = { last_activity_at: nowIso };
        if (!existing.started_at) patch.started_at = nowIso;
        if (!(existing as any).in_progress_at) patch.in_progress_at = nowIso;
        await writer
          .from("pl_day_completions")
          .update(patch)
          .eq("id", existing.id);
        return { id: existing.id, started_at: existing.started_at ?? nowIso };
      }
      const insertRow: any = {
        client_id: clientId,
        day_id: data.dayId,
        started_at: nowIso,
        in_progress_at: nowIso,
        last_activity_at: nowIso,
        // Starting is not completing. This explicit null prevents the legacy
        // pl_day_completions DEFAULT now() from completing a route-open draft.
        completed_at: null,
        completion_source: "workout_view",
      };
      if (scheduledWorkoutId) insertRow.scheduled_workout_id = scheduledWorkoutId;
      // Slice 2b: partial-unique replacement of the old (client_id, day_id)
      // blanket unique means we can't use a plain onConflict any more; do
      // an insert and let the partial unique surface a duplicate error
      // instead. Existence was already checked above.
      const { data: inserted, error } = await writer
        .from("pl_day_completions")
        .insert(insertRow)
        .select("id, started_at")
        .single();
      if (error) throw error;
      return { id: inserted.id, started_at: inserted.started_at };
    }

    await assertOwnsEnrollment(supabase, data.enrollmentId);
    const { data: existing } = await supabase
      .from("member_workout_completions")
      .select("id, started_at, last_activity_at, completed_at")
      .eq("enrollment_id", data.enrollmentId)
      .eq("week_index", data.weekIndex)
      .eq("day_index", data.dayIndex)
      .maybeSingle();
    if (existing?.id) {
      const patch: any = { last_activity_at: nowIso };
      if (!existing.started_at) patch.started_at = nowIso;
      if (!(existing as any).in_progress_at) patch.in_progress_at = nowIso;
      await supabase
        .from("member_workout_completions")
        .update(patch)
        .eq("id", existing.id);
      return { id: existing.id, started_at: existing.started_at ?? nowIso };
    }
    const { data: inserted, error } = await supabase
      .from("member_workout_completions")
      .upsert(
        {
          enrollment_id: data.enrollmentId,
          week_index: data.weekIndex,
          day_index: data.dayIndex,
          started_at: nowIso,
          in_progress_at: nowIso,
          last_activity_at: nowIso,
          completion_source: "workout_view",
          completed_at: null,
        },
        { onConflict: "enrollment_id,week_index,day_index", ignoreDuplicates: false },
      )
      .select("id, started_at")
      .single();
    if (error) throw error;
    return { id: inserted.id, started_at: inserted.started_at };
  });

/* -------------------------------------------------------------------------- */
/*  updateWorkoutActivity — heartbeat last_activity_at                        */
/* -------------------------------------------------------------------------- */

export const updateWorkoutActivity = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => Ctx.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const nowIso = new Date().toISOString();
    if (data.kind === "client") {
      const clientId = await resolveClientId(supabase, userId);
      // Slice 2c: scope the heartbeat to the specific scheduled instance
      // when the caller provides one so two concurrent instances of the
      // same source day don't cross-update each other's last_activity_at.
      const scheduledWorkoutId = (data as any).scheduledWorkoutId ?? null;
      const base = supabase
        .from("pl_day_completions")
        .update({ last_activity_at: nowIso })
        .is("completed_at", null);
      await scopeCompletion(base, clientId, data.dayId, scheduledWorkoutId);
    } else {
      await assertOwnsEnrollment(supabase, data.enrollmentId);
      await supabase
        .from("member_workout_completions")
        .update({ last_activity_at: nowIso })
        .eq("enrollment_id", data.enrollmentId)
        .eq("week_index", data.weekIndex)
        .eq("day_index", data.dayIndex)
        .is("completed_at", null);
    }
    return { ok: true, last_activity_at: nowIso };
  });

/* -------------------------------------------------------------------------- */
/*  saveSetResult — idempotent upsert by (user, row/exercise, set)            */
/* -------------------------------------------------------------------------- */

const SaveSetInput = z.intersection(
  Ctx,
  z.object({
    setIndex: z.number().int().nonnegative(),
    rowId: z.string().uuid().optional(),         // client
    exerciseIndex: z.number().int().nonnegative().optional(), // member
    reps: z.number().int().nullable().optional(),
    loadLb: z.number().nullable().optional(),
    loadKg: z.number().nullable().optional(),
    rpe: z.union([z.string(), z.number()]).nullable().optional(),
    rir: z.union([z.string(), z.number()]).nullable().optional(),
    isWorkingSet: z.boolean().nullable().optional(),
    notes: z.string().nullable().optional(),
    completedDurationSeconds: z.number().int().nullable().optional(),
  }),
);

export const saveSetResult = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveSetInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const nowIso = new Date().toISOString();

    if (data.kind === "client") {
      if (!data.rowId) throw new Error("rowId required for client kind");
      const clientId = await resolveClientId(supabase, userId);
      // Slice 2c: scope pl_row_results by scheduled_workout_id when present
      // so two calendar instances of the same source day keep independent
      // set logs. When absent, the legacy (client_id, row_id, set_index)
      // unique still applies.
      const scheduledWorkoutId = (data as any).scheduledWorkoutId ?? null;
      const payload: Record<string, any> = {
        client_id: clientId,
        row_id: data.rowId,
        set_index: data.setIndex,
        actual_reps: data.reps ?? null,
        actual_load_lb: data.loadLb ?? null,
        actual_load_kg: data.loadKg ?? null,
        actual_rpe: data.rpe == null ? null : String(data.rpe),
        actual_rir: data.rir == null ? null : String(data.rir),
        is_working_set: data.isWorkingSet ?? null,
        notes: data.notes ?? null,
        completed_duration_seconds: data.completedDurationSeconds ?? null,
        completed_at: nowIso,
      };
      if (scheduledWorkoutId) payload.scheduled_workout_id = scheduledWorkoutId;
      // Old blanket unique was replaced by partial uniques, so an upsert
      // with a single onConflict target no longer covers both paths.
      // Check-then-update/insert instead, scoped by the correct key.
      let existingQ = supabase
        .from("pl_row_results")
        .select("id")
        .eq("row_id", data.rowId)
        .eq("set_index", data.setIndex);
      if (scheduledWorkoutId) {
        existingQ = existingQ.eq("scheduled_workout_id", scheduledWorkoutId);
      } else {
        existingQ = existingQ.eq("client_id", clientId).is("scheduled_workout_id", null);
      }
      const { data: existingRow } = await existingQ.maybeSingle();
      let rowId: string;
      if (existingRow?.id) {
        const { data: updated, error } = await supabase
          .from("pl_row_results")
          .update(payload as any)
          .eq("id", existingRow.id)
          .select("id")
          .single();
        if (error) throw error;
        rowId = updated.id;
      } else {
        const { data: inserted, error } = await supabase
          .from("pl_row_results")
          .insert(payload as any)
          .select("id")
          .single();
        if (error) throw error;
        rowId = inserted.id;
      }
      // Heartbeat — scope to this instance's completion row (or legacy).
      await scopeCompletion(
        supabase
          .from("pl_day_completions")
          .update({ last_activity_at: nowIso })
          .is("completed_at", null),
        clientId,
        data.dayId,
        scheduledWorkoutId,
      );
      return { id: rowId };
    }

    if (data.exerciseIndex == null) throw new Error("exerciseIndex required for member kind");
    await assertOwnsEnrollment(supabase, data.enrollmentId);
    const payload: Record<string, any> = {
      enrollment_id: data.enrollmentId,
      week_index: data.weekIndex,
      day_index: data.dayIndex,
      exercise_index: data.exerciseIndex,
      set_index: data.setIndex,
      reps: data.reps ?? null,
      load_lb: data.loadLb ?? null,
      load_kg: data.loadKg ?? null,
      rpe: data.rpe == null ? null : Number(data.rpe),
      rir: data.rir == null ? null : Number(data.rir),
      is_working_set: data.isWorkingSet ?? null,
      notes: data.notes ?? null,
      completed_duration_seconds: data.completedDurationSeconds ?? null,
      logged_at: nowIso,
    };
    const { data: row, error } = await supabase
      .from("member_set_logs")
      .upsert(payload, {
        onConflict: "enrollment_id,week_index,day_index,exercise_index,set_index",
      })
      .select("id")
      .single();
    if (error) throw error;
    await supabase
      .from("member_workout_completions")
      .update({ last_activity_at: nowIso })
      .eq("enrollment_id", data.enrollmentId)
      .eq("week_index", data.weekIndex)
      .eq("day_index", data.dayIndex)
      .is("completed_at", null);
    return { id: row.id };
  });

/* -------------------------------------------------------------------------- */
/*  completeWorkout — idempotent finish                                        */
/* -------------------------------------------------------------------------- */

const RequiredRowSchema = z.object({
  rowId: z.string(),
  prescribedSets: z.number().int().nullable().optional(),
  metricKind: z.enum(["load_reps", "bodyweight", "timed", "distance", "rpe_only"]),
  skipped: z.boolean().optional(),
});

/* -------------------------------------------------------------------------- */
/*  saveDraft — persist in-flight notes / actual minutes (no completion)      */
/* -------------------------------------------------------------------------- */

const SaveDraftInput = z.intersection(
  Ctx,
  z.object({
    clientNotes: z.string().nullable().optional(),
    actualDurationMin: z.number().int().nonnegative().nullable().optional(),
    actAsClientId: z.string().uuid().nullable().optional(),
  }),
);

export const saveDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SaveDraftInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    if (data.kind === "client") {
      const { clientId, usedOverride } = await resolveScopedClientId(supabase, userId, (data as any).actAsClientId);
      const writer = await getWriter(usedOverride, supabase);
      // Check for an existing row first so we never overwrite completion
      // state (notes-only autosave must not flip a workout to "completed",
      // and editing a finished workout's notes must not clear completed_at
      // via the column default).
      const scheduledWorkoutId = (data as any).scheduledWorkoutId ?? null;
      if (usedOverride) await assertWorkoutOwnedBy(clientId, data.dayId, scheduledWorkoutId);
      const { data: existing } = await scopeCompletion(
        writer.from("pl_day_completions").select("id"),
        clientId,
        data.dayId,
        scheduledWorkoutId,
      ).maybeSingle();
      if (existing?.id) {
        const { error } = await writer
          .from("pl_day_completions")
          .update({
            client_notes: data.clientNotes ?? null,
            actual_duration_min: data.actualDurationMin ?? null,
          })
          .eq("id", existing.id);
        if (error) throw error;
      } else {
        const insertRow: any = {
          client_id: clientId,
          day_id: data.dayId,
          client_notes: data.clientNotes ?? null,
          actual_duration_min: data.actualDurationMin ?? null,
          // Explicit null — the column has DEFAULT now() so omitting this
          // would mark the workout as completed on first note keystroke.
          completed_at: null,
        };
        if (scheduledWorkoutId) insertRow.scheduled_workout_id = scheduledWorkoutId;
        const { error } = await writer
          .from("pl_day_completions")
          .insert(insertRow);
        if (error) throw error;
      }
      return { ok: true };
    }
    await assertOwnsEnrollment(supabase, data.enrollmentId);
    const { error } = await supabase
      .from("member_workout_completions")
      .upsert(
        {
          enrollment_id: data.enrollmentId,
          week_index: data.weekIndex,
          day_index: data.dayIndex,
          notes: data.clientNotes ?? null,
          actual_duration_min: data.actualDurationMin ?? null,
        },
        { onConflict: "enrollment_id,week_index,day_index" },
      );
    if (error) throw error;
    return { ok: true };
  });

const CompleteInput = z.intersection(
  Ctx,
  z.object({
    requiredRows: z.array(RequiredRowSchema).default([]),
    activityTimestamps: z.array(z.string()).optional(),
    completionMethod: z.enum(["manual", "automatic"]).default("manual"),
    completionSource: z.string().optional(),
    sessionRating: z.number().int().min(1).max(5).nullable().optional(),
    notes: z.string().nullable().optional(),
    confirmedMissingLogs: z.boolean().optional(),
    preserveCompleted: z.boolean().optional(),
    requireSavedReview: z.boolean().optional(),
    expectedClientId: z.string().uuid().optional(),
    actualDurationMin: z.number().int().nonnegative().nullable().optional(),
    sessionElapsedSeconds: z.number().int().nonnegative().nullable().optional(),
    sessionWeightTotal: z.number().nullable().optional(),
    sessionWeightUnit: z.enum(["kg", "lb"]).nullable().optional(),
    // Post-workout review fields
    strengthFeel: z.string().nullable().optional(),
    fatigueFeel: z.string().nullable().optional(),
    pain: z.boolean().nullable().optional(),
    hitTarget: z.string().nullable().optional(),
    // Coach/admin POV: act on behalf of the impersonated client.
    actAsClientId: z.string().uuid().nullable().optional(),
  }),
);

export const completeWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CompleteInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const nowIso = new Date().toISOString();

    // 1) Load existing completion row to get started_at + check idempotency.
    // 2) Load logged sets, compute completeness with shared helper.
    // 3) UPSERT completion with computed fields.
    if (data.kind === "client") {
      const { clientId, usedOverride } = await resolveScopedClientId(supabase, userId, (data as any).actAsClientId);
      if (data.expectedClientId && data.expectedClientId !== clientId) {
        throw new Error("Sign in to the original account to finish this workout");
      }
      const writer = await getWriter(usedOverride, supabase);
      const scheduledWorkoutId = (data as any).scheduledWorkoutId ?? null;
      if (usedOverride) await assertWorkoutOwnedBy(clientId, data.dayId, scheduledWorkoutId);
      const lookup = () => scopeCompletion(
        writer.from("pl_day_completions").select("id, started_at, completed_at, last_activity_at"),
        clientId,
        data.dayId,
        scheduledWorkoutId,
      ).maybeSingle();
      const { data: existing, error: lookupError } = await lookup();
      if (lookupError) throw lookupError;

      // Already completed → apply edits (notes / rating / duration) in place
      // rather than silently no-op. Stats (elapsed, logged_sets_count, etc.)
      // are preserved from the original completion.
      if (existing?.completed_at) {
        if (data.preserveCompleted) return { id: existing.id, alreadyCompleted: true };
        const patch: {
          client_notes?: string | null;
          session_rating?: number | null;
          actual_duration_min?: number | null;
        } = {};
        if (data.notes !== undefined) patch.client_notes = data.notes ?? null;
        if (data.sessionRating !== undefined) patch.session_rating = data.sessionRating ?? null;
        if (data.actualDurationMin !== undefined && data.actualDurationMin !== null) {
          patch.actual_duration_min = data.actualDurationMin;
        }
        const hasEdits = Object.keys(patch).length > 0;
        if (hasEdits) {
          const { error } = await writer
            .from("pl_day_completions")
            .update(patch)
            .eq("id", existing.id);
          if (error) throw error;
          // A length typed after Finish is the person's own: measured, said so.
          if (patch.actual_duration_min != null && patch.actual_duration_min > 0) {
            await writer
              .from("pl_day_completions")
              .update({ performed_duration_seconds: patch.actual_duration_min * 60, duration_source: "confirmed", duration_confidence: "high" } as any)
              .eq("id", existing.id)
              .then(() => undefined, () => undefined);
          }
        }
        return { id: existing.id, alreadyCompleted: true, edited: hasEdits };
      }

      if (data.requireSavedReview) {
        if (!existing) return { waitingForReview: true };
        const { data: review, error } = await writer.from("pl_workout_feedback")
          .select("id").eq("completion_id", existing.id).or("review_submitted_at.not.is.null,review_last_edited_at.not.is.null").maybeSingle();
        if (error) throw error;
        if (!review) return { waitingForReview: true };
      }
      const startedAt = existing?.started_at ?? nowIso;
      // Pull saved row results for completeness.
      const rowIds = data.requiredRows.map((r) => r.rowId);
      // Slice 2c: scope by scheduled_workout_id when present so completing
      // Instance A does not read Instance B's logged sets.
      const setsQ = rowIds.length
        ? (() => {
            let q = writer
              .from("pl_row_results")
              .select(
                "row_id, set_index, actual_reps, actual_load_lb, actual_load_kg, actual_rpe, actual_rir, completed_duration_seconds, completed_at, is_working_set",
              )
              .in("row_id", rowIds);
            if (scheduledWorkoutId) {
              q = q.eq("scheduled_workout_id", scheduledWorkoutId);
            } else {
              q = q.eq("client_id", clientId).is("scheduled_workout_id", null);
            }
            return q;
          })()
        : null;
      const { data: setRows, error: setsError } = setsQ ? await setsQ : { data: [], error: null };
      if (setsError) throw setsError;

      const sets: LoggedSetSpec[] = (setRows ?? []).map((s: any) => ({
        rowId: s.row_id,
        setIndex: s.set_index,
        reps: s.actual_reps,
        loadLb: s.actual_load_lb,
        loadKg: s.actual_load_kg,
        rpe: s.actual_rpe,
        rir: s.actual_rir,
        completedDurationSeconds: s.completed_duration_seconds,
        isWorkingSet: s.is_working_set,
      }));
      const required: RequiredRowSpec[] = data.requiredRows;
      const summary = summarizeCompleteness(required, sets);

      if (summary.completedWithMissingLogs && !data.confirmedMissingLogs) {
        return { needsMissingLogConfirmation: true, summary };
      }

      const elapsed =
        data.sessionElapsedSeconds != null && data.sessionElapsedSeconds > 0
          ? data.sessionElapsedSeconds
          : computeElapsedSeconds(startedAt, nowIso);
      const active = computeActiveSeconds(startedAt, nowIso, data.activityTimestamps ?? []);

      const update: Record<string, any> = {
        client_id: clientId,
        day_id: data.dayId,
        started_at: startedAt,
        in_progress_at: existing?.last_activity_at ?? startedAt,
        completed_at: nowIso,
        last_activity_at: nowIso,
        actual_duration_min:
          data.actualDurationMin ??
          (elapsed != null ? Math.max(1, Math.round(elapsed / 60)) : null),
        elapsed_duration_seconds: elapsed,
        active_duration_seconds: active,
        completion_method: data.completionMethod,
        completion_source: data.completionSource ?? "workout_view",
        session_rating: data.sessionRating ?? null,
        client_notes: data.notes ?? null,
        session_weight_total: data.sessionWeightTotal ?? null,
        session_weight_unit: data.sessionWeightUnit ?? null,
        required_sets_count: summary.requiredSets,
        logged_sets_count: summary.loggedSets,
        skipped_exercises_count: summary.skippedExercises,
        logging_percentage: summary.loggingPercentage,
        logging_quality: summary.loggingQuality,
        completed_with_missing_logs: summary.completedWithMissingLogs,
      // Post-workout review fields (strength_feel / fatigue_feel / pain /
      // hit_target) are NOT columns on pl_day_completions — they live on
      // pl_workout_feedback and are persisted by submitOrEditReview. Writing
      // them here used to fail the upsert with "column does not exist",
      // which surfaced as "Save failed" and blocked the recap popup.
      };
      // Slice 2b: cannot use onConflict here — the old (client_id, day_id)
      // unique was replaced by two partial uniques. Do a check-then-update
      // or insert instead.
      // How long it actually took, apart from when it was typed in (session-duration.ts).
      const durationRead = async (completionId: string) =>
        writeDurationRead(writer, completionId, data.dayId, {
          startedAt,
          completedAt: nowIso,
          // At Finish this number is the clock's or "first set to now", never a person's
          // correction: the clock and the sets decide; an edit after Finish is confirmed below.
          correctedMin: null,
          clockSeconds: data.sessionElapsedSeconds ?? null,
          setTimes: (setRows ?? []).map((r: any) => r.completed_at),
        });
      const finishExisting = async (id: string) => {
        const { data: row, error } = await writer
          .from("pl_day_completions")
          .update(update)
          .eq("id", id)
          .is("completed_at", null)
          .select("id")
          .maybeSingle();
        if (error) throw error;
        if (!row) return { id, alreadyCompleted: true };
        await durationRead(row.id);
        return { id: row.id, summary };
      };
      if (existing?.id) return finishExisting(existing.id);
      if (scheduledWorkoutId) update.scheduled_workout_id = scheduledWorkoutId;
      const { data: row, error } = await writer
        .from("pl_day_completions")
        .insert(update)
        .select("id")
        .single();
      if (error?.code === "23505") {
        const winner = await lookup();
        if (winner.error) throw winner.error;
        if (winner.data) return finishExisting(winner.data.id);
      }
      if (error) throw error;
      await durationRead(row.id);
      return { id: row.id, summary };
    }

    // member
    await assertOwnsEnrollment(supabase, data.enrollmentId);
    const lookup = () => supabase
      .from("member_workout_completions")
      .select("id, started_at, completed_at, last_activity_at")
      .eq("enrollment_id", data.enrollmentId)
      .eq("week_index", data.weekIndex)
      .eq("day_index", data.dayIndex)
      .maybeSingle();
    const { data: existing, error: lookupError } = await lookup();
    if (lookupError) throw lookupError;
    if (existing?.completed_at) {
      if (data.preserveCompleted) return { id: existing.id, alreadyCompleted: true };
      const patch: {
        client_notes?: string | null;
        notes?: string | null;
        session_rating?: number | null;
      } = {};
      if (data.notes !== undefined) {
        patch.client_notes = data.notes ?? null;
        patch.notes = data.notes ?? null;
      }
      if (data.sessionRating !== undefined) patch.session_rating = data.sessionRating ?? null;
      const hasEdits = Object.keys(patch).length > 0;
      if (hasEdits) {
        const { error } = await supabase
          .from("member_workout_completions")
          .update(patch)
          .eq("id", existing.id);
        if (error) throw error;
      }
      return { id: existing.id, alreadyCompleted: true, edited: hasEdits };
    }
    if (data.requireSavedReview) {
      const { data: review, error } = await supabase.from("member_workout_reviews")
        .select("id").eq("enrollment_id", data.enrollmentId).eq("week_index", data.weekIndex)
        .eq("day_index", data.dayIndex).or("review_submitted_at.not.is.null,review_last_edited_at.not.is.null").maybeSingle();
      if (error) throw error;
      if (!review) return { waitingForReview: true };
    }
    const startedAt = existing?.started_at ?? nowIso;

    // Required rows use rowId === exerciseIndex stringified for member kind.
    const exerciseIndexes = data.requiredRows
      .map((r) => Number(r.rowId))
      .filter((n) => Number.isFinite(n));
    const { data: setRows, error: setsError } = exerciseIndexes.length
      ? await supabase
          .from("member_set_logs")
          .select("exercise_index, set_index, reps, load_lb, load_kg, rpe, rir, completed_duration_seconds, is_working_set")
          .eq("enrollment_id", data.enrollmentId)
          .eq("week_index", data.weekIndex)
          .eq("day_index", data.dayIndex)
          .in("exercise_index", exerciseIndexes)
      : { data: [], error: null };
    if (setsError) throw setsError;

    const sets: LoggedSetSpec[] = (setRows ?? []).map((s: any) => ({
      rowId: String(s.exercise_index),
      setIndex: s.set_index,
      reps: s.reps,
      loadLb: s.load_lb,
      loadKg: s.load_kg,
      rpe: s.rpe,
      rir: s.rir,
      completedDurationSeconds: s.completed_duration_seconds,
      isWorkingSet: s.is_working_set,
    }));
    const summary = summarizeCompleteness(data.requiredRows, sets);

    if (summary.completedWithMissingLogs && !data.confirmedMissingLogs) {
      return { needsMissingLogConfirmation: true, summary };
    }

    const elapsed =
      data.sessionElapsedSeconds != null && data.sessionElapsedSeconds > 0
        ? data.sessionElapsedSeconds
        : computeElapsedSeconds(startedAt, nowIso);
    const active = computeActiveSeconds(startedAt, nowIso, data.activityTimestamps ?? []);

    const update = {
      enrollment_id: data.enrollmentId,
      week_index: data.weekIndex,
      day_index: data.dayIndex,
      started_at: startedAt,
      completed_at: nowIso,
      last_activity_at: nowIso,
      actual_duration_min:
        data.actualDurationMin ??
        (elapsed != null ? Math.max(1, Math.round(elapsed / 60)) : null),
      elapsed_duration_seconds: elapsed,
      active_duration_seconds: active,
      completion_method: data.completionMethod,
      completion_source: data.completionSource ?? "workout_view",
      session_rating: data.sessionRating ?? null,
      client_notes: data.notes ?? null,
      notes: data.notes ?? null,
      required_sets_count: summary.requiredSets,
      logged_sets_count: summary.loggedSets,
      skipped_exercises_count: summary.skippedExercises,
      logging_percentage: summary.loggingPercentage,
      logging_quality: summary.loggingQuality,
      completed_with_missing_logs: summary.completedWithMissingLogs,
    };
    const finishExisting = async (id: string) => {
      const { data: row, error } = await supabase
        .from("member_workout_completions")
        .update(update)
        .eq("id", id)
        .is("completed_at", null)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      return row ? { id: row.id, summary } : { id, alreadyCompleted: true };
    };
    if (existing?.id) return finishExisting(existing.id);
    const { data: row, error } = await supabase
      .from("member_workout_completions")
      .insert(update)
      .select("id")
      .single();
    if (error?.code === "23505") {
      const winner = await lookup();
      if (winner.error) throw winner.error;
      if (winner.data) return finishExisting(winner.data.id);
    }
    if (error) throw error;
    return { id: row.id, summary };
  });

/* -------------------------------------------------------------------------- */
/*  syncFinishedWorkout — a finished workout edited after Finish               */
/* -------------------------------------------------------------------------- */

const SyncInput = z.object({
  /** The workouts whose sets changed: the open one, or the days a History edit touched. */
  workouts: z
    .array(
      z.object({
        dayId: z.string().uuid(),
        scheduledWorkoutId: z.string().uuid().nullable().optional(),
      }),
    )
    .min(1)
    .max(20),
  /** The fallback weight total (session_weight_total), as Finish writes it, for the open workout only. */
  sessionWeightTotal: z.number().nonnegative().nullable().optional(),
  sessionWeightUnit: z.enum(["kg", "lb"]).nullable().optional(),
  /** Whose workouts: the signed-in athlete's own when left out or theirs; else their coach or an admin. */
  clientId: z.string().uuid().nullable().optional(),
});

export type SyncFinishedResult = {
  dayId: string;
  status: "not_finished" | "in_step" | "updated";
  /** The stored numbers that moved (logged sets, %, fully logged…). */
  changed: string[];
  /** Set videos whose captions now say the set's new numbers. */
  relabelled: number;
};

/**
 * A finished workout whose sets changed after Finish (an edit in the logger,
 * or a History fix): everything that copied its numbers when it was finished
 * is brought back in step, read from the database, never from the phone.
 *   - the completion row's stored count, logged % and "fully logged"
 *     (pl_day_completions, the same summarizeCompleteness Finish runs); the
 *     database's trg_award_workout_xp then awards "fully logged" the moment
 *     it becomes complete, so finishing the logs later still counts;
 *   - every set video on an edited set: its coach-chat card and words, and its
 *     caption on the workout's film (set_video_relabel).
 * Everything else reads the sets live (records, analytics, League, Program
 * Intelligence) or follows its own trigger (kg / lb, Crew post stats, cardio,
 * bar speed). Never touches when it was finished, how long it took or the review.
 */
export const syncFinishedWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SyncInput.parse(d))
  .handler(async ({ data, context }): Promise<{ results: SyncFinishedResult[] }> => {
    const { supabase, userId } = context;
    // the athlete's own workouts, or (a coach or admin) a client's they may act for
    const { data: own } = await supabase.from("clients").select("id").eq("user_id", userId).maybeSingle();
    const other = data.clientId && data.clientId !== own?.id ? data.clientId : null;
    const { clientId, usedOverride } = await resolveScopedClientId(supabase, userId, other);
    const writer = await getWriter(usedOverride, supabase);
    const seen = new Set<string>();
    const results: SyncFinishedResult[] = [];
    for (const w of data.workouts) {
      const key = `${w.dayId}:${w.scheduledWorkoutId ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (usedOverride) await assertWorkoutOwnedBy(clientId, w.dayId, w.scheduledWorkoutId ?? null);
      let cq = writer
        .from("pl_day_completions")
        .select("id, completed_at, required_sets_count, logged_sets_count, skipped_exercises_count, logging_percentage, logging_quality, completed_with_missing_logs, session_weight_total, session_weight_unit")
        .eq("client_id", clientId)
        .eq("day_id", w.dayId);
      cq = w.scheduledWorkoutId ? cq.eq("scheduled_workout_id", w.scheduledWorkoutId) : cq.is("scheduled_workout_id", null);
      const { data: comp, error: compErr } = await cq.maybeSingle();
      if (compErr) throw compErr;
      if (!comp?.completed_at) {
        results.push({ dayId: w.dayId, status: "not_finished", changed: [], relabelled: 0 });
        continue;
      }

      const { data: rows, error: rowsErr } = await writer
        .from("pl_exercise_rows")
        .select("id, sets, tracking_type, measurement_type, duration_seconds, reps_text, cardio_target_id, is_optional, exercises(default_measurement_type)")
        .eq("day_id", w.dayId);
      if (rowsErr) throw rowsErr;
      const rowIds = ((rows ?? []) as any[]).map((r) => r.id as string);
      let setRows: any[] = [];
      if (rowIds.length) {
        let sq = writer
          .from("pl_row_results")
          .select("id, row_id, set_index, actual_reps, actual_load_lb, actual_load_kg, actual_rpe, actual_rir, completed_duration_seconds, actual_load, actual_load_unit, entered_value, entered_unit, actual_rpe_num, load_type, normalized_kg, is_working_set")
          .eq("client_id", clientId)
          .in("row_id", rowIds);
        sq = w.scheduledWorkoutId ? sq.eq("scheduled_workout_id", w.scheduledWorkoutId) : sq.is("scheduled_workout_id", null);
        const { data: sets, error: setsErr } = await sq;
        if (setsErr) throw setsErr;
        setRows = (sets ?? []) as any[];
      }
      const summary = summarizeCompleteness(
        requiredRowsFromExerciseRows((rows ?? []) as any[]),
        setRows.map((s): LoggedSetSpec => ({
          rowId: s.row_id,
          setIndex: s.set_index,
          reps: s.actual_reps,
          loadLb: s.actual_load_lb,
          loadKg: s.actual_load_kg,
          rpe: s.actual_rpe,
          rir: s.actual_rir,
          completedDurationSeconds: s.completed_duration_seconds,
          isWorkingSet: s.is_working_set,
        })),
      );
      const patch: Record<string, unknown> = { ...completenessPatch(comp as any, summary) };
      const only = data.workouts.length === 1;
      if (only && data.sessionWeightTotal !== undefined) {
        const total = data.sessionWeightTotal && data.sessionWeightTotal > 0 ? data.sessionWeightTotal : null;
        const unit = total ? data.sessionWeightUnit ?? null : null;
        if (Number(comp.session_weight_total ?? 0) !== Number(total ?? 0)) patch.session_weight_total = total;
        if ((comp.session_weight_unit ?? null) !== unit) patch.session_weight_unit = unit;
      }
      const changed = Object.keys(patch);
      if (changed.length) {
        const { error: upErr } = await writer.from("pl_day_completions").update(patch).eq("id", comp.id).select("id");
        if (upErr) throw upErr;
      }

      // Set videos on this workout's sets: their captions say the set's numbers now.
      let relabelled = 0;
      const { data: vids } = await writer
        .from("pl_set_videos")
        .select("id, result_id, set_index, label")
        .eq("client_id", clientId)
        .eq("day_id", w.dayId)
        .not("result_id", "is", null)
        .gt("set_index", 0)
        .is("deleted_at", null);
      const byId = new Map(setRows.map((r) => [r.id as string, r]));
      for (const v of (vids ?? []) as any[]) {
        const r = byId.get(v.result_id);
        if (!r) continue;
        const labels = filmLabels(filmSetValues(r), v.label ?? null);
        // the caption's set name can move too (a heavier back-off), so the database checks both
        const { data: out, error: rlErr } = await supabase.rpc("set_video_relabel" as any, {
          _id: v.id,
          _label: labels.label,
          _label_no_load: labels.label_no_load,
        });
        if (rlErr) {
          console.warn("[syncFinishedWorkout] relabel failed", v.id, rlErr.message);
          continue;
        }
        if ((out as any)?.changed) relabelled += 1;
      }

      results.push({ dayId: w.dayId, status: changed.length || relabelled ? "updated" : "in_step", changed, relabelled });
    }
    return { results };
  });

/* -------------------------------------------------------------------------- */
/*  reopenWorkout — clear completed_at so the user can keep logging            */
/* -------------------------------------------------------------------------- */

export const reopenWorkout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => Ctx.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const nowIso = new Date().toISOString();
    if (data.kind === "client") {
      const clientId = await resolveClientId(supabase, userId);
      const scheduledWorkoutId = (data as any).scheduledWorkoutId ?? null;
      const { error } = await scopeCompletion(
        supabase
          .from("pl_day_completions")
          .update({ completed_at: null, last_activity_at: nowIso }),
        clientId,
        data.dayId,
        scheduledWorkoutId,
      );
      if (error) throw error;
    } else {
      await assertOwnsEnrollment(supabase, data.enrollmentId);
      const { error } = await supabase
        .from("member_workout_completions")
        .update({ completed_at: null, last_activity_at: nowIso })
        .eq("enrollment_id", data.enrollmentId)
        .eq("week_index", data.weekIndex)
        .eq("day_index", data.dayIndex);
      if (error) throw error;
    }
    return { ok: true };
  });

/* -------------------------------------------------------------------------- */
/*  submitOrEditReview — idempotent UPSERT, tracks edit history                */
/* -------------------------------------------------------------------------- */

const ReviewInput = z.intersection(
  Ctx,
  z.object({
    overallRating: z.number().int().min(1).max(5),
    sessionRpe: z.number().int().min(1).max(10),
    pain: z.boolean(),
    painLevel: z.number().int().min(1).max(10).nullable().optional(),
    painArea: z.string().max(400).nullable().optional(),
    painNote: z.string().nullable().optional(),
    clientNote: z.string().nullable().optional(),
    strengthFeel: z.string().nullable().optional(),
    fatigueFeel: z.string().nullable().optional(),
    hitTarget: z.string().nullable().optional(),
    recoveryToday: z.number().int().min(1).max(5),
    sleepBucket: z
      .enum(["lt5", "5_6", "6_7", "7_8", "8_9", "gte9", "gte7", "gte8"])
      .refine((bucket) => bucket !== "gte7", "Pick how long you slept"),
    sleepNotes: z.string().nullable().optional(),
    // Each place that hurt (src/lib/pain/report.ts). When sent, pain_area and
    // pain_level are filled from them; an older app sends only pain_area.
    painReports: painReportsSchema.nullable().optional(),
    // 2 = quick check-out with a real self-reported session RPE (see
    // src/lib/workout-review.ts). Absent on legacy clients.
    reviewVersion: z.number().int().min(1).max(9).nullable().optional(),
    // When an admin/coach is in Client POV mode, the signed-in user has no
    // `clients` row of their own. Pass the impersonated client's id and we
    // resolve scope from that — after verifying the caller really is an
    // admin or coach.
    actAsClientId: z.string().uuid().nullable().optional(),
  }),
);

export const submitOrEditReview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ReviewInput.parse(d))
  .handler(async ({ data, context }) => {
    if (data.pain && !cleanReports(data.painReports ?? []).length && !data.painArea?.trim()) {
      throw new Error("Say where it hurts");
    }
    const { supabase, userId } = context;
    const nowIso = new Date().toISOString();

    if (data.kind === "client") {
      let clientId: string;
      let usedOverride = false;
      if (data.actAsClientId) {
        const [{ data: isAdmin }, { data: isAssigned }] = await Promise.all([
          supabase.rpc("has_role", { _user_id: userId, _role: "admin" }),
          supabase.rpc("is_assigned_coach_for_client", { _client_id: data.actAsClientId }),
        ]);
        if (!isAdmin && !isAssigned) {
          throw new Error("Only admins or the client's assigned coach can submit a review on their behalf");
        }
        clientId = data.actAsClientId;
        usedOverride = true;
      } else {
        clientId = await resolveClientId(supabase, userId);
      }
      // Admin/coach POV writes bypass RLS via the service-role client because
      // pl_workout_feedback's INSERT/UPDATE policies are scoped to the client's
      // own auth.uid.
      const writer = usedOverride
        ? (await import("@/integrations/supabase/client.server")).supabaseAdmin
        : supabase;
      const scheduledWorkoutId = (data as any).scheduledWorkoutId ?? null;
      if (usedOverride) await assertWorkoutOwnedBy(clientId, data.dayId, scheduledWorkoutId);

      // The quick "Review to Finish" flow intentionally lets the review be the
      // athlete's final tap. That means the feedback request can arrive before
      // React has observed (or, after a transient start failure, before we have
      // even created) the completion shell. In coach/admin Client POV we also
      // must read through the service-role writer; querying with the signed-in
      // coach client can make a real client completion look missing under RLS.
      //
      // Guarantee an in-progress completion shell here, then the parent finish
      // handler can persist the final completion stats immediately after the
      // review saves. This keeps review submission idempotent and prevents the
      // "Cannot submit review before completion exists" dead-end.
      const lookupCompletion = async () =>
        scopeCompletion(
          writer.from("pl_day_completions").select("id"),
          clientId,
          data.dayId,
          scheduledWorkoutId,
        ).maybeSingle();

      let { data: completion, error: completionLookupError } = await lookupCompletion();
      if (completionLookupError) throw completionLookupError;

      if (!completion?.id) {
        const insertRow: Record<string, any> = {
          client_id: clientId,
          day_id: data.dayId,
          started_at: nowIso,
          in_progress_at: nowIso,
          last_activity_at: nowIso,
          completed_at: null,
          completion_source: "review_to_finish",
        };
        if (scheduledWorkoutId) insertRow.scheduled_workout_id = scheduledWorkoutId;

        const { data: inserted, error: insertError } = await writer
          .from("pl_day_completions")
          .insert(insertRow)
          .select("id")
          .single();

        if (insertError) {
          // A rapid double-tap / concurrent start may have created the shell
          // between our lookup and insert. Re-read on unique conflict instead
          // of surfacing a false failure to the athlete.
          if ((insertError as any)?.code === "23505") {
            const retry = await lookupCompletion();
            if (retry.error) throw retry.error;
            completion = retry.data;
          } else {
            throw insertError;
          }
        } else {
          completion = inserted;
        }
      }

      if (!completion?.id) throw new Error("Could not prepare workout completion for review");

      const completionId = completion.id;
      // the places that hurt: the review's pain_area / pain_level come from them
      const painReports = data.pain ? cleanReports(data.painReports ?? []) : [];
      if (painReports.length) {
        const cols = legacyColumns(painReports);
        data.painArea = cols.painArea;
        data.painLevel = cols.painLevel;
      }
      // pain_reports follows the review: what it sends now (none from an older
      // app, whose pain_area is then read as stored), nothing once pain is off
      const savePainReports = async (feedbackId: string) => {
        const save = (reports: typeof painReports) =>
          writer.rpc("pain_reports_save" as any, { _feedback_id: feedbackId, _checkin_id: null, _reports: reports } as any);
        let { error: painError } = await save(painReports);
        // a database that doesn't take the whole body yet (20270603090000 not applied): keep what
        // it can store; the rest is still in pain_area's text, never lost
        if (painError && (painError as any).code && ["23514", "23502"].includes((painError as any).code)) {
          ({ error: painError } = await save(reportsForOlderSchema(painReports)));
        }
        if (painError) throw painError;
      };
      const { data: existing } = await writer
        .from("pl_workout_feedback")
        .select("id, review_edit_count, review_submitted_at")
        .eq("completion_id", completionId)
        .maybeSingle();

      const base = {
        completion_id: completionId,
        client_id: clientId,
        day_id: data.dayId,
        overall_rating: data.overallRating,
        session_rpe: data.sessionRpe,
        pain: data.pain,
        pain_level: data.pain ? data.painLevel ?? null : null,
        pain_area: data.pain ? data.painArea ?? null : null,
        pain_note: data.pain ? data.painNote ?? null : null,
        client_note: data.clientNote ?? null,
        strength_feel: data.strengthFeel ?? null,
        fatigue_feel: data.fatigueFeel ?? null,
        hit_target: data.hitTarget ?? null,
        recovery_today: data.recoveryToday ?? null,
        sleep_bucket: data.sleepBucket ?? null,
        sleep_notes: data.sleepNotes ?? null,
        review_version: data.reviewVersion ?? null,
      } as any;

      if (existing?.id) {
        const { data: row, error } = await writer
          .from("pl_workout_feedback")
          .update({
            ...base,
            review_last_edited_at: nowIso,
            review_edit_count: (existing.review_edit_count ?? 0) + 1,
            review_updated_by: userId,
          })
          .eq("id", existing.id)
          .select("id, coach_message_id" as "id")
          .single();
        if (error) throw error;
        await savePainReports(row.id);
        // a note or pain went to the coach in Messages (DB trigger): the app pushes it
        return { id: row.id, edited: true, coachMessageId: ((row as any).coach_message_id as string | null) ?? null };
      }
      const { data: row, error } = await writer
        .from("pl_workout_feedback")
        .insert({
          ...base,
          review_submitted_at: nowIso,
          review_edit_count: 0,
          review_updated_by: userId,
        })
        .select("id, coach_message_id" as "id")
        .single();
      if (error) throw error;
      await savePainReports(row.id);
      return { id: row.id, edited: false, coachMessageId: ((row as any).coach_message_id as string | null) ?? null };
    }

    // member
    await assertOwnsEnrollment(supabase, data.enrollmentId);
    const { data: completion } = await supabase
      .from("member_workout_completions")
      .select("id")
      .eq("enrollment_id", data.enrollmentId)
      .eq("week_index", data.weekIndex)
      .eq("day_index", data.dayIndex)
      .maybeSingle();

    const { data: existing } = await supabase
      .from("member_workout_reviews")
      .select("id, review_edit_count, review_submitted_at")
      .eq("enrollment_id", data.enrollmentId)
      .eq("week_index", data.weekIndex)
      .eq("day_index", data.dayIndex)
      .maybeSingle();

    const base = {
      enrollment_id: data.enrollmentId,
      completion_id: completion?.id ?? null,
      week_index: data.weekIndex,
      day_index: data.dayIndex,
      overall_rating: data.overallRating,
      session_rpe: data.sessionRpe,
      pain: data.pain,
      pain_level: data.pain ? data.painLevel ?? null : null,
      pain_area: data.pain ? data.painArea ?? null : null,
      pain_note: data.pain ? data.painNote ?? null : null,
      client_note: data.clientNote ?? null,
      strength_feel: data.strengthFeel ?? null,
      fatigue_feel: data.fatigueFeel ?? null,
      hit_target: data.hitTarget ?? null,
      recovery_today: data.recoveryToday ?? null,
        sleep_bucket: data.sleepBucket ?? null,
        sleep_notes: data.sleepNotes ?? null,
    } as any;

    if (existing?.id) {
      const { data: row, error } = await supabase
        .from("member_workout_reviews")
        .update({
          ...base,
          review_last_edited_at: nowIso,
          review_edit_count: (existing.review_edit_count ?? 0) + 1,
          review_updated_by: userId,
        })
        .eq("id", existing.id)
        .select("id")
        .single();
      if (error) throw error;
      return { id: row.id, edited: true };
    }
    const { data: row, error } = await supabase
      .from("member_workout_reviews")
      .insert({
        ...base,
        review_submitted_at: nowIso,
        review_edit_count: 0,
        review_updated_by: userId,
      })
      .select("id")
      .single();
    if (error) throw error;
    return { id: row.id, edited: false };
  });

export type WorkoutCompletionCtx = CtxT;

/* -------------------------------------------------------------------------- */
/*  setWorkoutStatus — flip status from the calendar/list sheet (client kind) */
/* -------------------------------------------------------------------------- */

const SetStatusInput = z.object({
  dayId: z.string().uuid(),
  status: z.enum(["not_started", "in_progress", "completed"]),
  scheduledWorkoutId: z.string().uuid().nullable().optional(),
  actAsClientId: z.string().uuid().nullable().optional(),
});

export const setWorkoutStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SetStatusInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { clientId, usedOverride } = await resolveScopedClientId(
      supabase,
      userId,
      data.actAsClientId,
    );
    const writer = await getWriter(usedOverride, supabase);
    const now = new Date().toISOString();
    const scheduledWorkoutId = (data as any).scheduledWorkoutId ?? null;
    if (usedOverride) await assertWorkoutOwnedBy(clientId, data.dayId, scheduledWorkoutId);
    const { data: existing } = await scopeCompletion(
      writer
        .from("pl_day_completions")
        .select("id, started_at, in_progress_at, completed_at"),
      clientId,
      data.dayId,
      scheduledWorkoutId,
    ).maybeSingle();

    if (data.status === "not_started") {
      if (existing?.id) {
        const { error } = await writer
          .from("pl_day_completions")
          .update({ started_at: null, in_progress_at: null, completed_at: null })
          .eq("id", existing.id);
        if (error) throw error;
      }
      return { ok: true };
    }

    const startedAt = existing?.started_at ?? now;
    const inProgressAt = data.status === "completed"
      ? existing?.in_progress_at ?? now
      : now;
    const completedAt = data.status === "completed" ? now : null;

    if (existing?.id) {
      const { error } = await writer
        .from("pl_day_completions")
        .update({
          started_at: startedAt,
          in_progress_at: inProgressAt,
          completed_at: completedAt,
          last_activity_at: now,
        })
        .eq("id", existing.id);
      if (error) throw error;
    } else {
      const insertRow: any = {
        client_id: clientId,
        day_id: data.dayId,
        started_at: startedAt,
        in_progress_at: inProgressAt,
        completed_at: completedAt,
        last_activity_at: now,
      };
      if (scheduledWorkoutId) insertRow.scheduled_workout_id = scheduledWorkoutId;
      const { error } = await writer.from("pl_day_completions").insert(insertRow);
      if (error) throw error;
    }
    return { ok: true };
  });

/* -------------------------------------------------------------------------- */
/*  setTrainingTime — athlete/coach confirms when a session really happened    */
/* -------------------------------------------------------------------------- */

const SetTrainingTimeInput = z.object({
  completionId: z.string().uuid(),
  trainingStartedAt: z.string().datetime({ offset: true }),
  durationMin: z.number().int().min(5).max(300),
});

/**
 * Writes the confirmed start (training_started_at) and the session length
 * (actual_duration_min) on a completed workout. started_at / completed_at are
 * left alone: status, XP keys and version history are keyed to them.
 */
export const setTrainingTime = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SetTrainingTimeInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error: readErr } = await supabaseAdmin
      .from("pl_day_completions")
      .select("id, client_id, completed_at")
      .eq("id", data.completionId)
      .maybeSingle();
    if (readErr) throw readErr;
    if (!row) throw new Error("Workout not found");
    if (!row.completed_at) throw new Error("Finish the workout before setting its time");

    const { data: owner } = await supabaseAdmin
      .from("clients")
      .select("user_id")
      .eq("id", row.client_id)
      .maybeSingle();
    if (owner?.user_id !== userId) {
      const [{ data: isAdmin }, { data: isAssigned }] = await Promise.all([
        supabase.rpc("has_role", { _user_id: userId, _role: "admin" }),
        supabase.rpc("is_assigned_coach_for_client", { _client_id: row.client_id }),
      ]);
      if (!isAdmin && !isAssigned) throw new Error("You can only edit your own workouts");
    }

    const start = new Date(data.trainingStartedAt).getTime();
    const now = Date.now();
    if (start + data.durationMin * 60_000 > now + 10 * 60_000) {
      throw new Error("That session would end in the future");
    }
    if (start < new Date(row.completed_at).getTime() - 30 * 86_400_000) {
      throw new Error("Start time is more than 30 days before the workout was logged");
    }

    const { error } = await supabaseAdmin
      .from("pl_day_completions")
      .update({
        training_started_at: new Date(start).toISOString(),
        actual_duration_min: data.durationMin,
      })
      .eq("id", row.id);
    if (error) throw error;
    // A person set it: the duration read is now confirmed (best effort, the time above is saved).
    await supabaseAdmin
      .from("pl_day_completions")
      .update({ performed_duration_seconds: data.durationMin * 60, duration_source: "confirmed", duration_confidence: "high" } as any)
      .eq("id", row.id)
      .then(() => undefined, () => undefined);
    return { ok: true };
  });


/**
 * The stored duration read (20270527104300_workout_duration_reads.sql): what
 * the workout took, where that number came from and how sure it is, plus the
 * plan's estimate at Finish. Best effort and after the completion is saved, so
 * a database without the columns yet never fails a Finish.
 */
async function writeDurationRead(
  writer: any,
  completionId: string,
  dayId: string,
  input: Omit<DurationInput, "estimatedMin">,
): Promise<void> {
  try {
    const { data: day } = await writer
      .from("pl_days")
      .select("duration_override_min, duration_estimate_min")
      .eq("id", dayId)
      .maybeSingle();
    const estimatedMin = day?.duration_override_min ?? day?.duration_estimate_min ?? null;
    const read = sessionDuration({ ...input, estimatedMin });
    await writer
      .from("pl_day_completions")
      .update({
        performed_duration_seconds: read.minutes != null ? read.minutes * 60 : null,
        duration_source: read.minutes != null ? read.source : null,
        duration_confidence: read.minutes != null ? read.confidence : null,
        estimated_duration_min: estimatedMin,
      } as any)
      .eq("id", completionId);
  } catch {
    // the completion itself is saved; the read is recomputed by readers from the rows
  }
}
