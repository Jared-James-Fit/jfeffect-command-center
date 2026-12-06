/**
 * Applying an Edit with AI proposal, and undoing one. Server-only.
 *
 * Apply re-reads the program with the coach's own session, checks that every
 * ref the kept changes use still names the record the coach previewed and
 * that no workout they touch changed since, rebuilds the plan from the
 * program as it is now, and hands it to program_ai_apply (one transaction
 * that checks access, locks, ownership and the library again, writes a
 * restore point, then the rows). New training days and re-dating go through
 * the app's own scheduler afterwards (writeCommittedDays +
 * realignClientToCommittedDays), recorded on the restore point so Undo puts
 * the dates back. Finally it reads the records back to confirm they say what
 * was approved.
 */
import { buildPlan, refIndex, resolveChanges, templatePayloadFrom, type EngineCtx } from "./engine";
import { catalogFrom, isUnassignedProgram, loadClientSnapshot, loadTemplateSnapshot, programScopeSignature, toFullDays, toShortDays } from "./load.server";
import { isProgramReviewRequest } from "./expert-review-asks";
import type { EditChange } from "./ops";
import type { CatalogExercise, ProgramSnapshot } from "./types";
import { compareQualityAfterApply, type QualityApplyReview, type QualityScore } from "@/lib/plan-quality";

type Db = any;
export type Actor = { supabase: Db; userId: string };

export type ApplyOutcome = {
  versionId: string;
  counts: Record<string, number>;
  schedule: { trainingDays: string[] | null; moved: number; keptPinned: number; unplaced: number; error?: string } | null;
  verified: { ok: boolean; checked: number; problems: string[] };
  qualityReview?: QualityApplyReview;
  templateId?: string;
  newTemplate?: boolean;
};

const STALE = "This program changed since the proposal was made (it was edited, trained or re-dated). Ask again so the proposal starts from the program as it is now.";

function friendly(e: any): Error {
  const msg = String(e?.message ?? e);
  if (e?.hint === "program_ai_stale" || /changed since/.test(msg)) return new Error(STALE);
  if (e?.hint === "program_ai_locked") return new Error(msg);
  if (e?.hint === "program_ai_applied") return new Error("This proposal was already applied.");
  return new Error(msg);
}

async function admin(): Promise<Db> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

/** The exercises the proposal named (by its codes), plus everything in the program now. */
export function applyCtx(result: any, program: CatalogExercise[]): EngineCtx {
  const codes = Object.values((result?.exercises ?? {}) as Record<string, CatalogExercise>);
  const names = new Map(Object.entries((result?.names ?? {}) as Record<string, CatalogExercise>));
  const all = [...program, ...codes, ...names.values()];
  return { catalog: new Map(codes.map((e) => [e.code, e])), byId: new Map(all.map((e) => [e.id, e])), names };
}

/** Every ref the kept changes use must still name the record the coach saw. */
export function refsStillMatch(snap: ProgramSnapshot, changes: EditChange[], saw: Record<string, string>): boolean {
  const now = refIndex(snap);
  for (const c of changes)
    for (const op of c.ops as any[])
      for (const ref of [...(op.rows ?? []), ...(op.days ?? []), ...(op.weeks ?? []), ...(op.blocks ?? [])]) {
        const was = saw[String(ref)];
        if (!was || now.get(String(ref))?.id !== was) return false;
      }
  return true;
}

async function loadEdit(sb: Db, editId: string, changeIds: string[]) {
  const { data: edit, error } = await sb.from("program_ai_edits").select("*").eq("id", editId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!edit) throw new Error("That proposal wasn't found.");
  if (edit.status === "applied") throw new Error("This proposal was already applied.");
  if (edit.status !== "ready") throw new Error("This proposal isn't ready to apply.");
  if (edit.target_kind === "client" && (isProgramReviewRequest(edit.instruction ?? "") ||
      changeIds.some(id => edit.result?.builderChangeIds?.includes(id)))) {
    throw new Error("Make these suggested changes in the program builder.");
  }
  if (edit.result?.planningOnly) throw new Error("This planning answer has no changes to apply.");
  const proposal = (edit.result?.proposal ?? []) as EditChange[];
  const accepted = proposal.filter((c) => changeIds.includes(c.id));
  if (!accepted.length) throw new Error("Pick at least one change to apply.");
  return { edit, accepted };
}

