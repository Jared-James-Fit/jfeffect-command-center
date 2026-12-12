/**
 * Block management, shared by the editor's block menu and Cleo (Dec 2026):
 * rename, duplicate, move, add/remove weeks, delete (with an undo snapshot).
 * Every function takes the caller's own Supabase client, so the app's
 * buttons run with the browser session and Cleo runs with the asker's session:
 * the same writes, the same RLS, one implementation.
 *
 * History is never deleted: a block (or week) with a logged set or a finished
 * workout is archived instead (the database refuses the delete anyway,
 * 20261123090000_pl_history_guard.sql). Every write reads back what it changed,
 * so a write RLS silently skipped is an error, never a success.
 */
import { filterPrimaryProgramBlocks } from "@/lib/at-home-backup";
import { deriveBlockStatuses, type CanonicalBlockStatus } from "@/lib/block-status";

type Db = any;

const BLOCK_LIST_COLUMNS = "id, client_id, name, status, archived, completed_at, start_date, end_date, sort_order, created_at, weeks, client_visible, source_template_block_key";

function fail(error: { message?: string } | null | undefined, fallback: string): void {
  if (error) throw new Error(error.message || fallback);
}

function newId(): string {
  return globalThis.crypto.randomUUID();
}

async function inChunks<T>(items: T[], size: number, run: (part: T[]) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) await run(items.slice(i, i + size));
}

async function blockRow(db: Db, blockId: string, columns = "*"): Promise<any> {
  const { data, error } = await db.from("pl_blocks").select(columns).eq("id", blockId).maybeSingle();
  fail(error, "Couldn't read the block.");
  if (!data) throw new Error("That block is gone (or isn't yours to change).");
  return data;
}

/** The client's program blocks in their navigation order (At-Home Backup blocks left out). */
export async function clientBlockList(db: Db, clientId: string): Promise<any[]> {
  const { data, error } = await db.from("pl_blocks").select(BLOCK_LIST_COLUMNS).eq("client_id", clientId).order("sort_order").order("created_at");
  fail(error, "Couldn't read the client's blocks.");
  return filterPrimaryProgramBlocks((data ?? []) as any[]);
}

/** Which of these hold logged training (pl_logged_ids). Throws when it can't tell: a delete never guesses. */
async function loggedSet(db: Db, kind: "block" | "week", ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { data, error } = await db.rpc("pl_logged_ids", { _kind: kind, _ids: ids });
  fail(error, "Couldn't check for logged workouts.");
  return new Set(((data ?? []) as any[]).map((r) => (typeof r === "string" ? r : r?.pl_logged_ids ?? r?.id)).filter(Boolean));
}

// ---------------------------------------------------------------------------
// Rename

export async function renameBlockOp(db: Db, blockId: string, name: string): Promise<{ name: string }> {
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) throw new Error("Give the block a name.");
  if (clean.length > 80) throw new Error("Keep the name under 80 characters.");
  const { data, error } = await db.from("pl_blocks").update({ name: clean }).eq("id", blockId).select("id, name");
  fail(error, "Couldn't rename the block.");
  if (!(data ?? []).length) throw new Error("That block couldn't be renamed (it's gone or isn't yours to change).");
  return { name: clean };
}

// ---------------------------------------------------------------------------
// Move (navigation order = sort_order)

/** Puts the block at `position` (0-based) in the client's block order and renumbers the rest. */
export async function moveBlockOp(db: Db, blockId: string, position: number): Promise<{ from: number; to: number; count: number }> {
  const block = await blockRow(db, blockId, "id, client_id");
  const list = await clientBlockList(db, block.client_id);
  const from = list.findIndex((b) => b.id === blockId);
  if (from < 0) throw new Error("That block isn't in the client's program list.");
  const to = Math.max(0, Math.min(list.length - 1, Math.trunc(position)));
  const order = list.slice();
  order.splice(to, 0, order.splice(from, 1)[0]);
  for (let i = 0; i < order.length; i++) {
    if (order[i].sort_order === i) continue;
    const { data, error } = await db.from("pl_blocks").update({ sort_order: i }).eq("id", order[i].id).select("id");
    fail(error, "Couldn't reorder the blocks.");
    if (!(data ?? []).length) throw new Error("A block couldn't be moved (it isn't yours to change).");
  }
  return { from, to, count: order.length };
}

