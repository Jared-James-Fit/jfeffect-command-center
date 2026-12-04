/**
 * A meeting's presentation, server side (deck.ts has the rules): the body of
 * every server function in deck.functions.ts, plus what the meeting's refresh
 * (meetings.server.ts refreshMeeting) and the shared screen (getPresentation)
 * read.
 *
 * The caller is checked first (the same staff check as every meeting,
 * assertStaffReachesClient); every write after that is the service role's,
 * worked out from the row as it is when written (writeFresh), so an edit, a
 * refresh and Cleo landing at once never undo each other. The deck itself is
 * the coach's only: the shared screen reads `presentationSlides`, which goes
 * through athleteDeck and never returns the deck.
 */
import type { Caller } from "./sessions.ops.server";
import { CALLS_MEETINGS_RELEASED, requireMeetingRelease } from "./release";
import { admin, assertReach, hasCleo } from "./sessions.server";
import {
  applyCleoDraft,
  applyDeckOp,
  athleteDeck,
  buildDeck,
  checkSlideDraft,
  contentTouched,
  deckEventOf,
  deckForRow,
  deckUpdates,
  followPlanPrivacy,
  normalizeDeck,
  sameDeck,
  slideRewriteInput,
  type AthleteSlide,
  type Deck,
  type DeckOp,
  type DeckTemplateKey,
  type MeetingFormSummary,
} from "./deck";
import { normalizeAgenda } from "./prepare";

type Db = any;

async function reach(c: Caller, sessionId: string) {
  requireMeetingRelease();
  const { supabase, userId } = c;
  const { data: s, error } = await supabase.from("coaching_sessions").select("*").eq("id", sessionId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) throw new Error("You can't see this meeting.");
  if (!c.trusted) await assertReach(supabase, userId, (s as any).client_id);
  return { session: s as any, supabase, userId, sb: await admin() };
}

/** The meeting's forms as the deck reads them; null when they can't be read (then a stored deck isn't merged). */
async function loadForms(sb: Db, sessionId: string): Promise<MeetingFormSummary[] | null> {
  try {
    const { meetingFormSummaries } = await import("./forms.ops.server");
    return (await meetingFormSummaries(sb, sessionId)) as MeetingFormSummary[];
  } catch (e) {
    console.warn("[deck] forms not read", sessionId, (e as Error)?.message);
    return null;
  }
}

async function firstNameOf(db: Db, clientId: string): Promise<string | null> {
  try {
    const { data } = await db.from("clients").select("first_name, preferred_name").eq("id", clientId).maybeSingle();
    return ((data as any)?.preferred_name || (data as any)?.first_name || null) as string | null;
  } catch {
    return null;
  }
}

export type DeckInputs = { firstName: string | null; forms: MeetingFormSummary[] | null };

/** What the meeting's deck is made from besides its plan: the client's first name and the forms linked to it. */
export async function deckInputs(sb: Db, s: { id: string; client_id: string }): Promise<DeckInputs> {
  const [firstName, forms] = await Promise.all([firstNameOf(sb, s.client_id), loadForms(sb, s.id)]);
  return { firstName, forms };
}

/** Open commitments the client agreed to (the shared screen's "Your part" block reads them). */
async function openCommitments(db: Db, clientId: string): Promise<Array<{ owner: "coach" | "athlete"; text: string }>> {
  try {
    const { data } = await db
      .from("coaching_session_commitments")
      .select("owner, text, status, confirmed")
      .eq("client_id", clientId)
      .eq("status", "open")
      .eq("confirmed", true)
      .order("created_at")
      .limit(20);
    return ((data ?? []) as any[])
      .map((c) => ({ owner: (c.owner === "coach" ? "coach" : "athlete") as "coach" | "athlete", text: String(c.text ?? "") }))
      .filter((c) => c.text.trim());
  } catch {
    return [];
  }
}

const answersOf = (forms: MeetingFormSummary[] | null): Record<string, string> =>
  Object.fromEntries((forms ?? []).flatMap((f) => (f.formId ? f.answers.map((a) => [`${f.formId}:${a.id}`, a.value] as const) : [])));

/**
 * The shared screen's slides when the meeting has a deck on file (else null:
 * the shared screen reads the plan as it always has). Merged with the plan in
 * memory when it changed since (never written from here), then only what may
 * be shown (athleteDeck): never the deck itself.
 */
export async function presentationSlides(supabase: Db, sb: Db, s: any): Promise<AthleteSlide[] | null> {
  if (!CALLS_MEETINGS_RELEASED) return null;
  if (!normalizeDeck(s.deck)) return null;
  const inputs = await deckInputs(sb, s);
  const { deck } = deckForRow(s, inputs, new Date().toISOString());
  const needsCommitments = deck.slides.some((x) => !x.hidden && x.blocks.some((b) => b.share && b.kind === "commitments"));
  const commitments = needsCommitments ? await openCommitments(supabase, s.client_id) : [];
  return athleteDeck(deck, {
    answers: answersOf(inputs.forms),
    decisions: ((s.live?.decisions ?? []) as unknown[]).map(String),
    commitments,
  });
}