export async function applyEdit(actor: Actor, editId: string, changeIds: string[], opts: { newTemplateName?: string | null } = {}): Promise<ApplyOutcome> {
  const { edit, accepted } = await loadEdit(actor.supabase, editId, changeIds);
  return edit.target_kind === "template" ? applyTemplate(actor, edit, accepted, opts.newTemplateName ?? null) : applyClient(actor, edit, accepted);
}

async function applyClient(actor: Actor, edit: any, accepted: EditChange[]): Promise<ApplyOutcome> {
  const sb = actor.supabase;
  const { snap, meta, client, draftJob } = await loadClientSnapshot(sb, edit.client_id, { focusBlockId: edit.focus_block_id, writableScope: true });
  const hiddenDraft = isUnassignedProgram(snap);
  if ((edit.result?.scopeSignature && edit.result.scopeSignature !== programScopeSignature(snap)) || (hiddenDraft && !edit.result?.scopeSignature)) throw new Error(STALE);
  if (!refsStillMatch(snap, accepted, edit.result?.refs ?? {})) throw new Error(STALE);
  const ctx = applyCtx(edit.result, catalogFrom([...meta.values()], new Set(meta.keys())));
  const now = resolveChanges(snap, accepted, ctx);
  const bad = now.filter((c) => !c.ok);
  if (bad.length) throw new Error(`These can't be applied now: ${bad.map((c) => `"${c.title}" (${c.issues.find((i) => i.level === "error")?.text ?? "invalid"})`).join("; ")}`);
  const built = buildPlan(snap, accepted, ctx);
  if (built.issues.some((i) => i.level === "error")) throw new Error(built.issues.find((i) => i.level === "error")!.text);
  // the workouts as the coach previewed them: any change since → ask again
  if (built.empty && !built.schedule) throw new Error("These changes no longer modify the program. Ask again from the current program.");
  const saw = (edit.result?.bases ?? {}) as Record<string, any>;
  for (const b of built.plan.day_bases) {
    const was = saw[b.id];
    if (!was || was.day !== b.day || was.rows !== b.rows || was.rows_max !== b.rows_max) throw new Error(STALE);
  }
  for (const b of built.plan.block_updates ?? []) {
    if (stable(edit.result?.blockBases?.[b.id]) !== stable(b.before)) throw new Error(STALE);
  }
  if (hiddenDraft && built.schedule) throw new Error("Change committed training days only from the assigned program or client schedule. This draft is not assigned.");
  if (draftJob) {
    // The original generator scorecard no longer certifies the edited prescriptions.
    const {data:marked,error:markError}=await sb.from("program_intel_jobs").update({result:{...draftJob.result,draftEdited:true}}).eq("id",draftJob.id).eq("status","ready").select("id").maybeSingle();
    if(markError || !marked) throw new Error("This draft is no longer available for editing. Reopen it before applying.");
  }
  // Read the assigned design immediately before and after the transaction. A failed
  // quality read must not block an otherwise valid edit or imply a resolved concern.
  const readQuality = async (): Promise<QualityScore | null> => {
    if (hiddenDraft) return null;
    try {
      const { assertStaffReachesClient } = await import("@/lib/staff-client-access.server");
      await assertStaffReachesClient(sb, actor.userId, edit.client_id);
      const { programQualityFor } = await import("@/lib/program-quality.server");
      return (await programQualityFor(await admin(), edit.client_id)).quality;
    } catch (e) {
      console.warn("[program-ai] quality review unavailable", e);
      return null;
    }
  };
  const qualityBefore = await readQuality();
  const { data, error } = await sb.rpc("program_ai_apply", { p_edit_id: edit.id, p_change_ids: accepted.map((c) => c.id), p_plan: built.plan });
  if (error) throw friendly(error);
  const out = data as any;
  const versionId = out.version_id as string;

  // dates: new training days and/or re-dating, and any workout added or removed
  let schedule: ApplyOutcome["schedule"] = null;
  const structural = built.plan.day_inserts.length > 0 || built.plan.day_deletes.length > 0;
  if (!hiddenDraft && (built.schedule || structural)) {
    const trainingDays = built.schedule?.trainingDays?.length ? built.schedule.trainingDays : null;
    schedule = { trainingDays, moved: 0, keptPinned: 0, unplaced: 0 };
    try {
      const { data: isAdmin } = await sb.rpc("has_role", { _user_id: actor.userId, _role: "admin" });
      const role = isAdmin ? "admin" : "coach";
      const { writeCommittedDays, realignClientToCommittedDays } = await import("@/lib/schedule-bulk.functions");
      const before = (client.committed_training_days ?? []) as string[];
      if (trainingDays) await writeCommittedDays({ clientId: edit.client_id, userId: actor.userId, role: role as any, days: toFullDays(trainingDays) as any });
      const r = await realignClientToCommittedDays({ clientId: edit.client_id, userId: actor.userId, role: role as any, includePinned: false });
      schedule = { trainingDays, moved: r.applied ?? 0, keptPinned: r.pendingPinned ?? 0, unplaced: r.unplaced ?? 0 };
      const db = await admin();
      const { data: v } = await db.from("pl_program_versions").select("payload").eq("id", versionId).maybeSingle();
      await db
        .from("pl_program_versions")
        .update({ payload: { ...(v?.payload ?? {}), schedule: { committed_before: before, committed_after: trainingDays ? toFullDays(trainingDays) : before, batch_id: r.batchId ?? null } } })
        .eq("id", versionId);
    } catch (e: any) {
      schedule = { ...(schedule ?? { trainingDays: null, moved: 0, keptPinned: 0, unplaced: 0 }), error: `The program changes are saved, but the dates didn't move: ${String(e?.message ?? e).slice(0, 200)}` };
    }
  }

  // read it back
  const verified = await verifyClient(sb, built.plan);
  if (schedule?.error) verified.problems.push(schedule.error);
  if (schedule?.unplaced) verified.problems.push(`${schedule.unplaced} workout(s) could not be scheduled.`);
  if (schedule?.trainingDays) {
    const { data: saved, error } = await sb.from("clients").select("committed_training_days").eq("id", edit.client_id).maybeSingle();
    if (error || !saved || stable(toShortDays(saved.committed_training_days).sort()) !== stable([...schedule.trainingDays].sort())) {
      verified.problems.push("Couldn't confirm the saved training weekdays.");
    } else {
      verified.checked++;
    }
  }
  if (built.empty && !schedule?.moved && !schedule?.trainingDays) verified.problems.push("No workout or schedule change was confirmed.");
  if (built.empty && schedule?.trainingDays && !schedule.moved && stable([...schedule.trainingDays].sort()) === stable(toShortDays(client.committed_training_days).sort())) {
    verified.problems.push("The training weekdays were already set and no workout dates changed.");
  }
  verified.ok = verified.problems.length === 0 && (verified.checked > 0 || (schedule?.moved ?? 0) > 0);
  const qualityReview = hiddenDraft ? undefined : compareQualityAfterApply(qualityBefore, await readQuality(), verified.ok);
  const receipt = { versionId, counts: out, schedule, verified, qualityReview };
  // Keep the verified receipt with the applied turn, so reopening the dock does not
  // lose the evidence. The transaction already committed; never report a failed save
  // merely because the secondary receipt could not be written.
  try {
    const db = await admin();
    const { error: receiptError } = await db.from("program_ai_edits").update({ result: { ...edit.result, applyReceipt: receipt } }).eq("id", edit.id).eq("status", "applied").eq("version_id", versionId);
    if (receiptError) console.warn("[program-ai] receipt not retained", receiptError.message);
  } catch (e) { console.warn("[program-ai] receipt not retained", e); }
  return receipt;
}

