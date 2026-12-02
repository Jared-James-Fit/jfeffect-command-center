/**
 * After Cleo runs something: read the database back, say what changed in
 * words and whether it's what the card said (cleo_actions.verified,
 * .verification, .changes), and undo it directly where that's safe.
 *
 * Every read here is the service role's, after the card's own checks ran (the
 * person's access was checked when it was proposed and again when it ran).
 * A kind with no reader is "not independently checked", said plainly, never
 * "verified". A reader that fails is the same: a missing proof is never a pass.
 *
 * Server only.
 */
import type { CleoActionKind } from "@/lib/cleo-actions";
import { BUSINESS_TZ } from "@/lib/billing-schedule";

export type Reading = Record<string, string | null>;
export type Change = { label: string; before: string | null; after: string | null };
export type Check = { verified: boolean | null; verification: string; changes: Change[] };

type Ctx = { db: any; ref: Record<string, any>; startedAt: string };

function local(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString("en-CA", { timeZone: BUSINESS_TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const day = (iso: string | null | undefined) => (iso ? String(iso).slice(0, 10) : null);

async function one(q: any): Promise<any | null> {
  const { data, error } = await q.maybeSingle();
  if (error) throw new Error(error.message);
  return data ?? null;
}

async function exerciseName(db: any, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  const r = await one(db.from("exercise_library").select("name").eq("id", id)).catch(() => null);
  return r?.name ?? id.slice(0, 8);
}

/**
 * What the thing the card touches looks like now, in words. `null`: this kind
 * has no reader (or the row isn't there to read before it's made).
 */
export async function readState(kind: CleoActionKind, p: any, { db, ref, startedAt }: Ctx): Promise<Reading | null> {
  switch (kind) {
    case "create_task": {
      if (!ref.task_id) return {};
      const t = await one(db.from("tasks").select("title, due_at, status, archived_at").eq("id", ref.task_id));
      return t ? { Task: t.title, Due: day(t.due_at), Status: t.archived_at ? "archived" : t.status } : {};
    }
    case "complete_task":
    case "update_task": {
      const t = await one(db.from("tasks").select("title, notes, due_at, status").eq("id", p.task_id));
      if (!t) return {};
      return kind === "complete_task" ? { Status: t.status } : { Title: t.title, Notes: t.notes ?? null, Due: day(t.due_at) };
    }
    case "add_client_note": {
      if (!ref.note_id) return {};
      const n = await one(db.from("client_file_notes").select("title, archived_at").eq("id", ref.note_id));
      return n ? { Note: n.title, Status: n.archived_at ? "archived" : "on file" } : {};
    }
    case "send_message":
    case "schedule_message": {
      if (!ref.message_id) return {};
      const m = await one(db.from("messages").select("body, delivery_status, scheduled_at, deleted_at").eq("id", ref.message_id));
      if (!m) return {};
      return kind === "send_message"
        ? { Message: String(m.body ?? "").slice(0, 80), Status: m.deleted_at ? "unsent" : m.delivery_status ?? "sent" }
        : { "Scheduled for": local(m.scheduled_at), Status: m.deleted_at ? "deleted" : m.delivery_status ?? null };
    }
    case "update_client_identity": {
      const c = await one(db.from("clients").select("first_name, last_name, preferred_name").eq("id", p.client_id));
      return c ? { "First name": c.first_name ?? null, "Last name": c.last_name ?? null, "Preferred name": c.preferred_name ?? null } : null;
    }
    case "publish_program": {
      const b = await one(db.from("pl_blocks").select("client_visible").eq("id", p.block_id));
      return b ? { "Visible to client": b.client_visible ? "Yes" : "No" } : null;
    }
    case "move_workout": {
      if (p.workout_id) {
        const s = await one(db.from("pl_scheduled_workouts").select("scheduled_date").eq("id", p.workout_id));
        return s ? { Date: s.scheduled_date } : null;
      }
      const d = await one(db.from("pl_days").select("scheduled_date").eq("id", p.day_id));
      return d ? { Date: d.scheduled_date } : null;
    }
    case "set_nutrition_targets": {
      const { currentTargets } = await import("@/lib/cleo-program.server");
      const t = await currentTargets(db, p.client_id);
      const out: Reading = {};
      for (const d of (t?.nutrition_target_days ?? []) as any[]) {
        out[String(d.day_label)] = `${Number(d.calories ?? 0).toLocaleString("en-CA")} kcal · P${d.protein ?? 0} C${d.carbs ?? 0} F${d.fats ?? 0}`;
      }
      return out;
    }
    case "correct_logged_exercise": {
      const r = await one(db.from("pl_exercise_rows").select("exercise_id").eq("id", p.row_id));
      return r ? { Exercise: await exerciseName(db, r.exercise_id) } : null;
    }
    case "edit_program_day": {
      const { data, error } = await db.from("pl_exercise_rows").select("id, exercise_id").eq("day_id", p.day_id).order("sort_order", { ascending: true });
      if (error) throw new Error(error.message);
      const names = await Promise.all((data ?? []).map((r: any) => exerciseName(db, r.exercise_id)));
      return { "Exercises in the workout": names.filter(Boolean).join(", ") || "(none)" };
    }
    case "build_program":
    case "assign_program_template": {
      let q = db.from("pl_blocks").select("id, name, client_visible").eq("client_id", p.client_id).gte("created_at", startedAt).order("created_at", { ascending: false }).limit(1);
      if (kind === "assign_program_template") q = q.eq("source_template_id", p.template_id);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      const b = (data ?? [])[0];
      return b ? { Block: b.name, "Visible to client": b.client_visible ? "Yes" : "No" } : {};
    }
    case "mark_check_ins_reviewed": {
      const { count, error } = await db.from("submission_reviews").select("id", { count: "exact", head: true }).eq("client_id", p.client_id).in("review_status", ["submitted", "processing", "draft_ready"]);
      if (error) throw new Error(error.message);
      return { "Waiting for review": String(count ?? 0) };
    }
    case "record_payment": {
      const { data, error } = await db.from("payment_ledger").select("amount_minor, transaction_date, voided").eq("purchase_id", p.purchase_id).eq("txn_type", "payment").gte("created_at", startedAt).order("created_at", { ascending: false }).limit(1);
      if (error) throw new Error(error.message);
      const r = (data ?? [])[0];
      return r ? { Payment: `$${(Number(r.amount_minor) / 100).toFixed(2)} on ${r.transaction_date}${r.voided ? " (voided)" : ""}` } : {};
    }
    case "book_appointment": {
      if (!ref.appointment_id) return {};
      const a = await one(db.from("appointments").select("title, starts_at, cancelled_at").eq("id", ref.appointment_id));
      return a ? { Appointment: a.title, When: local(a.starts_at), Status: a.cancelled_at ? "cancelled" : "booked" } : {};
    }
    case "approve_goal_target": {
      const g = await one(db.from("client_goals").select("approved_kg, status").eq("id", p.goal_id));
      return g ? { "Approved target": g.approved_kg != null ? `${Number(g.approved_kg)} kg` : null, Status: g.status } : null;
    }
    case "remember":
    case "forget_memory": {
      const id = kind === "remember" ? ref.memory_id : p.memory_id;
      if (!id) return {};
      const m = await one(db.from("cleo_memories").select("body, status").eq("id", id));
      return m ? (kind === "remember" ? { Memory: m.body, Status: m.status } : { Status: m.status }) : {};
    }
    case "update_cleo_settings": {
      const c = await one(db.from("cleo_config").select("version").eq("id", "main"));
      return c ? { "Settings version": String(c.version) } : {};
    }
    default:
      return null;
  }
}

/** Before → after, field by field, only where something moved. */
export function diffReadings(before: Reading | null, after: Reading | null): Change[] {
  if (!after) return [];
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])];
  return keys
    .map((label) => ({ label, before: before?.[label] ?? null, after: after[label] ?? null }))
    .filter((c) => c.before !== c.after);
}

