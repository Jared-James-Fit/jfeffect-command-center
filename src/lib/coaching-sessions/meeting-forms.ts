/**
 * Forms linked to a meeting (pure, tested in src/test/meetings-forms.test.ts;
 * docs/COACHING_SESSIONS.md "Calls & Meetings"). A meeting (coaching_sessions)
 * carries its forms in coaching_session_forms: one sent from it, or answers
 * already on file (a submission or a weekly check-in) linked to it.
 *
 * A link's status is read from the link's own `sent_at`, never from the shared
 * nf_assignments row (one per client and form: a later send from anywhere
 * moves it). A one-off answer belongs to exactly one send: the newest send at
 * or before it came in (`ownerOf`), so two meetings never share one answer. A
 * form the athlete keeps updating (a meet checklist, the cue profile) is one
 * living copy: any meeting that asked for it before it was last updated reads
 * it.
 *
 * Forms are always optional. Nothing here blocks a booking or a meeting.
 */
import type { LibraryForm } from "@/lib/form-library";
import { isSetupSystemForm } from "@/lib/form-library";
import type { MeetingFormSummary } from "./deck";

/** A send and the answer can be stamped a moment apart: one minute's grace (form-response-status ASK_GRACE_MS). */
export const LINK_GRACE_MS = 60_000;

// Stable form ids (checked against their own modules in the test).
/** "Before our call" (questionnaire.ts PRE_CALL_FORM_ID). */
export const PRE_CALL_FORM = "c0a1e7e0-5a7e-4c0d-9f00-000000000e01";
/** Competition Calendar + Strategy (competition-plan.ts COMPETITION_FORM_ID). */
export const COMPETITION_PLAN_FORM = "c0a1e7e0-5a7e-4c0d-9f00-000000000c01";
/** Meet Day, Final Preparation Checklist (meet-checklist.ts MEET_CHECKLIST_FORM_ID). */
export const MEET_CHECKLIST_FORM = "c0a1e7e0-5a7e-4c0d-9f00-000000000d01";
/** Competition Cue Profile (20271201100000_competition_cue_profile.sql). */
export const CUE_PROFILE_FORM = "c0a1e7e0-5a7e-4c0d-9f00-000000000601";
/** Nutrition Update Request (nutrition-request.ts NUTRITION_REQUEST_FORM_ID). */
export const NUTRITION_UPDATE_FORM = "b7a1f0c2-5d3e-4c8a-9f21-6e0d4a1b2c3d";
/** Goals & Intake: their saved setup answers (never sent, only linked). */
export const GOALS_INTAKE_FORM = "a1e9fca0-6c31-4a00-9f00-000000000001";
/** Competition Setup: their saved competition onboarding (never sent, only linked). */
export const COMPETITION_SETUP_FORM = "a1e9fca0-6c31-4a00-9f00-000000000002";

/* ─────────────────────────── The meeting's form summary ─────────────────────────── */

/** One linked form as the deck and the meeting read it: the deck's own type (deck.ts), produced here. */
export type { MeetingFormSummary };

export type LinkStatus = "not_started" | "partial" | "submitted" | "reviewed" | "cancelled";

export const LINK_STATUS_WORDS: Record<LinkStatus, string> = {
  not_started: "Not started",
  partial: "In progress",
  submitted: "Submitted",
  reviewed: "Reviewed",
  cancelled: "Removed",
};

/** The link's row as stored (the fields the status reads). */
export type LinkRow = {
  id?: string;
  kind: "sent" | "prior" | string;
  source?: "native" | "checkin" | string;
  status: string;
  sent_at: string | null;
  submission_id?: string | null;
};

/** A submission (or, for a check-in link, the check-in) as the status reads it. */
export type LinkSubmission = {
  id: string;
  status: string;
  submitted_at?: string | null;
  reviewed_at?: string | null;
  answers_updated_at?: string | null;
  created_at?: string | null;
};

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);
const isSent = (s: Pick<LinkSubmission, "status">) => s.status !== "in_progress";
const isReviewed = (s: Pick<LinkSubmission, "status" | "reviewed_at">) => !!s.reviewed_at || s.status === "reviewed";