/**
 * A stored deck brought up to date with the plan, inside the meeting's own
 * refresh (meetings.server.ts refreshMeeting calls this in its writeFresh
 * compute, with the row as it is and the plan it's about to write). Null when
 * there's no deck on file or nothing changed.
 */
export function mergedDeckPatch(row: any, agenda: unknown, event: unknown, inputs: DeckInputs | null, now: string): Record<string, unknown> | null {
  if (!inputs || !normalizeDeck(row.deck)) return null;
  const r = deckForRow({ ...row, agenda, event }, inputs, now);
  if (!r.stored || !r.changed) return null;
  return { deck: r.deck, deck_updated_at: now };
}

/* ------------------------------------------------------------------ */
/* The editor's reads and writes                                       */

export async function getDeck(c: Caller, data: { sessionId: string }) {
  const { session, supabase, sb, userId } = await reach(c, data.sessionId);
  const now = new Date().toISOString();
  const inputs = await deckInputs(sb, session);
  let s = session;
  let r = deckForRow(s, inputs, now);
  // a deck on file follows its plan when the editor opens (the coach's edits always stay)
  if (r.stored && r.changed) {
    const { writeFresh } = await import("./fresh-write.server");
    const res = await writeFresh(sb, s.id, (row) => {
      const x = deckForRow(row, inputs, now);
      return x.stored && x.changed ? { deck: x.deck, deck_updated_at: now } : null;
    }, { first: s });
    if (res?.row) s = res.row;
    r = { ...deckForRow(s, inputs, now), changes: r.changes };
  }
  const [cleo, commitments] = await Promise.all([hasCleo(supabase, userId), openCommitments(supabase, s.client_id)]);
  const agenda = normalizeAgenda(s.agenda);
  return {
    deck: r.deck,
    stored: r.stored,
    changes: r.changes,
    updates: deckUpdates(r.deck).map((u) => ({ slideId: u.slideId, title: u.title, reason: u.reason, at: u.at })),
    forms: inputs.forms ?? [],
    formsRead: inputs.forms !== null,
    client: { id: s.client_id as string, firstName: inputs.firstName },
    session: {
      id: s.id as string,
      status: s.status as string,
      purpose: (s.purpose ?? null) as string | null,
      scheduledAt: (s.scheduled_at ?? null) as string | null,
      format: s.format as string,
      title: (s.event?.title ?? null) as string | null,
      updatedAt: s.updated_at as string,
    },
    /** what a template switch builds from (the editor works it out at once, the server again) */
    seed: { agenda, event: deckEventOf(s.event) },
    live: { decisions: ((s.live?.decisions ?? []) as unknown[]).map(String).slice(0, 12), commitments },
    cleo,
  };
}

const NEEDS_INPUTS = (ops: DeckOp[]) => ops.some((o) => o.op === "template");

export async function updateDeck(c: Caller, data: { sessionId: string; ops: DeckOp[] }) {
  const { session, sb, userId } = await reach(c, data.sessionId);
  const { writeFresh } = await import("./fresh-write.server");
  const now = new Date().toISOString();
  let inputs: DeckInputs | null = null;
  const need = async () => (inputs ??= await deckInputs(sb, session));
  let created = false;
  const res = await writeFresh(
    sb,
    session.id,
    async (row) => {
      const stored = normalizeDeck(row.deck);
      // the first edit stores the deck the coach was looking at (the plan's, with its forms)
      if (!stored || NEEDS_INPUTS(data.ops)) await need();
      // what the plan now keeps private is off it before the edit lands (every read does the same)
      const base: Deck = stored
        ? followPlanPrivacy(stored, row.agenda, now)
        : buildDeck(row.agenda, { purpose: row.purpose ?? null, event: deckEventOf(row.event), firstName: inputs?.firstName ?? null, forms: inputs?.forms ?? null, now });
      const seed = (key: DeckTemplateKey) =>
        buildDeck(row.agenda, { template: key, event: deckEventOf(row.event), firstName: inputs?.firstName ?? null, forms: inputs?.forms ?? null, now });
      let deck = base;
      for (const op of data.ops) deck = applyDeckOp(deck, op, now, { seed });
      if (stored && sameDeck(deck, stored)) return null;
      created = !stored;
      return { deck, deck_updated_at: now };
    },
    { first: session },
  );
  if (created) {
    const { logSessionEvent } = await import("./sessions.server");
    await logSessionEvent(sb, { sessionId: session.id, clientId: session.client_id, actorId: userId, actor: "coach", action: "deck_created", detail: {} });
  }
  const row = res?.row ?? session;
  return { deck: normalizeDeck(row.deck), updatedAt: (row.deck_updated_at ?? null) as string | null };
}