/** Read every affected record back using the requesting coach's session. */
export async function verifyClient(sb: Db, plan: ReturnType<typeof buildPlan>["plan"]): Promise<ApplyOutcome["verified"]> {
  const problems: string[] = [];
  let checked = 0;
  const same = (actual: unknown, expected: unknown): boolean => {
    if (actual == null || expected == null) return actual == null && expected == null;
    if (typeof expected === "number") return (typeof actual === "number" || (typeof actual === "string" && actual.trim() !== "")) && Number(actual) === expected;
    return stable(actual) === stable(expected);
  };
  async function verifyTable(
    table: string,
    updates: Array<{ id: string; patch: Record<string, unknown> }>,
    inserts: Array<Record<string, unknown>>,
    deletes: Array<{ id: string }>,
  ) {
    const ids = [...new Set([...updates.map(x => x.id), ...inserts.map(x => String(x.id)), ...deletes.map(x => x.id)])];
    const records = new Map<string, any>();
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error } = await sb.from(table).select("*").in("id", ids.slice(i, i + 150));
      if (error || !data) {
        problems.push(`Couldn't read ${table} back: ${error?.message ?? "no data returned"}`);
        return;
      }
      for (const record of data) records.set(String(record.id), record);
    }
    const verifyFields = (id: string, fields: Record<string, unknown>) => {
      const record = records.get(id);
      if (!record) { problems.push(`Missing saved ${table} record (${id}).`); return; }
      const mismatches = Object.entries(fields).filter(([key, value]) => {
        const expected = table === "pl_days" && ["title", "subtitle", "focus"].includes(key) && typeof value === "string" ? value.trim() || null : value;
        return !same(record[key], expected);
      });
      if (mismatches.length) problems.push(`${table} (${id}) doesn't match: ${mismatches.map(([key]) => key).join(", ")}.`);
      else checked++;
    };
    for (const u of updates) verifyFields(u.id, u.patch);
    for (const ins of inserts) verifyFields(String(ins.id), ins);
    for (const d of deletes) {
      if (records.has(d.id)) problems.push(`Removed ${table} record still exists (${d.id}).`);
      else checked++;
    }
  }
  await verifyTable("pl_blocks", (plan.block_updates ?? []).map(({ id, after }) => ({
    id,
    patch: { name: after.name, training_focus: after.focus, block_type: after.type },
  })), [], []);
  await verifyTable("pl_exercise_rows", plan.row_updates, plan.row_inserts, plan.row_deletes);
  await verifyTable("pl_days", plan.day_updates, plan.day_inserts, plan.day_deletes);
  return { ok: problems.length === 0 && checked > 0, checked, problems };
}

