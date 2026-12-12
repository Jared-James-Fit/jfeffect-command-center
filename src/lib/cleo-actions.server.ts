/**
 * Server side of Cleo's actions: propose (a card), confirm, cancel, and the
 * owner's approve / decline. Server-only.
 *
 * - The card's words come from the database, not from the model, so what the
 *   person confirms is what runs.
 * - An action always runs as the person who asked for it, never as whoever
 *   approved it. Within their role it runs on Confirm with their own session
 *   (the same server functions and RLS as the app's own buttons). A coach's
 *   card for their own client waits for the business owner, whose Approve only
 *   authorizes it: it then runs as the coach, written with the service role
 *   after their role and the client's assignment are checked again
 *   (`cleo_action_target_allowed`), every row naming the coach. What a role
 *   could never do (money for a coach) is never offered or run, and kinds that
 *   only work through request-bound server functions stay the owner's to do
 *   himself (CLEO_ACTION_RULES).
 * - cleo_actions rows are written with the service key only after the caller
 *   is checked, and every status change is a compare-and-set, so a double tap
 *   can't run something twice. `executed_as` records who it ran as, and the
 *   database holds it to the requester.
 */
import { createHash } from "node:crypto";
import { BUSINESS_TZ, businessToday } from "@/lib/billing-schedule";
import { clientTaxRate } from "@/lib/client-billing-summary";
import { taxInside } from "@/lib/sale-money";
import { wallTimeToUtc } from "@/lib/schedule-time";
import {
  CLEO_ACTION_INFO, CLEO_ACTION_PARAMS, CLEO_ACTION_RULES, actionPermission, isCleoActionKind, isStale, notAllowedReason, routeFor,
  type Caller, type CleoActionKind, type CleoActionStatus, type CleoActionView,
} from "@/lib/cleo-actions";
import { actionRisk, canAutoRun, type ActionRisk } from "@/lib/cleo-risk";
import { stepsAt, stepsFinished, typicalDuration, type TaskStep } from "@/lib/tasks/task-model";

export type ActorCtx = {
  /** The caller's own client (writes). On an approved request: the service role. */
  supabase: any;
  /** What to read with: the caller's client, or the finance login's admin view. On an approved request: the service role. */
  db: any;
  /** Who it runs as: always the person who asked for it. */
  userId: string;
  /**
   * Set only when the owner's approval runs a coach's request: every write is
   * the service role's, so the code names the requester on every row itself,
   * and nothing request-bound (server functions that read the tapper's session) may run.
   */
  asRequester?: { role: "admin" | "coach" };
};

async function service(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

export async function loadCaller(supabase: any, userId: string): Promise<Caller & { isOwner: boolean }> {
  const [{ data: roles }, owner] = await Promise.all([
    supabase.from("user_roles").select("role").eq("user_id", userId),
    supabase.rpc("is_business_owner", { _uid: userId }),
  ]);
  const roleList: string[] = (roles ?? []).map((r: any) => r.role);
  const isAdmin = roleList.includes("admin");
  const isCoach = roleList.includes("coach");
  // A coach role never carries money through Cleo: permissions come only from the person's other roles.
  const permissionRoles = roleList.filter((r) => r !== "coach");
  let permissions: string[] = [];
  if (!isAdmin && permissionRoles.length) {
    const { data } = await supabase.from("role_permissions").select("permission").in("role", permissionRoles);
    permissions = (data ?? []).map((r: any) => r.permission);
  }
  return { isAdmin, isCoach, permissions, isOwner: owner?.data === true };
}

/** The database doesn't have a function this needs yet (the app shipped before its migration). */
function missingFunction(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === "PGRST202" || error.code === "42883" || /could not find the function|function .* does not exist/i.test(error.message ?? "");
}

// ── Task records ───────────────────────────────────────────────────────────
// What a card did, not only that it ran (20271207090000_cleo_tasks_activity.sql).
// Until that migration is applied the columns aren't there: every write falls
// back to the columns that are, and a part-done task is then said as failed.
const TASK_COLUMNS = ["client_id", "risk", "auto_run", "fingerprint", "stage", "steps", "started_at", "before", "changes", "verification", "verified_at", "undo", "undone_at", "undone_by"];

function unknownColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const m = String(error.message ?? "");
  return error.code === "PGRST204" || error.code === "42703" || /could not find the '.*' column|column .* does not exist/i.test(m);
}

function legacyFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([k]) => !TASK_COLUMNS.includes(k)));
}

/** Writes a card's fields (compare-and-set on `from` when given). Returns the row, or null when someone else moved it first. */
async function writeRow(id: string, fields: Record<string, unknown>, opts: { from?: CleoActionStatus[]; requester?: string; updatedAt?: string } = {}): Promise<any | null> {
  const admin = await service();
  const run = (f: Record<string, unknown>) => {
    let q = admin.from("cleo_actions").update({ ...f, updated_at: new Date().toISOString() }).eq("id", id);
    if (opts.from) q = q.in("status", opts.from);
    if (opts.requester) q = q.eq("requested_by", opts.requester);
    if (opts.updatedAt) q = q.eq("updated_at", opts.updatedAt);
    return q.select("*").maybeSingle();
  };
  let { data, error } = await run(fields);
  if (error && unknownColumn(error)) {
    // Before the migration: no task columns, no executed_as on older databases.
    let f = legacyFields(fields);
    ({ data, error } = await run(f));
    if (error && "executed_as" in f && /executed_as/.test(String(error.message ?? ""))) {
      const { executed_as: _skip, ...rest } = f;
      f = rest;
      ({ data, error } = await run(f));
    }
  }
  if (error && error.code === "23514" && fields.status === "partial") {
    // 'partial' isn't allowed yet: said as failed, with what did save.
    ({ data, error } = await run({ ...legacyFields(fields), status: "failed", error: `Only part of it saved. ${String(fields.error ?? fields.result ?? "")}`.trim() }));
  }
  if (error) throw new Error(error.message);
  return data as any | null;
}

/** The same change asked for again: kind plus every parameter (not the card's own notes). */
export function fingerprintOf(kind: CleoActionKind, params: unknown): string {
  const stable = (v: any): any => {
    if (Array.isArray(v)) return v.map(stable);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(Object.keys(v).filter((k) => !k.startsWith("_")).sort().map((k) => [k, stable(v[k])]));
  };
  return createHash("sha256").update(`${kind}:${JSON.stringify(stable(params))}`).digest("hex").slice(0, 40);
}

/** A change asked for twice within this window is one card. */
export const DUPLICATE_WINDOW_MS = 10 * 60_000;

/** A task that stopped reporting for this long was cut off (a closed app, a dropped request). */
export const STALE_RUNNING_MS = 5 * 60_000;

export const TASK_STEPS = [
  { key: "check", label: "Checking it's still theirs to change" },
  { key: "before", label: "Reading how it is now" },
  { key: "apply", label: "Making the change" },
  { key: "verify", label: "Checking it saved" },
] as const;

/** The client a client-scoped card acts on, read with the service role (a missing row is a refusal). */
export async function targetClientOf(admin: any, kind: CleoActionKind, p: any): Promise<string> {
  let id: string | null = null;
  switch (kind) {
    case "edit_program_day":
      id = await clientOfDay(admin, p.day_id);
      break;
    case "edit_program_days": {
      // every day has to be the same client's: one card never reaches two people
      const ids = new Set<string | null>();
      for (const e of p.edits) ids.add(await clientOfDay(admin, e.day_id));
      id = ids.size === 1 ? [...ids][0] : null;
      if (ids.size > 1) throw new Error("Those workouts aren't all the same client's.");
      break;
    }
    case "edit_block":
    case "delete_block":
    case "publish_program": {
      const { data } = await admin.from("pl_blocks").select("client_id").eq("id", p.block_id).maybeSingle();
      id = data?.client_id ?? null;
      break;
    }
    case "correct_logged_exercise": {
      const { data } = await admin.from("pl_exercise_rows").select("day_id").eq("id", p.row_id).maybeSingle();
      id = data?.day_id ? await clientOfDay(admin, data.day_id) : null;
      break;
    }
    case "move_workout":
    case "remove_workout": {
      if (p.workout_id) {
        const { data } = await admin.from("pl_scheduled_workouts").select("client_id").eq("id", p.workout_id).maybeSingle();
        id = data?.client_id ?? null;
      } else id = p.day_id ? await clientOfDay(admin, p.day_id) : null;
      break;
    }
    case "restore_program_version": {
      const { data } = await admin.from("pl_program_versions").select("client_id").eq("id", p.version_id).maybeSingle();
      id = data?.client_id ?? null;
      break;
    }
    case "send_meeting_form":
    case "link_booking_to_meeting": {
      // the meeting's client (a session id, never a client id the model passes)
      const { meetingClientOf } = await import("@/lib/cleo-meetings.server");
      id = await meetingClientOf(admin, kind, p);
      break;
    }
    default:
      id = typeof p?.client_id === "string" ? p.client_id : null;
  }
  if (!id) throw new Error("I couldn't find whose that is.");
  return id;
}

/**
 * Whose a card would change, for a client's conversation (Nov 24 2026): the
 * client it resolves to, or null when it's about nobody in particular (a task)
 * or can't be told yet (it's then checked again when it runs). Service role,
 * read only; never throws.
 */