// ---------------------------------------------------------------------------
// Duplicate

/**
 * A copy of the block right after it: same weeks, days, exercises and
 * prescriptions, as a hidden Draft with no dates (nothing lands on the
 * client's calendar until it's scheduled). Never copies logged training.
 */
export async function duplicateBlockOp(db: Db, blockId: string, opts: { userId?: string | null; name?: string | null } = {}): Promise<{ id: string; name: string }> {
  const src = await blockRow(db, blockId);
  const { data: weeks, error: we } = await db.from("pl_weeks").select("*").eq("block_id", blockId).eq("archived", false).is("deleted_at", null).order("week_index");
  fail(we, "Couldn't read the block's weeks.");
  const weekList = (weeks ?? []) as any[];
  const { data: days, error: de } = weekList.length
    ? await db.from("pl_days").select("*").in("week_id", weekList.map((w) => w.id)).eq("archived", false).is("deleted_at", null).order("day_index")
    : { data: [], error: null };
  fail(de, "Couldn't read the block's days.");
  const dayList = ((days ?? []) as any[]).filter((d) => !d.at_home_backup_session_key);
  const { data: rows, error: re } = dayList.length
    ? await db.from("pl_exercise_rows").select("*").in("day_id", dayList.map((d) => d.id)).order("sort_order")
    : { data: [], error: null };
  fail(re, "Couldn't read the block's exercises.");
  const rowList = (rows ?? []) as any[];

  const id = newId();
  const weekIds = new Map(weekList.map((w) => [w.id, newId()]));
  const dayIds = new Map(dayList.map((d) => [d.id, newId()]));
  const rowIds = new Map(rowList.map((r) => [r.id, newId()]));
  const name = (opts.name?.trim() || `${src.name} (copy)`).slice(0, 80);

  const { error: be } = await db.from("pl_blocks").insert({
    id,
    client_id: src.client_id,
    prep_id: src.prep_id ?? null,
    name,
    weeks: weekList.length || src.weeks,
    week_duration_days: src.week_duration_days,
    week_start_index: src.week_start_index ?? null,
    training_focus: src.training_focus ?? null,
    goal: src.goal ?? null,
    block_type: src.block_type ?? null,
    block_meta: src.block_meta ?? null,
    coach_notes: src.coach_notes ?? null,
    est_minutes_per_workout: src.est_minutes_per_workout ?? null,
    warmup_protocol_id: src.warmup_protocol_id ?? null,
    status: "Draft",
    client_visible: false,
    start_date: null,
    end_date: null,
    sort_order: src.sort_order ?? 0,
    created_by: opts.userId ?? null,
  });
  fail(be, "Couldn't create the copy.");
  try {
    if (weekList.length) {
      const { error } = await db.from("pl_weeks").insert(weekList.map((w) => ({
        id: weekIds.get(w.id),
        block_id: id,
        week_index: w.week_index,
        notes: w.notes ?? null,
        phase: w.phase ?? null,
        est_minutes: w.est_minutes ?? null,
        training_days: w.training_days ?? [],
      })));
      fail(error, "Couldn't copy the weeks.");
    }
    if (dayList.length) {
      const { error } = await db.from("pl_days").insert(dayList.map((d) => ({
        id: dayIds.get(d.id),
        week_id: weekIds.get(d.week_id),
        day_index: d.day_index,
        title: d.title ?? null,
        subtitle: d.subtitle ?? null,
        focus: d.focus ?? null,
        notes: d.notes ?? null,
        notes_client_visible: !!d.notes_client_visible,
        duration_source: d.duration_source,
        duration_override_min: d.duration_override_min ?? null,
        duration_estimate_min: d.duration_estimate_min ?? null,
        is_custom: !!d.is_custom,
        is_optional: !!d.is_optional,
        warmup_mode: d.warmup_mode,
        warmup_protocol_id: d.warmup_protocol_id ?? null,
        // links between weeks point at the copy's own days
        source_day_id: d.source_day_id ? dayIds.get(d.source_day_id) ?? null : null,
      })));
      fail(error, "Couldn't copy the days.");
    }
    await inChunks(rowList, 200, async (part) => {
      const { error } = await db.from("pl_exercise_rows").insert(part.map(({ id: oldId, created_at: _c, updated_at: _u, day_id, basis_row_id, ...rest }) => ({
        ...rest,
        id: rowIds.get(oldId),
        day_id: dayIds.get(day_id),
        basis_row_id: basis_row_id ? rowIds.get(basis_row_id) ?? null : null,
      })));
      fail(error, "Couldn't copy the exercises.");
    });
  } catch (e) {
    // never leave half a copy behind
    await db.from("pl_blocks").delete().eq("id", id);
    throw e;
  }
  const list = await clientBlockList(db, src.client_id);
  const at = list.findIndex((b) => b.id === blockId);
  if (at >= 0) await moveBlockOp(db, id, at + 1);
  return { id, name };
}

