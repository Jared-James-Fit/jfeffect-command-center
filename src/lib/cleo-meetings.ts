/**
 * Cleo and Calls & Meetings (Dec 2 2026), the pure part: which action cards are
 * meeting cards, the screens one changes, who a form belongs to, and every
 * line a meeting card or the meetings lookup says, worked out from what the
 * server read (cleo-meetings.server.ts), never from the model's words.
 *
 * A card says what it will do before anything runs, and a done card says what
 * was checked after it ran: a call is "booked" only once the booking was read
 * back, a Meet link is "ready" only when Google gave one (else it's on its
 * way), a form "went" only when its message is in their chat.
 */
import { METHOD_WORDS, type MeetingMethod, type PhoneDirection } from "@/lib/coaching-sessions/methods";

export const MEETING_ACTION_KINDS = ["prepare_meeting", "book_meeting", "send_meeting_form", "link_booking_to_meeting"] as const;
export type MeetingActionKind = (typeof MEETING_ACTION_KINDS)[number];

export function isMeetingKind(k: unknown): k is MeetingActionKind {
  return typeof k === "string" && (MEETING_ACTION_KINDS as readonly string[]).includes(k);
}

/** The deck templates a prepared meeting can start from (deck.ts DECK_TEMPLATE_KEYS, checked in the test). */
export const MEETING_TEMPLATE_KEYS = ["check_in", "progress_review", "competition_prep", "gameday", "onboarding", "program_review", "nutrition_review", "blank"] as const;

/**
 * What a done meeting card reloads: the workspace, a client's Meetings tab,
 * the meeting itself, its forms and presentation, the board, the calendar.
 * Query key prefixes (components/coaching-sessions/keys.ts and the sheets').
 */
export const MEETING_QUERY_PREFIXES: ReadonlyArray<readonly string[]> = [
  ["meetings-workspace"],
  ["coaching-meetings"],
  ["coaching-session"],
  ["meetings-board"],
  ["next-meeting"],
  ["meeting-options"],
  ["meeting-pt-session"],
  ["meeting-forms"],
  ["meeting-form-suggestions"],
  ["coaching-deck"],
  ["meeting-booking-options"],
  ["pt-sessions"],
  ["calendar-upcoming"],
];

export type MeetingLink = { href: string; label: string };

export const meetingLink = (sessionId: string): MeetingLink => ({ href: `/admin/meetings/${sessionId}`, label: "Open the meeting" });
export const WORKSPACE_LINK: MeetingLink = { href: "/admin/meetings", label: "Open Calls & Meetings" };

/**
 * Is this form in this person's library? The same rule as the database's
 * `nf_staff_form_ids()` (20270401090000_form_library.sql): the admin sees every
 * form; a coach the organization's (no owner), their own and shared ones.
 * Used where a card runs with the service role (an approved coach request),
 * so a coach never sends another coach's private form through Cleo.
 */
export function formInLibraryOf(
  form: { owner_id?: string | null; shared?: boolean | null; archived?: boolean | null } | null | undefined,
  who: { userId: string; isAdmin: boolean },
): boolean {
  if (!form || form.archived) return false;
  if (who.isAdmin) return true;
  return form.owner_id == null || form.owner_id === who.userId || form.shared === true;
}

/**
 * A meeting made by itself for a booking that nobody has touched (the same
 * test as booking.ops.server's `untouched`): it steps aside when the coach
 * puts their own prepared meeting on that call.
 */
export function untouchedMeeting(m: {
  auto_prepared?: boolean | null;
  coach_reviewed_at?: string | null;
  deck?: unknown;
  coach_notes?: string | null;
  status?: string | null;
  live?: Record<string, unknown> | null;
}): boolean {
  return (
    !!m.auto_prepared &&
    !m.coach_reviewed_at &&
    !m.deck &&
    !m.coach_notes?.trim() &&
    (m.status === "ready" || m.status === "preparing") &&
    !(m.live && Object.keys(m.live).some((k) => k !== "key"))
  );
}

/** A meeting by what it's about: its event, else its purpose (the workspace's words). */
export function meetingTitle(s: { event?: any; purpose?: string | null } | null | undefined): string {
  const t = s?.event?.title;
  if (typeof t === "string" && t.trim()) return t.trim();
  const p = s?.purpose?.trim();
  return p || "General meeting";
}

/** "Winnipeg time" for America/Winnipeg. */
export function tzWords(tz: string | null | undefined): string {
  const city = String(tz || "America/Winnipeg").split("/").pop() ?? "local";
  return `${city.replace(/_/g, " ")} time`;
}