export async function scopeClientOf(kind: CleoActionKind, p: any): Promise<string | null> {
  try {
    const admin = await service();
    switch (kind) {
      case "edit_program_day":
        return await clientOfDay(admin, p.day_id);
      case "edit_program_days":
        return p.edits?.[0]?.day_id ? await clientOfDay(admin, p.edits[0].day_id) : null;
      case "edit_block":
      case "delete_block":
      case "publish_program": {
        const { data } = await admin.from("pl_blocks").select("client_id").eq("id", p.block_id).maybeSingle();
        return data?.client_id ?? null;
      }
      case "correct_logged_exercise": {
        const { data } = await admin.from("pl_exercise_rows").select("day_id").eq("id", p.row_id).maybeSingle();
        return data?.day_id ? await clientOfDay(admin, data.day_id) : null;
      }
      case "record_payment":
      case "send_payment_link": {
        const { data } = await admin.from("purchase_records").select("client_id").eq("id", p.purchase_id).maybeSingle();
        return data?.client_id ?? null;
      }
      case "move_workout":
      case "remove_workout": {
        if (p.workout_id) {
          const { data } = await admin.from("pl_scheduled_workouts").select("client_id").eq("id", p.workout_id).maybeSingle();
          return data?.client_id ?? null;
        }
        return p.day_id ? await clientOfDay(admin, p.day_id) : null;
      }
      case "restore_program_version": {
        const { data } = await admin.from("pl_program_versions").select("client_id").eq("id", p.version_id).maybeSingle();
        return data?.client_id ?? null;
      }
      case "send_meeting_form":
      case "link_booking_to_meeting": {
        const { meetingClientOf } = await import("@/lib/cleo-meetings.server");
        return await meetingClientOf(admin, kind, p);
      }
      default:
        return typeof p?.client_id === "string" ? p.client_id : null;
    }
  } catch {
    return null;
  }
}

/**
 * May this person act on this client right now? The admin, or the client's
 * own active coach (`cleo_action_target_allowed`, a definer check that reads
 * the requester's roles and coach record, never the caller's session).
 * Fails closed when the database can't answer.
 */
export async function assertRequesterReaches(admin: any, requester: string, clientId: string): Promise<void> {
  const { data, error } = await admin.rpc("cleo_action_target_allowed", { _requester: requester, _client: clientId });
  if (missingFunction(error)) throw new Error("Cleo can't run coach requests until the database is updated.");
  if (error) throw new Error(error.message);
  if (data !== true) throw new Error("They're not this client's coach any more, so it wasn't done.");
}

/**
 * A coach acting on their own (no approval): the client the card is about must
 * be theirs, now. An appointment with no client is on their own calendar, which
 * createAppointment books as them.
 */
async function assertCoachReaches(admin: any, userId: string, kind: CleoActionKind, p: any): Promise<void> {
  if (kind === "book_appointment" && !p?.client_id) return;
  await assertRequesterReaches(admin, userId, await targetClientOf(admin, kind, p));
}

function clientLabel(c: any): string {
  return (c?.full_name ?? "").trim() || `${c?.preferred_name || c?.first_name || ""} ${c?.last_name ?? ""}`.trim() || c?.email || "the client";
}

async function client(db: any, id: string) {
  const { data, error } = await db.from("clients").select("id, full_name, preferred_name, first_name, last_name, email, phone").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("I couldn't find that client.");
  return data;
}

async function purchase(db: any, id: string) {
  const { data, error } = await db.from("purchase_records").select("id, client_id, offer_name, payment_status, archived_at").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || data.archived_at) throw new Error("I couldn't find that purchase.");
  return { ...data, client: data.client_id ? await client(db, data.client_id) : null };
}

/** A payment Cleo records: its cents and the GST/HST inside them, at the client's own rate (5% before any payment shows it). */
async function cleoPayment(db: any, p: any) {
  const pr = await purchase(db, p.purchase_id);
  const cents = Math.round(Number(p.amount) * 100);
  let rate: number | null = null;
  if (p.includes_tax !== false && pr.client_id) {
    const { data: sales } = await db.from("purchase_records").select("archived_at, amount_tax_paid_cents, amount_paid_cents").eq("client_id", pr.client_id);
    rate = clientTaxRate((sales ?? []) as any) ?? 0.05;
  }
  const date = p.date ?? businessToday();
  return { pr, cents, tax: taxInside(cents, rate), rate, date };
}

const METHOD_WORDS: Record<string, string> = {
  etransfer: "e-transfer", cash: "cash", cheque: "cheque", debit: "debit", credit_card: "card", bank_transfer: "bank transfer", other: "another way",
};

function money(n: number): string {
  return `$${n.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function when(date: string, time: string): string {
  const d = wallTimeToUtc(date, time, BUSINESS_TZ);
  return d.toLocaleString("en-CA", { timeZone: BUSINESS_TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const identityFields = ["first_name", "last_name", "full_name", "preferred_name"] as const;

function identityBefore(c: any) {
  return Object.fromEntries(identityFields.map(key => [key, c[key] ?? null]));
}

function identityPatch(p: any) {
  const patch: Record<string, string | null> = {};
  if (p.first_name !== undefined && p.last_name !== undefined) {
    patch.first_name = p.first_name;
    patch.last_name = p.last_name;
    patch.full_name = [p.first_name, p.last_name].join(" ");
  }
  if (p.preferred_name !== undefined) patch.preferred_name = p.preferred_name;
  return patch;
}

function identitySummary(c: any, p: any) {
  const before = identityBefore(c);
  const patch = identityPatch(p);
  const changes = Object.entries(patch).filter(([key, value]) => before[key] !== value);
  if (!changes.length) throw new Error("That name is already saved.");
  const lines: string[] = [];
  if (changes.some(([key]) => key === "full_name" || key === "first_name" || key === "last_name")) {
    const oldName = before.full_name ?? [before.first_name, before.last_name].filter(Boolean).join(" ");
    lines.push(`Full name: ${oldName || "Not set"} → ${patch.full_name}`);
    // If the display name was already correct, show which split name fields are being corrected.
    if (before.full_name === patch.full_name) {
      for (const [key, value] of changes.filter(([key]) => key === "first_name" || key === "last_name")) lines.push(`${key.replace(/_/g, " ")}: ${before[key] ?? "Not set"} → ${value}`);
    }
  }
  if (changes.some(([key]) => key === "preferred_name")) lines.push(`Preferred name: ${before.preferred_name ?? "Not set"} → ${patch.preferred_name ?? "Not set"}`);
  return [`Update ${clientLabel(c)}'s profile name.`, ...lines].join("\n");
}

async function reviewedGoal(db: any, p: any) {
  const { data: g, error } = await db.from("client_goals").select("*").eq("id", p.goal_id).eq("client_id", p.client_id).maybeSingle();
  if (error || !g) throw new Error("That goal does not belong to this client or is unavailable.");
  if (g.version !== p.expected_version || !["proposed", "active"].includes(g.status)) throw new Error("The goal changed since review. Ask Cleo for a new card.");
  if (!["lift", "total", "bodyweight"].includes(g.kind)) throw new Error("This action needs a measurable goal.");
  const { toKg } = await import("@/lib/goal-intel/types");
  if (toKg(p.value, p.unit) > 1500) throw new Error("That weight is outside the supported range.");
  return g;
}
async function reviewedMeeting(db: any, p: any) {
  const { data: s, error } = await db.from("coaching_sessions").select("id, event, scheduled_at, created_at, updated_at, status, analysis_status").eq("id", p.session_id).eq("client_id", p.client_id).maybeSingle();
  if (error || !s || s.status !== "done" || s.analysis_status !== "ready") throw new Error("That completed meeting's analysis is not available for this client.");
  return s;
}

/**
 * The card's words, from the database. Throws when the thing doesn't exist or can't be done.
 * `requester`: who's asking (the meeting cards check what their own role and login can do).
 */