/** When an answer came in: a form they keep updating counts its latest change. */
export function answeredAt(s: LinkSubmission, keepsUpdating = false): string | null {
  const t = [s.submitted_at, keepsUpdating ? s.answers_updated_at : null].map(ms).filter(Number.isFinite);
  if (t.length) return new Date(Math.max(...t)).toISOString();
  return s.created_at ?? null;
}

/**
 * Where a link stands. `sub` is the answer resolved for this link (already
 * owned by it: resolveLinkSubmission), `draftTouchedAt` their draft's latest
 * change when one is owned by it. Read from the link's own sent_at.
 */
export function linkStatus(link: LinkRow, sub: LinkSubmission | null, draftTouchedAt: string | null, opts: { keepsUpdating?: boolean } = {}): LinkStatus {
  if (link.status === "cancelled") return "cancelled";
  if (link.kind === "prior") {
    if (!sub) return link.status === "reviewed" ? "reviewed" : "submitted";
    return isReviewed(sub) ? "reviewed" : "submitted";
  }
  const asked = ms(link.sent_at);
  const since = (iso: string | null | undefined) => !!iso && (!Number.isFinite(asked) || ms(iso) >= asked - LINK_GRACE_MS);
  if (sub && isSent(sub) && since(answeredAt(sub, opts.keepsUpdating))) return isReviewed(sub) ? "reviewed" : "submitted";
  if (since(draftTouchedAt)) return "partial";
  return "not_started";
}

/** The link's own words for the meeting's summary (a removed link isn't in it). */
export function summaryStatus(s: LinkStatus): MeetingFormSummary["status"] | null {
  return s === "cancelled" ? null : s;
}

/** What the stored row's status is for a status read on the server (the database trigger's words). */
export function storedStatusFor(s: LinkStatus): "sent" | "in_progress" | "submitted" | "reviewed" | "cancelled" {
  if (s === "not_started") return "sent";
  if (s === "partial") return "in_progress";
  return s;
}

/* ─────────────────────────── Which send an answer belongs to ─────────────────────────── */

export type FormSend = { key: string; sentAt: string | null };

/**
 * The send an answer belongs to: the newest one at or before it came in (one
 * minute's grace). Ties go to the first by key, so every reader agrees.
 */
export function ownerOf(at: string | null | undefined, sends: FormSend[]): string | null {
  const t = ms(at);
  if (!Number.isFinite(t)) return null;
  let best: FormSend | null = null;
  for (const s of sends) {
    const st = ms(s.sentAt);
    if (!Number.isFinite(st) || st > t + LINK_GRACE_MS) continue;
    if (!best || st > ms(best.sentAt) || (st === ms(best.sentAt) && s.key < best.key)) best = s;
  }
  return best?.key ?? null;
}

/**
 * The answer that's this link's: for a one-off form, the newest one whose
 * owner is this send; for a form they keep updating, the newest copy changed
 * since it was asked for. In progress drafts are never answers.
 */
export function resolveLinkSubmission<T extends LinkSubmission>(x: {
  linkKey: string;
  sentAt: string | null;
  sends: FormSend[];
  subs: T[];
  keepsUpdating?: boolean;
}): T | null {
  const sent = x.subs.filter(isSent);
  const at = (s: T) => answeredAt(s, x.keepsUpdating);
  const newestFirst = [...sent].sort((a, b) => ms(at(b)) - ms(at(a)));
  if (x.keepsUpdating) {
    const asked = ms(x.sentAt);
    return newestFirst.find((s) => !Number.isFinite(asked) || ms(at(s)) >= asked - LINK_GRACE_MS) ?? null;
  }
  return newestFirst.find((s) => ownerOf(s.submitted_at ?? s.created_at, x.sends) === x.linkKey) ?? null;
}