// ---------------------------------------------------------------------------
// Weeks (duration)

/** Adds `count` empty weeks at the end (each with one day), as the editor's Add week does. */
export async function addWeeksOp(db: Db, blockId: string, count = 1): Promise<{ weeks: number }> {
  const n = Math.max(1, Math.min(8, Math.trunc(count)));
  const { data: existing, error } = await db.from("pl_weeks").select("week_index").eq("block_id", blockId).order("week_index", { ascending: false }).limit(1);
  fail(error, "Couldn't read the block's weeks.");
  let last = (((existing ?? []) as any[])[0]?.week_index ?? 0) as number;
  for (let i = 0; i < n; i++) {
    const { data: w, error: we } = await db.from("pl_weeks").insert({ block_id: blockId, week_index: last + 1 }).select("id").single();
    fail(we, "Couldn't add a week.");
    last += 1;
    const { error: de } = await db.from("pl_days").insert({ week_id: w.id, day_index: 1 });
    fail(de, "Couldn't add the week's first day.");
  }
  const { data, error: be } = await db.from("pl_blocks").update({ weeks: last }).eq("id", blockId).select("id");
  fail(be, "Couldn't update the block's length.");
  if (!(data ?? []).length) throw new Error("That block isn't yours to change.");
  return { weeks: last };
}

/**
 * Copies one week (its workouts and every exercise row) to the end of the
 * block, as the editor's Duplicate week does. The copy is undated and nothing
 * in it is logged; the week it came from is untouched.
 */