/** Read the plan again (a booked call's refresh, forms that came in) and bring the deck up to date with it. */
export async function refreshDeck(c: Caller, data: { sessionId: string }) {
  const { session, supabase, sb } = await reach(c, data.sessionId);
  if ((session.status === "ready" || session.status === "preparing") && session.format !== "retrospective") {
    try {
      const { refreshMeeting } = await import("./meetings.server");
      await refreshMeeting(supabase, sb, session, { includeTests: !!c.trusted });
    } catch (e) {
      console.warn("[deck] plan refresh", session.id, (e as Error)?.message);
    }
  }
  return getDeck(c, data);
}

/* ------------------------------------------------------------------ */
/* Cleo, one slide at a time                                           */

const SLIDE_SYSTEM = `You are Cleo, the coaching assistant inside JF Effect, rewriting one slide a strength coach will show their client on a shared screen during a meeting. You sharpen the wording; the coach decides.

You get the slide as it shows now: its title, its subtitle and its points. Rewrite it so it reads at a glance on a screen: a short title (two to six words), an optional one-line subtitle, and at most five short points (under twelve words each where you can), in plain words, spoken to the client ("you"), direct and warm.

Rules:
- Use only what the slide already says. Never add a fact, a number, a name, a date or a promise that isn't on it. Keep every number exactly as written, with its unit.
- Keep what matters; merge points that say the same thing.
- A question stays a question (kind "question"); something to do is kind "action"; the rest are "statement".
- No hype, no emojis, no dashes, no exclamation marks, no AI phrasing, no medical advice.
- notes: what the coach could say out loud for this slide, two to four short sentences, first person, from the same content only.
- If the coach gave an instruction, follow it within these rules.

Answer with JSON only:
{"title": "...", "subtitle": "..." or null, "bullets": [{"text": "...", "kind": "statement"}], "notes": "..."}`;

/**
 * Cleo rewrites one slide from what it shows (never a private point or the
 * coach's notes), checked before it's kept: every number must be on the slide
 * already. An untouched slide takes it at once (the editor offers Undo); one
 * the coach edited keeps it as a draft to Accept or Dismiss. Only for someone
 * with Cleo, and only when the client allows their data to reach AI services.
 */
export async function regenerateSlide(c: Caller, data: { sessionId: string; slideId: string; instruction?: string | null }) {
  const { session, supabase, sb, userId } = await reach(c, data.sessionId);
  if (!(await hasCleo(supabase, userId))) throw new Error("Cleo isn't switched on for you. An admin turns it on in Settings, AI & Cleo.");
  const { requireClientAiConsent } = await import("@/lib/ai-consent/consent.server");
  await requireClientAiConsent(session.client_id);
  const now = new Date().toISOString();
  const inputs = await deckInputs(sb, session);
  const deck = deckForRow(session, inputs, now).deck;
  const slide = deck.slides.find((x) => x.id === data.slideId);
  if (!slide) throw new Error("That slide isn't on this presentation any more.");

  const { askRoute } = await import("@/lib/ai/route-call.server");
  let text = "";
  try {
    const reply = await askRoute(
      "session_slide",
      { system: SLIDE_SYSTEM, prompt: slideRewriteInput(slide, data.instruction), timeoutMs: 60_000, tag: "session_slide" },
      { sb, scope: { clientId: session.client_id } },
    );
    text = reply.text;
  } catch (e) {
    console.warn("[deck] slide rewrite", session.id, (e as Error)?.message);
    throw new Error("Cleo couldn't rewrite this slide right now. Try again in a minute.");
  }
  const draft = checkSlideDraft(text, slide, data.instruction);
  if (!draft) throw new Error("Cleo's rewrite couldn't be used (it changed nothing or added facts). Try again, or edit it yourself.");
  const { dropped, ...clean } = draft;

  const { writeFresh } = await import("./fresh-write.server");
  let applied = false;
  const res = await writeFresh(
    sb,
    session.id,
    (row) => {
      const cur = deckForRow(row, inputs, now).deck;
      const i = cur.slides.findIndex((x) => x.id === slide.id);
      if (i < 0) return null;
      const target = cur.slides[i]!;
      const untouched = (target.source === "generated" || target.source === "template") && !contentTouched(target) && !target.cleo;
      applied = untouched;
      const next = untouched ? applyCleoDraft(target, clean, now) : { ...target, cleo: { draft: clean, at: now } };
      const slides = [...cur.slides];
      slides[i] = next;
      return { deck: { ...cur, slides, updatedAt: now }, deck_updated_at: now };
    },
    { first: session },
  );
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: session.id, clientId: session.client_id, actorId: userId, actor: "cleo", action: "slide_rewritten", detail: { slide_id: slide.id, applied, dropped } });
  const stored = normalizeDeck(res?.row?.deck);
  return { deck: stored, applied, dropped };
}