async function applyTemplate(actor: Actor, edit: any, accepted: EditChange[], newName: string | null): Promise<ApplyOutcome> {
  const sb = actor.supabase;
  const { snap, v2, meta } = await loadTemplateSnapshot(sb, edit.template_id);
  if ((edit.result?.revision ?? null) !== (snap.revision ?? null) || !refsStillMatch(snap, accepted, edit.result?.refs ?? {})) throw new Error(STALE);
  const ctx = applyCtx(edit.result, catalogFrom([...meta.values()], new Set(meta.keys())));
  const now = resolveChanges(snap, accepted, ctx);
  const bad = now.filter((c) => !c.ok);
  if (bad.length) throw new Error(`These can't be applied now: ${bad.map((c) => `"${c.title}"`).join("; ")}`);
  const built = buildPlan(snap, accepted, ctx);
  const { payload, meta: tplMeta } = templatePayloadFrom(v2, snap, built.work);
  const { serializeTemplatePayload } = await import("@/lib/pl-template-blocks");
  const stored = serializeTemplatePayload(payload);
  const { data, error } = await sb.rpc("program_ai_apply_template", {
    p_edit_id: edit.id,
    p_change_ids: accepted.map((c) => c.id),
    p_payload: stored,
    p_base_revision: snap.revision ?? 0,
    p_meta: tplMeta,
    p_new_name: newName?.trim() || null,
  });
  if (error) throw friendly(error);
  const out = data as any;
  // read it back
  const { data: t } = await sb.from("pl_templates").select("payload").eq("id", out.template_id).maybeSingle();
  const problems: string[] = [];
  if (!t) problems.push("Couldn't read the template back.");
  else if (stable(t.payload?.blocks ?? null) !== stable(stored.blocks)) problems.push("The saved template doesn't match what was approved.");
  return {
    versionId: out.version_id,
    counts: { workouts: built.plan.day_bases.length + built.plan.day_inserts.length },
    schedule: null,
    verified: { ok: !problems.length, checked: 1, problems },
    templateId: out.template_id,
    newTemplate: !!out.new_template,
  };
}