/** A draft's latest change, when it's this link's (the same owner rule as answers). */
export function resolveLinkDraft(x: {
  linkKey: string;
  sentAt: string | null;
  sends: FormSend[];
  drafts: Array<{ id: string; touchedAt: string | null }>;
  keepsUpdating?: boolean;
}): string | null {
  const newest = [...x.drafts].filter((d) => d.touchedAt).sort((a, b) => ms(b.touchedAt) - ms(a.touchedAt));
  for (const d of newest) {
    if (x.keepsUpdating) return d.touchedAt;
    if (ownerOf(d.touchedAt, x.sends) === x.linkKey) return d.touchedAt;
  }
  return null;
}

/* ─────────────────────────── What's still unanswered ─────────────────────────── */

export type QuestionLike = {
  id: string;
  label: string;
  required?: boolean | null;
  question_type?: string | null;
  order_index?: number | null;
};

const NOT_ANSWERABLE = new Set(["info", "file", "video"]);
const MAX_UNANSWERED = 6;

/**
 * The questions still open, in the form's order: a submitted form's required
 * ones left blank; an open form's required ones, else (nothing required) the
 * first few. Files, videos and headings never count.
 */
export function unansweredFor(questions: QuestionLike[], answered: Set<string>, status: LinkStatus): string[] {
  const live = [...questions]
    .filter((q) => !NOT_ANSWERABLE.has(String(q.question_type ?? "")))
    .sort((a, b) => (a.order_index ?? 9999) - (b.order_index ?? 9999));
  const required = live.filter((q) => q.required);
  const open = (qs: QuestionLike[]) => qs.filter((q) => !answered.has(q.id)).map((q) => q.label.trim()).filter(Boolean);
  if (status === "submitted" || status === "reviewed") return open(required).slice(0, MAX_UNANSWERED);
  if (status === "cancelled") return [];
  return open(required.length ? required : live).slice(0, MAX_UNANSWERED);
}

/* ─────────────────────────── Weekly check-ins ─────────────────────────── */

/** A weekly check-in's answers by their key, in the coach's words (messenger-checkin-card's labels). */
export const CHECKIN_ANSWER_LABELS: Record<string, string> = {
  week_rating: "Overall week",
  training_rating: "Training",
  nutrition_rating: "Nutrition",
  recovery_flags: "Recovery / issues",
  pain_details: "Pain / injury",
  digestion_symptoms: "Digestion",
  digestion_timing: "Digestion: when",
  digestion_severity: "Digestion: how bad",
  hunger_level: "Hunger",
  cardio_issue: "Cardio",
  water_issue: "Water",
  weight_making: "Making weight",
  tracking_accuracy: "Tracking",
  nutrition_barriers: "What got in the way",
  win: "Biggest win",
  help: "Help / changes",
  next_week_goal: "Next-week goal",
};

const RATING_KEYS = new Set(["week_rating", "training_rating", "nutrition_rating", "digestion_severity", "hunger_level"]);

/** A check-in's answers as label and text, in the check-in's order (unknown keys and internals left out). */
export function checkinAnswerRows(answers: unknown): Array<{ id: string; label: string; value: string }> {
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) return [];
  const a = answers as Record<string, unknown>;
  const out: Array<{ id: string; label: string; value: string }> = [];
  for (const [key, label] of Object.entries(CHECKIN_ANSWER_LABELS)) {
    const v = a[key];
    let text = "";
    if (Array.isArray(v)) text = v.map((x) => String(x ?? "").trim()).filter(Boolean).join(", ");
    else if (typeof v === "number") text = RATING_KEYS.has(key) ? `${v}/5` : String(v);
    else if (typeof v === "string") text = v.trim();
    if (text) out.push({ id: key, label, value: text.slice(0, 600) });
  }
  return out;
}

