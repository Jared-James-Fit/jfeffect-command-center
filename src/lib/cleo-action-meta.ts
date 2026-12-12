/**
 * Cleo's capability framework for the Control Center: where each action lives
 * in the app, what it does in one line, how it's undone and where to change it
 * by hand. Pure.
 *
 * How careful an action has to be (routine / significant / sensitive) is
 * cleo-risk.ts's alone, never a setting: the admin can turn a capability off
 * or make a routine one always ask first, but nothing here makes a message,
 * money or a program run unconfirmed.
 *
 * Adding a capability: its params and words in cleo-actions.ts, who may do it
 * in CLEO_ACTION_RULES, its line here, how it runs in cleo-actions.server.ts
 * and (when it can be checked) its read-back in cleo-verify.server.ts. A test
 * fails when a kind is missing here.
 */
import { CLEO_ACTION_INFO, CLEO_ACTION_KINDS, type CleoActionKind } from "@/lib/cleo-actions";
import { AUTO_RUN_KINDS, actionRisk, isAutoRunKind, type ActionRisk } from "@/lib/cleo-risk";

/** Where it lives in the app, for the Control Center's grouping. */
export type CapabilityArea = "Tasks & notes" | "Messages" | "Clients" | "Coaching" | "Programs & nutrition" | "Calendar" | "Competitions" | "Money" | "Cleo itself";

/**
 * restore_point: program history keeps the state before it (cleo-history.server.ts).
 * direct: a specific undo on the card (cleo-verify.server.ts).
 * none: done is done; the card says where to change it.
 */
export type CapabilityUndo = "restore_point" | "direct" | "none";

export type CapabilityMeta = {
  area: CapabilityArea;
  undo: CapabilityUndo;
  /** One plain line for the Control Center. */
  plain: string;
  /** Where to change it by hand when there's no undo. */
  manual?: string;
};