/** JSON with sorted keys (the database reorders an object's keys). */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).filter((k) => (v as any)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** Undo an applied proposal (or a previous undo). Dates go back with it. */
export async function undoVersion(actor: Actor, versionId: string): Promise<{ note: string; redoVersionId: string | null; scheduleNote?: string | null }> {
  const sb = actor.supabase;
  const { data, error } = await sb.rpc("program_ai_restore", { p_version_id: versionId });
  if (error) throw friendly(error);
  const out = data as any;
  const db = await admin();
  const { data: v } = await db.from("pl_program_versions").select("restore_note, client_id, payload").eq("id", versionId).maybeSingle();
  let scheduleNote: string | null = null;
  const sched = v?.payload?.schedule;
  if (v?.client_id && sched) {
    try {
      const { data: isAdmin } = await sb.rpc("has_role", { _user_id: actor.userId, _role: "admin" });
      const role = isAdmin ? "admin" : "coach";
      const { writeCommittedDays } = await import("@/lib/schedule-bulk.functions");
      if (JSON.stringify(toShortDays(sched.committed_before)) !== JSON.stringify(toShortDays(sched.committed_after))) {
        await writeCommittedDays({ clientId: v.client_id, userId: actor.userId, role: role as any, days: sched.committed_before });
      }
      let moved = 0;
      if (sched.batch_id) moved = await revertScheduleBatch(db, sched.batch_id);
      scheduleNote = moved ? `${moved} workout date${moved === 1 ? "" : "s"} put back.` : null;
    } catch (e: any) {
      scheduleNote = `The program is back, but the dates didn't move back: ${String(e?.message ?? e).slice(0, 160)}`;
    }
  }
  // a change that only moved dates put back no workouts: say what it did put back
  const note = out.note ?? (out.restored === 0 && out.removed === 0 && scheduleNote ? scheduleNote : v?.restore_note) ?? "Undone.";
  return { note, redoVersionId: out.redo_version_id ?? null, scheduleNote: note === scheduleNote ? null : scheduleNote };
}

/** Put every workout a re-dating moved back on its old date (never one trained since). */
async function revertScheduleBatch(db: Db, batchId: string): Promise<number> {
  const { data: rows } = await db.from("pl_schedule_audit").select("day_id, previous_date, previous_source").eq("batch_id", batchId);
  let moved = 0;
  for (const r of (rows ?? []) as any[]) {
    if (!r.previous_date) continue;
    const { data: done } = await db.from("pl_day_completions").select("id, completed_at, started_at, in_progress_at").eq("day_id", r.day_id);
    if ((done ?? []).some((c: any) => c.completed_at || c.started_at || c.in_progress_at)) continue;
    const { error } = await db.from("pl_days").update({ scheduled_date: r.previous_date, schedule_source: r.previous_source ?? "auto" }).eq("id", r.day_id);
    if (error) continue;
    await db.from("pl_scheduled_workouts").update({ scheduled_date: r.previous_date }).eq("source_day_id", r.day_id);
    moved++;
  }
  return moved;
}
