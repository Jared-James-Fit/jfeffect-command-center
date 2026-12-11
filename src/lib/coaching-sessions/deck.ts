/**
 * A meeting's presentation (Dec 2 2026; pure, tested in meetings-deck.test.ts):
 * the slides the coach shows on the shared screen, stored on the meeting
 * (coaching_sessions.deck) once the coach edits them, else worked out from the
 * plan every time it's read.
 *
 *  - buildDeck: the slides for a plan, in code (no model, no invented facts):
 *    a title, a slide per stage of the plan that has something in it (its
 *    talking points as bullets, each still tied to its point), the client's
 *    form answers (kept off the shared screen until the coach shows them) and
 *    what's still unanswered as questions, and a closing slide. Templates only
 *    choose which stages get a slide, their titles, layouts and pictures.
 *  - mergeDeck: a refreshed plan merged into the deck on file. Nothing the coach
 *    touched is ever changed by it: their slides, Cleo's accepted slides, hidden
 *    slides and the order stay; a generated slide the coach edited gets an
 *    update to review ("updates available") instead of being changed; an
 *    untouched generated slide follows its points.
 *  - applyDeckOp: one edit from the editor, applied to the deck on file
 *    (the server) or on screen (the editor, at once), the same way.
 *  - athleteDeck: what the shared screen may show, and nothing else: never a
 *    hidden slide, the coach's notes, a bullet or block that isn't shown,
 *    Cleo's drafts or updates waiting for review.
 */
import { numbersIn, ungroundedNumbers } from "@/lib/competition/grounding";
import { normalizeAgenda, SECTION_KEYS, type Agenda, type SectionKey, type TalkingPoint } from "./prepare";
import { SECTION_PROMPTS } from "./presentation";
import { buildPresenterScript, slideText, type ScriptSlide } from "./script";
import type { VisualKind } from "./visuals";

/* ------------------------------------------------------------------ */
/* Types                                                               */

export type SlideLayout = "title" | "points" | "split" | "questions" | "actions" | "data" | "quote" | "section" | "closing";
export const SLIDE_LAYOUTS: SlideLayout[] = ["title", "points", "split", "data", "actions", "questions", "quote", "section", "closing"];
export const LAYOUT_WORDS: Record<SlideLayout, { label: string; hint: string }> = {
  title: { label: "Title", hint: "A big title and one line" },
  points: { label: "Points", hint: "A title and a few points" },
  split: { label: "Split", hint: "Points beside a picture" },
  data: { label: "Data", hint: "Their numbers first, points under them" },
  actions: { label: "Actions", hint: "What each of you does next" },
  questions: { label: "Questions", hint: "Questions to talk through" },
  quote: { label: "Quote", hint: "One line, large" },
  section: { label: "Section", hint: "A divider between parts" },
  closing: { label: "Closing", hint: "Where you're headed" },
};

export type BulletKind = "statement" | "question" | "action";
export type BulletSource = "record" | "athlete" | "coach" | "cleo" | "form" | "read";
export type DeckBullet = {
  id: string;
  text: string;
  kind: BulletKind;
  /** shown on the shared screen */
  share: boolean;
  /** the plan's talking point it came from */
  pointId?: string;
  source?: BulletSource;
  basis?: string;
  /** the coach changed it (its words, kind or whether it's shown): a refresh leaves it */
  edited?: boolean;
  /**
   * Whether the plan showed each talking point this bullet was made from, as
   * last read (by point id), kept only where it can't be told from `pointId`
   * and `share` alone: a bullet the coach showed or hid against the plan, and
   * Cleo's bullets (made from several points). A point the plan hides from then
   * on (or no longer has) takes the bullet off the shared screen at once,
   * edited or not (followPlanPrivacy); the coach can show it again.
   */
  planShare?: Record<string, boolean>;
};

export type DeckBlock =
  | { id: string; kind: "visual"; visual: VisualKind; share: boolean }
  | { id: string; kind: "form_answer"; formId: string; questionId: string; label: string; share: boolean }
  | { id: string; kind: "stat"; label: string; value: string; note?: string | null; share: boolean }
  | { id: string; kind: "image"; url: string; caption?: string | null; share: boolean }
  | { id: string; kind: "video"; url: string; caption?: string | null; share: boolean }
  | { id: string; kind: "decisions"; share: boolean }
  | { id: string; kind: "commitments"; owner: "coach" | "athlete"; share: boolean };
export type DeckBlockKind = DeckBlock["kind"];

export type DeckSlideSource = "generated" | "template" | "coach" | "cleo";
/** What the coach changed on a slide (a refresh never changes these). */
export type SlideField = "title" | "subtitle" | "layout" | "bullets" | "blocks" | "notes" | "minutes";
export type CleoDraft = { title: string; subtitle?: string | null; bullets: { text: string; kind: string }[]; notes?: string | null };

export type DeckSlide = {
  id: string;
  layout: SlideLayout;
  stage?: SectionKey | "title" | "closing" | null;
  title: string;
  subtitle?: string | null;
  bullets: DeckBullet[];
  blocks: DeckBlock[];
  /** speaker notes: the coach's only, never on the shared screen */
  notes: string;
  hidden: boolean;
  source: DeckSlideSource;
  edited: string[];
  minutes?: number | null;
  addedAt?: string | null;
  cleo?: { draft: CleoDraft; at: string } | null;
  /** generated bullets and blocks the coach took off (a refresh never brings them back) */
  dropped?: string[];
  /** the fingerprint of an update the coach dismissed (it isn't offered again) */
  ignore?: string | null;
};

export type DeckUpdate = { slideId: string; reason: string; at: string; next: DeckSlide };

export type DeckTemplateKey =
  | "check_in"
  | "progress_review"
  | "competition_prep"
  | "gameday"
  | "onboarding"
  | "program_review"
  | "nutrition_review"
  | "blank";

export type Deck = {
  v: 1;
  template: DeckTemplateKey;
  title: string;
  slides: DeckSlide[];
  /** the plan, forms and event the generated slides were made from (a change means merge again) */
  agendaHash?: string | null;
  updatedAt: string;
  /** updates to generated slides the coach edited, waiting for their review */
  pending?: DeckUpdate[];
  /** the coach named the deck: a template switch keeps the name */
  titleEdited?: boolean;
};

/** A form linked to the meeting, as the deck reads it (meeting-forms, Track B, produces it). */
export type MeetingFormSummary = {
  linkId: string;
  formId: string | null;
  title: string;
  status: "not_started" | "partial" | "submitted" | "reviewed";
  required: boolean;
  answers: { id: string; label: string; value: string }[];
  unanswered: string[];
  submittedAt: string | null;
};

/** What the deck knows about the meeting's event (a meet, a dated goal). */
export type DeckEvent = {
  title?: string | null;
  kind?: string | null;
  date?: string | null;
  daysOut?: number | null;
  phase?: string | null;
  weightClass?: string | null;
} | null;

/* ------------------------------------------------------------------ */
/* Limits and small helpers                                            */

export const DECK_LIMITS = {
  slides: 40,
  bullets: 20,
  blocks: 8,
  title: 140,
  subtitle: 240,
  bullet: 400,
  notes: 4000,
  deckTitle: 120,
  statLabel: 60,
  statValue: 40,
  statNote: 140,
  url: 600,
  caption: 200,
} as const;

/** How many plan points a generated slide carries. */
const GENERATED_BULLETS = 8;

const CONTENT_FIELDS: ReadonlySet<string> = new Set(["title", "subtitle", "layout", "bullets", "blocks"]);
const VISUALS: ReadonlySet<string> = new Set(["countdown", "records", "training", "bodyweight"]);

const oneLine = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const multiLine = (v: unknown, max: number) =>
  typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max) : "";