/** "Tue, Dec 8, 10:00 a.m." in a time zone. */
export function whenIn(at: string | Date, tz: string | null | undefined): string {
  const d = typeof at === "string" ? new Date(at) : at;
  if (Number.isNaN(d.getTime())) return "an unknown time";
  return d.toLocaleString("en-CA", {
    timeZone: tz || "America/Winnipeg",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Does [start, start + minutes) cross anything busy? */
export function overlaps(startMs: number, minutes: number, busy: ReadonlyArray<{ start: number; end: number }>): boolean {
  const end = startMs + minutes * 60_000;
  return busy.some((b) => b.start < end && b.end > startMs);
}

/** How a call happens, in a few words (never claiming a Meet link that isn't there). */
export function howWords(x: {
  method: MeetingMethod | null | undefined;
  joinUrl?: string | null;
  phoneDirection?: PhoneDirection | null;
  location?: string | null;
  /** say the link itself (the lookup), or only whether there is one (a card) */
  showLink?: boolean;
}): string {
  switch (x.method) {
    case "meet":
      return x.joinUrl ? `Google Meet (link ready${x.showLink ? `: ${x.joinUrl}` : ""})` : "Google Meet (no link yet)";
    case "custom":
      return x.joinUrl ? `Video link${x.showLink ? ` (${x.joinUrl})` : ""}` : "Video link (no link set)";
    case "phone":
      return x.phoneDirection === "client_calls" ? "Phone call (they call the coach)" : "Phone call (the coach calls them)";
    case "in_person":
      return x.location?.trim() ? `In person at ${x.location.trim()}` : "In person (no place set)";
    default:
      return x.location?.trim() ? x.location.trim() : "How it happens isn't set";
  }
}

/* ─────────────────────────────── Cards: what they'll do ─────────────────────────────── */

export function prepareSummary(x: {
  clientName: string;
  title: string;
  format: "call" | "touch_base";
  minutes: number | null;
  event?: { title: string; date: string | null } | null;
  booking?: { when: string } | null;
  suggestion?: { purpose: string; builtAhead: boolean } | null;
  priorities?: string[];
  template?: string | null;
}): string {
  const length = x.format === "touch_base" ? "a 10 min touch-base" : x.minutes ? `a ${x.minutes} min call` : "a call";
  const lines = [`Prepare a meeting with ${x.clientName}: ${x.title} (${length}).`];
  if (x.event) lines.push(`About: ${x.event.title}${x.event.date ? ` (${x.event.date})` : ""}`);
  if (x.booking) lines.push(`For the call booked ${x.booking.when}`);
  if (x.suggestion) lines.push(x.suggestion.builtAhead ? `From the suggestion "${x.suggestion.purpose}": the meeting already built for it is used.` : `From the suggestion "${x.suggestion.purpose}"`);
  if (x.priorities?.length) lines.push(`Your priorities: ${x.priorities.join("; ")}`);
  if (x.template) lines.push(`Presentation: ${x.template}`);
  lines.push(x.booking ? "The plan and its presentation are made from their records. Nothing is sent to them." : "The plan and its presentation are made from their records. Nothing is booked or sent.");
  return lines.join("\n");
}

export function bookSummary(x: {
  clientName: string;
  hostName: string;
  startIso: string;
  tz: string;
  minutes: number;
  method: MeetingMethod;
  joinUrl?: string | null;
  phoneDirection?: PhoneDirection | null;
  location?: string | null;
  purpose?: string | null;
  meetingTitle?: string | null;
  formTitle?: string | null;
  notes?: string[];
}): string {
  const lines = [`Book a ${x.minutes} min call with ${x.clientName}, ${whenIn(x.startIso, x.tz)} (${tzWords(x.tz)}).`];
  lines.push(`Host: ${x.hostName}`);
  const how =
    x.method === "meet"
      ? "Google Meet (Google makes the link once it's booked)"
      : howWords({ method: x.method, joinUrl: x.joinUrl, phoneDirection: x.phoneDirection, location: x.location });
  lines.push(`How: ${how}`);
  if (x.purpose?.trim()) lines.push(`For: ${x.purpose.trim()}`);
  lines.push(x.meetingTitle ? `Meeting: puts "${x.meetingTitle}" on this call` : "Meeting: its plan is made from their records when it's booked");
  if (x.formTitle) lines.push(`Form: "${x.formTitle}" goes to their chat after it's booked`);
  for (const n of x.notes ?? []) lines.push(`Heads up: ${n}`);
  return lines.join("\n");
}

export function sendFormSummary(x: {
  clientName: string;
  formTitle: string;
  preCall: boolean;
  meetingTitle: string;
  when: string | null;
  required?: boolean;
  note?: string | null;
  /** the pre-call questions: why each is asked (only what the records can't tell) */
  why?: string[];
}): string {
  const what = x.preCall ? `their pre-call questions ("${x.formTitle}": only what their records can't answer)` : `"${x.formTitle}"`;
  const lines = [`Send ${x.clientName} ${what} in their chat, for the meeting "${x.meetingTitle}" (${x.when ?? "not booked yet"}).`];
  if (x.why?.length) lines.push(`It asks because: ${x.why.slice(0, 3).join("; ")}`);
  if (x.required) lines.push("Marked required for the meeting");
  if (x.note?.trim()) lines.push(`With: "${x.note.trim()}"`);
  lines.push("Their answers show on the meeting as they come in.");
  return lines.join("\n");
}

export function linkSummary(x: { clientName: string; meetingTitle: string; when: string; how: string; replaces: boolean }): string {
  const lines = [`Put the meeting "${x.meetingTitle}" on ${x.clientName}'s call ${x.when} (${x.how}).`];
  if (x.replaces) lines.push("The plan made automatically for that call steps aside for this one.");
  lines.push("Nothing is sent to them.");
  return lines.join("\n");
}

/* ─────────────────────────────── Cards: what was checked after they ran ─────────────────────────────── */

export function prepareResult(x: { existing: boolean; title: string; points: number; minutes: number | null; booked: string | null }): string {
  const plan = `${x.minutes ? `a ${x.minutes} min plan` : "a plan"} with ${x.points} talking point${x.points === 1 ? "" : "s"}`;
  const head = x.existing ? `"${x.title}" was already prepared, so that meeting is used: ${plan}.` : `Meeting prepared: "${x.title}", ${plan}.`;
  return `${head} ${x.booked ? `It's on the call ${x.booked}.` : "It isn't booked yet."}`;
}

export type BookOutcome = {
  existing: boolean;
  when: string;
  hostName: string;
  minutes: number;
  method: MeetingMethod;
  meet: { status: "ready" | "pending" | "missing" | "not_needed"; reason: string | null };
  howLine: string;
  meeting: boolean;
  /** a form was asked for: whether it went */
  form: { title: string; sent: boolean } | null;
  notes: string[];
};

/** The done card's line for a booking: only what was read back after it was written. */
export function bookResult(x: BookOutcome): string {
  const parts: string[] = [];
  parts.push(
    x.existing
      ? `That call was already booked (${x.when}), so nothing was booked twice.`
      : `Booked ${x.when} with ${x.hostName}, ${x.minutes} min.`,
  );
  if (x.method === "meet") {
    if (x.meet.status === "ready") parts.push("The Meet link is ready.");
    else if (x.meet.status === "missing") parts.push(x.meet.reason ?? "Google made the event without a Meet link.");
    else parts.push(x.meet.reason ?? "Google is still making the Meet link; it shows on the call within a few minutes.");
  } else parts.push(`${x.howLine}.`);
  parts.push(x.meeting ? "Its meeting plan is ready." : "Its meeting plan isn't set up yet.");
  if (x.form) parts.push(x.form.sent ? `"${x.form.title}" is in their chat.` : `"${x.form.title}" didn't go.`);
  for (const n of x.notes) parts.push(n.endsWith(".") ? n : `${n}.`);
  return parts.join(" ");
}

export function sendFormResult(x: { already: boolean; formTitle: string; firstName: string }): string {
  return x.already ? `"${x.formTitle}" had already gone for this meeting, so nothing was sent twice.` : `Sent "${x.formTitle}" to ${x.firstName} in their chat.`;
}

export function linkResult(x: { meetingTitle: string; when: string }): string {
  return `Linked: "${x.meetingTitle}" is the plan for the call ${x.when}.`;
}

/* ─────────────────────────────── The meetings lookup's lines ─────────────────────────────── */

export type PlanPoint = { text: string; share: boolean; source?: string | null; basis?: string | null; status?: string | null };
export type PlanSection = { title: string; minutes: number; items: PlanPoint[] };

/** A meeting's plan, section by section, each point marked shared (on the screen) or private (the coach's). */
export function planLines(agenda: { minutes?: number | null; objective?: string | null; sections?: PlanSection[] | null } | null | undefined, maxPerSection = 4): string[] {
  if (!agenda?.sections?.length) return ["Plan: none on file yet"];
  const lines = [`Plan (${agenda.minutes ?? "?"} min)${agenda.objective ? `. Objective: ${agenda.objective}` : ""}`];
  for (const s of agenda.sections) {
    const items = s.items ?? [];
    const shared = items.filter((i) => i.share && i.status !== "skipped").length;
    lines.push(`- ${s.title} (${s.minutes} min): ${items.length} point${items.length === 1 ? "" : "s"}, ${shared} shared on screen`);
    for (const i of items.slice(0, maxPerSection)) {
      lines.push(`  · ${String(i.text ?? "").slice(0, 200)} [${i.share ? "shared" : "private"}${i.source ? `, ${i.source}` : ""}${i.basis ? `, ${i.basis}` : ""}${i.status === "skipped" || i.status === "addressed" ? `, ${i.status}` : ""}]`);
    }
    if (items.length > maxPerSection) lines.push(`  · +${items.length - maxPerSection} more`);
  }
  return lines;
}

/** A presentation's slides by title (hidden ones marked), and what's waiting on the coach. */
export function deckLines(deck: { template: string; slides: Array<{ title: string; hidden: boolean; source?: string }>; pending?: unknown[] } | null, stored: boolean): string[] {
  if (!deck) return ["Presentation: none yet"];
  const shown = deck.slides.filter((s) => !s.hidden).length;
  const lines = [
    `Presentation (${deck.template.replace(/_/g, " ")}): ${shown} slide${shown === 1 ? "" : "s"} shown${deck.slides.length > shown ? `, ${deck.slides.length - shown} hidden` : ""}; ${stored ? "edited by the coach" : "built from the plan, not edited yet"}`,
  ];
  deck.slides.slice(0, 16).forEach((s, i) => lines.push(`  ${i + 1}. ${s.title || "Untitled"}${s.hidden ? " (hidden)" : ""}`));
  if (deck.slides.length > 16) lines.push(`  +${deck.slides.length - 16} more slides`);
  const pending = deck.pending?.length ?? 0;
  if (pending) lines.push(`  ${pending} update${pending === 1 ? "" : "s"} from the plan waiting for the coach`);
  return lines;
}

const FORM_STATUS_WORDS: Record<string, string> = {
  not_started: "Not started",
  partial: "In progress",
  submitted: "Submitted",
  reviewed: "Reviewed",
  cancelled: "Removed",
};

/** A meeting's linked forms with where each stands. */
export function formLines(
  links: Array<{ title: string; status: string; required: boolean; kind: string; sentAt: string | null; submittedAt: string | null; submissionId: string | null; updatesAvailable: boolean; unanswered: string[] }>,
): string[] {
  if (!links.length) return ["Forms: none linked"];
  return [
    "Forms:",
    ...links.map(
      (l) =>
        `- ${l.title}: ${FORM_STATUS_WORDS[l.status] ?? l.status}${l.required ? " (required)" : ""}${l.kind === "prior" ? ", answers already on file" : l.sentAt ? `, sent ${l.sentAt.slice(0, 10)}` : ""}${l.submittedAt ? `, answered ${l.submittedAt.slice(0, 10)}` : ""}${l.updatesAvailable ? ", new answers the coach hasn't seen" : ""}${l.unanswered.length ? `, ${l.unanswered.length} question${l.unanswered.length === 1 ? "" : "s"} unanswered` : ""}${l.submissionId ? ` (submission id ${l.submissionId}; coach_forms answers mode reads it)` : ""}`,
    ),
  ];
}

/** A suggested meeting as the lookup says it. */
export function suggestionLine(s: {
  id: string;
  name: string;
  clientId: string;
  purpose: string;
  level: string;
  minutes: number | null;
  timing: string | null;
  reasons: string[];
  formTitle: string | null;
  formId: string | null;
  status: string;
  snoozeUntil: string | null;
  sessionId: string | null;
}): string {
  const kind = s.level === "touch_base" ? "touch-base" : "call";
  return [
    `- ${s.name} (client id ${s.clientId}): ${s.purpose}, a ${s.minutes ? `${s.minutes} min ` : ""}${kind}${s.timing ? `, ${s.timing}` : ""}`,
    s.reasons.length ? `  Why: ${s.reasons.join("; ")}` : null,
    s.formTitle ? `  Suggested form: ${s.formTitle}${s.formId ? ` (form id ${s.formId})` : ""}` : null,
    `  suggestion id ${s.id}${s.status === "snoozed" ? `, snoozed${s.snoozeUntil ? ` until ${s.snoozeUntil}` : ""}` : ""}${s.sessionId ? `, meeting already built (meeting id ${s.sessionId})` : ""}`,
  ]
    .filter(Boolean)
    .join("\n");
}
