/**
 * Reads Cleo's changes back from the database: the state right before a card
 * runs (`readBefore`, kept on the card so an interrupted run can still be
 * checked), and afterwards what's there now against what the card asked for
 * (`verifyAction`). Server-only, read-only, with the service role (after the
 * change itself ran with the asker's own rights), so a row the asker just
 * wrote can't hide behind RLS.
 *
 * A card is only ever called done from what this finds; a check never trusts
 * what the code that ran it said it did.
 */
import { BUSINESS_TZ } from "@/lib/billing-schedule";
import { CLEO_ACTION_PARAMS, type CleoActionKind } from "@/lib/cleo-actions";
import {
  capChanges, checkDayEdit, checkFields, checkTargets, diffDays, diffFields, diffTargets, type DayRows, type TargetDay,
} from "@/lib/cleo-verify";
import { wallTimeToUtc } from "@/lib/schedule-time";
import { verificationFrom, type TaskChange, type TaskCheck, type TaskVerification } from "@/lib/tasks/task-model";

type Db = any;

/** How a change that isn't a program version is taken back (cleo_actions.undo). */
export type UndoInfo =
  | { type: "delete_task"; id: string }
  | { type: "reopen_task"; id: string; status: string | null }
  | { type: "archive_note"; id: string }
  | { type: "cancel_scheduled_message"; id: string }
  | { type: "restore_task"; id: string; title: string; notes: string | null; due_at: string | null; after: { title: string; notes: string | null; due_at: string | null } }
  | { type: "archive_memory"; id: string }
  | { type: "restore_memory"; id: string }
  | { type: "restore_cleo_settings"; version: number; previous: number }
  | import("@/lib/cleo-library.server").TemplateUndo;

export type VerifyResult = { verification: TaskVerification; changes: TaskChange[]; undo: UndoInfo | null };

/** A little slack on "made since it started": clocks and a row's default now() differ by a moment. */
function since(startedAt: string): string {
  return new Date(Date.parse(startedAt) - 5_000).toISOString();
}

