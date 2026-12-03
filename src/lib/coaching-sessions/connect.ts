/**
 * How a meeting's parts connect on the coach's screens (Calls & Meetings,
 * Dec 2 2026; pure, tested in src/test/meetings-connect.test.ts): the forms
 * linked to it (what was asked, and answers that came in after the plan was
 * made), its presentation (how many slides, updates waiting, what the client
 * saw), how the call happens (Join, Call, Copy, from the booking), the next
 * conversation an analysis agreed on, and the recap drafted from what was
 * shown and decided.
 *
 * Nothing here reads a database or writes anything: getSession
 * (sessions.ops.server.ts) gathers the rows, the command centre, the meeting
 * strip and SessionAfter read them through these.
 */
import {
  athleteDeck,
  DECK_TEMPLATES,
  deckUpdates,
  followPlanPrivacy,
  normalizeDeck,
  type Deck,
  type DeckTemplateKey,
  type MeetingFormSummary,
} from "./deck";
import { canJoin } from "./lifecycle";
import { summaryStatus, type LinkStatus } from "./meeting-forms";
import { isHttpsUrl, METHOD_WORDS, type MeetingMethod, type PhoneDirection } from "./methods";
import { normalizeAgenda } from "./prepare";
import { draftGamePlan, type GamePlan } from "./presentation";
import { followUpOffset } from "./suggestions";

/* ------------------------------------------------------------------ */
/* Forms                                                               */

/** A form linked to the meeting as the meeting's screens read it: the deck's summary plus where it stands. */
export type SessionForm = MeetingFormSummary & {
  kind: "sent" | "prior";
  sentAt: string | null;
  answersUpdatedAt: string | null;
  /** answers the coach hasn't opened yet (cleared when they read them) */
  updatesAvailable: boolean;
  isPreCall: boolean;
};

/** The link fields a form summary reads (forms.ops.server.ts MeetingFormLink has them all). */
export type FormLinkLike = {
  id: string;
  formId: string | null;
  title: string;
  status: LinkStatus;
  required: boolean;
  answers: { id: string; label: string; value: string }[];
  unanswered: string[];
  submittedAt: string | null;
  kind: "sent" | "prior";
  sentAt: string | null;
  answersUpdatedAt: string | null;
  updatesAvailable: boolean;
  isPreCall: boolean;
};

/** The meeting's forms, removed ones left out, in the order they were linked. */
export function sessionFormsOf(links: FormLinkLike[] | null | undefined): SessionForm[] {
  const out: SessionForm[] = [];
  for (const l of links ?? []) {
    const status = summaryStatus(l.status);
    if (!status) continue;
    out.push({
      linkId: l.id,
      formId: l.formId,
      title: l.title,
      status,
      required: !!l.required,
      answers: l.answers ?? [],
      unanswered: l.unanswered ?? [],
      submittedAt: l.submittedAt ?? null,
      kind: l.kind,
      sentAt: l.sentAt ?? null,
      answersUpdatedAt: l.answersUpdatedAt ?? null,
      updatesAvailable: !!l.updatesAvailable,
      isPreCall: !!l.isPreCall,
    });
  }
  return out;
}

const answered = (f: Pick<SessionForm, "status">) =>
  f.status === "submitted" || f.status === "reviewed";

/** How the meeting's forms stand, in a few words for a row ("2 forms · 1 answered"). */
export function formsLine(
  forms: Array<Pick<SessionForm, "status" | "updatesAvailable">> | null | undefined,
): string | null {
  const list = forms ?? [];
  if (!list.length) return null;
  const done = list.filter(answered).length;
  return [`${list.length} form${list.length === 1 ? "" : "s"}`, done ? `${done} answered` : null]
    .filter(Boolean)
    .join(" · ");
}

export type NewAnswers = {
  forms: SessionForm[];
  /** "New answers from Marc" */
  headline: string;
  /** the forms by name, newest answer first */
  titles: string[];
  /** when the newest of them came in */
  latestAt: string | null;
};

/**
 * Answers that came in after the plan was made and the coach hasn't read
 * (the link's updates_available, set by the database when the client sends a
 * form linked to this meeting, cleared when the coach opens them). Null when
 * there are none, or the meeting is over (its record shows them instead).
 */