const lowerFirst = (t: string) => (t && /^[A-Z][a-z]/.test(t) ? t[0]!.toLowerCase() + t.slice(1) : t);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** An https link, or null (never javascript:, data: or plain http). */
export function safeUrl(v: unknown): string | null {
  const s = oneLine(v, DECK_LIMITS.url);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** JSON with sorted keys, so a deck read back from Postgres (jsonb reorders keys) compares equal. */
export function stableJson(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => stableJson(x)).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(",")}}`;
}

/** A short fingerprint (FNV-1a, 32 bits) of any value. */
export function hashOf(v: unknown): string {
  const s = typeof v === "string" ? v : stableJson(v);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

const withoutRecord = ({ planShare: _record, ...b }: DeckBullet) => b;
const content = (s: DeckSlide) => ({ title: s.title, subtitle: s.subtitle ?? null, layout: s.layout, bullets: s.bullets.map(withoutRecord), blocks: s.blocks });
const sameContent = (a: DeckSlide, b: DeckSlide) => stableJson(content(a)) === stableJson(content(b));
const fingerprint = (s: DeckSlide) => hashOf(content(s));

/** A bullet that came from the plan or the client's forms and that the coach hasn't touched. */
const generatedBullet = (b: DeckBullet) => !b.edited && /^(pt|fa|ask):/.test(b.id);
const generatedBlock = (b: DeckBlock) => b.id.startsWith("g:");

/** The coach changed what the slide says (its words, layout, bullets or pictures). */
export function contentTouched(s: DeckSlide): boolean {
  return s.edited.some((f) => CONTENT_FIELDS.has(f)) || s.bullets.some((b) => b.edited) || (s.dropped?.length ?? 0) > 0;
}

/** A generated slide nobody touched (a template switch may replace it, a refresh updates it). */
export function untouchedGenerated(s: DeckSlide): boolean {
  return (s.source === "generated" || s.source === "template") && !s.hidden && !contentTouched(s) && !s.edited.length;
}

const withEdited = (s: DeckSlide, ...fields: SlideField[]): string[] => [...new Set([...s.edited, ...fields])];

/** One way to write a slide (its optional parts left out when empty), so two copies compare equal. */
function tidy(s: DeckSlide): DeckSlide {
  const out: DeckSlide = { ...s };
  if (!out.cleo) delete out.cleo;
  if (!out.addedAt) delete out.addedAt;
  if (!out.ignore) delete out.ignore;
  if (!out.dropped?.length) delete out.dropped;
  return out;
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */

type StageSpec = {
  stage: SectionKey;
  title: string;
  prompt: string;
  layout: SlideLayout;
  visuals?: VisualKind[];
  decisions?: boolean;
  commitments?: boolean;
};
type TemplateSpec = {
  title: string;
  description: string;
  /** the deck's own name ("Check-in with Marc") */
  deckTitle: string;
  /** the title slide's title when there's no event */
  opening: string;
  stages: StageSpec[];
  closing: { title: string } | null;
  forms: boolean;
};

const P = SECTION_PROMPTS;

const TEMPLATES: Record<DeckTemplateKey, TemplateSpec> = {
  check_in: {
    title: "Check-in",
    description: "Catching up, what's going well, what you see, what you recommend and their plan.",
    deckTitle: "Check-in",
    opening: "Our check-in",
    forms: true,
    stages: [
      { stage: "connect", title: "Catching up", prompt: P.connect, layout: "points" },
      { stage: "recognize", title: "What's going well", prompt: P.recognize, layout: "points", visuals: ["records"] },
      { stage: "evaluate", title: "What I'm seeing", prompt: P.evaluate, layout: "data", visuals: ["training"] },
      { stage: "coach", title: "My recommendations", prompt: P.coach, layout: "points" },
      { stage: "execute", title: "Your plan", prompt: P.execute, layout: "actions", decisions: true, commitments: true },
    ],
    closing: { title: "Where we're headed" },
  },
  progress_review: {
    title: "Progress review",
    description: "Their wins and numbers first, then what's next.",
    deckTitle: "Progress review",
    opening: "Your progress",
    forms: true,
    stages: [
      { stage: "recognize", title: "What's going well", prompt: P.recognize, layout: "data", visuals: ["records", "training"] },
      { stage: "evaluate", title: "Your progress", prompt: P.evaluate, layout: "points" },
      { stage: "coach", title: "What I recommend", prompt: P.coach, layout: "points" },
      { stage: "execute", title: "Your plan", prompt: P.execute, layout: "actions", decisions: true, commitments: true },
    ],
    closing: { title: "Where we're headed" },
  },
  competition_prep: {
    title: "Competition prep",
    description: "The countdown, where they are, the plan to the meet and their part.",
    deckTitle: "Meet prep",
    opening: "Meet prep",
    forms: true,
    stages: [
      { stage: "evaluate", title: "Where you are", prompt: P.evaluate, layout: "data", visuals: ["training", "bodyweight"] },
      { stage: "recognize", title: "What's working", prompt: P.recognize, layout: "points", visuals: ["records"] },
      { stage: "coach", title: "The plan to the meet", prompt: P.coach, layout: "points" },
      { stage: "execute", title: "Your part", prompt: P.execute, layout: "actions", decisions: true, commitments: true },
    ],
    closing: { title: "Where we're headed" },
  },
  gameday: {
    title: "Meet day",
    description: "Short and calm: the plan for the day and their part.",
    deckTitle: "Meet day plan",
    opening: "Meet day",
    forms: false,
    stages: [
      { stage: "coach", title: "The game plan", prompt: P.coach, layout: "points" },
      { stage: "execute", title: "On the day", prompt: P.execute, layout: "actions", decisions: true, commitments: true },
    ],
    closing: { title: "Final words" },
  },
  onboarding: {
    title: "Onboarding",
    description: "Getting to know them, where they're starting and the first steps.",
    deckTitle: "Welcome",
    opening: "Welcome to coaching",
    forms: true,
    stages: [
      { stage: "connect", title: "Getting to know you", prompt: P.connect, layout: "points" },
      { stage: "evaluate", title: "Where you're starting", prompt: P.evaluate, layout: "points" },
      { stage: "coach", title: "How we'll work", prompt: P.coach, layout: "points" },
      { stage: "execute", title: "First steps", prompt: P.execute, layout: "actions", commitments: true },
    ],
    closing: { title: "What's next" },
  },
  program_review: {
    title: "Program review",
    description: "What the last block did and what the next one is for.",
    deckTitle: "Program review",
    opening: "Your program",
    forms: true,
    stages: [
      { stage: "recognize", title: "What the last block built", prompt: P.recognize, layout: "data", visuals: ["records", "training"] },
      { stage: "evaluate", title: "What I'm seeing", prompt: P.evaluate, layout: "points" },
      { stage: "coach", title: "The next block", prompt: P.coach, layout: "points" },
      { stage: "execute", title: "Your part", prompt: P.execute, layout: "actions", decisions: true, commitments: true },
    ],
    closing: { title: "Where we're headed" },
  },
  nutrition_review: {
    title: "Nutrition review",
    description: "What's working, where things stand and the changes.",
    deckTitle: "Nutrition review",
    opening: "Your nutrition",
    forms: true,
    stages: [
      { stage: "recognize", title: "What's working", prompt: P.recognize, layout: "points" },
      { stage: "evaluate", title: "Where things stand", prompt: P.evaluate, layout: "data", visuals: ["bodyweight"] },
      { stage: "coach", title: "Changes I recommend", prompt: P.coach, layout: "points" },
      { stage: "execute", title: "Your plan", prompt: P.execute, layout: "actions", decisions: true, commitments: true },
    ],
    closing: { title: "Where we're headed" },
  },
  blank: {
    title: "Blank",
    description: "Just a title slide. Build the rest yourself.",
    deckTitle: "Presentation",
    opening: "Our meeting",
    forms: false,
    stages: [],
    closing: null,
  },
};

export const DECK_TEMPLATE_KEYS: DeckTemplateKey[] = [
  "check_in",
  "progress_review",
  "competition_prep",
  "gameday",
  "onboarding",
  "program_review",
  "nutrition_review",
  "blank",
];

export const DECK_TEMPLATES: Record<DeckTemplateKey, { title: string; description: string }> = Object.fromEntries(
  DECK_TEMPLATE_KEYS.map((k) => [k, { title: TEMPLATES[k].title, description: TEMPLATES[k].description }]),
) as Record<DeckTemplateKey, { title: string; description: string }>;

const isTemplateKey = (v: unknown): v is DeckTemplateKey => typeof v === "string" && (DECK_TEMPLATE_KEYS as string[]).includes(v);

/** The template that fits a meeting's purpose (a Track B purpose key or the coach's own words), else its event. */
export function templateForPurpose(purpose: string | null | undefined, eventKind?: string | null): DeckTemplateKey {
  const p = String(purpose ?? "").toLowerCase().trim();
  const KEYS: Record<string, DeckTemplateKey> = {
    onboarding: "onboarding",
    progress_review: "progress_review",
    competition_prep: "competition_prep",
    gameday: "gameday",
    goal_setting: "progress_review",
    training_feedback: "program_review",
    nutrition_review: "nutrition_review",
    general: "check_in",
    check_in: "check_in",
    program_review: "program_review",
    blank: "blank",
  };
  if (KEYS[p]) return KEYS[p];
  if (/\b(game ?day|meet day|on the day)\b/.test(p)) return "gameday";
  if (/\b(meet|comp|competition|peak\w*|attempts?|openers?|platform)\b/.test(p)) return "competition_prep";
  if (/\b(onboard\w*|welcome|intake|kick ?off|getting started|first call|new client)\b/.test(p)) return "onboarding";
  if (/\b(nutrition|diet|macros?|meals?|calories?|food)\b/.test(p)) return "nutrition_review";
  if (/\b(program\w*|block|next block|training (review|feedback))\b/.test(p)) return "program_review";
  if (/\b(progress|review|goals?|results?)\b/.test(p)) return "progress_review";
  if (eventKind === "competition") return "competition_prep";
  return "check_in";
}

/* ------------------------------------------------------------------ */
/* Building the deck from the plan                                     */

const SOURCE_OF: Record<string, BulletSource> = { record: "record", history: "record", athlete: "athlete", coach: "coach", read: "read" };

function bulletOf(p: TalkingPoint): DeckBullet {
  return {
    id: `pt:${p.id}`,
    text: oneLine(p.text, DECK_LIMITS.bullet),
    kind: p.kind === "question" || p.kind === "action" ? p.kind : "statement",
    share: !!p.share,
    pointId: p.id,
    source: p.custom ? "coach" : (SOURCE_OF[p.source] ?? "record"),
    basis: p.basis,
  };
}

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "q";
const formKey = (f: MeetingFormSummary) => f.formId ?? f.linkId;

function emptySlide(over: Partial<DeckSlide> & { id: string; layout: SlideLayout; title: string }): DeckSlide {
  return {
    stage: null,
    subtitle: null,
    bullets: [],
    blocks: [],
    notes: "",
    hidden: false,
    source: "generated",
    edited: [],
    minutes: null,
    ...over,
  };
}

/** The title slide's line when there's no objective it can show. */
const openingLine = (minutes: number | null | undefined) =>
  minutes ? `${minutes} minutes on what's working, what's next and your plan.` : "What's working, what's next and your plan.";

const visualBlock = (slideId: string, visual: VisualKind): DeckBlock => ({ id: `g:${slideId}:visual:${visual}`, kind: "visual", visual, share: true });

/** The inputs a deck is made from, as one fingerprint (a change means it's merged again). */
export function deckInputsHash(x: { agenda: unknown; forms?: MeetingFormSummary[] | null; event?: DeckEvent; firstName?: string | null; template: DeckTemplateKey }): string {
  const a = normalizeAgenda(x.agenda);
  return hashOf({
    a: a
      ? {
          o: a.objectivePrivate ? null : a.objective,
          n: a.nextObjective,
          m: a.minutes,
          ...(a.guide ? { guide: a.guide } : {}),
          s: a.sections.map((s) => ({ k: s.key, m: s.minutes, i: s.items.map((i) => [i.id, i.text, i.kind, i.share, i.status, i.source, i.custom ?? false, i.cleoSay ?? null, i.say ?? null, i.edited ?? false]) })),
        }
      : null,
    f: (x.forms ?? []).map((f) => [formKey(f), f.status, f.required, f.answers, f.unanswered]),
    e: x.event ? [x.event.title ?? null, x.event.kind ?? null, x.event.daysOut ?? null, x.event.phase ?? null, x.event.weightClass ?? null] : null,
    n: x.firstName ?? null,
    t: x.template,
  });
}

export type BuildDeckOpts = {
  template?: DeckTemplateKey | null;
  firstName?: string | null;
  event?: DeckEvent;
  forms?: MeetingFormSummary[] | null;
  now: string;
  /** the meeting's purpose, for the template when none is given */
  purpose?: string | null;
};

/**
 * The slides for a plan, in code (deterministic: the same plan gives the same
 * slides with the same ids). Every bullet is a talking point (still tied to it)
 * or one of the client's own answers; a slide with nothing in it isn't made.
 */
export function buildDeck(raw: Agenda | null | undefined | unknown, opts: BuildDeckOpts): Deck {
  const agenda = normalizeAgenda(raw);
  const template = opts.template && isTemplateKey(opts.template) ? opts.template : templateForPurpose(opts.purpose ?? null, opts.event?.kind ?? null);
  const spec = TEMPLATES[template];
  const first = opts.firstName?.trim() || null;
  const event = opts.event ?? null;
  const daysOut = event?.daysOut;
  const minutes = agenda?.minutes ?? null;

  // the coach's notes for each stage: the same script the script window speaks from
  const script = agenda
    ? buildPresenterScript({ agenda, firstName: first, eventTitle: event?.title ?? null, daysOut: daysOut ?? null, phase: event?.phase ?? null })
    : [];
  const notesFor = (key: ScriptSlide["key"]) => {
    if (key !== "title" && agenda?.guide?.[key]) {
      const privatePoints = agenda.sections.find((s) => s.key === key)?.items
        .filter((p) => !p.share && p.status !== "skipped").map((p) => p.text) ?? [];
      return multiLine([agenda.guide[key], ...privatePoints].join("\n\n"), DECK_LIMITS.notes);
    }
    const s = script.find((x) => x.key === key);
    return s ? multiLine(slideText(s), DECK_LIMITS.notes) : "";
  };

  const slides: DeckSlide[] = [];

  // the title: the event, the objective (never the coach's private priority)
  const objective = agenda && !agenda.objectivePrivate && agenda.objective?.trim() ? agenda.objective.trim() : null;
  const subtitle = objective
    ? first
      ? `${first}, ${lowerFirst(objective)}`
      : objective
    : agenda?.guide ? [first, minutes ? `${minutes} min` : null].filter(Boolean).join(" · ") : openingLine(minutes);
  slides.push(
    emptySlide({
      id: "title",
      layout: "title",
      stage: "title",
      title: oneLine(event?.title || spec.opening, DECK_LIMITS.title),
      subtitle: oneLine(subtitle, DECK_LIMITS.subtitle),
      blocks: daysOut != null && daysOut >= 0 && daysOut <= 120 && event?.title ? [visualBlock("title", "countdown")] : [],
      notes: notesFor("title"),
      minutes: 1,
    }),
  );

  const stages = agenda?.guide && template !== "blank"
    ? agenda.sections.map(({ key, title }): StageSpec =>
        spec.stages.find((s) => s.stage === key)
        ?? { stage: key, title: key === "align" ? "Next steps" : title, layout: "points", prompt: "" },
      )
    : spec.stages;
  for (const st of stages) {
    const sec = agenda?.sections.find((s) => s.key === st.stage);
    const items = (sec?.items ?? []).filter((i) => i.status !== "skipped" && i.text.trim());
    if (!items.length && !agenda?.guide?.[st.stage]) continue;
    const id = `s-${st.stage}`;
    const blocks: DeckBlock[] = [];
    const slots = items.filter((p) => p.share && p.source === "record").map((p) => p.slot ?? "");
    const visuals: VisualKind[] = agenda?.guide ? [
      ...(slots.some((slot) => /^pr[:\-]/.test(slot)) ? ["records" as const] : []),
      ...(slots.some((slot) => /^(training|program)/.test(slot)) ? ["training" as const] : []),
      ...(slots.some((slot) => /^(bw-|comp-class)/.test(slot)) ? ["bodyweight" as const] : []),
    ] : st.visuals ?? [];
    for (const v of visuals) {
      if (!agenda?.guide && v === "bodyweight" && !(event?.weightClass || template === "nutrition_review")) continue;
      blocks.push(visualBlock(id, v));
    }
    if (st.decisions && !agenda?.guide) blocks.push({ id: `g:${id}:decisions`, kind: "decisions", share: true });
    if (st.commitments && !agenda?.guide) blocks.push({ id: `g:${id}:commitments:athlete`, kind: "commitments", owner: "athlete", share: true });
    const notes = notesFor(st.stage);
    if (agenda?.guide && st.stage !== "align" && !items.some((p) => p.share) && blocks.length === 0) {
      const previous = slides[slides.length - 1]!;
      previous.notes = multiLine([previous.notes, notes].filter(Boolean).join("\n\n"), DECK_LIMITS.notes);
      previous.minutes = (previous.minutes ?? 0) + (sec?.minutes ?? 0);
      continue;
    }
    slides.push(
      emptySlide({
        id,
        layout: st.layout,
        stage: st.stage,
        title: st.title,
        subtitle: agenda?.guide ? st.stage === "align" ? "What will you do next, and when?" : null : st.prompt,
        bullets: items.slice(0, GENERATED_BULLETS).map(bulletOf),
        blocks,
        notes,
        minutes: sec?.minutes ?? null,
      }),
    );
  }

  // the client's own answers: on the deck for the coach, off the shared screen until shown
  if (spec.forms && opts.forms?.length) {
    const answered = opts.forms.filter((f) => f.status !== "not_started" && f.answers.length);
    const answers: DeckBullet[] = [];
    for (const f of answered)
      for (const a of f.answers) {
        const text = oneLine(`${oneLine(a.label, 160)}: ${oneLine(a.value, 300)}`, DECK_LIMITS.bullet);
        if (!a.value?.trim()) continue;
        answers.push({ id: `fa:${formKey(f)}:${slug(a.id)}`, text, kind: "statement", share: false, source: "form", basis: "reported" });
      }
    const asks: DeckBullet[] = [];
    const seen = new Set<string>();
    for (const f of [...opts.forms].sort((a, b) => Number(b.required) - Number(a.required)))
      for (const q of f.unanswered) {
        const t = oneLine(q, 300);
        if (!t || seen.has(t.toLowerCase())) continue;
        seen.add(t.toLowerCase());
        asks.push({ id: `ask:${formKey(f)}:${slug(t)}`, text: /[?]$/.test(t) ? t : `${t.replace(/[.!:]$/, "")}?`, kind: "question", share: false, source: "form" });
      }
    const extra: DeckSlide[] = [];
    if (answers.length)
      extra.push(
        emptySlide({
          id: "forms",
          layout: "points",
          title: "Your questions and concerns",
          subtitle: "From what you sent before our call.",
          bullets: answers.slice(0, 10),
          notes: "Their answers, in their words. Each one stays off the shared screen until you show it.",
        }),
      );
    if (asks.length)
      extra.push(
        emptySlide({
          id: "forms-ask",
          layout: "questions",
          title: "Still to cover",
          subtitle: "A few things I'd like to hear from you.",
          bullets: asks.slice(0, 6),
          notes: "Questions their forms left unanswered. Ask them here, or show the ones you want on screen.",
        }),
      );
    if (extra.length) {
      const at = slides.findIndex((s) => s.id === "s-connect");
      slides.splice(at >= 0 ? at + 1 : 1, 0, ...extra);
    }
  }

  // the close: where they're headed (only when the plan says something)
  if (spec.closing && !agenda?.guide) {
    const align = agenda?.sections.find((s) => s.key === "align");
    const items = (align?.items ?? []).filter((i) => i.status !== "skipped" && i.text.trim());
    const next = agenda?.nextObjective?.trim() || null;
    if (items.length || next)
      slides.push(
        emptySlide({
          id: "closing",
          layout: "closing",
          stage: "closing",
          title: spec.closing.title,
          subtitle: next ? oneLine(next, DECK_LIMITS.subtitle) : null,
          bullets: items.slice(0, GENERATED_BULLETS).map(bulletOf),
          notes: notesFor("align"),
          minutes: align?.minutes ?? null,
        }),
      );
  }

  return {
    v: 1,
    template,
    title: oneLine(event?.title || (first ? `${spec.deckTitle} with ${first}` : spec.deckTitle), DECK_LIMITS.deckTitle),
    slides,
    agendaHash: deckInputsHash({ agenda, forms: opts.forms ?? null, event, firstName: first, template }),
    updatedAt: opts.now,
  };
}

/* ------------------------------------------------------------------ */
/* Merging a refreshed plan into the deck on file                      */

function mergeBullets(cur: DeckBullet[], fresh: DeckBullet[], dropped: ReadonlySet<string>): DeckBullet[] {
  const freshById = new Map(fresh.map((b) => [b.id, b]));
  const out: DeckBullet[] = [];
  for (const b of cur) {
    if (!generatedBullet(b)) out.push(b);
    else {
      const f = freshById.get(b.id);
      if (f) out.push(f);
    }
  }
  const have = new Set(out.map((b) => b.id));
  for (const f of fresh) if (!have.has(f.id) && !dropped.has(f.id)) out.push(f);
  return out.slice(0, DECK_LIMITS.bullets);
}

function mergeBlocks(cur: DeckBlock[], fresh: DeckBlock[], dropped: ReadonlySet<string>): DeckBlock[] {
  const freshIds = new Set(fresh.map((b) => b.id));
  const out = cur.filter((b) => !generatedBlock(b) || freshIds.has(b.id));
  const have = new Set(out.map((b) => b.id));
  for (const f of fresh) if (!have.has(f.id) && !dropped.has(f.id)) out.push(f);
  return out.slice(0, DECK_LIMITS.blocks);
}

/** What a slide the coach touched would look like with the plan's new version, keeping every edit. */
function propose(cur: DeckSlide, fresh: DeckSlide): DeckSlide {
  const e = new Set(cur.edited);
  const dropped = new Set(cur.dropped ?? []);
  const bulletsTouched = e.has("bullets") || cur.bullets.some((b) => b.edited) || cur.bullets.some((b) => !/^(pt|fa|ask):/.test(b.id)) || dropped.size > 0;
  const blocksTouched = e.has("blocks") || cur.blocks.some((b) => !generatedBlock(b)) || dropped.size > 0;
  return tidy({
    ...cur,
    stage: fresh.stage ?? cur.stage ?? null,
    title: e.has("title") ? cur.title : fresh.title,
    subtitle: e.has("subtitle") ? (cur.subtitle ?? null) : (fresh.subtitle ?? null),
    layout: e.has("layout") ? cur.layout : fresh.layout,
    bullets: bulletsTouched ? mergeBullets(cur.bullets, fresh.bullets, dropped) : fresh.bullets,
    blocks: blocksTouched ? mergeBlocks(cur.blocks, fresh.blocks, dropped) : fresh.blocks,
  });
}

/** What an update would change, in a line ("2 new points · 1 updated"). */
export function describeUpdate(cur: DeckSlide, next: DeckSlide): string {
  const curById = new Map(cur.bullets.map((b) => [b.id, b]));
  const nextIds = new Set(next.bullets.map((b) => b.id));
  const added = next.bullets.filter((b) => !curById.has(b.id)).length;
  const updated = next.bullets.filter((b) => curById.has(b.id) && curById.get(b.id)!.text !== b.text).length;
  const removed = cur.bullets.filter((b) => !nextIds.has(b.id)).length;
  const parts: string[] = [];
  if (added) parts.push(plural(added, "new point"));
  if (updated) parts.push(`${updated} updated`);
  if (removed) parts.push(`${removed} no longer on file`);
  if (cur.title !== next.title || (cur.subtitle ?? null) !== (next.subtitle ?? null)) parts.push("new wording");
  if (cur.layout !== next.layout) parts.push("new layout");
  if (stableJson(cur.blocks) !== stableJson(next.blocks)) parts.push("pictures changed");
  return parts.join(" · ") || "Updated from the plan";
}

/**
 * A refreshed plan (a new buildDeck) merged into the deck on file. The coach's
 * slides, Cleo's accepted slides, hidden slides and the order stay as they
 * are; a generated slide the coach never touched follows the plan (notes and
 * minutes they didn't set follow too); one they touched keeps every edit and
 * gets an update to review instead; a new slide goes where the plan puts it.
 */
export function mergeDeck(prev: Deck | null, next: Deck, now: string): { deck: Deck; changes: string[] } {
  if (!prev) return { deck: { ...next, updatedAt: now, slides: next.slides.map((s) => ({ ...s, addedAt: s.addedAt ?? now })) }, changes: [] };
  const nextById = new Map(next.slides.map((s) => [s.id, s]));
  const prevIds = new Set(prev.slides.map((s) => s.id));
  const pending = new Map((prev.pending ?? []).map((u) => [u.slideId, u]));
  const changes: string[] = [];
  const out: DeckSlide[] = [];

  for (const cur of prev.slides) {
    if (cur.source === "coach" || cur.source === "cleo") {
      out.push(cur);
      continue;
    }
    const fresh = nextById.get(cur.id);
    if (!fresh) {
      // nothing on file for it any more: an untouched slide goes, one the coach worked on (or hid) stays
      if (contentTouched(cur) || cur.hidden || cur.edited.length) out.push(cur);
      else changes.push(`No longer on file: ${cur.title}`);
      pending.delete(cur.id);
      continue;
    }
    const e = new Set(cur.edited);
    const quiet = {
      notes: e.has("notes") ? cur.notes : fresh.notes,
      minutes: e.has("minutes") ? (cur.minutes ?? null) : (fresh.minutes ?? null),
      stage: fresh.stage ?? cur.stage ?? null,
    };
    if (!contentTouched(cur)) {
      const merged: DeckSlide = tidy({
        ...fresh,
        ...quiet,
        id: cur.id,
        hidden: cur.hidden,
        source: cur.source,
        edited: cur.edited,
        addedAt: cur.addedAt,
        cleo: cur.cleo,
        dropped: cur.dropped,
        ignore: cur.ignore,
      });
      if (!sameContent(cur, merged)) changes.push(`Updated: ${merged.title}`);
      out.push(merged);
      pending.delete(cur.id);
      continue;
    }
    const kept: DeckSlide = tidy({ ...cur, ...quiet });
    out.push(kept);
    const proposal = propose(kept, fresh);
    const fp = fingerprint(proposal);
    if (sameContent(kept, proposal) || cur.ignore === fp) {
      pending.delete(cur.id);
      continue;
    }
    const had = pending.get(cur.id);
    if (had && fingerprint(had.next) === fp) continue;
    pending.set(cur.id, { slideId: cur.id, reason: describeUpdate(kept, proposal), at: now, next: proposal });
    changes.push(`Update to review: ${cur.title}`);
  }

  // a slide the plan has now and the deck doesn't: where the plan puts it, after the slide before it
  for (let i = 0; i < next.slides.length; i++) {
    const s = next.slides[i]!;
    if (prevIds.has(s.id)) continue;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex((x) => x.id === next.slides[j]!.id);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    out.splice(at, 0, tidy({ ...s, addedAt: now }));
    changes.push(`New slide: ${s.title}`);
  }

  const ids = new Set(out.map((s) => s.id));
  const pendingList = [...pending.values()].filter((u) => ids.has(u.slideId));
  const deck: Deck = {
    v: 1,
    template: prev.template,
    title: prev.title,
    slides: out.slice(0, DECK_LIMITS.slides),
    agendaHash: next.agendaHash ?? prev.agendaHash ?? null,
    updatedAt: prev.updatedAt,
    ...(pendingList.length ? { pending: pendingList } : {}),
    ...(prev.titleEdited ? { titleEdited: true } : {}),
  };
  if (!sameDeck(deck, prev)) deck.updatedAt = now;
  return { deck, changes };
}

/* ------------------------------------------------------------------ */
/* The plan's privacy, on the deck at once                             */

/** What the plan showed of each point a bullet was made from, as last read (its record, else its own point and share). */
const recordOf = (b: DeckBullet): Record<string, boolean> | null => b.planShare ?? (b.pointId ? { [b.pointId]: b.share } : null);

/** A bullet with its plan record, kept only when its own point and share don't already say it. */
function withRecord(b: DeckBullet, record: Record<string, boolean> | null): DeckBullet {
  const out: DeckBullet = { ...b };
  delete out.planShare;
  const keys = record ? Object.keys(record) : [];
  if (!record || !keys.length) return out;
  const implied = keys.length === 1 && keys[0] === b.pointId && record[keys[0]!] === b.share;
  if (!implied) out.planShare = { ...record };
  return out;
}

/** Every point on the plan (its clarifications too) and whether the shared screen may show it. */
function planShares(agenda: Agenda): Map<string, boolean> {
  const m = new Map<string, boolean>();
  for (const sec of agenda.sections) for (const i of sec.items) m.set(i.id, !!i.share);
  for (const c of agenda.clarify ?? []) m.set(c.id, !!c.share);
  return m;
}

/**
 * The plan's privacy, on the deck at once: a talking point the plan hides from
 * the shared screen (or no longer has) comes off it on every slide it's on,
 * the coach's touched slides and Cleo's rewrites included, without waiting
 * for an update to review. It only ever takes something off the screen, never
 * puts anything on; a point the coach showed in the deck while the plan kept
 * it private stays shown (only a plan that hides it from then on takes it off
 * again). A title whose line still holds an objective that has since become
 * the coach's private priority goes back to the plain line. Updates waiting
 * for review get the same, so applying one never puts a point back.
 */
export function followPlanPrivacy(deck: Deck, rawAgenda: unknown, now: string): Deck {
  const agenda = normalizeAgenda(rawAgenda);
  if (!agenda) return deck;
  const shares = planShares(agenda);
  const objective = agenda.objectivePrivate ? oneLine(agenda.objective, 200).toLowerCase().slice(0, 60) : "";
  const fix = (s: DeckSlide): DeckSlide => {
    let changed = false;
    const bullets = s.bullets.map((b) => {
      const was = recordOf(b);
      if (!was) return b;
      let share = b.share;
      const record: Record<string, boolean> = {};
      for (const [pid, shown] of Object.entries(was)) {
        // a point the plan no longer has is one it doesn't show
        const is = shares.get(pid) ?? false;
        if (shown && !is) share = false;
        record[pid] = is;
      }
      const next = withRecord({ ...b, share }, record);
      if (stableJson(next) === stableJson(b)) return b;
      changed = true;
      return next;
    });
    let subtitle = s.subtitle ?? null;
    const plain = openingLine(agenda.minutes);
    if (objective.length >= 4 && s.stage === "title" && subtitle && subtitle !== plain && !s.edited.includes("subtitle") && subtitle.toLowerCase().includes(objective)) {
      subtitle = plain;
      changed = true;
    }
    return changed ? tidy({ ...s, bullets, subtitle }) : s;
  };
  const slides = deck.slides.map(fix);
  const pending = deck.pending?.map((u) => {
    const next = fix(u.next);
    return next === u.next ? u : { ...u, next };
  });
  const changed = slides.some((x, i) => x !== deck.slides[i]) || (pending ?? []).some((u, i) => u !== deck.pending![i]);
  if (!changed) return deck;
  return { ...deck, slides, ...(pending ? { pending } : {}), updatedAt: now };
}

/** Whether two decks say the same thing (the stamp and empty lists aside). */
export function sameDeck(a: Deck | null, b: Deck | null): boolean {
  const norm = (raw: Deck | null) => {
    const d = raw ? normalizeDeck(raw) : null;
    return d ? { ...d, updatedAt: null } : null;
  };
  return stableJson(norm(a)) === stableJson(norm(b));
}

/* ------------------------------------------------------------------ */
/* Reading a stored deck (defensive: whatever is on file reads safely) */

const LAYOUTS: ReadonlySet<string> = new Set(SLIDE_LAYOUTS);
const STAGES: ReadonlySet<string> = new Set([...SECTION_KEYS, "title", "closing"]);
const SOURCES: ReadonlySet<string> = new Set(["generated", "template", "coach", "cleo"]);
const BULLET_SOURCES: ReadonlySet<string> = new Set(["record", "athlete", "coach", "cleo", "form", "read"]);
const FIELDS: ReadonlySet<string> = new Set(["title", "subtitle", "layout", "bullets", "blocks", "notes", "minutes"]);
const idOk = (v: unknown, max = 160): v is string => typeof v === "string" && v.length > 0 && v.length <= max && /^[\w:.\-]+$/.test(v);

export function normalizeBullet(raw: any): DeckBullet | null {
  if (!raw || !idOk(raw.id)) return null;
  const text = oneLine(raw.text, DECK_LIMITS.bullet);
  if (!text) return null;
  const kind: BulletKind = raw.kind === "question" || raw.kind === "action" ? raw.kind : "statement";
  return {
    id: raw.id,
    text,
    kind,
    share: raw.share === true,
    ...(idOk(raw.pointId) ? { pointId: raw.pointId } : {}),
    ...(BULLET_SOURCES.has(raw.source) ? { source: raw.source } : {}),
    ...(typeof raw.basis === "string" && raw.basis.length <= 20 ? { basis: raw.basis } : {}),
    ...(raw.edited === true ? { edited: true } : {}),
    ...readRecord(raw.planShare),
  };
}

/** A bullet's plan record read safely (point ids to booleans, a few dozen at most). */
function readRecord(raw: unknown): { planShare?: Record<string, boolean> } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 40)) if (idOk(k) && typeof v === "boolean") out[k] = v;
  return Object.keys(out).length ? { planShare: out } : {};
}

export function normalizeBlock(raw: any): DeckBlock | null {
  if (!raw || !idOk(raw.id)) return null;
  const share = raw.share === true;
  switch (raw.kind) {
    case "visual":
      return VISUALS.has(raw.visual) ? { id: raw.id, kind: "visual", visual: raw.visual, share } : null;
    case "form_answer": {
      const formId = oneLine(raw.formId, 80);
      const questionId = oneLine(raw.questionId, 120);
      if (!formId || !questionId) return null;
      return { id: raw.id, kind: "form_answer", formId, questionId, label: oneLine(raw.label, 200) || "Their answer", share };
    }
    case "stat": {
      const label = oneLine(raw.label, DECK_LIMITS.statLabel);
      const value = oneLine(raw.value, DECK_LIMITS.statValue);
      if (!label || !value) return null;
      return { id: raw.id, kind: "stat", label, value, note: oneLine(raw.note, DECK_LIMITS.statNote) || null, share };
    }
    case "image":
    case "video": {
      const url = safeUrl(raw.url);
      if (!url) return null;
      return { id: raw.id, kind: raw.kind, url, caption: oneLine(raw.caption, DECK_LIMITS.caption) || null, share };
    }
    case "decisions":
      return { id: raw.id, kind: "decisions", share };
    case "commitments":
      return { id: raw.id, kind: "commitments", owner: raw.owner === "coach" ? "coach" : "athlete", share };
    default:
      return null;
  }
}

function normalizeDraft(raw: any): CleoDraft | null {
  if (!raw) return null;
  const title = oneLine(raw.title, DECK_LIMITS.title);
  const bullets = (Array.isArray(raw.bullets) ? raw.bullets : [])
    .map((b: any) => ({ text: oneLine(b?.text, DECK_LIMITS.bullet), kind: b?.kind === "question" || b?.kind === "action" ? b.kind : "statement" }))
    .filter((b: { text: string }) => b.text)
    .slice(0, 10);
  if (!title && !bullets.length) return null;
  return { title, subtitle: oneLine(raw.subtitle, DECK_LIMITS.subtitle) || null, bullets, notes: multiLine(raw.notes, DECK_LIMITS.notes) || null };
}

export function normalizeSlide(raw: any): DeckSlide | null {
  if (!raw || !idOk(raw.id, 80)) return null;
  const seenB = new Set<string>();
  const bullets = (Array.isArray(raw.bullets) ? raw.bullets : [])
    .map(normalizeBullet)
    .filter((b: DeckBullet | null): b is DeckBullet => !!b && !seenB.has(b.id) && !!seenB.add(b.id))
    .slice(0, DECK_LIMITS.bullets);
  const seenK = new Set<string>();
  const blocks = (Array.isArray(raw.blocks) ? raw.blocks : [])
    .map(normalizeBlock)
    .filter((b: DeckBlock | null): b is DeckBlock => !!b && !seenK.has(b.id) && !!seenK.add(b.id))
    .slice(0, DECK_LIMITS.blocks);
  const draft = raw.cleo ? normalizeDraft(raw.cleo.draft) : null;
  const minutes = raw.minutes == null || raw.minutes === "" ? NaN : Number(raw.minutes);
  const dropped = (Array.isArray(raw.dropped) ? raw.dropped : []).filter((x: unknown) => idOk(x)).slice(0, 80);
  return tidy({
    id: raw.id,
    layout: LAYOUTS.has(raw.layout) ? raw.layout : "points",
    stage: STAGES.has(raw.stage) ? raw.stage : null,
    title: oneLine(raw.title, DECK_LIMITS.title),
    subtitle: oneLine(raw.subtitle, DECK_LIMITS.subtitle) || null,
    bullets,
    blocks,
    notes: multiLine(raw.notes, DECK_LIMITS.notes),
    hidden: raw.hidden === true,
    source: SOURCES.has(raw.source) ? raw.source : "coach",
    edited: (Array.isArray(raw.edited) ? raw.edited : []).filter((f: unknown) => typeof f === "string" && FIELDS.has(f)),
    minutes: Number.isFinite(minutes) && minutes >= 0 && minutes <= 120 ? Math.round(minutes) : null,
    addedAt: typeof raw.addedAt === "string" && raw.addedAt ? raw.addedAt.slice(0, 40) : null,
    cleo: draft ? { draft, at: typeof raw.cleo?.at === "string" ? raw.cleo.at.slice(0, 40) : "" } : null,
    dropped,
    ignore: typeof raw.ignore === "string" && raw.ignore ? raw.ignore.slice(0, 20) : null,
  });
}

/** A stored deck read safely (null when there's nothing usable). */
export function normalizeDeck(raw: any): Deck | null {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.slides)) return null;
  const seen = new Set<string>();
  const slides = (raw.slides as unknown[])
    .map(normalizeSlide)
    .filter((s): s is DeckSlide => !!s && !seen.has(s.id) && !!seen.add(s.id))
    .slice(0, DECK_LIMITS.slides);
  const ids = new Set(slides.map((s) => s.id));
  const pending = (Array.isArray(raw.pending) ? raw.pending : [])
    .map((u: any) => {
      const next = normalizeSlide(u?.next);
      if (!next || !ids.has(u?.slideId) || next.id !== u.slideId) return null;
      return { slideId: u.slideId as string, reason: oneLine(u.reason, 200) || "Updated from the plan", at: typeof u.at === "string" ? u.at.slice(0, 40) : "", next } satisfies DeckUpdate;
    })
    .filter(Boolean) as DeckUpdate[];
  return {
    v: 1,
    template: isTemplateKey(raw.template) ? raw.template : "check_in",
    title: oneLine(raw.title, DECK_LIMITS.deckTitle) || "Presentation",
    slides,
    agendaHash: typeof raw.agendaHash === "string" ? raw.agendaHash.slice(0, 20) : null,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt.slice(0, 40) : "",
    ...(pending.length ? { pending } : {}),
    ...(raw.titleEdited === true ? { titleEdited: true } : {}),
  };
}

/** The meeting's deck: the one on file, else the one its plan makes now. */
export function deckOf(
  row: { deck?: unknown; agenda?: unknown; purpose?: string | null; event?: any; updated_at?: string | null },
  opts: { firstName?: string | null; forms?: MeetingFormSummary[] | null; now?: string } = {},
): Deck {
  const stored = normalizeDeck(row.deck);
  if (stored) return stored;
  return buildDeck(row.agenda, {
    purpose: row.purpose ?? null,
    event: deckEventOf(row.event),
    firstName: opts.firstName ?? null,
    forms: opts.forms ?? null,
    now: opts.now ?? row.updated_at ?? new Date(0).toISOString(),
  });
}

/** The event as the deck reads it, from a session's `event` column. */
export function deckEventOf(e: any): DeckEvent {
  if (!e || typeof e !== "object" || !e.title) return null;
  const n = Number(e.daysOut);
  return {
    title: String(e.title),
    kind: typeof e.kind === "string" ? e.kind : null,
    date: typeof e.date === "string" ? e.date : null,
    daysOut: e.daysOut != null && Number.isFinite(n) ? n : null,
    phase: typeof e.phase === "string" ? e.phase : null,
    weightClass: typeof e.weightClass === "string" ? e.weightClass : null,
  };
}

/* ------------------------------------------------------------------ */
/* The coach's edits                                                   */

export type BlockPatch = { label?: string; value?: string; note?: string | null; url?: string; caption?: string | null };

export type DeckOp =
  | { op: "put_slide"; id: string; title?: string; subtitle?: string | null; minutes?: number | null }
  | { op: "add_slide"; id: string; afterId: string | null; layout: SlideLayout; title?: string }
  | { op: "duplicate"; id: string; newId: string }
  | { op: "remove"; id: string }
  | { op: "delete_slide"; id: string }
  | { op: "hide"; id: string; hidden: boolean }
  | { op: "order"; ids: string[] }
  | { op: "layout"; id: string; layout: SlideLayout }
  | { op: "notes"; id: string; notes: string }
  | { op: "bullet_add"; slideId: string; id: string; text: string; kind?: BulletKind; share?: boolean; afterId?: string | null }
  | { op: "bullet_edit"; slideId: string; id: string; text?: string; kind?: BulletKind }
  | { op: "bullet_remove"; slideId: string; id: string }
  | { op: "bullet_share"; slideId: string; id: string; share: boolean }
  | { op: "bullet_order"; slideId: string; ids: string[] }
  | { op: "block_add"; slideId: string; block: DeckBlock }
  | { op: "block_edit"; slideId: string; id: string; patch: BlockPatch }
  | { op: "block_remove"; slideId: string; id: string }
  | { op: "block_share"; slideId: string; id: string; share: boolean }
  | { op: "apply_update"; id: string }
  | { op: "dismiss_update"; id: string }
  | { op: "accept_cleo"; id: string }
  | { op: "dismiss_cleo"; id: string }
  | { op: "template"; key: DeckTemplateKey }
  | { op: "restore_slide"; slide: DeckSlide; afterId?: string | null; pending?: DeckUpdate | null }
  | { op: "meta"; title?: string; template?: DeckTemplateKey };

export type DeckOpContext = {
  /** a fresh deck for a template (the server and the editor build it from the same plan) */
  seed?: (key: DeckTemplateKey) => Deck;
};

const DEFAULT_TITLE: Record<SlideLayout, string> = {
  title: "New title",
  points: "New slide",
  split: "New slide",
  data: "Your numbers",
  actions: "Next steps",
  questions: "Questions",
  quote: "A thought",
  section: "Next up",
  closing: "Where we're headed",
};

/** A slide the coach adds: a title, nothing else (they fill it in). */
export function newSlide(id: string, layout: SlideLayout, title?: string | null, now?: string): DeckSlide {
  return emptySlide({ id, layout, title: oneLine(title, DECK_LIMITS.title) || DEFAULT_TITLE[layout], source: "coach", ...(now ? { addedAt: now } : {}) });
}

/** One edit applied to a deck (the same on the server and on screen). Edits that name nothing that exists do nothing. */
export function applyDeckOp(deck: Deck, op: DeckOp, now: string, ctx: DeckOpContext = {}): Deck {
  const d: Deck = { ...deck, slides: [...deck.slides], pending: [...(deck.pending ?? [])] };
  const idx = (id: string) => d.slides.findIndex((s) => s.id === id);
  const put = (i: number, s: DeckSlide) => {
    d.slides[i] = tidy(s);
  };
  const dropPending = (id: string) => {
    d.pending = (d.pending ?? []).filter((u) => u.slideId !== id);
  };
  const done = () => {
    if (!d.pending?.length) delete d.pending;
    d.updatedAt = now;
    return d;
  };

  switch (op.op) {
    case "order": {
      const by = new Map(d.slides.map((s) => [s.id, s]));
      const seen = new Set<string>();
      const first: DeckSlide[] = [];
      for (const id of op.ids) {
        const s = by.get(id);
        if (s && !seen.has(id)) {
          first.push(s);
          seen.add(id);
        }
      }
      d.slides = [...first, ...d.slides.filter((s) => !seen.has(s.id))];
      return done();
    }
    case "add_slide": {
      if (d.slides.length >= DECK_LIMITS.slides || idx(op.id) >= 0 || !idOk(op.id, 80)) return deck;
      const at = op.afterId ? idx(op.afterId) : -1;
      d.slides.splice(at >= 0 ? at + 1 : d.slides.length, 0, newSlide(op.id, LAYOUTS.has(op.layout) ? op.layout : "points", op.title, now));
      return done();
    }
    case "template": {
      if (!isTemplateKey(op.key)) return deck;
      const seeded = ctx.seed ? ctx.seed(op.key) : null;
      d.template = op.key;
      if (!seeded) return done();
      // only untouched generated slides are replaced; the coach's and Cleo's, edited and hidden ones stay
      const keep = d.slides.filter((s) => !untouchedGenerated(s));
      const keepById = new Map(keep.map((s) => [s.id, s]));
      const out: DeckSlide[] = seeded.slides.map((s) => keepById.get(s.id) ?? tidy({ ...s, addedAt: now }));
      const placed = new Set(out.map((s) => s.id));
      for (const s of keep) {
        if (placed.has(s.id)) continue;
        const before = deck.slides.slice(0, deck.slides.findIndex((x) => x.id === s.id)).reverse();
        const anchor = before.find((x) => placed.has(x.id));
        const at = anchor ? out.findIndex((x) => x.id === anchor.id) + 1 : out.length;
        out.splice(at, 0, s);
        placed.add(s.id);
      }
      d.slides = out.slice(0, DECK_LIMITS.slides);
      if (!d.titleEdited) d.title = seeded.title;
      d.agendaHash = seeded.agendaHash ?? d.agendaHash;
      const ids = new Set(d.slides.map((s) => s.id));
      d.pending = (d.pending ?? []).filter((u) => ids.has(u.slideId) && keepById.has(u.slideId));
      return done();
    }
    case "meta": {
      if (op.title != null) {
        const t = oneLine(op.title, DECK_LIMITS.deckTitle);
        if (t) {
          d.title = t;
          d.titleEdited = true;
        }
      }
      if (op.template && isTemplateKey(op.template)) d.template = op.template;
      return done();
    }
    case "restore_slide": {
      const s = normalizeSlide(op.slide);
      if (!s) return deck;
      const i = idx(s.id);
      if (i >= 0) put(i, s);
      else {
        if (d.slides.length >= DECK_LIMITS.slides) return deck;
        const at = op.afterId === null ? -1 : op.afterId ? idx(op.afterId) : d.slides.length - 1;
        d.slides.splice(op.afterId === null ? 0 : at >= 0 ? at + 1 : d.slides.length, 0, s);
      }
      if (op.pending !== undefined) {
        dropPending(s.id);
        const next = op.pending ? normalizeSlide(op.pending.next) : null;
        if (op.pending && next && next.id === s.id)
          d.pending = [...(d.pending ?? []), { slideId: s.id, reason: oneLine(op.pending.reason, 200) || "Updated from the plan", at: op.pending.at || now, next }];
      }
      return done();
    }
  }

  const i = idx("id" in op ? op.id : (op as { slideId: string }).slideId);
  const slideOpKeys = new Set(["bullet_add", "bullet_edit", "bullet_remove", "bullet_share", "bullet_order", "block_add", "block_edit", "block_remove", "block_share"]);
  const slideIndex = slideOpKeys.has(op.op) ? idx((op as { slideId: string }).slideId) : i;
  if (slideIndex < 0) return deck;
  const s = d.slides[slideIndex]!;

  switch (op.op) {
    case "put_slide": {
      const next = { ...s };
      const fields: SlideField[] = [];
      if (op.title !== undefined) {
        const t = oneLine(op.title, DECK_LIMITS.title);
        if (t && t !== s.title) {
          next.title = t;
          fields.push("title");
        }
      }
      if (op.subtitle !== undefined) {
        const t = oneLine(op.subtitle, DECK_LIMITS.subtitle) || null;
        if (t !== (s.subtitle ?? null)) {
          next.subtitle = t;
          fields.push("subtitle");
        }
      }
      if (op.minutes !== undefined) {
        const m = op.minutes == null ? null : Math.max(0, Math.min(120, Math.round(Number(op.minutes) || 0)));
        if (m !== (s.minutes ?? null)) {
          next.minutes = m;
          fields.push("minutes");
        }
      }
      if (!fields.length) return deck;
      put(slideIndex, { ...next, edited: withEdited(s, ...fields) });
      return done();
    }
    case "duplicate": {
      if (d.slides.length >= DECK_LIMITS.slides || idx(op.newId) >= 0 || !idOk(op.newId, 80)) return deck;
      const copy: DeckSlide = {
        ...s,
        id: op.newId,
        source: "coach",
        hidden: false,
        edited: [],
        cleo: null,
        addedAt: now,
        bullets: s.bullets.map((b) => ({ ...b, id: `${op.newId}-${b.id}`.slice(0, 150).replace(/[^\w:.\-]/g, "-"), edited: true })),
        blocks: s.blocks.map((b) => ({ ...b, id: `${op.newId}-${b.id}`.slice(0, 150).replace(/[^\w:.\-]/g, "-") })),
      };
      delete copy.dropped;
      delete copy.ignore;
      d.slides.splice(slideIndex + 1, 0, tidy(copy));
      return done();
    }
    case "remove":
      // the coach's own slides go; a generated one is hidden (the plan would only bring it back)
      if (s.source === "coach" || s.source === "cleo") d.slides.splice(slideIndex, 1);
      else put(slideIndex, { ...s, hidden: true });
      dropPending(s.id);
      return done();
    case "delete_slide":
      d.slides.splice(slideIndex, 1);
      dropPending(s.id);
      return done();
    case "hide":
      if (s.hidden === op.hidden) return deck;
      put(slideIndex, { ...s, hidden: op.hidden });
      return done();
    case "layout":
      if (!LAYOUTS.has(op.layout) || op.layout === s.layout) return deck;
      put(slideIndex, { ...s, layout: op.layout, edited: withEdited(s, "layout") });
      return done();
    case "notes": {
      const notes = multiLine(op.notes, DECK_LIMITS.notes);
      if (notes === s.notes) return deck;
      put(slideIndex, { ...s, notes, edited: withEdited(s, "notes") });
      return done();
    }
    case "bullet_add": {
      const text = oneLine(op.text, DECK_LIMITS.bullet);
      if (!text || s.bullets.length >= DECK_LIMITS.bullets || s.bullets.some((b) => b.id === op.id) || !idOk(op.id)) return deck;
      const b: DeckBullet = {
        id: op.id,
        text,
        kind: op.kind ?? (text.endsWith("?") ? "question" : s.layout === "actions" ? "action" : "statement"),
        share: op.share ?? true,
        source: "coach",
        edited: true,
      };
      const bullets = [...s.bullets];
      const at = op.afterId ? bullets.findIndex((x) => x.id === op.afterId) : -1;
      bullets.splice(at >= 0 ? at + 1 : bullets.length, 0, b);
      put(slideIndex, { ...s, bullets, edited: withEdited(s, "bullets") });
      return done();
    }
    case "bullet_edit": {
      const bi = s.bullets.findIndex((b) => b.id === op.id);
      if (bi < 0) return deck;
      const b = s.bullets[bi]!;
      const text = op.text != null ? oneLine(op.text, DECK_LIMITS.bullet) : b.text;
      if (!text) return deck;
      const kind = op.kind ?? b.kind;
      if (text === b.text && kind === b.kind) return deck;
      const bullets = [...s.bullets];
      bullets[bi] = { ...b, text, kind, edited: true };
      put(slideIndex, { ...s, bullets, edited: withEdited(s, "bullets") });
      return done();
    }
    case "bullet_remove": {
      const b = s.bullets.find((x) => x.id === op.id);
      if (!b) return deck;
      const dropped = /^(pt|fa|ask):/.test(b.id) ? [...new Set([...(s.dropped ?? []), b.id])] : s.dropped;
      put(slideIndex, { ...s, bullets: s.bullets.filter((x) => x.id !== op.id), edited: withEdited(s, "bullets"), ...(dropped?.length ? { dropped } : {}) });
      return done();
    }
    case "bullet_share": {
      const bi = s.bullets.findIndex((b) => b.id === op.id);
      if (bi < 0 || s.bullets[bi]!.share === op.share) return deck;
      const bullets = [...s.bullets];
      const b = s.bullets[bi]!;
      // what the plan showed stays beside the coach's choice: only a plan that hides the point from now on takes it off again
      bullets[bi] = withRecord({ ...b, share: op.share, edited: true }, recordOf(b));
      put(slideIndex, { ...s, bullets, edited: withEdited(s, "bullets") });
      return done();
    }
    case "bullet_order": {
      const by = new Map(s.bullets.map((b) => [b.id, b]));
      const seen = new Set<string>();
      const first: DeckBullet[] = [];
      for (const id of op.ids) {
        const b = by.get(id);
        if (b && !seen.has(id)) {
          first.push(b);
          seen.add(id);
        }
      }
      const bullets = [...first, ...s.bullets.filter((b) => !seen.has(b.id))];
      if (bullets.map((b) => b.id).join() === s.bullets.map((b) => b.id).join()) return deck;
      put(slideIndex, { ...s, bullets, edited: withEdited(s, "bullets") });
      return done();
    }
    case "block_add": {
      const b = normalizeBlock(op.block);
      if (!b || s.blocks.length >= DECK_LIMITS.blocks || s.blocks.some((x) => x.id === b.id) || generatedBlock(b)) return deck;
      put(slideIndex, { ...s, blocks: [...s.blocks, b], edited: withEdited(s, "blocks") });
      return done();
    }
    case "block_edit": {
      const bi = s.blocks.findIndex((b) => b.id === op.id);
      if (bi < 0) return deck;
      const b = s.blocks[bi]!;
      const merged = normalizeBlock({ ...b, ...op.patch });
      if (!merged || stableJson(merged) === stableJson(b)) return deck;
      const blocks = [...s.blocks];
      blocks[bi] = merged;
      put(slideIndex, { ...s, blocks, edited: withEdited(s, "blocks") });
      return done();
    }
    case "block_remove": {
      const b = s.blocks.find((x) => x.id === op.id);
      if (!b) return deck;
      const dropped = generatedBlock(b) ? [...new Set([...(s.dropped ?? []), b.id])] : s.dropped;
      put(slideIndex, { ...s, blocks: s.blocks.filter((x) => x.id !== op.id), edited: withEdited(s, "blocks"), ...(dropped?.length ? { dropped } : {}) });
      return done();
    }
    case "block_share": {
      const bi = s.blocks.findIndex((b) => b.id === op.id);
      if (bi < 0 || s.blocks[bi]!.share === op.share) return deck;
      const blocks = [...s.blocks];
      blocks[bi] = { ...blocks[bi]!, share: op.share } as DeckBlock;
      put(slideIndex, { ...s, blocks, edited: withEdited(s, "blocks") });
      return done();
    }
    case "apply_update": {
      const u = (d.pending ?? []).find((x) => x.slideId === s.id);
      if (!u) return deck;
      // worked out again against the slide as it is now, so an edit made since is kept
      const next = propose(s, u.next);
      put(slideIndex, { ...next, ignore: null });
      dropPending(s.id);
      return done();
    }
    case "dismiss_update": {
      const u = (d.pending ?? []).find((x) => x.slideId === s.id);
      if (!u) return deck;
      put(slideIndex, { ...s, ignore: fingerprint(u.next) });
      dropPending(s.id);
      return done();
    }
    case "accept_cleo": {
      const draft = s.cleo?.draft;
      if (!draft) return deck;
      put(slideIndex, applyCleoDraft(s, draft, now));
      dropPending(s.id);
      return done();
    }
    case "dismiss_cleo":
      if (!s.cleo) return deck;
      put(slideIndex, { ...s, cleo: null });
      return done();
  }
  return deck;
}

/**
 * Cleo's rewrite on the slide: its words take the place of what the slide
 * showed (the coach's decision, so a refresh leaves it). What the slide kept
 * off the shared screen stays as it was (Cleo never saw it: private points,
 * the client's answers, questions still to ask), and so do the coach's own
 * speaker notes (Cleo's only take the place of notes made from the plan).
 */
export function applyCleoDraft(s: DeckSlide, draft: CleoDraft, now: string): DeckSlide {
  // the same ids on the server and on screen (from the draft itself), so an edit right after accepting lands
  const stamp = hashOf({ id: s.id, draft }).slice(0, 6);
  const kept = s.bullets.filter((b) => !b.share);
  const taken = new Set(kept.map((b) => b.id));
  // what the plan showed of every point Cleo's words were made from: a point it hides later takes them off the screen too
  const from: Record<string, boolean> = {};
  for (const b of s.bullets) if (b.share) for (const [pid, shown] of Object.entries(recordOf(b) ?? {})) from[pid] = (from[pid] ?? false) || shown;
  const bullets: DeckBullet[] = draft.bullets
    .map((b, n) => ({ n, text: oneLine(b.text, DECK_LIMITS.bullet), kind: (b.kind === "question" || b.kind === "action" ? b.kind : "statement") as BulletKind }))
    .filter((b) => b.text)
    // never at the cost of a point that stays
    .slice(0, Math.max(0, DECK_LIMITS.bullets - kept.length))
    .map((b) => {
      let id = `cl-${stamp}-${b.n + 1}`;
      for (let k = 2; taken.has(id); k++) id = `cl-${stamp}-${b.n + 1}-${k}`;
      taken.add(id);
      return { id, text: b.text, kind: b.kind, share: true, source: "cleo" as const, edited: true, ...(Object.keys(from).length ? { planShare: { ...from } } : {}) };
    });
  const notes = draft.notes?.trim() && !s.edited.includes("notes") ? multiLine(draft.notes, DECK_LIMITS.notes) : s.notes;
  const fields: SlideField[] = ["title", "subtitle", "bullets"];
  if (notes !== s.notes) fields.push("notes");
  return {
    ...s,
    title: oneLine(draft.title, DECK_LIMITS.title) || s.title,
    subtitle: draft.subtitle === undefined ? (s.subtitle ?? null) : oneLine(draft.subtitle, DECK_LIMITS.subtitle) || null,
    bullets: [...bullets, ...kept],
    notes,
    source: "cleo",
    edited: withEdited(s, ...fields),
    cleo: null,
    ignore: null,
  };
}

/**
 * The edits that turn deck `from` into deck `to` (undo is diff(after, before),
 * redo diff(before, after)): slides put back whole, slides taken out, the
 * order and the deck's name. Only what differs is sent, so an undo never
 * touches a slide the edit didn't.
 */
export function deckDiffOps(from: Deck, to: Deck): DeckOp[] {
  const ops: DeckOp[] = [];
  if (from.title !== to.title || from.template !== to.template) ops.push({ op: "meta", title: to.title, template: to.template });
  const toIds = new Set(to.slides.map((s) => s.id));
  for (const s of from.slides) if (!toIds.has(s.id)) ops.push({ op: "delete_slide", id: s.id });
  const fromById = new Map(from.slides.map((s) => [s.id, s]));
  const pendFrom = new Map((from.pending ?? []).map((u) => [u.slideId, u]));
  const pendTo = new Map((to.pending ?? []).map((u) => [u.slideId, u]));
  to.slides.forEach((s, i) => {
    const was = fromById.get(s.id);
    const pendingDiffers = stableJson(pendFrom.get(s.id) ?? null) !== stableJson(pendTo.get(s.id) ?? null);
    if (!was || stableJson(was) !== stableJson(s) || pendingDiffers)
      ops.push({ op: "restore_slide", slide: s, afterId: i === 0 ? null : to.slides[i - 1]!.id, ...(pendingDiffers || !was ? { pending: pendTo.get(s.id) ?? null } : {}) });
  });
  const common = (d: Deck) => d.slides.map((s) => s.id).filter((id) => fromById.has(id) && toIds.has(id));
  if (common(from).join() !== common(to).join()) ops.push({ op: "order", ids: to.slides.map((s) => s.id) });
  return ops;
}

/* ------------------------------------------------------------------ */
/* What the shared screen may show                                     */

export type AthleteBullet = { id: string; text: string; kind: BulletKind };
export type AthleteBlock =
  | { id: string; kind: "visual"; visual: VisualKind }
  | { id: string; kind: "form_answer"; label: string; value: string }
  | { id: string; kind: "stat"; label: string; value: string; note: string | null }
  | { id: string; kind: "image"; url: string; caption: string | null }
  | { id: string; kind: "video"; url: string; caption: string | null }
  | { id: string; kind: "decisions"; items: string[] }
  | { id: string; kind: "commitments"; owner: "coach" | "athlete"; items: string[] };
export type AthleteSlide = {
  id: string;
  layout: SlideLayout;
  stage: string | null;
  title: string;
  subtitle: string | null;
  bullets: AthleteBullet[];
  blocks: AthleteBlock[];
  minutes: number | null;
};

/** What a shown block reads from at present time: the client's answers, what was decided, open commitments. */
export type AthleteDeckContext = {
  /** answers by `${formId}:${questionId}` */
  answers?: Record<string, string>;
  decisions?: string[];
  commitments?: Array<{ owner: "coach" | "athlete"; text: string }>;
};

/**
 * The deck as the shared screen shows it: every slide that isn't hidden, in
 * order (the coach's script follows the same list), with only what's shown on
 * it. Never notes, an unshown bullet or block, Cleo's draft, an update
 * waiting for review, where anything came from or what the coach changed.
 */
export function athleteDeck(deck: Deck | null | undefined, ctx: AthleteDeckContext = {}): AthleteSlide[] {
  if (!deck) return [];
  return deck.slides
    .filter((s) => !s.hidden)
    .map((s) => {
      const bullets = s.bullets
        .filter((b) => b.share && b.text.trim())
        .map((b, n) => ({ id: `${s.id}-b${n + 1}`, text: b.text, kind: b.kind }));
      const blocks: AthleteBlock[] = [];
      s.blocks
        .filter((b) => b.share)
        .forEach((b, n) => {
          const id = `${s.id}-k${n + 1}`;
          switch (b.kind) {
            case "visual":
              blocks.push({ id, kind: "visual", visual: b.visual });
              break;
            case "form_answer": {
              const value = ctx.answers?.[`${b.formId}:${b.questionId}`];
              if (value?.trim()) blocks.push({ id, kind: "form_answer", label: b.label, value: oneLine(value, 600) });
              break;
            }
            case "stat":
              blocks.push({ id, kind: "stat", label: b.label, value: b.value, note: b.note ?? null });
              break;
            case "image":
            case "video": {
              const url = safeUrl(b.url);
              if (url) blocks.push({ id, kind: b.kind, url, caption: b.caption ?? null });
              break;
            }
            case "decisions": {
              const items = (ctx.decisions ?? []).map((t) => oneLine(t, 400)).filter(Boolean).slice(0, 12);
              if (items.length) blocks.push({ id, kind: "decisions", items });
              break;
            }
            case "commitments": {
              const items = (ctx.commitments ?? [])
                .filter((c) => c.owner === b.owner)
                .map((c) => oneLine(c.text, 400))
                .filter(Boolean)
                .slice(0, 8);
              if (items.length) blocks.push({ id, kind: "commitments", owner: b.owner, items });
              break;
            }
          }
        });
      return {
        id: s.id,
        layout: s.layout,
        stage: s.stage ?? null,
        title: s.title,
        subtitle: s.subtitle ?? null,
        bullets,
        blocks,
        minutes: s.minutes ?? null,
      };
    });
}

/** Whether a slide shows anything for this block kind at present time (decisions and commitments need them on file). */
export const blockNeedsContext = (b: DeckBlock) => b.kind === "form_answer" || b.kind === "decisions" || b.kind === "commitments";

/**
 * The shared screen's slides from the plan when there's no deck on file (the
 * way it's always been: a title, then each stage with something in it, its
 * shown points), so one renderer draws both. Pictures go where slideVisuals
 * put them (by slide index).
 */
export function slidesFromSections(d: {
  firstName: string | null;
  event: { title: string; daysOut?: number | null } | null;
  minutes: number | null;
  objective: string | null;
  sections: Array<{ key: string; title: string; minutes: number; points: string[]; prompt?: string }>;
  agreed?: string[];
}, pictures: Record<number, VisualKind> = {}): AthleteSlide[] {
  const out: AthleteSlide[] = [];
  const vis = (i: number): AthleteBlock[] => (pictures[i] ? [{ id: `v${i}`, kind: "visual", visual: pictures[i]! }] : []);
  out.push({
    id: "title",
    layout: "title",
    stage: "title",
    title: d.event?.title ?? "Our check-in",
    subtitle: `${d.firstName ? `${d.firstName}, ` : ""}${d.objective ?? (d.minutes ? `${d.minutes} minutes on what's working, what's next and your plan.` : "What's working, what's next and your plan.")}`,
    bullets: [],
    blocks: vis(0),
    minutes: 1,
  });
  d.sections.forEach((s, i) => {
    const blocks = vis(i + 1);
    if (s.key === "execute" && d.agreed?.length) blocks.unshift({ id: `d${i}`, kind: "decisions", items: d.agreed.slice(0, 12) });
    out.push({
      id: `s-${s.key}`,
      layout: s.key === "execute" ? "actions" : "points",
      stage: s.key,
      title: s.title,
      subtitle: s.prompt ?? null,
      bullets: s.points.map((t, n) => ({ id: `s-${s.key}-b${n + 1}`, text: t, kind: "statement" as const })),
      blocks,
      minutes: s.minutes,
    });
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* The coach's script for a deck                                       */

/**
 * One script slide per slide on the shared screen (the same list, in order, by
 * id): the coach's notes, the questions on it (shown or not) and what's next.
 */
export function deckScript(deck: Deck | null | undefined): ScriptSlide[] {
  if (!deck) return [];
  const shown = deck.slides.filter((s) => !s.hidden);
  return shown.map((s, i) => {
    const next = shown[i + 1];
    const stage = s.stage && (SECTION_KEYS as string[]).includes(s.stage) ? (s.stage as SectionKey) : "title";
    return {
      id: s.id,
      key: stage,
      title: s.title,
      minutes: s.minutes ?? 1,
      say: [],
      ask: s.bullets.filter((b) => b.kind === "question").map((b) => b.text),
      pause: null,
      transition: next ? `Next: ${next.title}` : null,
      pointIds: s.bullets.map((b) => b.pointId).filter((x): x is string => !!x),
      notes: s.notes,
      stage: s.stage ?? null,
      hiddenBullets: s.bullets.filter((b) => !b.share).length,
    };
  });
}

/** Updates waiting for the coach, with the slide they're for (for "N updates available"). */
export function deckUpdates(deck: Deck | null | undefined): Array<DeckUpdate & { title: string }> {
  if (!deck?.pending?.length) return [];
  return deck.pending
    .map((u) => {
      const s = deck.slides.find((x) => x.id === u.slideId);
      return s ? { ...u, title: s.title } : null;
    })
    .filter(Boolean) as Array<DeckUpdate & { title: string }>;
}

/* ------------------------------------------------------------------ */
/* The deck as it should be now (server: getDeck, refresh, present)    */

/**
 * The meeting's deck now: the one on file merged with its plan when what it
 * was made from changed (the plan, the forms, the event), else as it is; with
 * no deck on file, the one the plan makes. `forms: null` (they couldn't be
 * read) never merges: a stored deck stays as it is, except that what the plan
 * now keeps private comes off it (followPlanPrivacy, on every read).
 */
export function deckForRow(
  row: { deck?: unknown; agenda?: unknown; purpose?: string | null; event?: any; updated_at?: string | null },
  inputs: { firstName?: string | null; forms?: MeetingFormSummary[] | null },
  now: string,
): { deck: Deck; stored: boolean; changed: boolean; changes: string[] } {
  const stored = normalizeDeck(row.deck);
  const event = deckEventOf(row.event);
  const firstName = inputs.firstName ?? null;
  if (!stored)
    return { deck: buildDeck(row.agenda, { purpose: row.purpose ?? null, event, firstName, forms: inputs.forms ?? null, now }), stored: false, changed: false, changes: [] };
  // what the plan now keeps private comes off the deck first, whether or not anything else is merged
  const safe = followPlanPrivacy(stored, row.agenda, now);
  if (inputs.forms === null || inputs.forms === undefined) return { deck: safe, stored: true, changed: !sameDeck(safe, stored), changes: [] };
  const hash = deckInputsHash({ agenda: row.agenda, forms: inputs.forms, event, firstName, template: stored.template });
  if (hash === stored.agendaHash) return { deck: safe, stored: true, changed: !sameDeck(safe, stored), changes: [] };
  const next = buildDeck(row.agenda, { template: stored.template, event, firstName, forms: inputs.forms, now });
  const m = mergeDeck(safe, next, now);
  return { deck: m.deck, stored: true, changed: !sameDeck(m.deck, stored) || m.deck.agendaHash !== stored.agendaHash, changes: m.changes };
}

/* ------------------------------------------------------------------ */
/* Cleo's rewrite of one slide (the prompt's input, and its check)     */

/**
 * What Cleo is given to rewrite a slide: only what the slide shows on the
 * shared screen (its title, its line and its shown points), never a private
 * point, the coach's notes or the plan behind it, so nothing private can end
 * up on the screen through a rewrite.
 */
export function slideRewriteInput(slide: DeckSlide, instruction?: string | null): string {
  const shown = slide.bullets.filter((b) => b.share);
  const lines = [
    `SLIDE (layout: ${LAYOUT_WORDS[slide.layout].label.toLowerCase()})`,
    `TITLE: ${slide.title}`,
    `SUBTITLE: ${slide.subtitle?.trim() || "(none)"}`,
    "POINTS:",
    ...(shown.length ? shown.map((b) => `- [${b.kind}] ${b.text}`) : ["(none shown)"]),
  ];
  const ask = oneLine(instruction, 400);
  if (ask) lines.push("", `COACH'S INSTRUCTION: ${ask}`);
  return lines.join("\n");
}

