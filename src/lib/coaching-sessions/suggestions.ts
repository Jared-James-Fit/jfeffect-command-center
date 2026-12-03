/**
 * Suggested meetings (Dec 2 2026, docs/COACHING_SESSIONS.md "Calls & Meetings";
 * pure, tested in src/test/meetings-suggestions.test.ts). Which of a coach's
 * clients would gain from a call or a short touch-base now, why, when, how
 * long, and which form would help before it, read from cheap facts the hourly
 * sweep gathers for every client at once (suggestions.server.ts). Nothing here
 * books, sends or decides anything: a suggestion is a row the coach reviews.
 *
 * Few, well timed and specific:
 *  - one open suggestion per client, the most pressing one;
 *  - nothing while a call is booked in the next 14 days, a meeting happened
 *    in the last 10 days, or the coach already has one prepared;
 *  - meet week (7 days or less) is for messages, never a call, unless a
 *    red-flag concern;
 *  - a routine check-in only after 42 days without one (28 on Coaching Plus,
 *    56 on nutrition only);
 *  - a dismissed suggestion (its fingerprint: what prompted it) never comes
 *    back for 30 days, and a new one only when what prompted it changed;
 *  - at most 6 open a coach, most pressing first (a red-flag concern always
 *    gets through);
 *  - shaped by the service they pay for: Coaching Plus surfaces included calls
 *    about to lapse, nutrition only never raises training, competition
 *    handling only ever raises the meet they're handled at.
 */
import { formsForPurpose, type MeetingPurpose, type PurposeForm } from "./meeting-forms";

export type ServiceKind = "coaching" | "plus" | "nutrition" | "lifestyle" | "handling";

export type SuggestionKind =
  | "included_calls"
  | "competition"
  | "onboarding"
  | "cadence"
  | "program_end"
  | "concern"
  | "followup"
  | "handling"
  | "nutrition_review"
  | "lifestyle";

export type SuggestionLevel = "touch_base" | "call";

export type EvidenceSource = "record" | "booking" | "meeting" | "package" | "checkin" | "pain" | "program" | "nutrition" | "event" | "prebuild";

/** One fact behind a suggestion, as the coach reads it ("Last meeting · Oct 12"). */
export type Evidence = { label: string; value: string; source: EvidenceSource; ref?: string | null };

/** What the sweep knows about one client: cheap, batched, never a full meeting prep. */
export type ClientFacts = {
  clientId: string;
  firstName: string | null;
  /** the coach behind them (their assigned coach's login, or their handler's) */
  coachUserId: string | null;
  /** today in the client's own time zone, YYYY-MM-DD */
  today: string;
  service: ServiceKind;
  /** Coaching Plus: their included calls this period */
  includedCalls?: { left: number; periodEnd: string | null; minutes: number | null } | null;
  joinedOn: string | null;
  /** the last meeting that happened: a done meeting or a completed call (YYYY-MM-DD) */
  lastMeetingOn: string | null;
  /** how many meetings or calls they've ever had */
  meetingCount: number;
  /** the next booked call (not training), and when it was booked */
  nextCallOn: string | null;
  nextCallBookedAt?: string | null;
  /** a meeting the coach already has on the go for them (prepared or live, not from a suggestion) */
  openMeetingOn: string | null;
  /** their next meet, read from their records */
  meet: {
    key: string;
    title: string;
    date: string;
    competitionId: string | null;
    weightClass: string | null;
    /** the last meeting about this meet that happened */
    lastAboutOn: string | null;
  } | null;
  /** competition handling for a meet (a self-serve athlete's only reason to meet) */
  handling: { competitionId: string; meetTitle: string; meetDate: string; status: string } | null;
  /** the program running out with nothing planned after it */
  programEnd: { blockName: string | null; endDate: string } | null;
  /** a red-flag pain report or an urgent check-in the coach hasn't looked at */
  concern: { kind: "pain" | "checkin"; label: string; at: string; reasons: string[] } | null;
  /** a finished meeting's agreed next conversation (its analysis) */
  followUp: { sessionId: string; on: string; level: SuggestionLevel; when: string | null; why: string } | null;
  /** nutrition only: when their plan is due an update */
  nutritionDue: { dueOn: string } | null;
};

export type Suggestion = {
  clientId: string;
  coachUserId: string | null;
  kind: SuggestionKind;
  dedupeKey: string;
  fingerprint: string;
  level: SuggestionLevel;
  purpose: string;
  /** what the meeting is for, as a meeting-forms purpose key (forms, deck template) */
  purposeKey: MeetingPurpose;
  reasons: string[];
  evidence: Evidence[];
  minutes: number;
  windowFrom: string;
  windowTo: string;
  timing: string;
  formId: string | null;
  formReason: string | null;
  priority: number;
  /** the client's event this is about (competition:<id>, prep:<id>), when there is one */
  eventKey: string | null;
};