const same = (a: unknown, b: unknown) => String(a ?? "").trim() === String(b ?? "").trim();

/**
 * Whether the database now shows what the card said it would do. Pure (given
 * the readings), so it's tested without a database.
 */
export function judge(kind: CleoActionKind, p: any, before: Reading | null, after: Reading | null, ref: Record<string, any> = {}): Omit<Check, "changes"> {
  if (after === null) return { verified: null, verification: "Not independently checked: this kind of change has no read-back yet. The result above is what the app reported." };
  const no = (why: string) => ({ verified: false, verification: `Didn't check out: ${why}` });
  const ok = (what: string) => ({ verified: true, verification: `Checked: ${what}` });
  switch (kind) {
    case "create_task":
      return after.Task && same(after.Task, p.title) ? ok("the task is on the board.") : no("the new task isn't on the board.");
    case "complete_task":
      return after.Status === "done" ? ok("the task is marked done.") : no("the task isn't marked done.");
    case "update_task": {
      const bad = [
        p.title !== undefined && !same(after.Title, p.title) ? "title" : null,
        p.notes !== undefined && !same(after.Notes, p.notes) ? "notes" : null,
        p.due_date !== undefined && !same(after.Due, p.due_date) ? "due date" : null,
      ].filter(Boolean);
      return bad.length ? no(`the ${bad.join(", ")} didn't save.`) : ok("the task shows the new details.");
    }
    case "add_client_note":
      return after.Status === "on file" ? ok("the note is in their file.") : no("the note isn't in their file.");
    case "send_message":
      return after.Message && after.Status !== "unsent" && after.Status !== "failed" ? ok("the message is in their chat.") : no("the message isn't in their chat.");
    case "schedule_message":
      return after.Status === "scheduled" ? ok(`it's scheduled for ${after["Scheduled for"]}.`) : no("there's no scheduled message.");
    case "update_client_identity": {
      const want: Array<[string, unknown]> = [];
      if (p.first_name !== undefined) want.push(["First name", p.first_name], ["Last name", p.last_name]);
      if (p.preferred_name !== undefined) want.push(["Preferred name", p.preferred_name]);
      const bad = want.filter(([k, v]) => !same(after[k], v)).map(([k]) => k.toLowerCase());
      return bad.length ? no(`the ${bad.join(", ")} didn't save.`) : ok("the profile shows the new name.");
    }
    case "publish_program":
      return after["Visible to client"] === (p.visible === false ? "No" : "Yes") ? ok(p.visible === false ? "the block is hidden." : "the client can see the block.") : no("the block's visibility didn't change.");
    case "move_workout":
      return after.Date === p.date ? ok(`the workout is on ${p.date}.`) : no(`the workout is on ${after.Date ?? "no date"}, not ${p.date}.`);
    case "set_nutrition_targets": {
      const bad = (p.days as any[]).filter((d) => {
        const line = Object.entries(after).find(([k]) => k.toLowerCase() === String(d.day_label).toLowerCase())?.[1];
        return !line || !line.startsWith(`${Number(d.calories).toLocaleString("en-CA")} kcal · P${d.protein} C${d.carbs} F${d.fats}`);
      });
      return bad.length ? no(`${bad.map((d) => d.day_label).join(", ")} don't show the new numbers.`) : ok("every day type shows the new numbers.");
    }
    case "correct_logged_exercise":
      return after.Exercise ? ok(`the row now reads ${after.Exercise}.`) : no("the row isn't there.");
    case "edit_program_day":
      return before && after && before["Exercises in the workout"] === after["Exercises in the workout"] && (p.changes as any[]).some((c) => c.op !== "update")
        ? no("the workout's exercises look the same as before.")
        : ok("the workout was read back after the change.");
    case "build_program":
    case "assign_program_template":
      return after.Block ? ok(`${after.Block} is on their program.`) : no("no new block shows on their program.");
    case "mark_check_ins_reviewed":
      return after["Waiting for review"] === "0" ? ok("nothing is waiting for review.") : no(`${after["Waiting for review"]} still waiting.`);
    case "record_payment":
      return after.Payment && !after.Payment.includes("voided") ? ok(`${after.Payment} is on their Billing.`) : no("no new payment shows on the purchase.");
    case "book_appointment":
      return after.Status === "booked" ? ok(`it's on the calendar for ${after.When}.`) : no("the appointment isn't on the calendar.");
    case "approve_goal_target":
      return after["Approved target"] ? ok(`the goal's approved target is ${after["Approved target"]}.`) : no("the goal has no approved target.");
    case "remember":
      return after.Status === "active" ? ok("it's in long-term memory.") : no("it isn't in long-term memory.");
    case "forget_memory":
      return after.Status === "archived" ? ok("the memory is archived.") : no("the memory is still active.");
    case "update_cleo_settings":
      return ref.version && Number(after["Settings version"]) >= Number(ref.version) ? ok(`saved as settings version ${ref.version}.`) : no("the new settings version isn't saved.");
    default:
      return { verified: null, verification: "Not independently checked." };
  }
}