const NO_DASH = (t: string) => t.replace(/\s*[\u2014\u2013]\s*/g, ", ").replace(/,\s*,/g, ",").trim();

/**
 * Cleo's answer read and checked: JSON in the shape asked for, every number
 * one the slide (or the coach's instruction) already holds, at most eight
 * points. A point with a number that isn't there is left out; a title with
 * one keeps the slide's own. Null when nothing usable is left.
 */
export function checkSlideDraft(text: string, slide: DeckSlide, instruction?: string | null): (CleoDraft & { dropped: number }) | null {
  const t = String(text ?? "").trim();
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1]! : t;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: any;
  try {
    raw = JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const allowed = numbersIn([slide.title, slide.subtitle ?? "", slide.bullets.filter((b) => b.share).map((b) => b.text), instruction ?? ""]);
  const grounded = (s: string) => ungroundedNumbers(s, allowed).length === 0;
  let dropped = 0;
  let title = NO_DASH(oneLine(raw.title, DECK_LIMITS.title));
  if (!title || !grounded(title)) {
    if (title) dropped += 1;
    title = slide.title;
  }
  let subtitle: string | null = raw.subtitle == null ? null : NO_DASH(oneLine(raw.subtitle, DECK_LIMITS.subtitle)) || null;
  if (subtitle && !grounded(subtitle)) {
    dropped += 1;
    subtitle = slide.subtitle ?? null;
  }
  const bullets = (Array.isArray(raw.bullets) ? raw.bullets : [])
    .map((b: any) => ({
      text: NO_DASH(oneLine(typeof b === "string" ? b : b?.text, DECK_LIMITS.bullet)),
      kind: b?.kind === "question" || b?.kind === "action" ? b.kind : "statement",
    }))
    .filter((b: { text: string }) => {
      if (!b.text) return false;
      if (!grounded(b.text)) {
        dropped += 1;
        return false;
      }
      return true;
    })
    .slice(0, GENERATED_BULLETS);
  let notes = multiLine(raw.notes, DECK_LIMITS.notes) || null;
  if (notes && !grounded(notes)) {
    dropped += 1;
    notes = null;
  }
  if (title === slide.title && !bullets.length && !notes) return null;
  return { title, subtitle, bullets, notes, dropped };
}