export function newAnswersNotice(
  forms: SessionForm[] | null | undefined,
  firstName: string | null | undefined,
  status?: string | null,
): NewAnswers | null {
  if (status === "done" || status === "cancelled") return null;
  const fresh = (forms ?? [])
    .filter((f) => f.updatesAvailable && answered(f))
    .sort((a, b) =>
      String(b.answersUpdatedAt ?? b.submittedAt ?? "").localeCompare(
        String(a.answersUpdatedAt ?? a.submittedAt ?? ""),
      ),
    );
  if (!fresh.length) return null;
  return {
    forms: fresh,
    headline: `New answers from ${firstName?.trim() || "your client"}`,
    titles: fresh.map((f) => f.title),
    latestAt: fresh[0]!.answersUpdatedAt ?? fresh[0]!.submittedAt ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* The presentation                                                    */

export type DeckSummary = {
  /** the coach (or Cleo) saved one; else it's made from the plan as it is */
  stored: boolean;
  template: DeckTemplateKey;
  templateTitle: string;
  title: string;
  slides: number;
  shown: number;
  /** updates to slides the coach edited, waiting for their review */
  updates: number;
  /** Cleo's rewrites waiting for Accept or Dismiss */
  drafts: number;
  updatedAt: string | null;
  /** what the client sees, slide by slide (the shared screen's own titles) */
  shownTitles: string[];
};

/** A deck in a few numbers (the deck itself stays on the server or in the editor). */
export function deckSummaryOf(deck: Deck | null | undefined, stored: boolean): DeckSummary | null {
  if (!deck) return null;
  const shown = athleteDeck(deck);
  return {
    stored,
    template: deck.template,
    templateTitle: DECK_TEMPLATES[deck.template]?.title ?? "Presentation",
    title: deck.title,
    slides: deck.slides.length,
    shown: shown.length,
    updates: deckUpdates(deck).length,
    drafts: deck.slides.filter((s) => !!s.cleo).length,
    updatedAt: stored ? (deck.updatedAt ?? null) : null,
    shownTitles: shown.map((s) => s.title).filter((t) => !!t.trim()),
  };
}

/* ------------------------------------------------------------------ */
/* How the call happens                                                */

/** The booking fields the meeting's screens read (meetings.server.ts AppointmentInfo has them). */
export type AppointmentLike = {
  method?: MeetingMethod | null;
  joinUrl?: string | null;
  meetLink?: string | null;
  phone?: string | null;
  phoneDirection?: PhoneDirection | null;
  location?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
};

export type MeetingAccess = {
  method: MeetingMethod | null;
  /** "Google Meet", "Phone call", "In person", "Video link", or "Call" when nothing says */
  label: string;
  /** one line under it: who dials and the number, the place, a link still coming */
  detail: string | null;
  /** the link to join (https only) */
  joinUrl: string | null;
  /** tel: for the coach to dial (only when the coach calls and a number is on file) */
  telUrl: string | null;
  /** what Copy puts on the clipboard */
  copy: { label: string; value: string } | null;
  /** from 15 minutes before until it ends (lifecycle.ts canJoin) */
  joinable: boolean;
};

const telOf = (phone: string) => {
  const digits = phone.replace(/[^\d+]/g, "");
  return digits.replace(/\D/g, "").length >= 7 ? `tel:${digits}` : null;
};

/**
 * How the coach joins a booked call, one tap each: Join (a Meet or their own
 * link), Call (a phone call the coach makes), Copy (the link or the number).
 * A Meet's link can still be on its way from Google. A booking from before the
 * method was stored reads its link or its place.
 */
export function meetingAccess(
  appt: AppointmentLike | null | undefined,
  now: Date = new Date(),
): MeetingAccess | null {
  if (!appt) return null;
  const link = [appt.joinUrl, appt.meetLink].find((u) => !!u && isHttpsUrl(u)) ?? null;
  const method: MeetingMethod | null =
    appt.method ?? (link ? "meet" : appt.location ? "in_person" : null);
  const label = method ? METHOD_WORDS[method] : "Call";
  const joinable = canJoin(appt.startsAt ?? null, appt.endsAt ?? null, now, link);
  if (method === "meet" || method === "custom") {
    return {
      method,
      label,
      detail: link
        ? null
        : method === "meet"
          ? "Google is still making the link"
          : "No link set for this call",
      joinUrl: link,
      telUrl: null,
      copy: link ? { label: "Copy link", value: link } : null,
      joinable,
    };
  }
  if (method === "phone") {
    const phone = appt.phone?.trim() || null;
    if (appt.phoneDirection === "client_calls")
      return {
        method,
        label,
        detail: phone ? `They call you on ${phone}` : "They call you",
        joinUrl: null,
        telUrl: null,
        copy: phone ? { label: "Copy number", value: phone } : null,
        joinable: false,
      };
    return {
      method,
      label,
      detail: phone ? `You call them on ${phone}` : "You call them (no number on file)",
      joinUrl: null,
      telUrl: phone ? telOf(phone) : null,
      copy: phone ? { label: "Copy number", value: phone } : null,
      joinable: false,
    };
  }
  if (method === "in_person") {
    const place = appt.location?.trim() || null;
    return {
      method,
      label,
      detail: place,
      joinUrl: null,
      telUrl: null,
      copy: place ? { label: "Copy address", value: place } : null,
      joinable: false,
    };
  }
  return {
    method: null,
    label,
    detail: appt.location?.trim() || null,
    joinUrl: link,
    telUrl: null,
    copy: link ? { label: "Copy link", value: link } : null,
    joinable,
  };
}

/* ------------------------------------------------------------------ */
/* After: the next conversation                                        */

/** The sweep's follow-up suggestion from this meeting (and, when it's booked, when its meeting is). */
export type FollowUpSuggestion = {
  id: string;
  status: string;
  sessionId: string | null;
  at?: string | null;
  /** the form the sweep suggested asking before it (meeting-forms formsForPurpose) */
  formId?: string | null;
} | null;
export type LaterMeeting = {
  id: string;
  at: string | null;
  state: "booked" | "prepared" | "done";
} | null;

export type NextConversation = {
  /** "A touch-base" / "A call" */
  level: "touch_base" | "call";
  levelWords: string;
  when: string | null;
  why: string | null;
  /** about when, from the meeting's own date ("in two weeks" → 14 days on) */
  aroundDate: string | null;
  minutes: number;
  /** what the next meeting is for (BookMeetingSheet's purpose) */
  purpose: string;
  /** booked: a call is on the calendar after this one; prepared: a meeting is made but not booked; open: nothing yet */
  state: "booked" | "prepared" | "open";
  /** the meeting that's next (booked or prepared) */
  meetingId: string | null;
  meetingAt: string | null;
  /** the suggestion the sweep made from it, to mark booked (and its pre-built meeting to attach) */
  suggestionId: string | null;
  attachSessionId: string | null;
  /** the form to send with the booking, when the sweep suggested one (always optional) */
  formId: string | null;
};

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * The next conversation the analysis agreed on, with where it stands: a later
 * call booked, a meeting made for it, or nothing yet (Book). Null when the
 * analysis didn't say to talk again.
 */
export function nextConversation(x: {
  followUp: { level?: string | null; when?: string | null; why?: string | null } | null | undefined;
  meetingOn: string | null;
  later: LaterMeeting;
  suggestion: FollowUpSuggestion;
}): NextConversation | null {
  const f = x.followUp;
  if (!f || !String(f.level ?? "").trim()) return null;
  const level: "touch_base" | "call" = /touch/i.test(String(f.level)) ? "touch_base" : "call";
  const when = f.when?.trim() || null;
  const why = f.why?.trim() || null;
  // the follow-up booked from its suggestion is the next conversation, whatever else is on the calendar
  const bookedFrom =
    x.suggestion?.status === "booked" && x.suggestion.sessionId ? x.suggestion : null;
  const later = bookedFrom
    ? ({
        id: bookedFrom.sessionId!,
        at: bookedFrom.at ?? (x.later?.id === bookedFrom.sessionId ? x.later.at : null),
        state: "booked",
      } as const)
    : x.later && x.later.state !== "done"
      ? x.later
      : null;
  const prepared =
    x.suggestion?.status === "prepared" && x.suggestion.sessionId ? x.suggestion.sessionId : null;
  const state: NextConversation["state"] =
    later?.state === "booked" ? "booked" : later || prepared ? "prepared" : "open";
  const suggestionOpen =
    x.suggestion && ["open", "snoozed", "prepared"].includes(x.suggestion.status);
  return {
    level,
    levelWords: level === "touch_base" ? "A touch-base" : "A call",
    when,
    why,
    aroundDate: x.meetingOn ? addDays(x.meetingOn, followUpOffset(when)) : null,
    minutes: level === "touch_base" ? 15 : 30,
    purpose: (why ? `Follow up: ${why}` : "Follow up on our last meeting").slice(0, 200),
    state,
    meetingId: later?.id ?? prepared ?? null,
    meetingAt: later?.at ?? null,
    suggestionId: suggestionOpen ? x.suggestion!.id : null,
    attachSessionId: state === "booked" ? null : later?.state === "prepared" ? later.id : prepared,
    formId: state === "booked" ? null : (x.suggestion?.formId ?? null),
  };
}

/** The meeting after this one: a booked call first, else one made and not booked, else one that already happened. */
export function laterMeetingOf(
  rows: Array<{
    id: string;
    status: string;
    scheduled_at: string | null;
    created_at: string;
    pt_session_id: string | null;
    auto_prepared?: boolean | null;
    suggestion_id?: string | null;
    coach_reviewed_at?: string | null;
  }>,
): LaterMeeting {
  const live = rows.filter(
    (r) =>
      r.status !== "cancelled" &&
      !(r.auto_prepared && r.suggestion_id && !r.coach_reviewed_at && r.status !== "done"),
  );
  const at = (r: (typeof live)[number]) => r.scheduled_at ?? r.created_at;
  const sorted = [...live].sort((a, b) => String(at(a)).localeCompare(String(at(b))));
  const booked = sorted.find(
    (r) =>
      (r.status === "ready" || r.status === "live" || r.status === "preparing") &&
      !!r.pt_session_id,
  );
  if (booked) return { id: booked.id, at: booked.scheduled_at, state: "booked" };
  const prepared = sorted.find(
    (r) => r.status === "ready" || r.status === "live" || r.status === "preparing",
  );
  if (prepared) return { id: prepared.id, at: prepared.scheduled_at, state: "prepared" };
  const done = sorted.find((r) => r.status === "done");
  return done ? { id: done.id, at: at(done), state: "done" } : null;
}

/* ------------------------------------------------------------------ */
/* After: the recap                                                    */

/**
 * The recap's first draft. With a presentation on file it reads what the
 * client was shown: every shown point on a slide that isn't hidden, filed by
 * the plan stage its talking point came from (a template can group stages on
 * one slide; a point the coach wrote goes by its slide's stage), in the words
 * on the slide, so the recap never says something the slides left out or
 * reworded. Without one it reads the plan (presentation.ts draftGamePlan).
 * Decisions and open commitments are the meeting's either way.
 */
export function recapDraft(x: {
  agenda: unknown;
  deck: unknown;
  decisions: string[];
  commitments: Array<{
    owner: "coach" | "athlete";
    text: string;
    status: string;
    confirmed?: boolean;
  }>;
}): GamePlan {
  const base = draftGamePlan(x.agenda, x.decisions, x.commitments);
  // a point the plan made private since the deck was last written never reaches the recap
  const raw = normalizeDeck(x.deck);
  const deck = raw ? followPlanPrivacy(raw, x.agenda, new Date().toISOString()) : null;
  if (!deck) return base;
  const stageOfPoint = new Map<string, string>();
  for (const sec of normalizeAgenda(x.agenda)?.sections ?? [])
    for (const p of sec.items) stageOfPoint.set(p.id, sec.key);
  const shown: Array<{ stage: string | null; text: string }> = [];
  for (const s of deck.slides) {
    if (s.hidden) continue;
    for (const b of s.bullets) {
      const text = b.text.trim();
      if (!b.share || !text || b.kind === "question") continue;
      shown.push({ stage: (b.pointId && stageOfPoint.get(b.pointId)) || s.stage || null, text });
    }
  }
  const of = (stage: string) => [
    ...new Set(shown.filter((b) => b.stage === stage).map((b) => b.text)),
  ];
  const open = x.commitments.filter((c) => c.status === "open" && c.confirmed !== false);
  const athleteDoes = open.filter((c) => c.owner === "athlete").map((c) => c.text);
  return {
    goingWell: of("recognize").slice(0, 3),
    improving: [...of("evaluate").slice(0, 1), ...of("coach").slice(0, 2)].slice(0, 3),
    agreed: base.agreed,
    athleteDoes: athleteDoes.length ? athleteDoes : of("execute").slice(0, 3),
    coachDoes: base.coachDoes,
    next: base.next,
  };
}