export type SuggestionStatus = "open" | "snoozed" | "dismissed" | "prepared" | "booked" | "expired";

/** A suggestion row already on file, as the sweep reads it. */
export type ExistingSuggestion = {
  id: string;
  clientId: string;
  coachUserId: string | null;
  kind: SuggestionKind;
  dedupeKey: string;
  fingerprint: string | null;
  status: SuggestionStatus;
  snoozeUntil: string | null;
  decidedAt: string | null;
  createdAt: string;
  priority: number;
  sessionId: string | null;
};

export const SUGGESTION_RULES = {
  /** a booked call this soon covers whatever would be suggested */
  bookedWithinDays: 14,
  /** a meeting this recent covers routine reasons */
  recentMeetingDays: 10,
  /** a routine check-in after this long without a meeting */
  cadenceDays: { coaching: 42, plus: 28, nutrition: 56, lifestyle: 42 } as Record<Exclude<ServiceKind, "handling">, number>,
  /** a dismissed suggestion stays quiet this long */
  dismissQuietDays: 30,
  /** open suggestions a coach sees at once */
  capPerCoach: 6,
  meetWeekDays: 7,
  onboardingWithinDays: 21,
  programEndWithinDays: 10,
  includedCallsWithinDays: 10,
  concernFreshDays: 7,
  /** a booked call this close still takes a red-flag concern */
  concernCoveredByCallDays: 3,
  followUpWithinDays: 45,
  handlingFrom: 8,
  handlingTo: 21,
  competitionPlan: [22, 56] as const,
  competitionFinal: [8, 21] as const,
  /** the last meeting about a meet that still counts as recent for its final prep */
  competitionTalkedDays: 14,
  nutritionDueWithinDays: 7,
  nutritionTalkedDays: 28,
} as const;

/* ------------------------------------------------------------------ */
/* Dates                                                               */