export const CLEO_ACTION_META: Record<CleoActionKind, CapabilityMeta> = {
  create_task: { area: "Tasks & notes", undo: "direct", plain: "Adds a task to the team board." },
  complete_task: { area: "Tasks & notes", undo: "direct", plain: "Marks a task on the board done." },
  update_task: { area: "Tasks & notes", undo: "direct", plain: "Renames a task, rewrites its notes or moves its due date." },
  add_client_note: { area: "Tasks & notes", undo: "direct", plain: "Adds a private coach note to a client's file." },
  send_message: { area: "Messages", undo: "none", plain: "Sends a client a message in their coach chat, as you.", manual: "A sent message can be unsent from the chat." },
  schedule_message: { area: "Messages", undo: "direct", plain: "Schedules a message to a client for a set time." },
  mark_check_ins_reviewed: { area: "Coaching", undo: "none", plain: "Closes everything waiting for review for one client.", manual: "Reviews stay on the client's Forms tab." },
  approve_goal_target: { area: "Coaching", undo: "none", plain: "Approves or edits a client's goal target in the goal ledger.", manual: "Change it again from the client's goals; every change is in the goal history." },
  recover_meeting_goals: { area: "Coaching", undo: "none", plain: "Reads a past meeting again for goal proposals (proposals only)." },
  update_client_identity: { area: "Clients", undo: "direct", plain: "Corrects a client's name on their profile." },
  link_openipf: { area: "Clients", undo: "none", plain: "Links a client's OpenIPF profile so their meets sync.", manual: "Remove it from the client's OpenIPF row." },
  assign_program_template: { area: "Programs & nutrition", undo: "restore_point", plain: "Puts a client on a program template from the library." },
  build_program: { area: "Programs & nutrition", undo: "restore_point", plain: "Builds a new training block for a client from library exercises." },
  edit_program_day: { area: "Programs & nutrition", undo: "restore_point", plain: "Changes a workout: prescriptions, swaps, added or removed exercises." },
  edit_program_days: { area: "Programs & nutrition", undo: "restore_point", plain: "Changes several workouts at once: across a week, several weeks or the whole block." },
  manage_program_template: { area: "Programs & nutrition", undo: "direct", plain: "Renames, copies, archives, restores or changes who a library program is shared with." },
  edit_block: { area: "Programs & nutrition", undo: "restore_point", plain: "Renames, duplicates or reorders a block, changes its dates, or adds or removes weeks." },
  delete_block: { area: "Programs & nutrition", undo: "restore_point", plain: "Deletes a block (one with logged workouts is archived, its history kept), optionally starting a replacement." },
  add_workout: { area: "Programs & nutrition", undo: "restore_point", plain: "Adds an extra workout on a date." },
  remove_workout: { area: "Programs & nutrition", undo: "restore_point", plain: "Takes a workout card off a client's calendar." },
  move_workout: { area: "Programs & nutrition", undo: "restore_point", plain: "Moves a workout to another date." },
  publish_program: { area: "Programs & nutrition", undo: "restore_point", plain: "Shows a block to the client, or hides it." },
  correct_logged_exercise: { area: "Programs & nutrition", undo: "restore_point", plain: "Relabels which exercise a client actually did (their sets stay as logged)." },
  restore_program_version: { area: "Programs & nutrition", undo: "none", plain: "Puts a program or nutrition change back the way it was." },
  set_nutrition_targets: { area: "Programs & nutrition", undo: "restore_point", plain: "Sets a client's calories and macros per day type." },
  prepare_meeting: { area: "Calendar", undo: "none", plain: "Prepares a meeting with a client: its plan and, if asked, a presentation (nothing booked or sent).", manual: "Cancel it from Calls & Meetings." },
  book_meeting: { area: "Calendar", undo: "none", plain: "Books a call or meeting with a client, hosted by a named coach, with its Meet, phone or place.", manual: "Move or cancel it from the session sheet; Google follows." },
  send_meeting_form: { area: "Calendar", undo: "none", plain: "Sends a client a form for a meeting in their coach chat.", manual: "Unsend the card from the chat; the meeting keeps its history." },
  link_booking_to_meeting: { area: "Calendar", undo: "none", plain: "Ties an existing booking to a prepared meeting.", manual: "Change it from the meeting's command centre." },
  book_appointment: { area: "Calendar", undo: "none", plain: "Books an appointment on the calendar.", manual: "Cancel or move it from the calendar." },
  update_meet_from_attachment: { area: "Competitions", undo: "none", plain: "Updates a meet's logistics from a schedule someone sent.", manual: "Every change is in the meet's history on the Competition tab." },
  record_payment: { area: "Money", undo: "none", plain: "Records a payment that came in another way than Stripe.", manual: "A hand-recorded payment is voided from the client's Billing." },
  send_payment_link: { area: "Money", undo: "none", plain: "Emails or texts a client the payment link for a purchase." },
  update_cleo_settings: { area: "Cleo itself", undo: "direct", plain: "Changes Cleo's own style, behaviour or knowledge (never who has access or what runs without asking)." },
  remember: { area: "Cleo itself", undo: "direct", plain: "Saves something to Cleo's long-term memory." },
  forget_memory: { area: "Cleo itself", undo: "direct", plain: "Archives something in Cleo's long-term memory." },
};

export const CAPABILITY_AREAS: CapabilityArea[] = ["Tasks & notes", "Messages", "Clients", "Coaching", "Programs & nutrition", "Calendar", "Competitions", "Money", "Cleo itself"];

export const RISK_LABEL: Record<ActionRisk, { label: string; help: string }> = {
  routine: { label: "Routine", help: "Small and undoable. Runs at once when you ask for exactly it, checked, with Undo." },
  significant: { label: "Needs your OK", help: "Changes what a client sees or reaches a person. One Confirm on a card that says what changes." },
  sensitive: { label: "Confirm twice", help: "Money, identity or outside records. A second, explicit confirmation." },
};

/** A capability's tier as the Control Center shows it (a workout edit is routine only while small). */
export function capabilityTier(kind: CleoActionKind): ActionRisk {
  if (kind === "edit_program_day") return "routine";
  return actionRisk(kind, {});
}

/** The kinds that can ever run without a tap: the only ones "always ask first" applies to. */
export const RUN_NOW_KINDS: CleoActionKind[] = [...AUTO_RUN_KINDS];

/** Whether a card can be undone at all (by any means). */
export function canUndo(kind: CleoActionKind): boolean {
  return CLEO_ACTION_META[kind]?.undo !== "none";
}

/** The Control Center's list, grouped and labelled. */
export function capabilityList() {
  return CLEO_ACTION_KINDS.map((kind) => ({
    kind,
    title: CLEO_ACTION_INFO[kind].title,
    ...CLEO_ACTION_META[kind],
    tier: capabilityTier(kind),
    tierNote: kind === "edit_program_day" ? "Routine while it's one day, six changes or fewer and removes nothing; otherwise it needs your OK." : null,
    canRunNow: isAutoRunKind(kind),
  }));
}
