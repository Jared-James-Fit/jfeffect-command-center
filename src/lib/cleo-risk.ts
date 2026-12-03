/**
 * How careful a Cleo action has to be before it runs. Pure, shared by the
 * server (which decides) and the card (which shows what's asked).
 *
 * - routine: small, reversible, and only ever on this person's own say-so. Run
 *   at once when they asked for exactly it (Cleo's `run_now`), checked after,
 *   with Undo on the card. Never for a request the owner has to approve.
 * - significant: changes what a client sees or does, or can't be taken back
 *   cleanly (a message, a new program, nutrition targets). One Confirm on a
 *   card that says exactly what changes.
 * - sensitive: money, identity, links to outside records. A second, explicit
 *   confirmation on the server, and a way to do it by hand instead.
 */
import type { ActionRoute, CleoActionKind } from "@/lib/cleo-actions";

export type ActionRisk = "routine" | "significant" | "sensitive";

/**
 * Kinds that may run without a tap. Each one writes only through the asker's
 * own session (never a request-bound server function, which a background
 * Cleo turn can't call as them), and each can be undone from the card.
 */
export const AUTO_RUN_KINDS = ["create_task", "complete_task", "update_task", "add_client_note", "edit_program_day", "correct_logged_exercise"] as const satisfies readonly CleoActionKind[];

const SENSITIVE: ReadonlySet<CleoActionKind> = new Set<CleoActionKind>(["record_payment", "send_payment_link", "update_client_identity", "link_openipf"]);

// Cleo's own settings and its long-term memory (update_cleo_settings, remember, forget_memory) stay
// significant: they go into every later conversation's prompt, so a card that says exactly what changes, always a tap.
const ROUTINE: ReadonlySet<CleoActionKind> = new Set<CleoActionKind>(["create_task", "complete_task", "update_task", "add_client_note", "correct_logged_exercise", "move_workout"]);

/** A workout edit stays routine while it's small, one day, and takes nothing away. */
export const ROUTINE_EDIT_MAX_CHANGES = 6;

export function actionRisk(kind: CleoActionKind, params: unknown): ActionRisk {
  if (SENSITIVE.has(kind)) return "sensitive";
  if (ROUTINE.has(kind)) return "routine";
  if (kind === "edit_program_day") {
    const p = (params ?? {}) as { scope?: string; changes?: Array<{ op?: string }> };
    const changes = Array.isArray(p.changes) ? p.changes : [];
    const small = changes.length > 0 && changes.length <= ROUTINE_EDIT_MAX_CHANGES;
    const onlyThisDay = (p.scope ?? "this") === "this";
    const takesNothingAway = !changes.some((c) => c?.op === "remove");
    return small && onlyThisDay && takesNothingAway ? "routine" : "significant";
  }
  return "significant";
}

export function isAutoRunKind(kind: string): boolean {
  return (AUTO_RUN_KINDS as readonly string[]).includes(kind);
}

/**
 * Whether a card runs now, without a tap: routine, one of the kinds that can
 * run from a Cleo turn, the person can do it themselves (route "run"), they
 * asked for exactly it (`requested`), and they haven't switched it off.
 */
export function canAutoRun(opts: { kind: CleoActionKind; params: unknown; route: ActionRoute; requested: boolean; allowed?: boolean }): boolean {
  if (opts.allowed === false) return false;
  if (!opts.requested || opts.route !== "run") return false;
  if (!isAutoRunKind(opts.kind)) return false;
  return actionRisk(opts.kind, opts.params) === "routine";
}

/** The words on a sensitive card's second, explicit confirmation. */
export function strongConfirmLabel(kind: CleoActionKind): string {
  switch (kind) {
    case "record_payment":
      return "Yes, record this payment";
    case "send_payment_link":
      return "Yes, send the payment link";
    case "update_client_identity":
      return "Yes, change their name";
    case "link_openipf":
      return "Yes, link this profile";
    default:
      return "Yes, do it";
  }
}

/** Why a sensitive card asks twice, in one line. */
export function sensitiveReason(kind: CleoActionKind): string {
  switch (kind) {
    case "record_payment":
      return "This changes their Billing, the books and GST/HST.";
    case "send_payment_link":
      return "This sends the client a request for money.";
    case "update_client_identity":
      return "This changes the name on their account everywhere.";
    case "link_openipf":
      return "This brings in an outside competition record.";
    default:
      return "This one can't be taken back from here.";
  }
}

export function riskWord(risk: ActionRisk): string {
  return risk === "routine" ? "Routine change" : risk === "significant" ? "Needs your OK" : "Sensitive: confirm twice";
}