/* ─────────────────────────── What a meeting is for ─────────────────────────── */

export type MeetingPurpose =
  | "onboarding"
  | "progress_review"
  | "competition_prep"
  | "gameday"
  | "goal_setting"
  | "training_feedback"
  | "nutrition_review"
  | "general";

export const MEETING_PURPOSES: ReadonlyArray<{ key: MeetingPurpose; label: string }> = [
  { key: "onboarding", label: "Onboarding" },
  { key: "progress_review", label: "Progress review" },
  { key: "competition_prep", label: "Competition prep" },
  { key: "gameday", label: "Game day" },
  { key: "goal_setting", label: "Goal setting" },
  { key: "training_feedback", label: "Training feedback" },
  { key: "nutrition_review", label: "Nutrition review" },
  { key: "general", label: "General" },
];

const PURPOSE_KEYS = new Set(MEETING_PURPOSES.map((p) => p.key));

/** In order: the first rule whose words appear wins (game day before competition prep). */
const PURPOSE_WORDS: Array<[MeetingPurpose, RegExp]> = [
  ["onboarding", /\b(onboard\w*|welcome|kick[\s-]?off|intake|first (call|meeting|session)|getting started|new client)\b/],
  ["gameday", /\b(game[\s-]?day|meet[\s-]?day|handling|handle (her|him|them)|warm[\s-]?ups? at the meet|platform)\b/],
  ["competition_prep", /\b(competition|comp prep|meet|peak\w*|attempts?|nationals|provincials|weight class|taper)\b/],
  ["nutrition_review", /\b(nutrition|meal plan|meals?|macros?|diet|calories|food)\b/],
  ["goal_setting", /\b(goals?|goal[\s-]?setting|targets? for|what (you|they) want)\b/],
  ["training_feedback", /\b(technique|form check|training feedback|program feedback|lift review|video review|how training)\b/],
  ["progress_review", /\b(progress|review|check[\s-]?in|monthly|block|how (it'?s|things are) going|catch[\s-]?up)\b/],
];

/** What a meeting is for, read from its purpose words (a stored key wins). */
export function purposeOf(text: string | null | undefined): MeetingPurpose {
  const t = String(text ?? "").trim().toLowerCase();
  if (!t) return "general";
  const asKey = t.replace(/[\s-]+/g, "_");
  if (PURPOSE_KEYS.has(asKey as MeetingPurpose)) return asKey as MeetingPurpose;
  for (const [key, re] of PURPOSE_WORDS) if (re.test(t)) return key;
  return "general";
}

/* ─────────────────────────── Forms worth linking for a purpose ─────────────────────────── */

export type PurposeForm = Pick<LibraryForm, "id" | "title" | "form_type" | "category" | "archived"> & {
  settings?: Record<string, unknown> | null;
};

/** A form for the meeting: sent from it, or (a setup form) only linked from what they saved. */
export type PurposeSuggestion = { formId: string; reason: string; priorOnly?: boolean };

type Want = { pick: (forms: PurposeForm[]) => PurposeForm | undefined; reason: string; priorOnly?: boolean };

const byId = (id: string, type?: string) => (forms: PurposeForm[]) =>
  forms.find((f) => f.id === id) ?? (type ? forms.find((f) => f.form_type === type) : undefined);
const cueProfile = (forms: PurposeForm[]) =>
  forms.find((f) => f.id === CUE_PROFILE_FORM) ?? forms.find((f) => f.settings?.competition_cue_profile === true);
const inCategory = (category: string) => (forms: PurposeForm[]) =>
  [...forms]
    .filter((f) => (f.category ?? "").trim().toLowerCase() === category.toLowerCase() && !isSetupSystemForm(f) && f.id !== PRE_CALL_FORM)
    .sort((a, b) => a.title.localeCompare(b.title))[0];

const PRE_CALL: Want = { pick: byId(PRE_CALL_FORM, "pre_call"), reason: "A few quick questions so the call starts where they are" };

const WANTS: Record<MeetingPurpose, Want[]> = {
  onboarding: [
    { ...PRE_CALL, reason: "Quick questions so the first call starts where they are" },
    { pick: byId(GOALS_INTAKE_FORM, "setup_goals"), reason: "The goals and setup they gave when they joined", priorOnly: true },
    { pick: inCategory("Client Onboarding"), reason: "Your onboarding form" },
  ],
  progress_review: [{ ...PRE_CALL, reason: "How training, recovery and life are going" }],
  competition_prep: [
    { pick: byId(COMPETITION_PLAN_FORM, "competition_strategy"), reason: "Their meets and what they want from each" },
    { pick: cueProfile, reason: "How they like to be coached on the platform" },
    { pick: byId(COMPETITION_SETUP_FORM, "setup_competition"), reason: "What they told you about their meet when they set it up", priorOnly: true },
  ],
  gameday: [
    { pick: byId(MEET_CHECKLIST_FORM, "meet_checklist"), reason: "What's packed, entered and sorted for the day" },
    { pick: cueProfile, reason: "What to say on the platform, and when to stay quiet" },
  ],
  goal_setting: [
    { ...PRE_CALL, reason: "What they want from the call" },
    { pick: inCategory("Goal Setting"), reason: "Your goal setting form" },
    { pick: byId(GOALS_INTAKE_FORM, "setup_goals"), reason: "The goals they set when they joined", priorOnly: true },
  ],
  training_feedback: [
    { ...PRE_CALL, reason: "How training feels and anything that hurts" },
    { pick: inCategory("Training Feedback"), reason: "Your training feedback form" },
  ],
  nutrition_review: [
    { pick: byId(NUTRITION_UPDATE_FORM), reason: "Their meals, what's changed and what they'd like" },
    { pick: inCategory("Nutrition"), reason: "Your nutrition form" },
  ],
  general: [PRE_CALL],
};

/**
 * Forms worth linking to a meeting for what it's for, matched on stable ids,
 * then form type or category (never a title). Setup forms are offered only as
 * their saved answers (they can't be sent). Never sent by itself.
 */
export function formsForPurpose(purpose: string | null | undefined, forms: PurposeForm[]): PurposeSuggestion[] {
  const p = purposeOf(purpose);
  const live = forms.filter((f) => !f.archived);
  const out: PurposeSuggestion[] = [];
  const seen = new Set<string>();
  for (const w of WANTS[p]) {
    const f = w.pick(live);
    if (!f || seen.has(f.id)) continue;
    // a setup form can only ever be linked from what they saved
    const priorOnly = w.priorOnly || isSetupSystemForm(f) || undefined;
    seen.add(f.id);
    out.push(priorOnly ? { formId: f.id, reason: w.reason, priorOnly: true } : { formId: f.id, reason: w.reason });
  }
  return out;
}

/** A form that can't be sent from a meeting (a setup form, filled in through account setup). */
export function sendableFromMeeting(f: Pick<LibraryForm, "form_type" | "archived"> & { settings?: Record<string, unknown> | null }): boolean {
  if (f.archived || isSetupSystemForm(f)) return false;
  // a lift request needs its competition: sent from the competition's own tools
  if (f.settings?.lift_request === true) return false;
  return true;
}

/** How fresh an earlier answer must be to be offered instead of asking again. */
export const PRIOR_FRESH_DAYS: Record<string, number> = { [NUTRITION_UPDATE_FORM]: 21, default: 14 };

/** Offer their recent answers instead of a new send when they sent this form lately. */
export function preferPrior(formId: string, lastAnsweredAt: string | null | undefined, now: Date): boolean {
  const t = ms(lastAnsweredAt);
  if (!Number.isFinite(t)) return false;
  const days = PRIOR_FRESH_DAYS[formId] ?? PRIOR_FRESH_DAYS.default;
  return now.getTime() - t <= days * 86_400_000;
}