export async function checkAfter(kind: CleoActionKind, p: any, before: Reading | null, ctx: Ctx): Promise<Check> {
  let after: Reading | null = null;
  try {
    after = await readState(kind, p, ctx);
  } catch (e: any) {
    return { verified: null, verification: `Couldn't read it back to check: ${String(e?.message ?? e).slice(0, 160)}`, changes: [] };
  }
  const changes = kind === "update_cleo_settings" && Array.isArray(ctx.ref.changes)
    ? (ctx.ref.changes as string[]).map((s) => {
        const [label, rest] = s.split(/:\s(.+)/);
        const [b, a] = (rest ?? "").split(" → ");
        return rest && a !== undefined ? { label, before: b, after: a } : { label: s, before: null, after: null };
      })
    : diffReadings(before, after);
  return { ...judge(kind, p, before, after, ctx.ref), changes };
}

/** The kinds a direct undo can put back (the rest: program history, or none). */
export const DIRECT_UNDO: ReadonlySet<CleoActionKind> = new Set<CleoActionKind>([
  "create_task", "complete_task", "update_task", "add_client_note", "schedule_message", "update_client_identity", "remember", "forget_memory", "update_cleo_settings",
]);

/**
 * Puts it back. Only when the thing still looks the way the card left it: a
 * later edit by someone else is never overwritten (they're told to change it
 * by hand instead). Returns what happened, in words.
 */