export async function describeAction(db: any, kind: CleoActionKind, p: any, requester = ""): Promise<string> {
  if (kind === "restore_program_version") {
    const { describeRestore } = await import("@/lib/cleo-history.server");
    return describeRestore(await service(), p.version_id);
  }
  const program = await import("@/lib/cleo-program.server");
  if (program.isProgramKind(kind)) return program.describeProgramAction(db, kind, p, businessToday());
  switch (kind) {
    case "approve_goal_target": {
      const g = await reviewedGoal(db, p);
      const { fmtClientTarget, toKg } = await import("@/lib/goal-intel/types");
      const { dualLoadText } = await import("@/lib/dual-weight");
      const before = g.approved_kg != null ? dualLoadText(Number(g.approved_kg), "kg") : "Not approved";
      const discussed = fmtClientTarget(g) ?? "Not on file";
      return [clientLabel(await client(db, p.client_id)) + " · " + g.title, "Discussed: " + discussed + (g.client_unit_source === "inferred" ? " (unit inferred)" : ""), "Approved target: " + before + " → " + dualLoadText(toKg(p.value, p.unit), "kg"), "Source: " + (g.source_kind ?? "On file") + (g.source_at ? " · " + g.source_at.slice(0, 10) : ""), "Visibility: " + (g.client_facing ? "client-visible" : "private") + " → " + (p.client_facing ? "client-visible; normal goal update review applies" : "private coaching target"), "This does not set platform attempts."].join("\n");
    }
    case "recover_meeting_goals": {
      const s = await reviewedMeeting(db, p);
      return "Re-read " + clientLabel(await client(db, p.client_id)) + "'s " + (s.event?.title ?? "meeting") + " (" + String(s.scheduled_at ?? s.created_at).slice(0,10) + "). Recover missing goal proposals for review; no targets will be approved.";
    }
    case "update_client_identity": {
      const c = await client(db, p.client_id);
      return identitySummary(c, p);
    }
    case "update_meet_from_attachment":
      throw new Error("A source attachment is required.");
    case "create_task":
      return `Add "${p.title}" to the team board${p.due_date ? `, due ${p.due_date}` : ""}.${p.notes ? `\nNotes: ${p.notes}` : ""}`;
    case "complete_task": {
      const { data } = await db.from("tasks").select("title, status").eq("id", p.task_id).maybeSingle();
      if (!data) throw new Error("I couldn't find that task.");
      if (data.status === "done") throw new Error(`"${data.title}" is already done.`);
      return `Mark "${data.title}" done.`;
    }
    case "manage_program_template": {
      const { describeTemplateAction } = await import("@/lib/cleo-library.server");
      return describeTemplateAction(db, p);
    }
    case "update_task": {
      const { data } = await db.from("tasks").select("title, notes, due_at, archived_at").eq("id", p.task_id).maybeSingle();
      if (!data || data.archived_at) throw new Error("I couldn't find that task.");
      const lines = [`Edit "${data.title}":`];
      if (p.title !== undefined && p.title !== data.title) lines.push(`Title: ${data.title} → ${p.title}`);
      if (p.notes !== undefined) lines.push(`Notes: ${p.notes ? `${data.notes ? "rewritten" : "added"}: ${p.notes}` : "cleared"}`);
      if (p.due_date !== undefined) lines.push(`Due: ${data.due_at ? String(data.due_at).slice(0, 10) : "none"} → ${p.due_date ?? "none"}`);
      if (lines.length === 1) throw new Error("That task already reads that way.");
      return lines.join("\n");
    }
    case "update_cleo_settings": {
      const { loadCleoConfig, kindTitle } = await import("@/lib/cleo-config.server");
      const { selfEditSummary } = await import("@/lib/cleo-config");
      const cur = await loadCleoConfig({ fresh: true });
      if (!cur.config.capabilities.selfEdit) throw new Error("Changing Cleo's own settings is switched off in the Control Center.");
      // every change, and each knowledge item added or rewritten in full with who reads it: nothing reaches anyone's Cleo unseen
      const changes = selfEditSummary(cur.config, p, kindTitle);
      if (!changes.length) throw new Error("Those settings already read that way.");
      return [`Change Cleo's settings (now version ${cur.version}):`, ...changes, ...(p.note ? [`Why: ${p.note}`] : []), "Saved as a new version; Undo on this card or restore any version in the Control Center."].join("\n");
    }
    case "remember":
      return `Remember (${p.kind ?? "preference"}): ${p.body}\nIt goes into every future conversation. You can edit or archive it in the Control Center.`;
    case "forget_memory": {
      const { data } = await (await service()).from("cleo_memories").select("body, status").eq("id", p.memory_id).maybeSingle();
      if (!data) throw new Error("I couldn't find that memory.");
      if (data.status !== "active") throw new Error("That memory is already archived.");
      return `Forget: ${data.body}\nArchived, not deleted: it can be restored from the Control Center.`;
    }
    case "send_message":
      return `Message ${clientLabel(await client(db, p.client_id))} now:\n"${p.body}"`;
    case "schedule_message": {
      if (wallTimeToUtc(p.date, p.time, BUSINESS_TZ).getTime() < Date.now() + 60_000) throw new Error("That time has already passed.");
      return `Message ${clientLabel(await client(db, p.client_id))} on ${when(p.date, p.time)}:\n"${p.body}"`;
    }
    case "add_client_note":
      return `Add a note to ${clientLabel(await client(db, p.client_id))}'s file:\n${p.title}\n${p.body}`;
    case "mark_check_ins_reviewed":
      return `Mark everything waiting from ${clientLabel(await client(db, p.client_id))} as reviewed.`;
    case "record_payment": {
      const { pr, cents, tax, rate, date } = await cleoPayment(db, p);
      if (date > businessToday()) throw new Error("That date hasn't happened yet.");
      const taxLine = tax > 0 ? ` (${money(tax / 100)} ${rate && rate > 0.0501 ? "HST" : "GST"} in it)` : " (no GST/HST in it)";
      return `Record ${money(cents / 100)} from ${clientLabel(pr.client)} by ${METHOD_WORDS[p.method] ?? p.method} on ${date} for ${pr.offer_name ?? "their purchase"}${taxLine}.${p.reference ? `\nReference: ${p.reference}` : ""}`;
    }
    case "send_payment_link": {
      const pr = await purchase(db, p.purchase_id);
      const to = p.via === "email" ? pr.client?.email : pr.client?.phone;
      if (!to) throw new Error(`${clientLabel(pr.client)} has no ${p.via === "email" ? "email" : "phone number"} on file.`);
      return `Send ${clientLabel(pr.client)} the payment link for ${pr.offer_name ?? "their purchase"} by ${p.via === "email" ? "email" : "text"} (${to}).`;
    }
    case "link_openipf": {
      const c = await client(db, p.client_id);
      return `Link ${clientLabel(c)}'s OpenIPF profile: ${String(p.url).replace(/^https?:\/\/(www\.)?/, "")}. Their meets come in and go in the Hall of Strength.`;
    }
    case "book_appointment": {
      const start = wallTimeToUtc(p.date, p.time, BUSINESS_TZ);
      if (start.getTime() < Date.now()) throw new Error("That time has already passed.");
      const who = p.client_id ? ` with ${clientLabel(await client(db, p.client_id))}` : "";
      return `Book "${p.title}" (${p.appointment_type})${who}, ${when(p.date, p.time)} for ${p.duration_minutes ?? 60} min${p.video_call ? ", video call" : ""}${p.location ? `, at ${p.location}` : ""}.`;
    }
    case "prepare_meeting":
    case "book_meeting":
    case "send_meeting_form":
    case "link_booking_to_meeting": {
      if (!requester) throw new Error("Who's asking is needed for a meeting card.");
      const { describeMeetingAction } = await import("@/lib/cleo-meetings.server");
      return describeMeetingAction(db, kind, p, requester);
    }
  }
}

export type ActionLink = { href: string; label: string };

/** The client a program row, day or block belongs to. */
async function clientOfDay(db: any, dayId: string): Promise<string | null> {
  const { data: d } = await db.from("pl_days").select("week_id").eq("id", dayId).maybeSingle();
  if (!d) return null;
  const { data: w } = await db.from("pl_weeks").select("block_id").eq("id", d.week_id).maybeSingle();
  if (!w) return null;
  const { data: b } = await db.from("pl_blocks").select("client_id").eq("id", w.block_id).maybeSingle();
  return b?.client_id ?? null;
}

