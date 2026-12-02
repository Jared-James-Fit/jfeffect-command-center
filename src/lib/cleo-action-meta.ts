/**
 * Cleo's capability framework: what each action is, how risky it is, how it's
 * undone and how long it usually takes. Pure: shared by the server (what may
 * run without a tap, what gets verified and undone) and the Control Center.
 *
 * Adding a capability: its params and words in cleo-actions.ts, who may do it
 * in CLEO_ACTION_RULES, its line here, how it runs in cleo-actions.server.ts
 * and (when it can be checked) its read-back in cleo-verify.server.ts. A test
 * fails when a kind is missing here.
 *
 * The risk is a property of the action, never of a setting: the admin can turn
 * a capability off, and can let a LOW risk one run without a tap, but nothing
 * makes a message, a payment, a program or Cleo's own settings run unconfirmed.
 */
import { CLEO_ACTION_INFO, CLEO_ACTION_KINDS, type CleoActionKind } from "@/lib/cleo-actions";

/** Where it lives in the app, for the Control Center's grouping. */
export type CapabilityArea = "Tasks & notes" | "Messages" | "Clients" | "Coaching" | "Programs & nutrition" | "Calendar" | "Competitions" | "Money" | "Cleo itself";

/**
 * low: internal to the team and fully reversible (a task, a coach note, a memory).
 * medium: changes something a client may see, reversible or recorded (a program, targets, a name).
 * external: reaches a person outside the app's screens (a message, a text, an email).
 * financial: money.
 * destructive: removes something (a workout card).
 * config: changes how Cleo itself behaves.
 */
export type CapabilityRisk = "low" | "medium" | "external" | "financial" | "destructive" | "config";

/**
 * restore_point: program history keeps the state before it (cleo-history.server.ts).
 * direct: a specific undo (cleo-verify.server.ts `undoAction`).
 * none: done is done; the card says where to change it.
 */
export type CapabilityUndo = "restore_point" | "direct" | "none";

export type CapabilityMeta = {
  area: CapabilityArea;
  risk: CapabilityRisk;
  undo: CapabilityUndo;
  /** A fair guess before any history: how long running it takes. */
  typicalMs: number;
  /** One plain line for the Control Center. */
  plain: string;
  /** Where to change it by hand when there's no undo. */
  manual?: string;
};

export const CLEO_ACTION_META: Record<CleoActionKind, CapabilityMeta> = {
  create_task: { area: "Tasks & notes", risk: "low", undo: "direct", typicalMs: 800, plain: "Adds a task to the team board." },
  complete_task: { area: "Tasks & notes", risk: "low", undo: "direct", typicalMs: 800, plain: "Marks a task on the board done." },
  update_task: { area: "Tasks & notes", risk: "low", undo: "direct", typicalMs: 800, plain: "Renames a task, rewrites its notes or moves its due date." },
  add_client_note: { area: "Tasks & notes", risk: "low", undo: "direct", typicalMs: 800, plain: "Adds a private coach note to a client's file." },
  send_message: { area: "Messages", risk: "external", undo: "none", typicalMs: 1500, plain: "Sends a client a message in their coach chat, as you.", manual: "A sent message can be unsent from the chat." },
  schedule_message: { area: "Messages", risk: "external", undo: "direct", typicalMs: 1000, plain: "Schedules a message to a client for a set time." },
  mark_check_ins_reviewed: { area: "Coaching", risk: "medium", undo: "none", typicalMs: 1200, plain: "Closes everything waiting for review for one client.", manual: "Reviews stay on the client's Forms tab." },
  approve_goal_target: { area: "Coaching", risk: "medium", undo: "none", typicalMs: 2000, plain: "Approves or edits a client's goal target in the goal ledger.", manual: "Change it again from the client's goals; every change is in the goal history." },
  recover_meeting_goals: { area: "Coaching", risk: "low", undo: "none", typicalMs: 4000, plain: "Reads a past meeting again for goal proposals (proposals only)." },
  update_client_identity: { area: "Clients", risk: "medium", undo: "direct", typicalMs: 1200, plain: "Corrects a client's name on their profile." },
  link_openipf: { area: "Clients", risk: "medium", undo: "none", typicalMs: 2500, plain: "Links a client's OpenIPF profile so their meets sync.", manual: "Remove it from the client's OpenIPF row." },
  assign_program_template: { area: "Programs & nutrition", risk: "medium", undo: "restore_point", typicalMs: 6000, plain: "Puts a client on a program template from the library." },
  build_program: { area: "Programs & nutrition", risk: "medium", undo: "restore_point", typicalMs: 8000, plain: "Builds a new training block for a client from library exercises." },
  edit_program_day: { area: "Programs & nutrition", risk: "medium", undo: "restore_point", typicalMs: 3000, plain: "Changes a workout: prescriptions, swaps, added or removed exercises." },
  add_workout: { area: "Programs & nutrition", risk: "medium", undo: "restore_point", typicalMs: 3000, plain: "Adds an extra workout on a date." },
  remove_workout: { area: "Programs & nutrition", risk: "destructive", undo: "restore_point", typicalMs: 2500, plain: "Takes a workout card off a client's calendar." },
  move_workout: { area: "Programs & nutrition", risk: "medium", undo: "restore_point", typicalMs: 2000, plain: "Moves a workout to another date." },
  publish_program: { area: "Programs & nutrition", risk: "medium", undo: "restore_point", typicalMs: 2000, plain: "Shows a block to the client, or hides it." },
  correct_logged_exercise: { area: "Programs & nutrition", risk: "medium", undo: "restore_point", typicalMs: 1500, plain: "Relabels which exercise a client actually did (their sets stay as logged)." },
  restore_program_version: { area: "Programs & nutrition", risk: "medium", undo: "none", typicalMs: 3000, plain: "Puts a program or nutrition change back the way it was." },
  set_nutrition_targets: { area: "Programs & nutrition", risk: "medium", undo: "restore_point", typicalMs: 2500, plain: "Sets a client's calories and macros per day type." },
  book_appointment: { area: "Calendar", risk: "medium", undo: "none", typicalMs: 3000, plain: "Books an appointment on the calendar.", manual: "Cancel or move it from the calendar." },
  update_meet_from_attachment: { area: "Competitions", risk: "medium", undo: "none", typicalMs: 2000, plain: "Updates a meet's logistics from a schedule someone sent.", manual: "Every change is in the meet's history on the Competition tab." },
  record_payment: { area: "Money", risk: "financial", undo: "none", typicalMs: 2500, plain: "Records a payment that came in another way than Stripe.", manual: "A hand-recorded payment is voided from the client's Billing." },
  send_payment_link: { area: "Money", risk: "financial", undo: "none", typicalMs: 3000, plain: "Emails or texts a client the payment link for a purchase." },
  update_cleo_settings: { area: "Cleo itself", risk: "config", undo: "direct", typicalMs: 800, plain: "Changes Cleo's own style, behaviour or knowledge (never who has access or what runs without asking)." },
  remember: { area: "Cleo itself", risk: "low", undo: "direct", typicalMs: 600, plain: "Saves something to Cleo's long-term memory." },
  forget_memory: { area: "Cleo itself", risk: "low", undo: "direct", typicalMs: 600, plain: "Archives something in Cleo's long-term memory." },
};