export async function copyWeekOp(db: Db, blockId: string, weekIndex: number): Promise<{ weeks: number; from: number; to: number }> {
  const { data: weeks, error: we } = await db.from("pl_weeks").select("*").eq("block_id", blockId).eq("archived", false).is("deleted_at", null).order("week_index");
  fail(we, "Couldn't read the block's weeks.");
  const list = (weeks ?? []) as any[];
  const src = list.find((w) => w.week_index === weekIndex);
  if (!src) throw new Error(`Week ${weekIndex} isn't in that block.`);
  const { data: days, error: de } = await db.from("pl_days").select("*").eq("week_id", src.id).eq("archived", false).is("deleted_at", null).order("day_index");
  fail(de, "Couldn't read the week's days.");
  const dayList = ((days ?? []) as any[]).filter((d) => !d.at_home_backup_session_key);
  const { data: rows, error: re } = dayList.length
    ? await db.from("pl_exercise_rows").select("*").in("day_id", dayList.map((d) => d.id)).order("sort_order")
    : { data: [], error: null };
  fail(re, "Couldn't read the week's exercises.");
  const rowList = (rows ?? []) as any[];
  const to = Math.max(0, ...list.map((w) => w.week_index ?? 0)) + 1;
  const weekId = newId();
  const dayIds = new Map(dayList.map((d) => [d.id, newId()]));
  const rowIds = new Map(rowList.map((r) => [r.id, newId()]));
  const { error: ie } = await db.from("pl_weeks").insert({ id: weekId, block_id: blockId, week_index: to, notes: src.notes ?? null, phase: src.phase ?? null, est_minutes: src.est_minutes ?? null, training_days: src.training_days ?? [] });
  fail(ie, "Couldn't add the week.");
  try {
    if (dayList.length) {
      const { error } = await db.from("pl_days").insert(dayList.map((d) => ({
        id: dayIds.get(d.id),
        week_id: weekId,
        day_index: d.day_index,
        title: d.title ?? null,
        subtitle: d.subtitle ?? null,
        focus: d.focus ?? null,
        notes: d.notes ?? null,
        notes_client_visible: !!d.notes_client_visible,
        duration_source: d.duration_source,
        duration_override_min: d.duration_override_min ?? null,
        duration_estimate_min: d.duration_estimate_min ?? null,
        is_custom: !!d.is_custom,
        is_optional: !!d.is_optional,
        warmup_mode: d.warmup_mode,
        warmup_protocol_id: d.warmup_protocol_id ?? null,
        // an independent week: an edit to the week it came from never reaches it
        source_day_id: null,
      })));
      fail(error, "Couldn't copy the workouts.");
    }
    await inChunks(rowList, 200, async (part) => {
      const { error } = await db.from("pl_exercise_rows").insert(part.map(({ id: oldId, created_at: _c, updated_at: _u, day_id, basis_row_id, ...rest }) => ({
        ...rest,
        id: rowIds.get(oldId),
        day_id: dayIds.get(day_id),
        basis_row_id: basis_row_id ? rowIds.get(basis_row_id) ?? null : null,
      })));
      fail(error, "Couldn't copy the exercises.");
    });
  } catch (e) {
    // never leave half a week behind
    await db.from("pl_weeks").delete().eq("id", weekId);
    throw e;
  }
  const { data: b, error: be } = await db.from("pl_blocks").update({ weeks: list.length + 1 }).eq("id", blockId).select("id");
  fail(be, "Couldn't update the block's length.");
  if (!(b ?? []).length) throw new Error("That block isn't yours to change.");
  return { weeks: list.length + 1, from: weekIndex, to };
}

/** Removes the last `count` weeks. A week with anything logged stops it: training history is never deleted. */
export async function removeLastWeeksOp(db: Db, blockId: string, count = 1): Promise<{ weeks: number }> {
  const n = Math.max(1, Math.trunc(count));
  const { data, error } = await db.from("pl_weeks").select("id, week_index").eq("block_id", blockId).is("deleted_at", null).order("week_index", { ascending: false });
  fail(error, "Couldn't read the block's weeks.");
  const weeks = (data ?? []) as any[];
  if (weeks.length <= n) throw new Error("A block keeps at least one week. Delete the block instead.");
  const drop = weeks.slice(0, n);
  const logged = await loggedSet(db, "week", drop.map((w) => w.id));
  if (logged.size) throw new Error(`Week ${drop.filter((w) => logged.has(w.id)).map((w) => w.week_index).join(", ")} has logged training, so it stays.`);
  const { data: gone, error: de } = await db.from("pl_weeks").delete().in("id", drop.map((w) => w.id)).select("id");
  fail(de, "Couldn't remove the weeks.");
  if ((gone ?? []).length !== drop.length) throw new Error("Some weeks couldn't be removed (they aren't yours to change).");
  const left = weeks.length - n;
  const { error: be } = await db.from("pl_blocks").update({ weeks: left }).eq("id", blockId);
  fail(be, "Couldn't update the block's length.");
  return { weeks: left };
}

// ---------------------------------------------------------------------------
// Delete

/** Everything a deleted block had, so it can be put back (undo). */
export type BlockSnapshot = { block: any; weeks: any[]; days: any[]; rows: any[]; scheduled: any[] };