export async function undoDirect(admin: any, row: any, actorId: string): Promise<string> {
  const kind = row.kind as CleoActionKind;
  const p = row.params ?? {};
  const ref = row.ref ?? {};
  const now = new Date().toISOString();
  switch (kind) {
    case "create_task": {
      if (!ref.task_id) throw new Error("This card doesn't say which task it made.");
      const { data, error } = await admin.from("tasks").update({ archived_at: now }).eq("id", ref.task_id).is("archived_at", null).select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("That task is already gone or archived.");
      return "Task removed from the board.";
    }
    case "complete_task": {
      const { data, error } = await admin.from("tasks").update({ status: "open", completed_at: null, completed_by: null }).eq("id", p.task_id).eq("status", "done").select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("That task isn't marked done any more.");
      return "Task reopened.";
    }
    case "update_task": {
      const before = ref.before as { title: string; notes: string | null; due_at: string | null } | undefined;
      if (!before) throw new Error("This card didn't keep the task as it was.");
      const cur = await one(admin.from("tasks").select("title, notes, due_at").eq("id", p.task_id));
      if (!cur) throw new Error("That task is gone.");
      const after = ref.after as { title: string; notes: string | null; due_at: string | null } | undefined;
      if (after && (cur.title !== after.title || (cur.notes ?? null) !== (after.notes ?? null) || (cur.due_at ?? null) !== (after.due_at ?? null))) {
        throw new Error("That task was changed again since. Edit it on the board instead.");
      }
      const { error } = await admin.from("tasks").update({ title: before.title, notes: before.notes, due_at: before.due_at }).eq("id", p.task_id);
      if (error) throw new Error(error.message);
      return "Task put back the way it was.";
    }
    case "add_client_note": {
      if (!ref.note_id) throw new Error("This card doesn't say which note it added.");
      const { data, error } = await admin.from("client_file_notes").update({ archived_at: now, archived_by: actorId, archive_reason: "Undone in Cleo" }).eq("id", ref.note_id).is("archived_at", null).select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("That note is already archived.");
      return "Note archived (it's in the client's archived notes).";
    }
    case "schedule_message": {
      if (!ref.message_id) throw new Error("This card doesn't say which message it scheduled.");
      const { data, error } = await admin.rpc("cancel_scheduled_message", { _message_id: ref.message_id });
      if (error) throw new Error(error.message);
      if (!data || (Array.isArray(data) && data.length === 0)) throw new Error("It's already being sent, so it can't be cancelled.");
      return "Scheduled message cancelled. Nothing was sent.";
    }
    case "update_client_identity": {
      const before = p._identity_before as Record<string, string | null> | undefined;
      if (!before) throw new Error("This card didn't keep the name as it was.");
      const cur = await one(admin.from("clients").select("first_name, last_name, preferred_name").eq("id", p.client_id));
      if (!cur) throw new Error("That client is gone.");
      const want = (k: string) => (p[k] !== undefined ? p[k] : before[k]);
      if (["first_name", "last_name", "preferred_name"].some((k) => (cur[k] ?? null) !== (want(k) ?? null))) throw new Error("Their name was changed again since. Edit it on their profile instead.");
      const patch: Record<string, unknown> = { first_name: before.first_name, last_name: before.last_name, preferred_name: before.preferred_name };
      if ("full_name" in before) patch.full_name = before.full_name;
      const { error } = await admin.from("clients").update(patch).eq("id", p.client_id);
      if (error) throw new Error(error.message);
      return "Name put back the way it was.";
    }
    case "remember": {
      if (!ref.memory_id) throw new Error("This card doesn't say which memory it saved.");
      const { data, error } = await admin.from("cleo_memories").update({ status: "archived", archived_at: now, archived_by: actorId, updated_at: now }).eq("id", ref.memory_id).eq("status", "active").select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("That memory is already archived.");
      return "Memory archived.";
    }
    case "forget_memory": {
      const { data, error } = await admin.from("cleo_memories").update({ status: "active", archived_at: null, archived_by: null, updated_at: now }).eq("id", p.memory_id).eq("status", "archived").select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("That memory is already active.");
      return "Memory restored.";
    }
    case "update_cleo_settings": {
      if (!ref.version || !ref.previous_version) throw new Error("This card doesn't say which settings version it saved.");
      const { restoreConfigVersion } = await import("@/lib/cleo-config.server");
      const r = await restoreConfigVersion({ version: Number(ref.previous_version), by: actorId, expected: Number(ref.version), note: "Undone from Cleo's card" });
      return `Settings put back (saved as version ${r.version}).`;
    }
    default:
      throw new Error("This one can't be undone from the card.");
  }
}