export const CAPABILITY_AREAS: CapabilityArea[] = ["Tasks & notes", "Messages", "Clients", "Coaching", "Programs & nutrition", "Calendar", "Competitions", "Money", "Cleo itself"];

export const RISK_LABEL: Record<CapabilityRisk, { label: string; help: string }> = {
  low: { label: "Low risk", help: "Internal to the team and easy to undo." },
  medium: { label: "Changes client data", help: "Something a client may see. Recorded or reversible." },
  external: { label: "Reaches a person", help: "Goes out to a client the moment it runs." },
  financial: { label: "Money", help: "Payments and payment links. Always asks first." },
  destructive: { label: "Removes something", help: "Takes something away. Always asks first." },
  config: { label: "Cleo's settings", help: "Changes how Cleo behaves. Always asks first." },
};

/** Only these may run without a tap, and only when the admin switches them on. Enforced on the server. */
export function autoRunEligible(kind: CleoActionKind): boolean {
  return CLEO_ACTION_META[kind]?.risk === "low";
}

/** The kinds the admin may switch to "runs without asking". */
export const AUTO_RUN_ELIGIBLE: CleoActionKind[] = CLEO_ACTION_KINDS.filter(autoRunEligible);

/** Whether a card can be undone at all (by any means). */
export function canUndo(kind: CleoActionKind): boolean {
  return CLEO_ACTION_META[kind]?.undo !== "none";
}

/**
 * "About 3 seconds" from the kind's own history (median of past runs) when
 * there's enough of it, else its typical time. Never a promise.
 */
export function estimateMs(kind: CleoActionKind, past: number[] = []): number {
  const ok = past.filter((n) => Number.isFinite(n) && n > 0 && n < 10 * 60_000).sort((a, b) => a - b);
  if (ok.length >= 3) return ok[Math.floor(ok.length / 2)];
  return CLEO_ACTION_META[kind]?.typicalMs ?? 2000;
}

export function estimateWords(ms: number): string {
  if (ms < 1500) return "about a second";
  if (ms < 60_000) return `about ${Math.round(ms / 1000)} seconds`;
  return `about ${Math.round(ms / 60_000)} minute${Math.round(ms / 60_000) === 1 ? "" : "s"}`;
}

/** The Control Center's list, grouped and labelled. */
export function capabilityList() {
  return CLEO_ACTION_KINDS.map((kind) => ({ kind, title: CLEO_ACTION_INFO[kind].title, ...CLEO_ACTION_META[kind], autoRunEligible: autoRunEligible(kind) }));
}