const DAY = 86_400_000;
const isoDay = (s: string | null | undefined) => (s ? String(s).slice(0, 10) : null);
const ms = (d: string) => Date.parse(`${d}T12:00:00Z`);
/** whole days from a to b (b later = positive) */
export function daysBetween(a: string, b: string): number {
  return Math.round((ms(b) - ms(a)) / DAY);
}
export function addDays(d: string, n: number): string {
  return new Date(ms(d) + n * DAY).toISOString().slice(0, 10);
}
const DATE_FMT = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric", timeZone: "UTC" });
const WEEKDAY_FMT = new Intl.DateTimeFormat("en-CA", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** "Dec 7" */
export const dayWords = (d: string) => DATE_FMT.format(new Date(ms(d)));
/** "Mon, Dec 7" */
export const weekdayWords = (d: string) => WEEKDAY_FMT.format(new Date(ms(d)));
const weeksWords = (n: number) => (n < 14 ? `${n} days` : `${Math.round(n / 7)} weeks`);
const agoWords = (n: number) => (n <= 0 ? "today" : n === 1 ? "yesterday" : `${weeksWords(n)} ago`);

/* ------------------------------------------------------------------ */
/* Fingerprints and keys                                               */

/** A short, stable hash (djb2, base 36). */
export function shortHash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
const fp = (kind: SuggestionKind, ...parts: Array<string | null | undefined>) => `${kind}:${shortHash(parts.map((p) => p ?? "").join("|"))}`;
const dk = (clientId: string, kind: SuggestionKind, subject: string) => `${clientId}:${kind}:${subject}`.slice(0, 200);

/** When an analysis said to talk again, read from its words ("in two weeks", "next week"). */
export function followUpOffset(when: string | null | undefined): number {
  const w = String(when ?? "").toLowerCase();
  if (!w.trim()) return 14;
  if (/\b(today|tomorrow|asap|as soon as|this week|next few days|couple of days|right away|soon)\b/.test(w)) return 0;
  const n = w.match(/\b(\d{1,2})\s*(day|week|month)s?\b/);
  if (n) {
    const k = Number(n[1]);
    return n[2] === "day" ? k : n[2] === "week" ? k * 7 : k * 28;
  }
  if (/\b(next week|a week|one week|1 week)\b/.test(w)) return 7;
  if (/\b(two weeks|couple of weeks|fortnight|few weeks)\b/.test(w)) return 14;
  if (/\b(three weeks)\b/.test(w)) return 21;
  if (/\b(a month|next month|one month|four weeks|monthly)\b/.test(w)) return 28;
  if (/\b(after|before)\b.*\b(meet|competition|block)\b/.test(w)) return 14;
  return 14;
}

/* ------------------------------------------------------------------ */
/* Candidates for one client                                           */

const PRIORITY: Record<SuggestionKind, number> = {
  concern: 100,
  handling: 80,
  competition: 60,
  followup: 66,
  onboarding: 65,
  included_calls: 55,
  program_end: 50,
  nutrition_review: 40,
  cadence: 20,
  lifestyle: 20,
};

function form(purposeKey: MeetingPurpose, forms: PurposeForm[]): { formId: string | null; formReason: string | null } {
  const pick = formsForPurpose(purposeKey, forms).find((f) => !f.priorOnly);
  return pick ? { formId: pick.formId, formReason: pick.reason } : { formId: null, formReason: null };
}

function make(
  f: ClientFacts,
  forms: PurposeForm[],
  x: Omit<Suggestion, "clientId" | "coachUserId" | "formId" | "formReason"> & { noForm?: boolean },
): Suggestion {
  const { noForm, ...rest } = x;
  return {
    clientId: f.clientId,
    coachUserId: f.coachUserId,
    ...rest,
    purpose: rest.purpose.trim().slice(0, 200),
    reasons: rest.reasons.filter(Boolean).slice(0, 4),
    evidence: rest.evidence.slice(0, 6),
    timing: rest.timing.slice(0, 200),
    ...(noForm ? { formId: null, formReason: null } : form(rest.purposeKey, forms)),
  };
}

/**
 * Every suggestion that fits this client right now, most pressing first.
 * Anti-spam across clients (dismissals, one per client, the coach's cap)
 * is `planSuggestions`'.
 */
export function candidatesFor(f: ClientFacts, forms: PurposeForm[] = []): Suggestion[] {
  const R = SUGGESTION_RULES;
  const t = f.today;
  const out: Suggestion[] = [];
  const name = f.firstName?.trim() || "them";
  const meetDays = f.meet ? daysBetween(t, f.meet.date) : null;
  const meetWeek = meetDays != null && meetDays >= 0 && meetDays <= R.meetWeekDays;
  const callIn = f.nextCallOn ? daysBetween(t, f.nextCallOn) : null;
  const booked = callIn != null && callIn >= 0 && callIn <= R.bookedWithinDays;
  const sinceMeeting = f.lastMeetingOn ? daysBetween(f.lastMeetingOn, t) : null;
  const recent = sinceMeeting != null && sinceMeeting >= 0 && sinceMeeting <= R.recentMeetingDays;
  const busy = !!f.openMeetingOn;
  const lastMeetingEvidence: Evidence = f.lastMeetingOn
    ? { label: "Last meeting", value: `${dayWords(f.lastMeetingOn)} (${agoWords(sinceMeeting ?? 0)})`, source: "meeting" }
    : { label: "Last meeting", value: "None yet", source: "meeting" };

  // 1. A red-flag concern: the one thing that gets past meet week, a recent meeting and the cap
  if (f.concern && f.service !== "handling") {
    const age = daysBetween(isoDay(f.concern.at)!, t);
    const covered = callIn != null && callIn >= 0 && callIn <= R.concernCoveredByCallDays;
    if (age >= 0 && age <= R.concernFreshDays && !covered) {
      const pain = f.concern.kind === "pain";
      const why = f.concern.reasons.length ? ` (${f.concern.reasons.join(", ")})` : "";
      out.push(
        make(f, forms, {
          kind: "concern",
          dedupeKey: dk(f.clientId, "concern", f.concern.kind),
          fingerprint: fp("concern", f.concern.kind, f.concern.label, isoDay(f.concern.at)),
          level: "touch_base",
          purpose: pain ? `Check in about their ${f.concern.label.toLowerCase()}` : "Check in about their last check-in",
          purposeKey: "general",
          reasons: [
            pain
              ? `Flagged ${f.concern.label.toLowerCase()} pain on ${dayWords(isoDay(f.concern.at)!)}${why}`
              : `Their check-in on ${dayWords(isoDay(f.concern.at)!)} needs a look${f.concern.reasons.length ? `: ${f.concern.reasons[0]}` : ""}`,
            "A few minutes now usually settles what to change before the next session",
          ],
          evidence: [
            { label: pain ? "Pain report" : "Check-in", value: `${f.concern.label} · ${dayWords(isoDay(f.concern.at)!)}`, source: pain ? "pain" : "checkin" },
            ...(meetWeek && f.meet ? [{ label: "Meet", value: `${f.meet.title} · ${dayWords(f.meet.date)}`, source: "event" as const }] : []),
          ],
          minutes: 10,
          windowFrom: t,
          windowTo: addDays(t, 2),
          timing: "Today or tomorrow",
          priority: PRIORITY.concern + Math.max(0, R.concernFreshDays - age),
          eventKey: null,
          noForm: true,
        }),
      );
    }
  }

  // competition handling only ever raises the meet they're handled at
  if (f.service === "handling") {
    const h = f.handling;
    if (h && !booked && !busy && !recent && ["onboarding", "preparing", "ready"].includes(h.status)) {
      const d = daysBetween(t, h.meetDate);
      if (d >= R.handlingFrom && d <= R.handlingTo) out.push(handlingSuggestion(f, forms, h, d));
    }
    return out;
  }

  // everything else waits for meet week to pass, a booked call, a recent meeting or one already on the go
  if (meetWeek || booked || busy) return out;

  // 2. The next conversation a finished meeting agreed on
  if (f.followUp && (!f.lastMeetingOn || f.lastMeetingOn <= f.followUp.on)) {
    const age = daysBetween(f.followUp.on, t);
    const offset = followUpOffset(f.followUp.when);
    const from = addDays(f.followUp.on, offset);
    const to = addDays(from, 10);
    if (age >= 0 && age <= R.followUpWithinDays && t >= addDays(from, -3) && t <= addDays(to, 7)) {
      const touch = f.followUp.level === "touch_base";
      out.push(
        make(f, forms, {
          kind: "followup",
          dedupeKey: dk(f.clientId, "followup", f.followUp.sessionId),
          fingerprint: fp("followup", f.followUp.sessionId),
          level: f.followUp.level,
          purpose: f.followUp.why ? `Follow up: ${f.followUp.why}` : "Follow up on your last meeting",
          purposeKey: "progress_review",
          reasons: [
            `Agreed on ${dayWords(f.followUp.on)} to talk again${f.followUp.when?.trim() ? ` ${f.followUp.when.trim()}` : ""}`,
            f.followUp.why ? f.followUp.why : "Picks up what you agreed last time",
          ],
          evidence: [{ label: "From the meeting", value: dayWords(f.followUp.on), source: "meeting", ref: f.followUp.sessionId }],
          minutes: touch ? 10 : 20,
          windowFrom: t > from ? t : from,
          windowTo: to < t ? addDays(t, 3) : to,
          timing: t >= from ? "This week" : `Around ${dayWords(from)}`,
          priority: PRIORITY.followup + (touch ? 0 : 4),
          eventKey: null,
        }),
      );
    }
  }

  // routine reasons wait for a recent meeting to settle
  if (recent) return out;

  // 3. A meet they're handled at
  if (f.handling && ["onboarding", "preparing", "ready"].includes(f.handling.status)) {
    const d = daysBetween(t, f.handling.meetDate);
    if (d >= R.handlingFrom && d <= R.handlingTo) out.push(handlingSuggestion(f, forms, f.handling, d));
  }

  // 4. Their next meet: a plan 3 to 8 weeks out, a final prep in the last 3 weeks
  if (f.meet && meetDays != null && (f.service === "coaching" || f.service === "plus" || (f.service === "nutrition" && !!f.meet.weightClass))) {
    const handled = f.handling && f.meet.competitionId && f.handling.competitionId === f.meet.competitionId;
    const talked = f.meet.lastAboutOn ? daysBetween(f.meet.lastAboutOn, t) : null;
    const [p0, p1] = R.competitionPlan;
    const [q0, q1] = R.competitionFinal;
    const phase =
      meetDays >= p0 && meetDays <= p1 && f.meet.lastAboutOn == null
        ? "plan"
        : meetDays >= q0 && meetDays <= q1 && !handled && (talked == null || talked > R.competitionTalkedDays)
          ? "final"
          : null;
    if (phase) {
      const nutrition = f.service === "nutrition";
      const weeks = Math.round(meetDays / 7);
      out.push(
        make(f, forms, {
          kind: "competition",
          dedupeKey: dk(f.clientId, "competition", `${f.meet.key}:${phase}`),
          fingerprint: fp("competition", f.meet.key, phase, f.meet.date),
          level: "call",
          purpose: nutrition
            ? `Making weight for ${f.meet.title}`
            : phase === "plan"
              ? `Meet plan for ${f.meet.title}`
              : `Final prep for ${f.meet.title}`,
          purposeKey: nutrition ? "nutrition_review" : "competition_prep",
          reasons: [
            phase === "plan" ? `${f.meet.title} is ${weeks} weeks out (${dayWords(f.meet.date)})` : `${f.meet.title} is in ${meetDays} days (${weekdayWords(f.meet.date)})`,
            f.meet.lastAboutOn
              ? `Last talked about it ${dayWords(f.meet.lastAboutOn)}`
              : nutrition
                ? `Settle the weigh-in plan${f.meet.weightClass ? ` for the ${String(f.meet.weightClass).replace(/\s*kg$/i, "")} kg class` : ""} while there's time`
                : phase === "plan"
                  ? "No meeting about it yet: the peak, attempts and weight class are easier to settle now"
                  : "Openers, warm-ups and the last weeks of training, settled before meet week",
          ],
          evidence: [
            { label: "Meet", value: `${f.meet.title} · ${dayWords(f.meet.date)}`, source: "event", ref: f.meet.key },
            ...(f.meet.weightClass ? [{ label: "Weight class", value: `${String(f.meet.weightClass).replace(/\s*kg$/i, "")} kg`, source: "event" as const }] : []),
            lastMeetingEvidence,
          ],
          minutes: 30,
          windowFrom: t,
          windowTo: phase === "plan" ? addDays(t, 14) : addDays(f.meet.date, -(R.meetWeekDays + 1)),
          timing: phase === "plan" ? "In the next 2 weeks" : `Before ${dayWords(addDays(f.meet.date, -(R.meetWeekDays + 1)))}`,
          priority: PRIORITY.competition + (phase === "final" ? 15 : 0),
          eventKey: f.meet.key,
        }),
      );
    }
  }

  // 5. A new client's first conversation
  if (f.joinedOn && f.meetingCount === 0 && !f.lastMeetingOn) {
    const d = daysBetween(f.joinedOn, t);
    if (d >= 0 && d <= R.onboardingWithinDays) {
      out.push(
        make(f, forms, {
          kind: "onboarding",
          dedupeKey: dk(f.clientId, "onboarding", "first"),
          fingerprint: fp("onboarding", f.clientId),
          level: "call",
          purpose: "Welcome call: goals, setup and how you'll work together",
          purposeKey: "onboarding",
          reasons: [`Joined ${dayWords(f.joinedOn)} (${agoWords(d)}), no meeting yet`, "A first call early sets expectations and catches setup gaps"],
          evidence: [{ label: "Joined", value: dayWords(f.joinedOn), source: "record" }, lastMeetingEvidence],
          minutes: 30,
          windowFrom: t,
          windowTo: addDays(t, 7),
          timing: "This week",
          priority: PRIORITY.onboarding + Math.max(0, 7 - d),
          eventKey: null,
        }),
      );
    }
  }

  // 6. Coaching Plus: calls they've paid for, about to lapse
  if (f.service === "plus" && f.includedCalls && f.includedCalls.left > 0 && f.includedCalls.periodEnd) {
    const d = daysBetween(t, f.includedCalls.periodEnd);
    if (d >= 0 && d <= R.includedCallsWithinDays) {
      const n = f.includedCalls.left;
      out.push(
        make(f, forms, {
          kind: "included_calls",
          dedupeKey: dk(f.clientId, "included_calls", f.includedCalls.periodEnd),
          fingerprint: fp("included_calls", f.includedCalls.periodEnd),
          level: "call",
          purpose: "Use an included call before the period ends",
          purposeKey: "progress_review",
          reasons: [
            `${n} included call${n === 1 ? "" : "s"} left this period`,
            `The period ends ${dayWords(f.includedCalls.periodEnd)} and unused calls don't carry over`,
          ],
          evidence: [
            { label: "Included calls left", value: String(n), source: "package" },
            { label: "Period ends", value: dayWords(f.includedCalls.periodEnd), source: "package" },
            lastMeetingEvidence,
          ],
          minutes: f.includedCalls.minutes ?? 30,
          windowFrom: t,
          windowTo: f.includedCalls.periodEnd,
          timing: `Before ${dayWords(f.includedCalls.periodEnd)}`,
          priority: PRIORITY.included_calls + (R.includedCallsWithinDays - d),
          eventKey: null,
        }),
      );
    }
  }

  // 7. A program running out with nothing after it (training clients only)
  if ((f.service === "coaching" || f.service === "plus") && f.programEnd) {
    const d = daysBetween(t, f.programEnd.endDate);
    if (d >= 0 && d <= R.programEndWithinDays) {
      const block = f.programEnd.blockName?.trim() || "Their current block";
      out.push(
        make(f, forms, {
          kind: "program_end",
          dedupeKey: dk(f.clientId, "program_end", f.programEnd.endDate),
          fingerprint: fp("program_end", f.programEnd.endDate, f.programEnd.blockName),
          level: "call",
          purpose: `Review ${f.programEnd.blockName?.trim() || "this block"} and plan what's next`,
          purposeKey: "training_feedback",
          reasons: [`${block} ends ${dayWords(f.programEnd.endDate)}`, "Nothing is planned after it yet: hear how it went before you write the next one"],
          evidence: [{ label: "Block ends", value: `${block} · ${dayWords(f.programEnd.endDate)}`, source: "program" }, lastMeetingEvidence],
          minutes: 20,
          windowFrom: t,
          windowTo: f.programEnd.endDate,
          timing: `Before ${dayWords(f.programEnd.endDate)}`,
          priority: PRIORITY.program_end + (R.programEndWithinDays - d),
          eventKey: null,
        }),
      );
    }
  }

  // 8. Nutrition only: a review around the plan's next update
  if (f.service === "nutrition" && f.nutritionDue && (sinceMeeting == null || sinceMeeting >= R.nutritionTalkedDays)) {
    const d = daysBetween(t, f.nutritionDue.dueOn);
    if (d >= -R.nutritionDueWithinDays && d <= R.nutritionDueWithinDays) {
      out.push(
        make(f, forms, {
          kind: "nutrition_review",
          dedupeKey: dk(f.clientId, "nutrition_review", f.nutritionDue.dueOn),
          fingerprint: fp("nutrition_review", f.nutritionDue.dueOn),
          level: "call",
          purpose: "Nutrition review before the next plan",
          purposeKey: "nutrition_review",
          reasons: [
            d >= 0 ? `Their nutrition plan is due an update ${dayWords(f.nutritionDue.dueOn)}` : `Their nutrition plan was due an update ${dayWords(f.nutritionDue.dueOn)}`,
            f.lastMeetingOn ? `Last talked ${dayWords(f.lastMeetingOn)}` : "You haven't talked one to one yet",
          ],
          evidence: [{ label: "Plan update due", value: dayWords(f.nutritionDue.dueOn), source: "nutrition" }, lastMeetingEvidence],
          minutes: 20,
          windowFrom: t,
          windowTo: addDays(f.nutritionDue.dueOn, R.nutritionDueWithinDays),
          timing: d > 0 ? `Around ${dayWords(f.nutritionDue.dueOn)}` : "This week",
          priority: PRIORITY.nutrition_review,
          eventKey: null,
        }),
      );
    }
  }

  // 9. A routine check-in after a long stretch without one
  const cadence = R.cadenceDays[f.service as Exclude<ServiceKind, "handling">];
  const since = f.lastMeetingOn ?? (f.meetingCount === 0 ? f.joinedOn : null);
  const quiet = since ? daysBetween(since, t) : null;
  if (cadence && quiet != null && quiet >= cadence) {
    const lifestyle = f.service === "lifestyle";
    const kind: SuggestionKind = lifestyle ? "lifestyle" : "cadence";
    const plus = f.service === "plus";
    out.push(
      make(f, forms, {
        kind,
        dedupeKey: dk(f.clientId, kind, "routine"),
        fingerprint: fp(kind, since),
        level: "call",
        purpose: lifestyle ? "Lifestyle check-in" : f.service === "nutrition" ? "Nutrition check-in" : "Progress review",
        purposeKey: f.service === "nutrition" ? "nutrition_review" : "progress_review",
        reasons: [
          f.lastMeetingOn
            ? `Last meeting ${dayWords(f.lastMeetingOn)} (${weeksWords(quiet)} ago)`
            : `No meeting since they started ${dayWords(since!)}`,
          plus
            ? "Coaching Plus clients get the most from a call every few weeks"
            : `A conversation every ${Math.round(cadence / 7)} weeks or so keeps ${name} on track`,
        ],
        evidence: [lastMeetingEvidence],
        minutes: plus ? 30 : 20,
        windowFrom: t,
        windowTo: addDays(t, 14),
        timing: "In the next 2 weeks",
        // a week longer quiet ranks a little higher, staying under every other reason
        priority: PRIORITY[kind] + Math.min(19, Math.floor((quiet - cadence) / 7)),
        eventKey: null,
      }),
    );
  }

  return out.sort((a, b) => b.priority - a.priority);
}

function handlingSuggestion(
  f: ClientFacts,
  forms: PurposeForm[],
  h: NonNullable<ClientFacts["handling"]>,
  d: number,
): Suggestion {
  return make(f, forms, {
    kind: "handling",
    dedupeKey: dk(f.clientId, "handling", h.competitionId),
    fingerprint: fp("handling", h.competitionId, h.meetDate),
    level: "call",
    purpose: `Game day plan for ${h.meetTitle}`,
    purposeKey: "gameday",
    reasons: [
      `You're handling them at ${h.meetTitle} on ${weekdayWords(h.meetDate)} (${d} days)`,
      "Walk through warm-ups, attempts, timing and cues before meet week",
    ],
    evidence: [
      { label: "Meet", value: `${h.meetTitle} · ${dayWords(h.meetDate)}`, source: "event", ref: `competition:${h.competitionId}` },
      { label: "Handling", value: h.status === "ready" ? "Ready" : h.status === "onboarding" ? "Onboarding" : "Preparing", source: "record" },
    ],
    minutes: 30,
    windowFrom: f.today,
    windowTo: addDays(h.meetDate, -(SUGGESTION_RULES.meetWeekDays + 1)),
    timing: `Before ${dayWords(addDays(h.meetDate, -(SUGGESTION_RULES.meetWeekDays + 1)))}`,
    priority: PRIORITY.handling + (SUGGESTION_RULES.handlingTo - d),
    eventKey: `competition:${h.competitionId}`,
  });
}

/* ------------------------------------------------------------------ */
/* The sweep: anti-spam across clients                                 */

export type SweepInput = {
  now: Date;
  clients: ClientFacts[];
  /** every open or snoozed suggestion, and the ones dismissed in the last 30 days */
  existing: ExistingSuggestion[];
  forms?: PurposeForm[];
  capPerCoach?: number;
};

export type SuggestionPatch = Omit<Suggestion, "clientId" | "purposeKey" | "eventKey" | "dedupeKey"> & { status?: "open"; snoozeUntil?: null };

export type SweepPlan = {
  /** what should be open after this sweep, one per client at most */
  suggestions: Suggestion[];
  insert: Suggestion[];
  update: Array<{ id: string; patch: SuggestionPatch }>;
  expire: Array<{ id: string; reason: string; sessionId: string | null }>;
  booked: Array<{ id: string; sessionId: string | null }>;
};

const live = (s: ExistingSuggestion) => s.status === "open" || s.status === "snoozed";

/**
 * The suggestions that should be open after a sweep (one a client, the
 * coach's cap, dismissals and snoozes kept), and the writes that get there.
 */
export function planSuggestions(input: SweepInput): SweepPlan {
  const R = SUGGESTION_RULES;
  const cap = input.capPerCoach ?? R.capPerCoach;
  const forms = input.forms ?? [];
  const nowIso = input.now.toISOString();
  const quietSince = new Date(input.now.getTime() - R.dismissQuietDays * DAY).toISOString();
  const byClient = new Map<string, ExistingSuggestion[]>();
  for (const e of input.existing) byClient.set(e.clientId, [...(byClient.get(e.clientId) ?? []), e]);

  const plan: SweepPlan = { suggestions: [], insert: [], update: [], expire: [], booked: [] };
  const wanted: Array<{ s: Suggestion; existing: ExistingSuggestion | null }> = [];
  const seen = new Set<string>();

  for (const f of input.clients) {
    seen.add(f.clientId);
    const mine = byClient.get(f.clientId) ?? [];
    const dismissed = new Set(
      mine.filter((e) => e.status === "dismissed" && e.fingerprint && (e.decidedAt ?? e.createdAt) >= quietSince).map((e) => e.fingerprint!),
    );
    // a call booked since a suggestion was made: that's what it was for
    const callAhead = !!f.nextCallOn && daysBetween(f.today, f.nextCallOn) >= 0;
    const bookedAfter = callAhead && f.nextCallBookedAt ? f.nextCallBookedAt : null;
    const current = mine.filter(live);
    const stillLive: ExistingSuggestion[] = [];
    const justBooked = new Set<string>();
    for (const e of current) {
      if (bookedAfter && bookedAfter >= e.createdAt) {
        plan.booked.push({ id: e.id, sessionId: e.sessionId });
        justBooked.add(e.dedupeKey);
      } else stillLive.push(e);
    }
    // while the call it was booked for is still ahead, the same suggestion never comes back
    const bookedKeys = new Set([
      ...justBooked,
      ...(callAhead ? mine.filter((e) => e.status === "booked" && (e.decidedAt ?? e.createdAt) >= quietSince).map((e) => e.dedupeKey) : []),
    ]);
    const cands = candidatesFor(f, forms).filter((c) => !dismissed.has(c.fingerprint) && !bookedKeys.has(c.dedupeKey));
    const top = cands[0] ?? null;
    // keep at most one live per client: the one that still applies, unless a concern outranks it
    let keep: ExistingSuggestion | null = null;
    for (const e of stillLive) {
      const match = cands.find((c) => c.dedupeKey === e.dedupeKey);
      const outranked = top && top.kind === "concern" && e.kind !== "concern" && top.dedupeKey !== e.dedupeKey;
      if (!match) plan.expire.push({ id: e.id, reason: "No longer applies", sessionId: e.sessionId });
      else if (outranked) plan.expire.push({ id: e.id, reason: "A concern came up for this client", sessionId: e.sessionId });
      else if (keep) plan.expire.push({ id: e.id, reason: "One suggestion per client", sessionId: e.sessionId });
      else keep = e;
    }
    if (keep) {
      const s = cands.find((c) => c.dedupeKey === keep!.dedupeKey)!;
      wanted.push({ s, existing: keep });
    } else if (top) {
      wanted.push({ s: top, existing: null });
    }
  }

  // clients no longer in the sweep (archived, moved off coaching): their suggestions go
  for (const e of input.existing) {
    if (live(e) && !seen.has(e.clientId)) plan.expire.push({ id: e.id, reason: "No longer a client to meet", sessionId: e.sessionId });
  }

  // the coach's cap: what's already open stays; new ones by priority, a concern always gets through
  const openCount = new Map<string, number>();
  const coachKey = (s: { coachUserId: string | null }) => s.coachUserId ?? "none";
  for (const w of wanted) if (w.existing && w.existing.status === "open") openCount.set(coachKey(w.s), (openCount.get(coachKey(w.s)) ?? 0) + 1);
  const today = nowIso.slice(0, 10);
  for (const w of [...wanted].sort((a, b) => b.s.priority - a.s.priority)) {
    const k = coachKey(w.s);
    if (w.existing) {
      const wake = w.existing.status === "snoozed" && (!w.existing.snoozeUntil || w.existing.snoozeUntil <= today);
      const { clientId: _c, purposeKey: _p, eventKey: _e, dedupeKey: _d, ...fields } = w.s;
      plan.update.push({ id: w.existing.id, patch: { ...fields, ...(wake ? { status: "open", snoozeUntil: null } : {}) } });
      if (w.existing.status === "open" || wake) plan.suggestions.push(w.s);
      if (wake) openCount.set(k, (openCount.get(k) ?? 0) + 1);
      continue;
    }
    const n = openCount.get(k) ?? 0;
    if (n >= cap && w.s.kind !== "concern") continue;
    openCount.set(k, n + 1);
    plan.insert.push(w.s);
    plan.suggestions.push(w.s);
  }
  plan.suggestions.sort((a, b) => b.priority - a.priority);
  return plan;
}

/** The suggestions that should be open after a sweep, most pressing first. */
export function suggestMeetings(input: SweepInput): Suggestion[] {
  return planSuggestions(input).suggestions;
}

/* ------------------------------------------------------------------ */
/* Words for the screen                                                */

export const KIND_WORDS: Record<SuggestionKind, string> = {
  concern: "Concern",
  followup: "Follow-up",
  handling: "Game day",
  competition: "Meet",
  onboarding: "New client",
  included_calls: "Included call",
  program_end: "Block ending",
  nutrition_review: "Nutrition",
  cadence: "Check-in",
  lifestyle: "Check-in",
};

export const LEVEL_LABEL: Record<SuggestionLevel, string> = { call: "Call", touch_base: "Touch-base" };

/**
 * The title a suggested meeting gets when it isn't about an event on file (a
 * meet, a goal). It's the shared screen's title slide, so it's neutral words
 * the client can read, never the suggestion's purpose: that's the coach's (a
 * follow-up's carries Cleo's private read of the last meeting, a concern
 * names what was flagged). The purpose stays on the meeting, coach-only.
 */
const SHARED_TITLES: Record<SuggestionKind, string> = {
  concern: "Quick check-in",
  followup: "Follow-up call",
  handling: "Game day plan",
  competition: "Meet plan",
  onboarding: "Welcome call",
  included_calls: "Check-in call",
  program_end: "Training review",
  nutrition_review: "Nutrition review",
  cadence: "Check-in",
  lifestyle: "Lifestyle check-in",
};
export function sharedMeetingTitle(kind: string | null | undefined, level?: string | null): string {
  if (kind === "followup" && level === "touch_base") return "Quick follow-up";
  return SHARED_TITLES[kind as SuggestionKind] ?? "Check-in";
}

/** How pressing it reads: red-flag concerns are urgent, meets and new clients soon, the rest routine. */
export function urgencyOf(s: { kind: SuggestionKind; priority: number }): "urgent" | "soon" | "routine" {
  if (s.kind === "concern") return "urgent";
  return s.priority >= 60 ? "soon" : "routine";
}

/** The snooze lengths the workspace offers, and the date each one ends. */
export const SNOOZE_DAYS = [1, 3, 7] as const;
export function snoozeUntil(today: string, days: number): string {
  return addDays(today, Math.max(1, Math.min(30, Math.round(days))));
}

/**
 * Is a pre-built meeting still untouched (safe to cancel when its suggestion
 * is dismissed): made by the sweep, never opened for review, not booked,
 * not edited, no deck, nothing noted.
 */
export function untouchedPrebuilt(s: {
  auto_prepared?: boolean | null;
  status?: string | null;
  pt_session_id?: string | null;
  scheduled_at?: string | null;
  coach_reviewed_at?: string | null;
  deck_updated_at?: string | null;
  coach_notes?: string | null;
  live?: Record<string, unknown> | null;
}): boolean {
  if (!s.auto_prepared || s.status !== "ready") return false;
  if (s.pt_session_id || s.scheduled_at || s.coach_reviewed_at || s.deck_updated_at) return false;
  if (s.coach_notes && String(s.coach_notes).trim()) return false;
  const live = s.live ?? {};
  return !Object.keys(live).some((k) => k !== "key" && (live as any)[k] != null && (live as any)[k] !== "");
}

type Sourced = { source?: unknown; text?: unknown; clarify?: boolean };

/**
 * Enough on file to build a plan worth opening: at least three sourced
 * items about how they're doing (going well, what the coach sees, what's
 * limiting them, what to recommend or decide), none of them waiting to be
 * clarified.
 */
export function prepIsSufficient(prep: {
  goingWell?: Sourced[];
  observations?: Sourced[];
  improve?: Sourced[];
  recommendations?: Sourced[];
  decisions?: Sourced[];
} | null | undefined): boolean {
  if (!prep) return false;
  const items = [...(prep.goingWell ?? []), ...(prep.observations ?? []), ...(prep.improve ?? []), ...(prep.recommendations ?? []), ...(prep.decisions ?? [])];
  return items.filter((i) => !!i && !!i.source && typeof i.text === "string" && i.text.trim() && !i.clarify).length >= 3;
}