export async function snapshotBlock(db: Db, blockId: string): Promise<BlockSnapshot> {
  const block = await blockRow(db, blockId);
  const { data: weeks, error: we } = await db.from("pl_weeks").select("*").eq("block_id", blockId);
  fail(we, "Couldn't read the block's weeks.");
  const weekIds = ((weeks ?? []) as any[]).map((w) => w.id);
  const { data: days, error: de } = weekIds.length ? await db.from("pl_days").select("*").in("week_id", weekIds) : { data: [], error: null };
  fail(de, "Couldn't read the block's days.");
  const dayIds = ((days ?? []) as any[]).map((d) => d.id);
  const rows: any[] = [];
  const scheduled: any[] = [];
  await inChunks(dayIds, 100, async (part) => {
    const [r, s] = await Promise.all([
      db.from("pl_exercise_rows").select("*").in("day_id", part),
      db.from("pl_scheduled_workouts").select("*").in("source_day_id", part),
    ]);
    fail(r.error, "Couldn't read the block's exercises.");
    fail(s.error, "Couldn't read the block's calendar.");
    rows.push(...((r.data ?? []) as any[]));
    scheduled.push(...((s.data ?? []) as any[]));
  });
  return { block, weeks: (weeks ?? []) as any[], days: (days ?? []) as any[], rows, scheduled };
}

export type BlockDeleteFacts = {
  id: string;
  clientId: string;
  name: string;
  status: CanonicalBlockStatus;
  isActive: boolean;
  weeks: number | null;
  workouts: number | null;
  logged: boolean;
  start: string | null;
  end: string | null;
  /** Blocks that could take over as the active one (not done, not archived). */
  replacements: Array<{ id: string; name: string; status: CanonicalBlockStatus }>;
};

/** What deleting this block would do, before anyone taps: its status, size, whether anything is logged, what could replace it. */
export async function blockDeleteFacts(db: Db, blockId: string, today: string): Promise<BlockDeleteFacts> {
  const block = await blockRow(db, blockId, BLOCK_LIST_COLUMNS);
  const [list, logged, days] = await Promise.all([
    clientBlockList(db, block.client_id),
    loggedSet(db, "block", [blockId]),
    db
      .from("pl_days")
      .select("id, pl_weeks!inner(block_id, archived, deleted_at)", { count: "exact", head: true })
      .eq("pl_weeks.block_id", blockId)
      .eq("pl_weeks.archived", false)
      .is("pl_weeks.deleted_at", null)
      .eq("archived", false)
      .is("deleted_at", null),
  ]);
  const statuses = deriveBlockStatuses(list, today);
  const status = statuses.get(blockId) ?? (block.archived ? "Archived" : "Draft");
  return {
    id: blockId,
    clientId: block.client_id,
    name: block.name,
    status,
    isActive: status === "Active",
    weeks: block.weeks ?? null,
    workouts: days.error ? null : days.count ?? null,
    logged: logged.has(blockId),
    start: block.start_date ?? null,
    end: block.end_date ?? null,
    replacements: list
      .filter((b) => b.id !== blockId && (statuses.get(b.id) === "Upcoming" || statuses.get(b.id) === "Draft"))
      .map((b) => ({ id: b.id, name: b.name, status: statuses.get(b.id)! })),
  };
}

export type DeleteBlockOutcome = { outcome: "deleted" | "archived"; snapshot: BlockSnapshot };

async function archiveForHistory(db: Db, blockId: string, userId: string | null): Promise<void> {
  const { data, error } = await db.from("pl_blocks").update({
    status: "Archived",
    archived: true,
    archived_at: new Date().toISOString(),
    archived_by: userId,
  }).eq("id", blockId).select("id");
  fail(error, "Couldn't archive the block.");
  if (!(data ?? []).length) throw new Error("That block couldn't be archived (it isn't yours to change).");
}

/**
 * Deletes a block. One with logged training is archived instead: off the
 * program and calendar, every logged set, PR and finished workout kept, and
 * restorable from the Workout archive. Returns a snapshot for undo.
 */