/** Where to look at the change once it's done. Never throws: a card without a link is fine. */
export async function actionLink(db: any, kind: CleoActionKind, p: any): Promise<ActionLink | null> {
  try {
    const client = (id: string | null | undefined, tab: string, label: string) => (id ? { href: `/admin/clients/${id}?tab=${tab}`, label } : null);
    const training = (id: string | null | undefined) => client(id, "training", "Open their training");
    switch (kind) {
      case "create_task":
      case "complete_task":
      case "update_task":
        return { href: "/admin/tasks", label: "Open Tasks" };
      case "manage_program_template":
        return p.op === "archive" ? { href: "/admin/program-library", label: "Open the library" } : { href: `/admin/program-library/${p.template_id}`, label: "Open the program" };
      case "update_cleo_settings":
        return { href: "/admin/settings/cleo#versions", label: "Open Cleo settings" };
      case "remember":
      case "forget_memory":
        return { href: "/admin/settings/cleo#memory", label: "Open Cleo's memory" };
      case "send_message":
      case "schedule_message":
        return { href: `/admin/communication?tab=messages&client=${p.client_id}`, label: "Open the chat" };
      case "approve_goal_target":
        return client(p.client_id, "summary", "Review goals");
      case "recover_meeting_goals":
        return client(p.client_id, "meetings", "Open meetings");
      case "update_client_identity":
        return client(p.client_id, "info", "Open account info");
      case "update_meet_from_attachment":
        return { href: `/admin/competition/${p.competition_id}`, label: "Open competition" };
      case "add_client_note":
        return client(p.client_id, "notes", "Open their notes");
      case "mark_check_ins_reviewed":
        return client(p.client_id, "summary", "Open their profile");
      case "record_payment":
      case "send_payment_link": {
        const { data } = await db.from("purchase_records").select("client_id").eq("id", p.purchase_id).maybeSingle();
        return client(data?.client_id, "purchases", "Open their purchases");
      }
      case "book_appointment":
        return { href: "/admin/calendar", label: "Open Calendar" };
      case "assign_program_template":
      case "build_program":
      case "add_workout":
        return training(p.client_id);
      case "edit_program_day":
        return training(await clientOfDay(db, p.day_id));
      case "edit_program_days":
        return training(await clientOfDay(db, p.edits[0].day_id));
      case "edit_block":
      case "delete_block": {
        const { data } = await db.from("pl_blocks").select("client_id").eq("id", p.block_id).maybeSingle();
        return training(data?.client_id);
      }
      case "remove_workout": {
        if (p.day_id) return training(await clientOfDay(db, p.day_id));
        const { data } = await db.from("pl_scheduled_workouts").select("client_id").eq("id", p.workout_id).maybeSingle();
        return training(data?.client_id);
      }
      case "correct_logged_exercise": {
        const { data } = await db.from("pl_exercise_rows").select("day_id").eq("id", p.row_id).maybeSingle();
        const cid = data?.day_id ? await clientOfDay(db, data.day_id) : null;
        return cid ? { href: `/admin/client-programs/${cid}/history`, label: "Open workout history" } : null;
      }
      case "publish_program": {
        const { data } = await db.from("pl_blocks").select("client_id").eq("id", p.block_id).maybeSingle();
        return training(data?.client_id);
      }
      case "move_workout": {
        if (!p.workout_id) return training(await clientOfDay(db, p.day_id));
        const { data } = await db.from("pl_scheduled_workouts").select("client_id").eq("id", p.workout_id).maybeSingle();
        return training(data?.client_id);
      }
      case "set_nutrition_targets":
        return client(p.client_id, "nutrition", "Open their nutrition");
      case "link_openipf":
        return p.client_id ? { href: `/admin/clients/${p.client_id}?tab=training#openipf`, label: "Open their OpenIPF" } : null;
      case "prepare_meeting":
      case "book_meeting":
      case "send_meeting_form":
      case "link_booking_to_meeting": {
        // until it runs; a done card links the meeting itself (runClaimed keeps the link execute returns)
        const { meetingActionLinkAtPropose } = await import("@/lib/cleo-meetings.server");
        return meetingActionLinkAtPropose(kind, p);
      }
      case "restore_program_version": {
        const { data } = await (await service()).from("pl_program_versions").select("client_id, kind").eq("id", p.version_id).maybeSingle();
        return data?.kind === "set_nutrition_targets" ? client(data?.client_id, "nutrition", "Open their nutrition") : training(data?.client_id);
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** What happened when a card ran (or what's already there for the same change). */
export type RunOutcome = { status: CleoActionStatus; result: string | null; error: string | null; verification: any | null; changes: any[] | null; link?: ActionLink | null };

function outcomeOf(row: any): RunOutcome {
  const made = row.params?._link;
  return { status: row.status, result: row.result ?? null, error: row.error ?? null, verification: row.verification ?? null, changes: row.changes ?? null, ...(made && typeof made.href === "string" && made.href.startsWith("/admin/meetings/") ? { link: made } : {}) };
}

/**
 * A new card. Returns what Cleo should tell the person.
 * `requested`: they asked for exactly this change (Cleo's run_now). A routine,
 * reversible one they can do themselves then runs now, checked, with Undo
 * (cleo-risk.ts `canAutoRun`); anything else still waits for a tap.
 */
export async function proposeAction(actor: ActorCtx, caller: Caller, kind: CleoActionKind, raw: unknown, source?: { path: string; name: string }, opts: { requested?: boolean } = {}) {
  // Who may ask comes first: nothing is looked up (least of all with the service role) for a card that isn't theirs.
  const route = routeFor(kind, caller);
  if (route === "not_allowed") throw new Error(notAllowedReason(kind, "the owner"));
  // The admin's Control Center: a capability switched off is never set up, and its approvals decide what may run
  // without a tap. Read failing closed: an unreadable row means every card waits for a tap.
  const cfg = await controlCenter();
  const off = await switchedOff(cfg, kind);
  if (off) throw new Error(off);
  const params = CLEO_ACTION_PARAMS[kind].parse(raw);
  const admin = await service();
  // A coach's card (they run it themselves, no approval) is only ever about their own client: checked now and again when it runs.
  if (route === "ask_owner") await assertRequesterReaches(admin, actor.userId, await targetClientOf(admin, kind, params));
  else if (!caller.isAdmin && CLEO_ACTION_RULES[kind].need === "client") await assertCoachReaches(admin, actor.userId, kind, params);
  let intakeMeta: Record<string, unknown> = {};
  let summary: string;
  if (kind === "update_meet_from_attachment") {
    const p = CLEO_ACTION_PARAMS.update_meet_from_attachment.parse(raw);
    await assertRequesterReaches(admin, actor.userId, p.client_id);
    if (!source || !source.path.startsWith(`${actor.userId}/`)) throw new Error("Attach the original schedule first.");
    const { data: attachment, error: attError } = await admin.from("summer_attachments").select("path, message_id").eq("path", source.path).eq("user_id", actor.userId).maybeSingle();
    if (attError || !attachment?.message_id) throw new Error("The original attachment is not available.");
    const { data: row, error } = await admin.from("competitions").select("*").eq("id", p.competition_id).eq("client_id", p.client_id).maybeSingle();
    if (error || !row) throw new Error("That competition does not belong to this client.");
    const { logisticsBefore, logisticsChanges } = await import("@/lib/competition/attachment-intake");
    const before = logisticsBefore(row, p.fields);
    intakeMeta = { _meet_before: before, _meet_source: source };
    summary = [`Update ${clientLabel(await client(admin, p.client_id))}'s ${row.name} (${row.meet_date}).`, ...logisticsChanges(before, p.fields), `Source: ${source.name}`, `Extraction confidence: ${p.confidence}${p.confidence !== "high" ? " — needs review" : ""}`, "Confirm to apply the listed changes; cancel to keep current values."].join("\n");
  } else if (kind === "update_client_identity") {
    const p = CLEO_ACTION_PARAMS.update_client_identity.parse(raw);
    await assertRequesterReaches(admin, actor.userId, p.client_id);
    const c = await client(actor.db, p.client_id);
    const before = identityBefore(c);
    // Snapshot is server-derived, not supplied by the model.
    intakeMeta = { _identity_before: before };
    summary = identitySummary(c, p);
    if (p.source_id && p.source_quote) {
      const { verifyCompetitionNameEvidence } = await import("@/lib/cleo-competition-evidence.server");
      const file = await verifyCompetitionNameEvidence(actor.db, { ...p, source_id: p.source_id, source_quote: p.source_quote });
      intakeMeta._identity_source = { id: file.id, name: file.file_name };
      summary += `\nSource: ${file.file_name ?? "Competition file"}`;
    }
  } else {
    if (kind === "approve_goal_target" || kind === "recover_meeting_goals") await assertRequesterReaches(admin, actor.userId, (params as { client_id: string }).client_id);
    summary = await describeAction(actor.db, kind, params, actor.userId);
  }
  const permission = actionPermission(kind, params);
  const risk: ActionRisk = actionRisk(kind, params);
  const fingerprint = fingerprintOf(kind, params);
  // The same change asked for again a moment later (a double send, a retried answer): that card, never a second.
  const dup = await recentDuplicate(admin, actor.userId, fingerprint);
  if (dup) return { id: dup.id as string, summary: dup.summary as string, route, risk, duplicate: true, ran: ["running", "done", "partial", "failed"].includes(dup.status) ? outcomeOf(dup) : null };
  // Kept with the params (the schema drops unknown keys when it runs).
  const link = await actionLink(actor.db, kind, params);
  const clientId = await scopeClientOf(kind, params);
  const base = { requested_by: actor.userId, kind, params: { ...params, ...intakeMeta, ...(link ? { _link: link } : {}) }, summary, permission, status: "proposed" };
  let ins = await admin.from("cleo_actions").insert({ ...base, risk, fingerprint, client_id: clientId }).select("id").single();
  if (ins.error && unknownColumn(ins.error)) ins = await admin.from("cleo_actions").insert(base).select("id").single();
  if (ins.error) throw new Error(ins.error.message);
  const id = ins.data.id as string;
  const { routineMayRunNow } = await import("@/lib/cleo-config");
  // About to run without a tap: the switches are read fresh (the cache is per server instance, and an admin may have just
  // turned run-now off on another), never decided from up to 30 s ago.
  const mayRunNow = async () => {
    if (!routineMayRunNow(cfg, kind)) return false;
    const fresh = await controlCenter({ fresh: true });
    // switched off since the cached read: never run now (the card waits, and Confirm cancels it)
    return routineMayRunNow(fresh, kind) && !(await switchedOff(fresh, kind));
  };
  if (canAutoRun({ kind, params, route, requested: !!opts.requested, allowed: routineMayRunNow(cfg, kind) }) && (await mayRunNow().catch(() => false))) {
    // Claimed like a tap on Confirm (compare-and-set), so it can only ever run once.
    const claimed = await writeRow(id, { status: "running", executed_as: actor.userId, auto_run: true }, { from: ["proposed"], requester: actor.userId });
    if (claimed) return { id, summary, route, risk, duplicate: false, ran: await runClaimed(actor, claimed) };
  }
  return { id, summary, route, risk, duplicate: false, ran: null as RunOutcome | null };
}

async function recentDuplicate(admin: any, userId: string, fingerprint: string): Promise<any | null> {
  const { data, error } = await admin
    .from("cleo_actions")
    .select("*")
    .eq("requested_by", userId)
    .eq("fingerprint", fingerprint)
    .in("status", ["proposed", "awaiting_approval", "running", "done", "partial"])
    .gte("created_at", new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return null; // before the migration: no fingerprint, nothing to match
  return data ?? null;
}

/** What a done card says, and (for work it made, like a meeting) where that work is. */
export type ExecuteOutcome = string | { result: string; link?: ActionLink | null; made?: Record<string, string> };

/**
 * Runs it as `actor.userId`: with their own session on Confirm (same server
 * functions and RLS as the app), or with the service role on an approved
 * request (`asRequester`), where every row this writes names the requester.
 * `run.actionId`: the card, so a retry of the same card never does the work twice.
 */
async function execute(actor: ActorCtx, kind: CleoActionKind, raw: unknown, run: { actionId: string | null } = { actionId: null }): Promise<ExecuteOutcome> {
  const p: any = CLEO_ACTION_PARAMS[kind].parse(raw);
  // Defense in depth: request-bound kinds would act as whoever tapped Approve.
  if (actor.asRequester && !CLEO_ACTION_RULES[kind].approvable) throw new Error("Only the owner can do this one himself.");
  // A coach running a change on their own: still their client, checked now (they may have been reassigned since).
  const who = actor.asRequester ? null : await loadCaller(actor.supabase, actor.userId);
  if (who && !who.isAdmin && CLEO_ACTION_RULES[kind].need === "client") await assertCoachReaches(await service(), actor.userId, kind, p);
  if (kind === "update_meet_from_attachment") {
    const meta = raw as { _meet_before?: Record<string, unknown>; _meet_source?: { path: string; name: string } };
    if (!meta._meet_before || !meta._meet_source) throw new Error("The reviewed source is missing. Ask Cleo for a new card.");
    const admin = await service();
    await assertRequesterReaches(admin, actor.userId, p.client_id);
    const { error } = await admin.rpc("cleo_apply_meet_intake", { _requester: actor.userId, _client: p.client_id, _competition: p.competition_id, _before: meta._meet_before, _patch: p.fields, _source_path: meta._meet_source.path, _source_name: meta._meet_source.name, _confidence: p.confidence, _evidence: p.evidence });
    if (error) throw new Error(error.message);
    return "Competition logistics updated and source recorded in the meet history.";
  }
  const senderRole: "admin" | "coach" = actor.asRequester?.role ?? (who && !who.isAdmin ? "coach" : "admin");
  if (kind === "restore_program_version") {
    const { restoreVersion } = await import("@/lib/cleo-history.server");
    return restoreVersion(actor, p.version_id);
  }
  const program = await import("@/lib/cleo-program.server");
  if (program.isProgramKind(kind)) return program.executeProgramAction({ ...actor, role: senderRole }, kind, p, businessToday());
  const sb = actor.supabase;
  const myCoachId = async () => (await sb.from("coaches").select("id").eq("user_id", actor.userId).maybeSingle()).data?.id ?? null;
  switch (kind) {
    case "approve_goal_target": {
      const admin = await service();
      await assertRequesterReaches(admin, actor.userId, p.client_id);
      await reviewedGoal(admin, p);
      const { decideGoal } = await import("@/lib/goal-intel/goals.server");
      const g = await decideGoal(admin, p.goal_id, { action: "approve", expectedVersion: p.expected_version, value: p.value, unit: p.unit, clientFacing: p.client_facing }, { userId: actor.userId, kind: "coach" });
      const { dualLoadText } = await import("@/lib/dual-weight");
      return g.title + ": approved " + dualLoadText(Number(g.approved_kg), "kg") + ". Goal history updated.";
    }
    case "recover_meeting_goals": {
      const admin = await service();
      await assertRequesterReaches(admin, actor.userId, p.client_id);
      await reviewedMeeting(admin, p);
      const { extractFromMeeting, assessClient } = await import("@/lib/goal-intel/goals.server");
      const result = await extractFromMeeting(admin, p.session_id);
      await assessClient(admin, p.client_id, { force: true });
      return "Meeting checked: " + result.created + " new and " + result.updated + " updated goal proposals. No targets approved.";
    }
    case "update_client_identity": {
      const before = (raw as { _identity_before?: Record<string, string | null> })._identity_before;
      if (!before || identityFields.some(key => !Object.prototype.hasOwnProperty.call(before, key))) throw new Error("The reviewed name is missing. Ask Cleo for a new card.");
      await assertRequesterReaches(await service(), actor.userId, p.client_id);
      if (p.source_id && p.source_quote) {
        const { verifyCompetitionNameEvidence } = await import("@/lib/cleo-competition-evidence.server");
        await verifyCompetitionNameEvidence(actor.db, p);
      }
      const patch = identityPatch(p);
      const fields = Object.keys(patch).filter(key => key !== "full_name" && patch[key] !== before[key]);
      let query = sb.from("clients").update({
        ...patch,
        info_last_updated_at: new Date().toISOString(),
        info_last_updated_by: senderRole,
        info_last_updated_fields: fields,
      }).eq("id", p.client_id);
      // Compare the exact reviewed identity, so a newer manual edit cannot be overwritten.
      for (const key of identityFields) query = before[key] === null ? query.is(key, null) : query.eq(key, before[key]);
      const { data, error } = await query.select("id, full_name, preferred_name").maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) throw new Error("The profile changed since review or is no longer accessible. Ask Cleo for a new card.");
      return `Profile name updated: ${data.full_name ?? data.preferred_name ?? "saved"}.`;
    }
    case "create_task": {
      const { error } = await sb.from("tasks").insert({
        title: p.title,
        notes: p.notes ?? null,
        // Midday local, so the date reads the same in every time zone the board is opened in.
        due_at: p.due_date ? wallTimeToUtc(p.due_date, "12:00", BUSINESS_TZ).toISOString() : null,
        quadrant: "do",
        scope: "admin",
        created_by: await myCoachId(),
      });
      if (error) throw new Error(error.message);
      return "Task added.";
    }
    case "complete_task": {
      const { data, error } = await sb
        .from("tasks")
        .update({ status: "done", completed_at: new Date().toISOString(), completed_by: await myCoachId() })
        .eq("id", p.task_id)
        .select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("That task couldn't be changed.");
      return "Task done.";
    }
    case "manage_program_template": {
      const { executeTemplateAction } = await import("@/lib/cleo-library.server");
      return executeTemplateAction(sb, actor.userId, p);
    }
    case "update_task": {
      const patch: Record<string, unknown> = {};
      if (p.title !== undefined) patch.title = p.title;
      if (p.notes !== undefined) patch.notes = p.notes || null;
      if (p.due_date !== undefined) patch.due_at = p.due_date ? wallTimeToUtc(p.due_date, "12:00", BUSINESS_TZ).toISOString() : null;
      const { data, error } = await sb.from("tasks").update(patch).eq("id", p.task_id).select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("That task couldn't be changed.");
      return "Task updated.";
    }
    case "update_cleo_settings": {
      const { loadCleoConfig, saveCleoConfig } = await import("@/lib/cleo-config.server");
      const { applySelfEdit } = await import("@/lib/cleo-config");
      const cur = await loadCleoConfig({ fresh: true });
      if (!cur.config.capabilities.selfEdit) throw new Error("Changing Cleo's own settings is switched off in the Control Center.");
      const saved = await saveCleoConfig({ next: applySelfEdit(cur.config, p), by: actor.userId, source: "cleo", note: p.note ?? null, actionId: (raw as any)?._action_id ?? null, expected: cur.version });
      return saved.changes.length ? `Saved as settings version ${saved.version}.` : "Nothing to change: the settings already read that way.";
    }
    case "remember": {
      const { addMemory } = await import("@/lib/cleo-config.server");
      await addMemory({ body: p.body, kind: p.kind ?? "preference", source: "cleo", by: actor.userId, actionId: (raw as any)?._action_id ?? null });
      return "Saved to long-term memory.";
    }
    case "forget_memory": {
      const { setMemoryStatus } = await import("@/lib/cleo-config.server");
      await setMemoryStatus(p.memory_id, "archived", actor.userId);
      return "Memory archived.";
    }
    case "send_message": {
      // The same row the inbox writes (messages.ts sendMessage), then the same push.
      const { data, error } = await sb
        .from("messages")
        .insert({
          client_id: p.client_id,
          sender_id: actor.userId,
          sender_role: senderRole,
          body: p.body,
          attachments: [],
          message_type: "General",
          is_internal_note: false,
          read_by_admin_at: senderRole === "admin" ? new Date().toISOString() : null,
        })
        .select("id, client_id, sender_id, sender_role, is_internal_note, attachments")
        .single();
      if (error) throw new Error(error.message);
      await sb.from("conversation_state").update({ status: "open" }).eq("client_id", p.client_id).eq("status", "needs_response").then(() => {}, () => {});
      try {
        // The push the inbox sends (notifyNewMessage), for the message just written as its sender.
        const { pushNewMessage } = await import("@/lib/push/message-push.server");
        await pushNewMessage(await service(), data);
      } catch (e) {
        console.warn("[cleo] message push failed", e);
      }
      return "Message sent.";
    }
    case "schedule_message": {
      // The same row scheduleMessage writes, as the person who asked.
      const at = wallTimeToUtc(p.date, p.time, BUSINESS_TZ);
      if (at.getTime() < Date.now() - 30_000) throw new Error("That time has already passed.");
      const { scheduledMessageRow } = await import("@/lib/scheduled-messages.functions");
      const { error } = await sb
        .from("messages")
        .insert(scheduledMessageRow({ clientId: p.client_id, senderId: actor.userId, senderRole, body: p.body.trim(), when: at, tz: BUSINESS_TZ }));
      if (error) throw new Error(error.message);
      return `Scheduled for ${when(p.date, p.time)}.`;
    }
    case "add_client_note": {
      const { error } = await sb.from("client_file_notes").insert({ client_id: p.client_id, author_id: actor.userId, title: p.title, body: p.body, source: "client_file" });
      if (error) throw new Error(error.message);
      return "Note added.";
    }
    case "mark_check_ins_reviewed": {
      // On an approved request: the same updates, reviewed by the coach who asked (the RPC checks them again).
      const { data, error } = actor.asRequester
        ? await sb.rpc("cleo_mark_client_reviews_reviewed_as", { _actor: actor.userId, _client: p.client_id })
        : await sb.rpc("mark_client_reviews_reviewed", { _client_id: p.client_id });
      if (missingFunction(error)) throw new Error("Cleo can't run coach requests until the database is updated.");
      if (error) throw new Error(error.message);
      const n = Number(data ?? 0);
      return n ? `Marked ${n} item${n === 1 ? "" : "s"} reviewed.` : "Nothing was waiting.";
    }
    case "record_payment": {
      const { cents, tax, date } = await cleoPayment(actor.db, p);
      const { recordPayment } = await import("@/lib/billing.functions");
      const res: any = await recordPayment({
        data: {
          purchase_id: p.purchase_id, amount_minor: cents, tax_minor: tax, method: p.method, currency: "CAD",
          transaction_date: date, external_reference: p.reference ?? null, internal_note: "Recorded via Cleo",
        },
      });
      if (res?.duplicate) return `${money(cents / 100)} was already recorded a moment ago, so it wasn't added twice.`;
      return `${money(cents / 100)} recorded.${res?.autoPay?.ended ? " Nothing is owed now, so auto-pay stops at the end of this period." : ""}`;
    }
    case "send_payment_link": {
      if (p.via === "email") {
        const { sendPaymentLinkEmail } = await import("@/lib/payments.functions");
        const r: any = await sendPaymentLinkEmail({ data: { id: p.purchase_id } });
        if (r && r.ok === false) throw new Error(r.reason ?? "The email didn't send.");
        return "Payment link emailed.";
      }
      const { sendPaymentLinkBySms } = await import("@/lib/sms-links.functions");
      await sendPaymentLinkBySms({ data: { purchaseId: p.purchase_id } });
      return "Payment link texted.";
    }
    case "book_appointment": {
      const start = wallTimeToUtc(p.date, p.time, BUSINESS_TZ);
      const { createAppointment } = await import("@/lib/appointments.functions");
      await createAppointment({
        data: {
          appointment_type: p.appointment_type,
          title: p.title,
          client_id: p.client_id ?? null,
          starts_at: start.toISOString(),
          ends_at: new Date(start.getTime() + (p.duration_minutes ?? 60) * 60_000).toISOString(),
          timezone: BUSINESS_TZ,
          location: p.location ?? null,
          meet_enabled: !!p.video_call,
          sms_reminders_enabled: true,
        },
      });
      return "Booked.";
    }
    case "prepare_meeting":
    case "book_meeting":
    case "send_meeting_form":
    case "link_booking_to_meeting": {
      // The same Caller-taking operations as the app's buttons (never a request-bound server
      // function), as the requester: on an approval, checked again that the client is still theirs.
      if (actor.asRequester) await assertRequesterReaches(await service(), actor.userId, await targetClientOf(await service(), kind, p));
      const { executeMeetingAction } = await import("@/lib/cleo-meetings.server");
      return executeMeetingAction(actor, kind, p, run);
    }
    case "link_openipf": {
      const { error } = await sb.rpc("openipf_link_url", { _client: p.client_id, _athlete: null, _url: p.url });
      if (missingFunction(error)) throw new Error("OpenIPF isn't set up in the database yet.");
      if (error) throw new Error(error.message);
      return `Linked. Their meets are coming in; it can be removed or added back from their profile's OpenIPF row.`;
    }
  }
}

function errText(e: unknown): string {
  const m = String((e as any)?.message ?? e ?? "Something went wrong.");
  return m.replace(/^Error:\s*/, "").slice(0, 300);
}

/** Compare-and-set: moves one row from one of `from` to `to`, or returns null if someone else already did. */
async function move(id: string, from: CleoActionStatus[], to: CleoActionStatus, extra: Record<string, unknown> = {}, requester?: string) {
  return writeRow(id, { status: to, ...extra }, { from, requester });
}

/**
 * Runs a claimed card as `actor` (who is always its requester), step by step
 * with each step on the card as it starts, then reads the change back. Done
 * only when what it asked for is in the database; partial when some of it is;
 * failed when none of it is (it's read back even when the run threw part way).
 */
async function runClaimed(actor: ActorCtx, claimedRow: any): Promise<RunOutcome> {
  let row = claimedRow;
  let link: ActionLink | null = null;
  const startedAt = new Date().toISOString();
  let steps: TaskStep[] = stepsAt([...TASK_STEPS], 0, startedAt);
  const step = async (i: number, extra: Record<string, unknown> = {}) => {
    steps = stepsAt([...TASK_STEPS], i, new Date().toISOString(), steps);
    await writeRow(row.id, { stage: TASK_STEPS[i].key, steps, ...extra }).catch(() => null);
  };
  await writeRow(row.id, { stage: "check", steps, started_at: startedAt }).catch(() => null);
  const kind: unknown = row.kind;
  let before: Record<string, any> | null = null;
  let result: string | null = null;
  let error: string | null = null;
  try {
    if (!isCleoActionKind(kind)) throw new Error("Unknown action.");
    if (actor.userId !== row.requested_by) throw new Error("A card only ever runs as the person who asked for it.");
    // A coach's card that's written for them (approvable): the same run an owner's approval used to start,
    // as the coach, with their role and the client's assignment checked again now.
    const rule = CLEO_ACTION_RULES[kind];
    if (!actor.asRequester && rule.approvable && !rule.coachRuns && !(await loadCaller(actor.supabase, actor.userId)).isAdmin) actor = await requesterActor(row);
    const params = CLEO_ACTION_PARAMS[kind].parse(row.params);
    await step(1);
    // Program history: the state right before, so it can be undone.
    const history = await import("@/lib/cleo-history.server");
    const cap = await history.captureBefore(actor.supabase, kind, params).catch((e) => {
      console.warn("[cleo] program history capture failed", e);
      return null;
    });
    const { readBefore } = await import("@/lib/cleo-verify.server");
    before = await readBefore(kind, row.params);
    await step(2, { before });
    const outcome = await execute(actor, kind, { ...row.params, _action_id: row.id }, { actionId: row.id });
    result = typeof outcome === "string" ? outcome : outcome.result;
    // work the card made (a meeting) is where its Open goes and what the read-back checks, worked out from what was read back
    const made = typeof outcome === "string" ? null : outcome.link && outcome.link.href.startsWith("/admin") ? outcome.link : null;
    const ids = typeof outcome === "string" ? null : outcome.made ?? null;
    if (made || ids) {
      row = { ...row, params: { ...(row.params ?? {}), ...(made ? { _link: made } : {}), ...(ids ? { _made: ids } : {}) } };
      link = made;
      await writeRow(row.id, { params: row.params }).catch(() => null);
    }
    if (cap) await history.saveVersion(actor.supabase, cap, kind, params, row.summary, row.id, actor.userId);
    await step(3);
  } catch (e) {
    error = errText(e);
    steps = stepsFinished(steps, "failed");
  }
  const out = await finishRun(row, kind, before, startedAt, { result, error, steps });
  return link && out.status !== "failed" ? { ...out, link } : out;
}

/** Reads the change back and records how it ended. */
async function finishRun(row: any, kind: unknown, before: Record<string, any> | null, startedAt: string, run: { result: string | null; error: string | null; steps: TaskStep[]; recovered?: boolean }): Promise<RunOutcome> {
  let verification: any = null;
  let changes: any[] | null = null;
  let undo: any = null;
  if (isCleoActionKind(kind)) {
    try {
      const { verifyAction } = await import("@/lib/cleo-verify.server");
      const v = await verifyAction(kind, row.params, before, { userId: row.requested_by, startedAt, result: run.result, actionId: row.id });
      verification = v.verification;
      changes = v.changes;
      undo = v.undo;
    } catch (e) {
      console.warn("[cleo] reading the change back failed", e);
      verification = { status: "unverifiable", checks: [{ label: "Checking it saved", ok: false, detail: errText(e) }], at: new Date().toISOString() };
    }
  }
  const vs: string | null = verification?.status ?? null;
  const readFailed = vs === "unverifiable" && verification?.checks?.some((c: any) => c.label === "Checking it saved" && !c.ok);
  let status: CleoActionStatus;
  let result = run.result;
  let error = run.error;
  if (readFailed) {
    // It may well have saved, but nothing confirmed it: never called done.
    status = run.error ? "failed" : "partial";
    error = run.error ?? "It ran, but checking that it saved didn't work. Look at it before asking again.";
  } else if (vs === "verified") {
    status = "done";
    if (run.error) result = `${run.result ?? "Saved"} (a follow-up step didn't finish: ${run.error})`;
    error = null;
  } else if (vs === "partial" && (!run.error || (changes?.length ?? 0) > 0)) {
    // part of it is there; after a run that threw, only when something did change (an untouched record "matches" by not moving)
    status = "partial";
    error = run.error ?? "Only part of it saved.";
  } else if (vs === "unverifiable") {
    // Handed to something that confirms later (an email, a text): done once it was accepted, never "delivered".
    status = run.error ? "failed" : "done";
  } else {
    status = "failed";
    error = run.error ?? (run.recovered ? "Interrupted before it finished, and nothing was found saved. Ask Cleo again if you still want it." : "It ran, but reading it back found it wasn't saved.");
  }
  if (run.recovered && status !== "failed") result = `${result ?? "Finished"} (checked after the connection dropped)`;
  const now = new Date().toISOString();
  const steps = status === "failed" ? (run.steps.some((x) => x.state === "failed") ? run.steps : stepsFinished(run.steps, "failed")) : stepsFinished(run.steps, "done");
  await writeRow(row.id, {
    status, result, error, done_at: now, stage: null, steps, changes, verification, undo,
    ...(vs === "verified" || vs === "partial" ? { verified_at: now } : {}),
  }).catch((e) => console.warn("[cleo] recording the outcome failed", e));
  return { status, result, error, verification, changes };
}

/**
 * A task that stopped reporting (the request was cut off: a closed app, a
 * dropped connection) is read back once and recorded as it really ended.
 * Claimed with a compare-and-set, so two readers never both record it.
 */
async function recoverStale(row: any): Promise<any> {
  const claimed = await writeRow(row.id, { stage: "verify" }, { from: ["running"], updatedAt: row.updated_at }).catch(() => null);
  if (!claimed) return row;
  const steps: TaskStep[] = Array.isArray(row.steps) && row.steps.length ? row.steps : stepsAt([...TASK_STEPS], 2, row.started_at ?? row.updated_at);
  await finishRun(claimed, row.kind, row.before ?? null, row.started_at ?? row.created_at, { result: null, error: null, steps, recovered: true });
  return getRow(row.id);
}

/** The Control Center's settings, read failing closed (cleo-config.server.ts). */
async function controlCenter(opts: { fresh?: boolean } = {}) {
  const { cleoConfigForGating } = await import("@/lib/cleo-config.server");
  return cleoConfigForGating(opts);
}

async function switchedOff(cfg: import("@/lib/cleo-config").CleoConfig, kind: CleoActionKind): Promise<string | null> {
  const { switchedOffReason } = await import("@/lib/cleo-config");
  return switchedOffReason(cfg, kind, CLEO_ACTION_INFO[kind].title);
}

async function getRow(id: string) {
  const admin = await service();
  const { data, error } = await admin.from("cleo_actions").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("That card is gone.");
  return data as any;
}

/**
 * The requester taps Confirm (or "Ask <owner>"). A sensitive card (money,
 * identity, an outside record) needs its second, explicit confirmation
 * (`strong`), checked here, so one tap can never run it.
 */
export async function confirmAction(actor: ActorCtx, id: string, opts: { strong?: boolean } = {}) {
  const row = await getRow(id);
  if (row.requested_by !== actor.userId) throw new Error("Only the person Cleo offered this to can confirm it.");
  if (row.status !== "proposed") throw new Error("This was already handled.");
  if (isStale(row.created_at)) {
    await move(id, ["proposed"], "cancelled", { error: "Expired" }, actor.userId);
    throw new Error("This card is more than a day old. Ask Cleo again so it's up to date.");
  }
  if (!isCleoActionKind(row.kind)) throw new Error("Unknown action.");
  const kind: CleoActionKind = row.kind;
  if (actionRisk(kind, row.params) === "sensitive" && !opts.strong) throw new Error("This one needs its second confirmation. Tap it again to confirm.");
  // Switched off since the card was offered: it never runs (Run all goes through here too).
  const off = await switchedOff(await controlCenter({ fresh: true }), kind);
  if (off) {
    await move(id, ["proposed"], "cancelled", { error: off }, actor.userId);
    throw new Error(off);
  }
  const caller = await loadCaller(actor.supabase, actor.userId);
  // The rule for the kind now, never the permission stored on an older card.
  const route = routeFor(kind, caller);
  if (route === "not_allowed") {
    await move(id, ["proposed"], "cancelled", { error: "Not in their role" }, actor.userId);
    throw new Error(notAllowedReason(kind, "the owner"));
  }
  if (route === "run") {
    const claimed = await move(id, ["proposed"], "running", { executed_as: actor.userId }, actor.userId);
    if (!claimed) throw new Error("This was already handled.");
    return runClaimed(actor, claimed);
  }
  // Checked before it goes to the owner, and again when it runs.
  const admin = await service();
  await assertRequesterReaches(admin, actor.userId, await targetClientOf(admin, kind, CLEO_ACTION_PARAMS[kind].parse(row.params)));
  const waiting = await move(id, ["proposed"], "awaiting_approval", {}, actor.userId);
  if (!waiting) throw new Error("This was already handled.");
  await pushOwners(actor.userId, waiting);
  return { status: "awaiting_approval" as const };
}

/** The requester changes their mind (before it ran). */
export async function cancelAction(actor: ActorCtx, id: string) {
  const row = await move(id, ["proposed", "awaiting_approval"], "cancelled", {}, actor.userId);
  if (!row) throw new Error("This was already handled.");
  return { status: "cancelled" as const };
}

async function assertOwner(actor: ActorCtx) {
  const caller = await loadCaller(actor.supabase, actor.userId);
  if (!caller.isOwner || !caller.isAdmin) throw new Error("Only the business owner can approve Cleo requests.");
}

/**
 * The context an approved request runs in: the requester, written with the
 * service role, after checking again (now, not when they asked) that their
 * role can still do this kind and that the client is still theirs.
 */
export async function requesterActor(row: any): Promise<ActorCtx> {
  const kind: unknown = row.kind;
  if (!isCleoActionKind(kind)) throw new Error("Unknown action.");
  const rule = CLEO_ACTION_RULES[kind];
  if (!rule.approvable) throw new Error("Only the owner can do this one himself. Ask Cleo for it yourself.");
  const admin = await service();
  const requester = await loadCaller(admin, row.requested_by);
  const route = routeFor(kind, requester);
  if (route === "not_allowed") throw new Error("Their role can't do this any more, so it wasn't done.");
  const params = CLEO_ACTION_PARAMS[kind].parse(row.params);
  await assertRequesterReaches(admin, row.requested_by, await targetClientOf(admin, kind, params));
  return { supabase: admin, db: admin, userId: row.requested_by, asRequester: { role: requester.isAdmin ? "admin" : "coach" } };
}

/**
 * The owner approves: his OK authorizes it, and it runs as the person who
 * asked (never with the owner's session or in his name).
 */
export async function approveAction(actor: ActorCtx, id: string) {
  await assertOwner(actor);
  const row = await getRow(id);
  if (row.status !== "awaiting_approval") throw new Error("This was already handled.");
  const off = isCleoActionKind(row.kind) ? await switchedOff(await controlCenter({ fresh: true }), row.kind) : null;
  if (off) {
    const gone = await move(id, ["awaiting_approval"], "cancelled", { error: off, decided_by: actor.userId, decided_at: new Date().toISOString() });
    if (gone) await pushRequester(actor.userId, gone, "declined");
    throw new Error(off);
  }
  const now = new Date().toISOString();
  const claimed = await move(id, ["awaiting_approval"], "running", { decided_by: actor.userId, decided_at: now, executed_as: row.requested_by }, row.requested_by);
  if (!claimed) throw new Error("This was already handled.");
  let out: RunOutcome;
  try {
    out = await runClaimed(await requesterActor(claimed), claimed);
  } catch (e) {
    const error = errText(e);
    await writeRow(id, { status: "failed", error, done_at: new Date().toISOString() });
    out = { status: "failed", result: null, error, verification: null, changes: null };
  }
  await pushRequester(actor.userId, claimed, out.status === "failed" ? "failed" : "approved");
  return out;
}

export async function declineAction(actor: ActorCtx, id: string) {
  await assertOwner(actor);
  const row = await move(id, ["awaiting_approval"], "declined", { decided_by: actor.userId, decided_at: new Date().toISOString() });
  if (!row) throw new Error("This was already handled.");
  await pushRequester(actor.userId, row, "declined");
  return { status: "declined" as const };
}

async function firstNames(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const admin = await service();
  const { data } = await admin.from("profiles").select("id, full_name").in("id", ids);
  for (const p of data ?? []) out.set(p.id, String(p.full_name ?? "").trim().split(/\s+/)[0] || "Someone");
  return out;
}

export async function ownerUserIds(): Promise<string[]> {
  const admin = await service();
  const { data } = await admin.from("business_owners").select("user_id");
  return (data ?? []).map((r: any) => r.user_id);
}

// Lockscreen copy says who and what kind of thing, never the content (same
// rule as every other push in the app).
async function pushOwners(requesterId: string, row: any) {
  try {
    const admin = await service();
    const { sendWebPushToUser } = await import("@/lib/push/push.server");
    const name = (await firstNames([requesterId])).get(requesterId) ?? "Someone";
    const kind: unknown = row.kind;
    const info = isCleoActionKind(kind) ? CLEO_ACTION_INFO[kind].title : "Something";
    for (const uid of await ownerUserIds()) {
      if (uid === requesterId) continue;
      await sendWebPushToUser(admin, uid, { title: `${name} needs your OK`, body: `${info}. Tap to approve or decline in Cleo.`, url: "/admin#cleo", tag: `cleo-approval:${row.id}`, data: { kind: "cleo_approval", id: row.id } }, { category: "reminders", eventKey: `cleo-approval:${row.id}:${uid}` });
    }
  } catch (e) {
    console.warn("[cleo] approval push failed", e);
  }
}

async function pushRequester(ownerId: string, row: any, outcome: "approved" | "declined" | "failed") {
  try {
    const admin = await service();
    const { sendWebPushToUser } = await import("@/lib/push/push.server");
    const name = (await firstNames([ownerId])).get(ownerId) ?? "The owner";
    const kind: unknown = row.kind;
    const info = isCleoActionKind(kind) ? CLEO_ACTION_INFO[kind].title : "Your request";
    const title = outcome === "declined" ? `${name} said no` : outcome === "approved" ? `${name} approved it` : `${name} approved it, but it didn't go through`;
    await sendWebPushToUser(admin, row.requested_by, { title, body: `${info}. Open Cleo for details.`, url: "/admin#cleo", tag: `cleo-decision:${row.id}`, data: { kind: "cleo_decision", id: row.id } }, { category: "reminders", eventKey: `cleo-decision:${row.id}:${outcome}` });
  } catch (e) {
    console.warn("[cleo] decision push failed", e);
  }
}

function toView(row: any, caller: Caller, names: Map<string, string>, versions: Map<string, any> = new Map(), typical: Map<string, number> = new Map()): CleoActionView {
  const v = versions.get(row.id);
  const k: unknown = row.kind;
  const kind: CleoActionKind = isCleoActionKind(k) ? k : "create_task";
  const finished = row.status === "done" || row.status === "partial";
  return {
    id: row.id,
    messageId: row.message_id ?? null,
    kind,
    title: CLEO_ACTION_INFO[kind].title,
    summary: row.summary,
    status: row.status === "proposed" && isStale(row.created_at) ? "cancelled" : row.status,
    route: routeFor(kind, caller),
    result: row.result ?? null,
    error: row.error ?? null,
    requestedBy: row.requested_by,
    requesterName: names.get(row.requested_by) ?? null,
    createdAt: row.created_at,
    link: row.params?._link?.href && String(row.params._link.href).startsWith("/admin") ? { href: row.params._link.href, label: String(row.params._link.label ?? "Open") } : null,
    undo: v && finished ? { versionId: v.id, undone: !!v.restored_at } : null,
    risk: (["routine", "significant", "sensitive"].includes(row.risk) ? row.risk : actionRisk(kind, row.params)) as ActionRisk,
    autoRun: !!row.auto_run,
    steps: Array.isArray(row.steps) ? row.steps : null,
    startedAt: row.started_at ?? null,
    doneAt: row.done_at ?? null,
    typicalMs: typical.get(kind) ?? null,
    changes: Array.isArray(row.changes) ? row.changes : null,
    verification: row.verification && typeof row.verification === "object" && !Array.isArray(row.verification) ? row.verification : null,
    canUndo: finished && !row.undone_at && !!row.undo && !v,
    undoneAt: row.undone_at ?? null,
  };
}

/** The measured usual length of each kind of task, from finished runs (cleo-tasks: never a guess). */
async function typicalByKind(admin: any, kinds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!kinds.length) return out;
  const { data, error } = await admin
    .from("cleo_actions")
    .select("kind, started_at, done_at")
    .in("kind", kinds)
    .eq("status", "done")
    .not("started_at", "is", null)
    .order("done_at", { ascending: false })
    .limit(400);
  if (error) return out;
  const byKind = new Map<string, number[]>();
  for (const r of (data ?? []) as any[]) {
    const ms = Date.parse(r.done_at) - Date.parse(r.started_at);
    if (!Number.isFinite(ms) || ms <= 0 || ms > 30 * 60_000) continue;
    const list = byKind.get(r.kind) ?? [];
    if (list.length < 40) list.push(ms);
    byKind.set(r.kind, list);
  }
  for (const [k, list] of byKind) {
    const t = typicalDuration(list);
    if (t != null) out.set(k, t);
  }
  return out;
}

/** Cards for this person's chat, plus (for the owner) everything waiting on them. */
export async function listActions(actor: ActorCtx) {
  const caller = await loadCaller(actor.supabase, actor.userId);
  const admin = await service();
  const [mine, waiting, owners] = await Promise.all([
    admin.from("cleo_actions").select("*").eq("requested_by", actor.userId).order("created_at", { ascending: false }).limit(200),
    caller.isOwner
      ? admin.from("cleo_actions").select("*").eq("status", "awaiting_approval").neq("requested_by", actor.userId).order("created_at").limit(50)
      : Promise.resolve({ data: [] }),
    ownerUserIds(),
  ]);
  let mineRows = (mine.data ?? []) as any[];
  // A task that stopped reporting was cut off: read it back now and record how it really ended.
  const stale = mineRows.filter((r) => r.status === "running" && Date.now() - Date.parse(r.updated_at) > STALE_RUNNING_MS);
  if (stale.length) {
    const fixed = new Map<string, any>();
    for (const r of stale.slice(0, 5)) {
      try {
        fixed.set(r.id, await recoverStale(r));
      } catch (e) {
        console.warn("[cleo] recovering an interrupted task failed", e);
      }
    }
    mineRows = mineRows.map((r) => fixed.get(r.id) ?? r);
  }
  const rows = [...mineRows, ...(waiting.data ?? [])];
  const names = await firstNames([...new Set([...rows.map((r: any) => r.requested_by), ...owners])]);
  // Restore points for this person's done changes (admins only: history is theirs to undo).
  const versions = new Map<string, any>();
  const doneIds = mineRows.filter((r: any) => r.status === "done" || r.status === "partial").map((r: any) => r.id);
  if (caller.isAdmin && doneIds.length) {
    const { data } = await admin.from("pl_program_versions").select("id, cleo_action_id, restored_at").in("cleo_action_id", doneIds);
    for (const v of data ?? []) versions.set(v.cleo_action_id, v);
  }
  // Only a task that's running needs its usual length (the time left).
  const runningKinds = [...new Set(rows.filter((r: any) => r.status === "running").map((r: any) => String(r.kind)))];
  const typical = await typicalByKind(admin, runningKinds);
  return {
    actions: mineRows.map((r: any) => toView(r, caller, names, versions, typical)),
    approvals: (waiting.data ?? []).map((r: any) => toView(r, caller, names)),
    ownerName: owners.map((id) => names.get(id)).find(Boolean) ?? "the owner",
  };
}

/** Ties this turn's new cards to the reply that offered them. */
export async function attachToMessage(userId: string, ids: string[], messageId: string) {
  if (!ids.length) return;
  const admin = await service();
  await admin.from("cleo_actions").update({ message_id: messageId }).in("id", ids).eq("requested_by", userId);
}

/** Cards from an answer that was thrown away (never shown), so a retry doesn't double them. */
export async function discardProposals(userId: string, ids: string[]) {
  if (!ids.length) return;
  const admin = await service();
  await admin.from("cleo_actions").delete().in("id", ids).eq("requested_by", userId).eq("status", "proposed").is("message_id", null);
}


/** The Undo on a done card: puts that change back right away (an admin, or that client's own coach). */
export async function undoChange(actor: ActorCtx, versionId: string) {
  const caller = await loadCaller(actor.supabase, actor.userId);
  if (!caller.isAdmin) {
    if (!caller.isCoach) throw new Error("Only an admin or the client's coach can undo program changes.");
    const admin = await service();
    const { data } = await admin.from("pl_program_versions").select("client_id").eq("id", versionId).maybeSingle();
    if (!data?.client_id) throw new Error("I couldn't find that change in the program history.");
    await assertRequesterReaches(admin, actor.userId, data.client_id);
  }
  const { restoreVersion } = await import("@/lib/cleo-history.server");
  const result = await restoreVersion(actor, versionId);
  // The card it came from says so too (its own record, for the activity history).
  try {
    const admin = await service();
    const { data } = await admin.from("pl_program_versions").select("cleo_action_id").eq("id", versionId).maybeSingle();
    if (data?.cleo_action_id) await writeRow(data.cleo_action_id, { undone_at: new Date().toISOString(), undone_by: actor.userId });
  } catch (e) {
    console.warn("[cleo] marking the card undone failed", e);
  }
  return { result };
}

/**
 * Undo from a card: a program or nutrition change through its restore point
 * (undoChange), anything else through what the card recorded it did
 * (cleo_actions.undo), with the person's own session. Claimed first so a
 * double tap can't run it twice; read back after, like the change itself.
 */
export async function undoAction(actor: ActorCtx, id: string) {
  const row = await getRow(id);
  if (row.requested_by !== actor.userId) throw new Error("Only the person who asked for it can undo it.");
  if (row.status !== "done" && row.status !== "partial") throw new Error("Only a finished change can be undone.");
  if (row.undone_at) throw new Error("That was already undone.");
  const admin = await service();
  const u = row.undo as import("@/lib/cleo-verify.server").UndoInfo | null;
  if (!u) {
    const { data: v } = await admin.from("pl_program_versions").select("id, restored_at").eq("cleo_action_id", id).maybeSingle();
    if (!v) throw new Error("This one can't be undone from here. Change it back in the app.");
    return undoChange(actor, v.id);
  }
  const now = new Date().toISOString();
  const claimed = await admin.from("cleo_actions").update({ undone_at: now, undone_by: actor.userId, updated_at: now }).eq("id", id).is("undone_at", null).select("id").maybeSingle();
  if (!claimed.data) throw new Error("That was already undone.");
  const sb = actor.supabase;
  try {
    let result: string;
    switch (u.type) {
      case "delete_task": {
        const { data, error } = await sb.from("tasks").delete().eq("id", u.id).select("id");
        if (error) throw new Error(error.message);
        if (!data?.length) throw new Error("That task couldn't be removed.");
        result = "Task removed.";
        break;
      }
      case "reopen_task": {
        const { data, error } = await sb.from("tasks").update({ status: u.status ?? "open", completed_at: null, completed_by: null }).eq("id", u.id).select("id");
        if (error) throw new Error(error.message);
        if (!data?.length) throw new Error("That task couldn't be reopened.");
        result = "Task reopened.";
        break;
      }
      case "archive_note": {
        const { data, error } = await sb.from("client_file_notes").update({ archived_at: now, archived_by: actor.userId, archive_reason: "Undone from Cleo" }).eq("id", u.id).select("id");
        if (error) throw new Error(error.message);
        if (!data?.length) throw new Error("That note couldn't be archived.");
        result = "Note archived.";
        break;
      }
      case "restore_task": {
        const { data: cur } = await sb.from("tasks").select("title, notes, due_at").eq("id", u.id).maybeSingle();
        if (!cur) throw new Error("That task is gone.");
        if (cur.title !== u.after.title || (cur.notes ?? null) !== u.after.notes || (cur.due_at ?? null) !== u.after.due_at) throw new Error("That task was changed again since. Edit it on the board instead.");
        const { data, error } = await sb.from("tasks").update({ title: u.title, notes: u.notes, due_at: u.due_at }).eq("id", u.id).select("id");
        if (error) throw new Error(error.message);
        if (!data?.length) throw new Error("That task couldn't be put back.");
        result = "Task put back the way it was.";
        break;
      }
      case "archive_memory":
      case "restore_memory": {
        // Memories are the admin's and written only by the server: checked again here, now.
        const me = await loadCaller(actor.supabase, actor.userId);
        if (!me.isAdmin) throw new Error("Only an admin can change Cleo's memory.");
        const { setMemoryStatus } = await import("@/lib/cleo-config.server");
        await setMemoryStatus(u.id, u.type === "archive_memory" ? "archived" : "active", actor.userId);
        result = u.type === "archive_memory" ? "Memory archived." : "Memory restored.";
        break;
      }
      case "restore_cleo_settings": {
        const me = await loadCaller(actor.supabase, actor.userId);
        if (!me.isAdmin) throw new Error("Only an admin can change Cleo's settings.");
        const { restoreConfigVersion } = await import("@/lib/cleo-config.server");
        // only while nothing was saved after it: a later change is never rolled back blind
        const r = await restoreConfigVersion({ version: u.previous, by: actor.userId, expected: u.version, note: "Undone from Cleo's card" });
        result = `Settings put back (saved as version ${r.version}).`;
        break;
      }
      case "restore_template":
      case "archive_template_copy": {
        const { undoTemplateAction } = await import("@/lib/cleo-library.server");
        result = await undoTemplateAction(sb, u);
        break;
      }
      case "cancel_scheduled_message": {
        const { data, error } = await sb.rpc("cancel_scheduled_message", { _message_id: u.id });
        if (error) throw new Error(error.message);
        if (!data || (Array.isArray(data) && data.length === 0)) throw new Error("It's already being sent, so it can't be cancelled.");
        result = "Scheduled message cancelled.";
        break;
      }
    }
    await writeRow(id, { result: `${row.result ?? "Done"} · Undone: ${result}` }).catch(() => null);
    return { result };
  } catch (e) {
    // Didn't go through: it can be tried again.
    await admin.from("cleo_actions").update({ undone_at: null, undone_by: null }).eq("id", id);
    throw e;
  }
}


/**
 * "Run all": the proposed cards of one answer, in order, as one plan. Each runs
 * exactly as its own Confirm would (checked, read back), and the plan stops at
 * the first that doesn't finish so a later step never runs on top of one that
 * didn't happen. Sensitive cards are never part of it: they keep their own
 * double confirmation.
 */
export async function runActions(actor: ActorCtx, ids: string[]) {
  const steps: Array<{ id: string; status: string; result?: string | null; error?: string | null }> = [];
  for (const id of ids) {
    try {
      const row = await getRow(id);
      if (row.requested_by !== actor.userId) throw new Error("Only the person Cleo offered these to can run them.");
      if (isCleoActionKind(row.kind) && actionRisk(row.kind, row.params) === "sensitive") throw new Error("A sensitive step needs its own double confirmation on its card.");
      const r: any = await confirmAction(actor, id);
      steps.push({ id, status: r.status, result: r.result ?? null, error: r.error ?? null });
      if (r.status !== "done") break;
    } catch (e) {
      steps.push({ id, status: "failed", error: errText(e) });
      break;
    }
  }
  const done = steps.filter((x) => x.status === "done").length;
  return { steps, done, total: ids.length, stopped: done < ids.length ? steps[steps.length - 1] ?? null : null };
}