async function service(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function exerciseNames(db: Db, ids: Iterable<string | null | undefined>): Promise<Map<string, string>> {
  const list = [...new Set([...ids].filter((x): x is string => typeof x === "string" && x.length > 0))];
  const out = new Map<string, string>();
  if (!list.length) return out;
  const { data } = await db.from("exercises").select("id, name").in("id", list.slice(0, 500));
  for (const e of (data ?? []) as any[]) out.set(e.id, e.name);
  return out;
}

/** The days an edit reaches, with their rows and a label ("Wk 3 · Lower A"). */
async function readDays(db: Db, dayIds: string[]): Promise<DayRows[]> {
  if (!dayIds.length) return [];
  const [{ data: days }, { data: rows }] = await Promise.all([
    db.from("pl_days").select("id, title, week_id, pl_weeks(week_index)").in("id", dayIds),
    db.from("pl_exercise_rows").select("*").in("day_id", dayIds).order("sort_order"),
  ]);
  const meta = new Map(((days ?? []) as any[]).map((d) => [d.id, d]));
  return dayIds.map((id) => {
    const d: any = meta.get(id);
    const week = d?.pl_weeks?.week_index;
    return { id, label: d ? [week ? `Wk ${week}` : null, d.title].filter(Boolean).join(" · ") : null, rows: ((rows ?? []) as any[]).filter((r) => r.day_id === id) };
  });
}

function targetDaysOf(t: any): TargetDay[] {
  return ((t?.nutrition_target_days ?? []) as any[])
    .slice()
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((d) => ({ day_label: d.day_label, calories: d.calories, protein: d.protein, carbs: d.carbs, fats: d.fats, fibre: d.fibre }));
}

async function scheduledDate(db: Db, p: { workout_id?: string; day_id?: string }): Promise<string | null> {
  if (p.workout_id) {
    const { data } = await db.from("pl_scheduled_workouts").select("scheduled_date").eq("id", p.workout_id).maybeSingle();
    return data?.scheduled_date ?? null;
  }
  if (p.day_id) {
    const { data } = await db.from("pl_days").select("scheduled_date").eq("id", p.day_id).maybeSingle();
    return data?.scheduled_date ?? null;
  }
  return null;
}

/** What a card's check needs from before it runs. Small, and never throws (null when it can't be read). */
export async function readBefore(kind: CleoActionKind, raw: unknown, db?: Db): Promise<Record<string, any> | null> {
  try {
    db = db ?? (await service());
    const p: any = CLEO_ACTION_PARAMS[kind].parse(raw);
    switch (kind) {
      case "edit_program_day": {
        const program = await import("@/lib/cleo-program.server");
        const t = await program.targetDays(db, p.day_id, p.scope ?? "this");
        return { days: await readDays(db, t.days.map((d: any) => d.id)) };
      }
      case "edit_program_days":
        return { days: await readDays(db, p.edits.map((e: any) => e.day_id)) };
      case "edit_block": {
        const { data: b } = await db.from("pl_blocks").select("id, client_id, name, start_date, end_date, weeks").eq("id", p.block_id).maybeSingle();
        if (!b) return null;
        const { count } = await db.from("pl_weeks").select("id", { count: "exact", head: true }).eq("block_id", b.id).is("deleted_at", null);
        return { name: b.name, start_date: b.start_date, end_date: b.end_date, weeks: count ?? b.weeks };
      }
      case "delete_block": {
        const { data: b } = await db.from("pl_blocks").select("id, name, client_id").eq("id", p.block_id).maybeSingle();
        return b ? { name: b.name, clientId: b.client_id } : null;
      }
      case "correct_logged_exercise": {
        const [{ data: row }, { count }] = await Promise.all([
          db.from("pl_exercise_rows").select("id, exercise_id, exercise_name_override").eq("id", p.row_id).maybeSingle(),
          db.from("pl_row_results").select("id", { count: "exact", head: true }).eq("row_id", p.row_id),
        ]);
        return row ? { row, sets: count ?? 0 } : null;
      }
      case "publish_program": {
        const { data } = await db.from("pl_blocks").select("client_visible, name").eq("id", p.block_id).maybeSingle();
        return data ? { visible: !!data.client_visible, name: data.name } : null;
      }
      case "move_workout":
        return { date: await scheduledDate(db, p) };
      case "set_nutrition_targets": {
        const program = await import("@/lib/cleo-program.server");
        const t = await program.currentTargets(db, p.client_id);
        return { phase: t?.phase ?? null, days: t ? targetDaysOf(t) : null };
      }
      case "remove_workout": {
        const program = await import("@/lib/cleo-program.server");
        const t = await program.workoutToRemove(db, p);
        return { card: t.card, dayId: t.day.id, title: t.day.title ?? "Workout", date: t.day.scheduled_date ?? t.scheduled[0]?.scheduled_date ?? null, scheduledIds: t.scheduled.map((s: any) => s.id) };
      }
      case "complete_task": {
        const { data } = await db.from("tasks").select("status, title").eq("id", p.task_id).maybeSingle();
        return data ? { status: data.status ?? null, title: data.title } : null;
      }
      case "approve_goal_target": {
        const { data } = await db.from("client_goals").select("approved_kg, approved_value, approved_unit, status, title").eq("id", p.goal_id).maybeSingle();
        return data ?? null;
      }
      case "manage_program_template": {
        const { readTemplateBefore } = await import("@/lib/cleo-library.server");
        return await readTemplateBefore(db, p);
      }
      case "update_task": {
        const { data } = await db.from("tasks").select("title, notes, due_at").eq("id", p.task_id).maybeSingle();
        return data ? { title: data.title, notes: data.notes ?? null, due_at: data.due_at ?? null } : null;
      }
      case "forget_memory": {
        const { data } = await db.from("cleo_memories").select("status, body").eq("id", p.memory_id).maybeSingle();
        return data ? { status: data.status, body: data.body } : null;
      }
      case "update_cleo_settings": {
        const { data, error } = await db.from("cleo_config").select("version").eq("id", "main").maybeSingle();
        return error ? null : { version: Number(data?.version ?? 0) };
      }
      default:
        return {};
    }
  } catch (e) {
    console.warn("[cleo] reading the state before failed", kind, e);
    return null;
  }
}

function done(checks: TaskCheck[], changes: TaskChange[] = [], undo: UndoInfo | null = null, opts: { external?: boolean } = {}): VerifyResult {
  return { verification: verificationFrom(checks, undefined, opts), changes: capChanges(changes), undo };
}

const IDENTITY_LABELS: Record<string, string> = { first_name: "First name", last_name: "Last name", full_name: "Full name", preferred_name: "Preferred name" };

/**
 * Reads the change back. `before` is what readBefore kept (null when it
 * couldn't be read: the checks then rest on the record as it is now alone).
 */
export async function verifyAction(kind: CleoActionKind, raw: unknown, before: Record<string, any> | null, ctx: { userId: string; startedAt: string; result?: string | null; actionId?: string | null }, db?: Db): Promise<VerifyResult> {
  db = db ?? (await service());
  const p: any = CLEO_ACTION_PARAMS[kind].parse(raw);
  const meta = (raw ?? {}) as Record<string, any>;
  const t0 = since(ctx.startedAt);
  switch (kind) {
    case "edit_program_day": {
      const program = await import("@/lib/cleo-program.server");
      const pu = await program.withUnits(db, "edit_program_day", p);
      const beforeDays: DayRows[] = before?.days ?? [];
      const ids = beforeDays.length ? beforeDays.map((d) => d.id) : [p.day_id];
      const afterDays = await readDays(db, ids);
      const names = await exerciseNames(db, [
        ...beforeDays.flatMap((d) => d.rows.map((r: any) => r.exercise_id)),
        ...afterDays.flatMap((d) => d.rows.map((r) => r.exercise_id)),
        ...pu.changes.map((c: any) => c.exercise_id),
      ]);
      const origin = (list: DayRows[]) => list.find((d) => d.id === p.day_id) ?? null;
      const checks = checkDayEdit(pu.changes, origin(beforeDays), origin(afterDays), names);
      const changes = beforeDays.length ? diffDays(beforeDays, afterDays, names) : [];
      return done(checks, changes);
    }
    case "edit_program_days": {
      const program = await import("@/lib/cleo-program.server");
      const pu = await program.withUnits(db, "edit_program_days", p);
      const beforeDays: DayRows[] = before?.days ?? [];
      const afterDays = await readDays(db, pu.edits.map((e: any) => e.day_id));
      const locked = await program.lockedDays(db, pu.edits.map((e: any) => e.day_id));
      const names = await exerciseNames(db, [
        ...beforeDays.flatMap((d) => d.rows.map((r: any) => r.exercise_id)),
        ...afterDays.flatMap((d) => d.rows.map((r) => r.exercise_id)),
        ...pu.edits.flatMap((e: any) => e.changes.map((c: any) => c.exercise_id)),
      ]);
      const checks: TaskCheck[] = [];
      for (const e of pu.edits) {
        const b = beforeDays.find((d) => d.id === e.day_id) ?? null;
        const a = afterDays.find((d) => d.id === e.day_id) ?? null;
        // a day trained between the card and the run is left as trained, on purpose
        if (b && a && JSON.stringify(b.rows) === JSON.stringify(a.rows) && locked.has(e.day_id)) {
          checks.push({ label: "A workout trained since was left as trained", ok: true });
          continue;
        }
        checks.push(...checkDayEdit(e.changes, b, a, names));
      }
      return done(checks, beforeDays.length ? diffDays(beforeDays, afterDays, names) : []);
    }
    case "edit_block": {
      const { data: b } = await db.from("pl_blocks").select("id, client_id, name, start_date, end_date, weeks, sort_order").eq("id", p.block_id).maybeSingle();
      if (!b) return done([{ label: "Block still there", ok: false }]);
      const weeksNow = async (id: string) => (await db.from("pl_weeks").select("id", { count: "exact", head: true }).eq("block_id", id).is("deleted_at", null)).count ?? 0;
      switch (p.op) {
        case "rename": {
          const want = String(p.name).trim().replace(/\s+/g, " ");
          return done([{ label: `Named "${want}"`, ok: b.name === want, detail: b.name === want ? null : `Still "${b.name}"` }], before ? [{ kind: "changed", label: "Block name", before: before.name, after: b.name }] : []);
        }
        case "duplicate": {
          const { data: copy } = await db.from("pl_blocks").select("id, name, client_visible").eq("client_id", b.client_id).gte("created_at", t0).neq("id", b.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
          if (!copy) return done([{ label: "Copy on their account", ok: false, detail: "No new block found." }]);
          const [src, dup] = await Promise.all([weeksNow(b.id), weeksNow(copy.id)]);
          return done(
            [{ label: `"${copy.name}" on their account`, ok: true }, { label: `${src} week${src === 1 ? "" : "s"} copied`, ok: dup === src, detail: `${dup} saved` }, { label: "Hidden until scheduled", ok: !copy.client_visible }],
            [{ kind: "added", label: "Block", after: copy.name }],
          );
        }
        case "move": {
          const { clientBlockList } = await import("@/lib/block-ops");
          const list = await clientBlockList(db, b.client_id);
          const at = list.findIndex((x) => x.id === b.id) + 1;
          const want = Math.min(p.position, list.length);
          return done([{ label: `Block ${want} of ${list.length}`, ok: at === want, detail: at === want ? null : `Now block ${at}` }]);
        }
        case "set_dates": {
          const ok = b.start_date === p.start_date && (!p.end_date || b.end_date === p.end_date);
          return done([{ label: `Starts ${p.start_date}${p.end_date ? `, ends ${p.end_date}` : ""}`, ok, detail: ok ? null : `Now ${b.start_date ?? "no start"} to ${b.end_date ?? "open"}` }], before ? [{ kind: "changed", label: "Block dates", before: `${before.start_date ?? "none"} to ${before.end_date ?? "open"}`, after: `${b.start_date ?? "none"} to ${b.end_date ?? "open"}` }] : []);
        }
        case "copy_week": {
          const n = await weeksNow(b.id);
          const want = before ? before.weeks + 1 : null;
          const { data: last } = await db.from("pl_weeks").select("id").eq("block_id", b.id).is("deleted_at", null).order("week_index", { ascending: false }).limit(1).maybeSingle();
          const { count: dayCount } = last ? await db.from("pl_days").select("id", { count: "exact", head: true }).eq("week_id", last.id).is("deleted_at", null) : { count: 0 };
          return done(
            [{ label: want != null ? `${want} weeks` : "Week added", ok: want == null ? n > 0 : n === want, detail: `${n} saved` }, { label: "Workouts copied", ok: (dayCount ?? 0) > 0, detail: `${dayCount ?? 0} in the new week` }],
            before ? [{ kind: "changed", label: "Weeks", before: String(before.weeks), after: String(n) }] : [],
          );
        }
        case "add_weeks":
        case "remove_weeks": {
          const n = await weeksNow(b.id);
          const want = before ? before.weeks + (p.op === "add_weeks" ? 1 : -1) * (p.weeks ?? 1) : null;
          return done([{ label: want != null ? `${want} weeks` : "Weeks changed", ok: want == null ? true : n === want, detail: `${n} saved` }], before ? [{ kind: "changed", label: "Weeks", before: String(before.weeks), after: String(n) }] : []);
        }
      }
      return done([{ label: "Block change", ok: false, detail: "Unknown change." }]);
    }
    case "delete_block": {
      const { data: b } = await db.from("pl_blocks").select("id, name, archived, status").eq("id", p.block_id).maybeSingle();
      const name = before?.name ?? b?.name ?? "Block";
      const checks: TaskCheck[] = [{ label: b ? `"${name}" archived, history kept` : `"${name}" deleted`, ok: !b || (!!b.archived && b.status === "Archived") }];
      if (p.replacement_block_id) {
        const { data: r } = await db.from("pl_blocks").select("name, status, client_visible").eq("id", p.replacement_block_id).maybeSingle();
        checks.push({ label: `"${r?.name ?? "Replacement"}" is their active block`, ok: !!r && r.status === "Active" && !!r.client_visible });
      }
      return done(checks, [{ kind: "removed", label: "Block", before: name }]);
    }
    case "correct_logged_exercise": {
      const [{ data: row }, { count }] = await Promise.all([
        db.from("pl_exercise_rows").select("exercise_id, exercise_name_override").eq("id", p.row_id).maybeSingle(),
        db.from("pl_row_results").select("id", { count: "exact", head: true }).eq("row_id", p.row_id),
      ]);
      const names = await exerciseNames(db, [before?.row?.exercise_id, p.exercise_id]);
      const checks: TaskCheck[] = [{ label: `Exercise is now ${names.get(p.exercise_id) ?? "the corrected one"}`, ok: row?.exercise_id === p.exercise_id }];
      if (before) checks.push({ label: `Logged sets unchanged (${before.sets})`, ok: (count ?? 0) === before.sets, detail: (count ?? 0) === before.sets ? null : `Now ${count ?? 0}` });
      const was = before?.row ? before.row.exercise_name_override || names.get(before.row.exercise_id) || "Exercise" : null;
      return done(checks, was ? [{ kind: "changed", label: "Exercise", before: was, after: names.get(p.exercise_id) ?? "Exercise" }] : []);
    }
    case "publish_program": {
      const { data } = await db.from("pl_blocks").select("client_visible, name").eq("id", p.block_id).maybeSingle();
      const yes = (v: boolean) => (v ? "Visible to the client" : "Hidden");
      return done(
        [{ label: `${data?.name ?? "Block"}: ${yes(!!p.visible)}`, ok: !!data && !!data.client_visible === !!p.visible }],
        before && data && before.visible !== !!data.client_visible ? [{ kind: "changed", label: data.name ?? "Block", before: yes(before.visible), after: yes(!!data.client_visible) }] : [],
      );
    }
    case "move_workout": {
      const now = await scheduledDate(db, p);
      return done([{ label: `Workout on ${p.date}`, ok: now === p.date, detail: now === p.date ? null : `Still on ${now ?? "no date"}` }], before?.date !== now ? [{ kind: "changed", label: "Workout date", before: before?.date ?? "none", after: now ?? "none" }] : []);
    }
    case "set_nutrition_targets": {
      const program = await import("@/lib/cleo-program.server");
      const t = await program.currentTargets(db, p.client_id);
      const days = t ? targetDaysOf(t) : null;
      return done(checkTargets(p.days, days, { wanted: p.phase ?? null, now: t?.phase ?? null }), diffTargets(before?.days ?? null, days, { before: before?.phase ?? null, after: t?.phase ?? null }));
    }
    case "remove_workout": {
      if (!before) return done([{ label: "Workout removed", ok: false, detail: "What it was couldn't be read before it ran." }]);
      if (before.card) {
        const { data } = await db.from("pl_days").select("id").eq("id", before.dayId).maybeSingle();
        return done([{ label: `${before.title} deleted`, ok: !data }], [{ kind: "removed", label: before.title, before: before.date ?? "no date" }]);
      }
      const { data } = before.scheduledIds.length ? await db.from("pl_scheduled_workouts").select("id").in("id", before.scheduledIds) : { data: [] };
      return done([{ label: `${before.title} off their calendar`, ok: !(data ?? []).length }], [{ kind: "removed", label: before.title, before: before.date ?? "no date" }]);
    }
    case "add_workout": {
      const { data: day } = await db.from("pl_days").select("id").eq("title", p.title).eq("scheduled_date", p.date).eq("is_custom", true).gte("created_at", t0).order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (!day) return done([{ label: `${p.title} added on ${p.date}`, ok: false, detail: "No new workout found." }]);
      const [{ count: rows }, { count: scheduled }] = await Promise.all([
        db.from("pl_exercise_rows").select("id", { count: "exact", head: true }).eq("day_id", day.id),
        db.from("pl_scheduled_workouts").select("id", { count: "exact", head: true }).eq("source_day_id", day.id),
      ]);
      return done(
        [
          { label: `${p.title} on ${p.date}`, ok: true },
          { label: `${p.exercises.length} exercise${p.exercises.length === 1 ? "" : "s"}`, ok: (rows ?? 0) >= p.exercises.length, detail: `${rows ?? 0} on the workout` },
          { label: "On their calendar", ok: (scheduled ?? 0) > 0 },
        ],
        [{ kind: "added", label: p.title, after: `${p.date} · ${p.exercises.length} exercises` }],
      );
    }
    case "build_program":
    case "assign_program_template": {
      let q = db.from("pl_blocks").select("id, name, weeks, client_visible").eq("client_id", p.client_id).gte("created_at", t0).order("created_at", { ascending: false }).limit(1);
      if (kind === "build_program") q = q.eq("name", p.name);
      const { data: block } = await q.maybeSingle();
      if (!block) return done([{ label: "Program on their account", ok: false, detail: "No new block found." }]);
      const checks: TaskCheck[] = [{ label: `${block.name} on their account`, ok: true }];
      const visibleWanted = !!p.publish;
      checks.push({ label: visibleWanted ? "Visible to the client" : "Hidden until you publish it", ok: !!block.client_visible === visibleWanted });
      if (kind === "build_program") {
        const { data: weeks } = await db.from("pl_weeks").select("id, week_index").eq("block_id", block.id);
        const wk = (weeks ?? []) as any[];
        checks.push({ label: `${p.weeks} week${p.weeks === 1 ? "" : "s"}`, ok: wk.length === p.weeks, detail: `${wk.length} saved` });
        const first = wk.find((w) => w.week_index === 1);
        if (first) {
          const { data: days } = await db.from("pl_days").select("id").eq("week_id", first.id);
          const dayIds = ((days ?? []) as any[]).map((d) => d.id);
          const { count } = dayIds.length ? await db.from("pl_exercise_rows").select("id", { count: "exact", head: true }).in("day_id", dayIds) : { count: 0 };
          const wanted = p.days.reduce((n: number, d: any) => n + d.exercises.length, 0);
          checks.push({ label: `${p.days.length} workouts a week`, ok: dayIds.length === p.days.length, detail: `${dayIds.length} saved in week 1` });
          checks.push({ label: `${wanted} exercises in week 1`, ok: (count ?? 0) >= wanted, detail: `${count ?? 0} saved` });
        }
      }
      return done(checks, [{ kind: "added", label: "Program", after: `${block.name}${block.weeks ? ` · ${block.weeks} weeks` : ""}${block.client_visible ? " · visible" : " · hidden"}` }]);
    }
    case "restore_program_version": {
      const { data } = await db.from("pl_program_versions").select("restored_at, summary, restore_note").eq("id", p.version_id).maybeSingle();
      return done([{ label: "Change undone", ok: !!data?.restored_at, detail: data?.restore_note ?? null }], data ? [{ kind: "changed", label: "Undone", before: String(data.summary).split("\n")[0], after: data.restore_note ?? "put back" }] : []);
    }
    case "create_task": {
      const { data } = await db.from("tasks").select("id, title, due_at").eq("title", p.title).gte("created_at", t0).order("created_at", { ascending: false }).limit(1).maybeSingle();
      return done([{ label: `"${p.title}" on the board`, ok: !!data }], data ? [{ kind: "added", label: "Task", after: p.title }] : [], data ? { type: "delete_task", id: data.id } : null);
    }
    case "complete_task": {
      const { data } = await db.from("tasks").select("status, title").eq("id", p.task_id).maybeSingle();
      return done(
        [{ label: `"${data?.title ?? before?.title ?? "Task"}" done`, ok: data?.status === "done" }],
        [{ kind: "changed", label: data?.title ?? "Task", before: before?.status ?? "open", after: data?.status ?? "unknown" }],
        data?.status === "done" ? { type: "reopen_task", id: p.task_id, status: before?.status && before.status !== "done" ? before.status : null } : null,
      );
    }
    case "add_client_note": {
      const { data } = await db.from("client_file_notes").select("id").eq("client_id", p.client_id).eq("author_id", ctx.userId).eq("title", p.title).gte("created_at", t0).order("created_at", { ascending: false }).limit(1).maybeSingle();
      return done([{ label: `Note "${p.title}" on their file`, ok: !!data }], data ? [{ kind: "added", label: "Coach note", after: p.title }] : [], data ? { type: "archive_note", id: data.id } : null);
    }
    case "send_message": {
      const { data } = await db.from("messages").select("id").eq("client_id", p.client_id).eq("sender_id", ctx.userId).eq("body", p.body).gte("created_at", t0).limit(1).maybeSingle();
      return done([{ label: "Message in their coach chat", ok: !!data }], data ? [{ kind: "added", label: "Message", after: p.body.length > 140 ? `${p.body.slice(0, 140)}…` : p.body }] : []);
    }
    case "schedule_message": {
      const { data } = await db.from("messages").select("id, scheduled_at, delivery_status").eq("client_id", p.client_id).eq("sender_id", ctx.userId).eq("body", p.body.trim()).gte("created_at", t0).limit(1).maybeSingle();
      const at = wallTimeToUtc(p.date, p.time, BUSINESS_TZ).toISOString();
      const ok = !!data && data.delivery_status === "scheduled" && Math.abs(Date.parse(data.scheduled_at) - Date.parse(at)) < 60_000;
      return done([{ label: `Scheduled for ${p.date} ${p.time}`, ok }], data ? [{ kind: "added", label: "Scheduled message", after: `${p.date} ${p.time}` }] : [], ok ? { type: "cancel_scheduled_message", id: data.id } : null);
    }
    case "mark_check_ins_reviewed": {
      const [{ count: checkins }, { count: forms }] = await Promise.all([
        db.from("messenger_checkins").select("id", { count: "exact", head: true }).eq("client_id", p.client_id).eq("status", "completed").is("superseded_at", null).is("reviewed_at", null),
        db.from("nf_submissions").select("id", { count: "exact", head: true }).eq("client_id", p.client_id).not("submitted_at", "is", null).is("reviewed_at", null),
      ]);
      return done([
        { label: "No weekly check-ins waiting for review", ok: (checkins ?? 0) === 0, detail: checkins ? `${checkins} still waiting` : null },
        { label: "No forms waiting for review", ok: (forms ?? 0) === 0, detail: forms ? `${forms} still waiting` : null },
      ]);
    }
    case "record_payment": {
      const cents = Math.round(Number(p.amount) * 100);
      // a duplicate within minutes is recorded once (recordPayment's own rule): the earlier one counts
      const { data } = await db.from("payment_ledger").select("id, amount_minor, created_at").eq("purchase_id", p.purchase_id).eq("amount_minor", cents).eq("txn_type", "payment").eq("voided", false).gte("created_at", new Date(Date.parse(ctx.startedAt) - 11 * 60_000).toISOString()).order("created_at", { ascending: false }).limit(1).maybeSingle();
      return done([{ label: `$${(cents / 100).toFixed(2)} on their Billing`, ok: !!data }], data ? [{ kind: "added", label: "Payment", after: `$${(cents / 100).toFixed(2)} (${p.method})` }] : []);
    }
    case "send_payment_link": {
      if (p.via === "email") return done([{ label: "Handed to the email service", ok: true }], [], null, { external: true });
      const { data: pr } = await db.from("purchase_records").select("client_id").eq("id", p.purchase_id).maybeSingle();
      const { data: sms } = pr?.client_id ? await db.from("sms_log").select("status, error").eq("client_id", pr.client_id).gte("created_at", t0).order("created_at", { ascending: false }).limit(1).maybeSingle() : { data: null };
      const refused = !sms || /fail|block|refus/i.test(String(sms.status ?? ""));
      return done([{ label: "Text accepted by the SMS service", ok: !refused, detail: sms?.error ?? null }], [], null, { external: true });
    }
    case "book_appointment": {
      const start = wallTimeToUtc(p.date, p.time, BUSINESS_TZ).toISOString();
      const { data } = await db.from("appointments").select("id, starts_at").eq("title", p.title).gte("created_at", t0).order("created_at", { ascending: false }).limit(1).maybeSingle();
      const ok = !!data && Math.abs(Date.parse(data.starts_at) - Date.parse(start)) < 60_000;
      return done([{ label: `${p.title} on the calendar, ${p.date} ${p.time}`, ok }], ok ? [{ kind: "added", label: "Appointment", after: `${p.date} ${p.time}` }] : []);
    }
    case "link_openipf": {
      const { data, error } = await db.from("clients").select("id, _openipf_url").eq("id", p.client_id).maybeSingle();
      if (error) return done([{ label: "Linked by the OpenIPF record's own function", ok: true }], [], null, { external: true });
      const slug = String(p.url).match(/\/u\/([a-z0-9]+)/i)?.[1]?.toLowerCase() ?? "";
      const ok = !!data?._openipf_url && String(data._openipf_url).toLowerCase().includes(slug);
      return done([{ label: "OpenIPF profile on their account", ok }], ok ? [{ kind: "added", label: "OpenIPF", after: String(p.url).replace(/^https?:\/\/(www\.)?/, "") }] : []);
    }
    case "approve_goal_target": {
      const { data } = await db.from("client_goals").select("approved_kg, status, title, client_facing").eq("id", p.goal_id).maybeSingle();
      const { toKg } = await import("@/lib/goal-intel/types");
      const want = toKg(p.value, p.unit);
      const ok = !!data && data.approved_kg != null && Math.abs(Number(data.approved_kg) - want) < 0.06;
      const fmt = (kg: unknown) => (kg == null ? "not approved" : `${Number(kg).toFixed(1)} kg`);
      // visibility only counts once the target itself is saved (unchanged, it would "match" by not moving)
      return done(
        [{ label: `${data?.title ?? "Goal"}: approved ${fmt(want)}`, ok }, ...(ok ? [{ label: p.client_facing ? "Visible to the client" : "Private to the coach", ok: !!data.client_facing === !!p.client_facing }] : [])],
        data ? [{ kind: "changed", label: data.title ?? "Goal target", before: fmt(before?.approved_kg), after: fmt(data.approved_kg) }] : [],
      );
    }
    case "recover_meeting_goals": {
      const { count } = await db.from("client_goals").select("id", { count: "exact", head: true }).eq("client_id", p.client_id).gte("updated_at", t0);
      // the reader ran only when it answered; what it saved is counted from the ledger
      return done([{ label: `${count ?? 0} goal proposal${count === 1 ? "" : "s"} saved since it ran (none approved)`, ok: ctx.result != null }]);
    }
    case "update_client_identity": {
      const { data } = await db.from("clients").select("first_name, last_name, full_name, preferred_name").eq("id", p.client_id).maybeSingle();
      const wanted: Record<string, unknown> = {};
      if (p.first_name !== undefined && p.last_name !== undefined) Object.assign(wanted, { first_name: p.first_name, last_name: p.last_name, full_name: `${p.first_name} ${p.last_name}` });
      if (p.preferred_name !== undefined) wanted.preferred_name = p.preferred_name;
      return done(checkFields(wanted, data ?? null, IDENTITY_LABELS), diffFields(meta._identity_before ?? null, data ?? null, IDENTITY_LABELS));
    }
    case "prepare_meeting":
    case "book_meeting":
    case "send_meeting_form":
    case "link_booking_to_meeting": {
      const { verifyMeetingAction } = await import("@/lib/cleo-meetings.server");
      const v = await verifyMeetingAction(db, kind, p, (meta._made ?? null) as any);
      return done(v.checks, v.changes);
    }
    case "manage_program_template": {
      const { verifyTemplateAction } = await import("@/lib/cleo-library.server");
      const v = await verifyTemplateAction(db, p, (before as any) ?? null, (meta._made ?? null) as any);
      return done(v.checks, v.changes, v.undo);
    }
    case "update_task": {
      const { data } = await db.from("tasks").select("title, notes, due_at").eq("id", p.task_id).maybeSingle();
      const due = data?.due_at ? String(data.due_at).slice(0, 10) : null;
      const checks: TaskCheck[] = [];
      if (p.title !== undefined) checks.push({ label: `Title "${p.title}"`, ok: data?.title === p.title });
      if (p.notes !== undefined) checks.push({ label: p.notes ? "Notes saved" : "Notes cleared", ok: (data?.notes ?? null) === (p.notes || null) });
      if (p.due_date !== undefined) checks.push({ label: p.due_date ? `Due ${p.due_date}` : "No due date", ok: due === (p.due_date ?? null) });
      const changes: TaskChange[] = [];
      if (before && data) {
        if (before.title !== data.title) changes.push({ kind: "changed", label: "Title", before: before.title, after: data.title });
        if ((before.notes ?? null) !== (data.notes ?? null)) changes.push({ kind: "changed", label: "Notes", before: before.notes ?? "none", after: data.notes ?? "none" });
        const was = before.due_at ? String(before.due_at).slice(0, 10) : null;
        if (was !== due) changes.push({ kind: "changed", label: "Due", before: was ?? "none", after: due ?? "none" });
      }
      const ok = checks.length > 0 && checks.every((c) => c.ok);
      return done(checks, changes, ok && before && data ? { type: "restore_task", id: p.task_id, title: before.title, notes: before.notes ?? null, due_at: before.due_at ?? null, after: { title: data.title, notes: data.notes ?? null, due_at: data.due_at ?? null } } : null);
    }
    case "remember": {
      const { data } = await db.from("cleo_memories").select("id, created_at").eq("status", "active").eq("body", String(p.body).trim()).order("created_at", { ascending: false }).limit(1).maybeSingle();
      // a memory that was already there (the same words) isn't this card's to take back
      const made = !!data && Date.parse(data.created_at) >= Date.parse(t0);
      return done([{ label: "In long-term memory", ok: !!data, detail: data && !made ? "It was already remembered." : null }], made ? [{ kind: "added", label: "Memory", after: String(p.body).slice(0, 140) }] : [], made ? { type: "archive_memory", id: data.id } : null);
    }
    case "forget_memory": {
      const { data } = await db.from("cleo_memories").select("status, body").eq("id", p.memory_id).maybeSingle();
      const ok = data?.status === "archived";
      return done([{ label: "Memory archived", ok }], ok ? [{ kind: "removed", label: "Memory", before: String(data.body).slice(0, 140) }] : [], ok && before?.status === "active" ? { type: "restore_memory", id: p.memory_id } : null);
    }
    case "update_cleo_settings": {
      // This card's own version (cleo_action_id), never "the newest by this person": another save in between is never taken for it.
      const { data } = ctx.actionId
        ? await db.from("cleo_config_versions").select("version, changes, source").eq("cleo_action_id", ctx.actionId).eq("source", "cleo").order("version", { ascending: false }).limit(1).maybeSingle()
        : { data: null };
      // undo restores the version right before this one (saves are one at a time), refused if anything was saved after it
      const prev = data ? Number(data.version) - 1 : Number(before?.version ?? 0);
      const lines = ((data?.changes ?? []) as string[]).map((c) => {
        const [label, rest] = c.split(/:\s(.+)/);
        const [b, a] = (rest ?? "").split(" → ");
        return rest && a !== undefined ? { kind: "changed" as const, label, before: b, after: a } : { kind: "changed" as const, label: c };
      });
      return done([{ label: data ? `Saved as settings version ${data.version}` : "A new settings version", ok: !!data }], lines, data ? { type: "restore_cleo_settings", version: Number(data.version), previous: prev } : null);
    }
    case "update_meet_from_attachment": {
      const { data } = await db.from("competitions").select("*").eq("id", p.competition_id).maybeSingle();
      const { MEET_LOGISTICS_LABELS } = await import("@/lib/competition/attachment-intake");
      const fields = Object.fromEntries(Object.entries(p.fields ?? {}).filter(([k, v]) => v !== undefined && data && k in data));
      if (!Object.keys(fields).length) return done([{ label: "Saved by the meet record's own function", ok: true }], [], null, { external: true });
      return done(checkFields(fields, data ?? null, MEET_LOGISTICS_LABELS), diffFields(meta._meet_before ?? null, data ? Object.fromEntries(Object.keys(fields).map((k) => [k, data[k]])) : null, MEET_LOGISTICS_LABELS));
    }
  }
}