export async function deleteBlockOp(db: Db, blockId: string, opts: { userId?: string | null } = {}): Promise<DeleteBlockOutcome> {
  const snapshot = await snapshotBlock(db, blockId);
  // can't tell: try the delete, and the database's history guard refuses it if anything is logged
  if ((await loggedSet(db, "block", [blockId]).catch(() => new Set<string>())).has(blockId)) {
    await archiveForHistory(db, blockId, opts.userId ?? null);
    return { outcome: "archived", snapshot };
  }
  // weeks, days, rows and calendar entries cascade with it
  const { data, error } = await db.from("pl_blocks").delete().eq("id", blockId).select("id");
  if (error) {
    if (error.hint !== "pl_history_locked" && !/history is never deleted|can't be deleted\. Archive it/i.test(error.message ?? "")) throw new Error(error.message || "Couldn't delete the block.");
    await archiveForHistory(db, blockId, opts.userId ?? null);
    return { outcome: "archived", snapshot };
  }
  if (!(data ?? []).length) throw new Error("That block couldn't be deleted (it isn't yours to change).");
  return { outcome: "deleted", snapshot };
}

/**
 * deleteBlockOp, plus: a Generate Next Program draft whose blocks are all gone
 * is closed like its own Discard, so the generator never offers a deleted draft.
 */
export async function deleteProgramOp(db: Db, blockId: string, opts: { userId?: string | null } = {}): Promise<DeleteBlockOutcome> {
  const { data: runs } = await db
    .from("program_intel_jobs")
    .select("id, result")
    .eq("kind", "generate")
    .eq("status", "ready")
    .contains("result", { blockIds: [blockId] });
  const out = await deleteBlockOp(db, blockId, opts);
  if (out.outcome === "deleted") {
    for (const run of (runs ?? []) as Array<{ id: string; result: { blockIds?: string[] } | null }>) {
      const others = (run.result?.blockIds ?? []).filter((id) => id && id !== blockId);
      const { data: left } = others.length ? await db.from("pl_blocks").select("id").in("id", others) : { data: [] as unknown[] };
      if (!(left ?? []).length) await db.from("program_intel_jobs").update({ status: "discarded" }).eq("id", run.id);
    }
  }
  return out;
}

/** Undo a delete: an archived block gets its status back; a deleted one is put back whole (weeks, days, exercises, calendar). */
export async function restoreBlockOp(db: Db, snap: BlockSnapshot): Promise<"unarchived" | "restored"> {
  const b = snap.block;
  const { data: still, error } = await db.from("pl_blocks").select("id, archived").eq("id", b.id).maybeSingle();
  fail(error, "Couldn't read the block.");
  if (still) {
    const { data, error: ue } = await db.from("pl_blocks").update({
      status: b.status, archived: !!b.archived, archived_at: b.archived_at ?? null, archived_by: b.archived_by ?? null,
    }).eq("id", b.id).select("id");
    fail(ue, "Couldn't restore the block.");
    if (!(data ?? []).length) throw new Error("That block couldn't be restored (it isn't yours to change).");
    return "unarchived";
  }
  const strip = ({ updated_at: _u, ...row }: any) => row;
  const { error: be } = await db.from("pl_blocks").insert(strip(b));
  fail(be, "Couldn't put the block back.");
  try {
    if (snap.weeks.length) fail((await db.from("pl_weeks").insert(snap.weeks.map(strip))).error, "Couldn't put the weeks back.");
    if (snap.days.length) fail((await db.from("pl_days").insert(snap.days.map(strip))).error, "Couldn't put the days back.");
    await inChunks(snap.rows, 200, async (part) => fail((await db.from("pl_exercise_rows").insert(part.map(strip))).error, "Couldn't put the exercises back."));
    if (snap.scheduled.length) fail((await db.from("pl_scheduled_workouts").insert(snap.scheduled.map(strip))).error, "Couldn't put the calendar back.");
  } catch (e) {
    await db.from("pl_blocks").delete().eq("id", b.id);
    throw e;
  }
  return "restored";
}

/** Start a block today as the client's active one (the editor's "Start program": visible, workouts placed on their training days). */
export async function startBlockNow(blockId: string, today: string): Promise<void> {
  const { setBlockScheduleFn } = await import("@/lib/block-lifecycle.functions");
  await setBlockScheduleFn({ data: { blockId, startDate: today, start: true } });
}
