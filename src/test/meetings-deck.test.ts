import { describe, expect, it, vi } from "vitest";
import {
  applyDeckOp,
  athleteDeck,
  buildDeck,
  checkSlideDraft,
  deckForRow,
  slideRewriteInput,
  contentTouched,
  deckDiffOps,
  deckInputsHash,
  deckOf,
  deckScript,
  deckUpdates,
  mergeDeck,
  normalizeDeck,
  safeUrl,
  sameDeck,
  slidesFromSections,
  stableJson,
  templateForPurpose,
  DECK_TEMPLATE_KEYS,
  type Deck,
  type DeckOp,
  type MeetingFormSummary,
} from "@/lib/coaching-sessions/deck";
import { applyAgendaOp, planAgenda, type SessionPrep } from "@/lib/coaching-sessions/prepare";
import { slideIndexFor } from "@/lib/coaching-sessions/script";

const NOW = "2026-12-02T15:00:00.000Z";
const LATER = "2026-12-02T16:00:00.000Z";

const prep = (over: Partial<SessionPrep> = {}): SessionPrep => ({
  objective: "Lock in the peak for Total Fortification",
  outcome: "They leave knowing the last two weeks and the openers",
  connect: [{ text: "How's the new job been?", source: "record", slot: "connect-job", kind: "question" }],
  goingWell: [{ text: "Squat up 7.5 kg in 6 weeks", source: "record", slot: "win-squat" }],
  observations: [{ text: "3 of 12 planned workouts have no log in the last 4 weeks", source: "record", slot: "unlogged" }],
  improve: [{ text: "PRIVATE-READ weight trend sits above the class", source: "read", slot: "wm-trend" }],
  recommendations: [{ text: "Hold the plan steady through the taper", source: "read", slot: "rec-stay" }],
  athleteNeeds: [],
  coachNeeds: [],
  clientActions: [{ text: "Log every session, even short ones", source: "read", slot: "action-log" }],
  coachActions: [],
  clarify: [{ text: "Were those 3 sessions done and not logged?", source: "read", slot: "clarify-unlogged", clarify: true }],
  missing: [],
  decisions: [],
  milestones: [],
  nextObjective: "Openers settled by Dec 1",
  carriedOver: [],
  ...over,
});

const agendaOf = (over: Partial<SessionPrep> = {}) => planAgenda(prep(over), { minutes: 20, format: "call", firstName: "Shaina", now: NOW });

const forms: MeetingFormSummary[] = [
  {
    linkId: "link-1",
    formId: "form-precall",
    title: "Before our call",
    status: "submitted",
    required: false,
    answers: [
      { id: "q1", label: "What do you want to cover", value: "PRIVATE-ANSWER my knee has been sore" },
      { id: "q2", label: "Sleep", value: "About 7 hours" },
    ],
    unanswered: [],
    submittedAt: NOW,
  },
  {
    linkId: "link-2",
    formId: "form-checklist",
    title: "Meet checklist",
    status: "partial",
    required: true,
    answers: [],
    unanswered: ["Have you registered for the meet", "Do you have your singlet"],
    submittedAt: null,
  },
];

const event = { title: "Total Fortification", kind: "competition", date: "2026-12-12", daysOut: 10, phase: "Final preparation", weightClass: "63" };

const base = (over: Partial<SessionPrep> = {}) =>
  buildDeck(agendaOf(over), { template: "check_in", firstName: "Shaina", event, forms, now: NOW });

describe("templates", () => {
  it("picks a template from the meeting's purpose, then its event", () => {
    expect(templateForPurpose("onboarding")).toBe("onboarding");
    expect(templateForPurpose("competition_prep")).toBe("competition_prep");
    expect(templateForPurpose("Meet day plan")).toBe("gameday");
    expect(templateForPurpose("Talk about her nutrition and macros")).toBe("nutrition_review");
    expect(templateForPurpose("Review the last block")).toBe("program_review");
    expect(templateForPurpose("Monthly progress review")).toBe("progress_review");
    expect(templateForPurpose("training_feedback")).toBe("program_review");
    expect(templateForPurpose(null, "competition")).toBe("competition_prep");
    expect(templateForPurpose("", null)).toBe("check_in");
  });
});

describe("buildDeck", () => {
  it("is deterministic and ties every generated bullet to its talking point", () => {
    const a = base();
    const b = base();
    expect(stableJson(a)).toBe(stableJson(b));
    expect(a.slides[0]!.id).toBe("title");
    expect(a.slides[0]!.layout).toBe("title");
    const stageSlides = a.slides.filter((s) => s.id.startsWith("s-"));
    for (const s of stageSlides) {
      expect(s.bullets.length).toBeGreaterThan(0);
      for (const b of s.bullets) {
        expect(b.pointId).toBeTruthy();
        expect(b.id).toBe(`pt:${b.pointId}`);
      }
    }
    // the closing slide carries the next objective
    expect(a.slides[a.slides.length - 1]!.id).toBe("closing");
    expect(a.slides[a.slides.length - 1]!.subtitle).toContain("Openers settled");
  });

  it("keeps private points off the shared screen and never makes an empty slide", () => {
    const d = base();
    const evaluate = d.slides.find((s) => s.stage === "evaluate")!;
    const read = evaluate.bullets.find((b) => b.text.includes("PRIVATE-READ"));
    expect(read?.share).toBe(false);
    for (const s of d.slides) expect(s.title.trim()).not.toBe("");
    // a stage with nothing in it gets no slide
    const none = buildDeck(agendaOf({ goingWell: [] }), { template: "check_in", now: NOW });
    expect(none.slides.some((s) => s.stage === "recognize")).toBe(false);
    // blank: a title only
    const blank = buildDeck(agendaOf(), { template: "blank", now: NOW });
    expect(blank.slides.map((s) => s.id)).toEqual(["title"]);
  });

  it("leaves a private objective off the title", () => {
    const agenda = { ...agendaOf(), objective: "PRIVATE-OBJECTIVE talk about leaving", objectivePrivate: true };
    const d = buildDeck(agenda, { template: "check_in", firstName: "Shaina", now: NOW });
    expect(JSON.stringify(athleteDeck(d))).not.toContain("PRIVATE-OBJECTIVE");
    expect(d.slides[0]!.subtitle).not.toContain("PRIVATE-OBJECTIVE");
  });

  it("adds the client's answers (private by default) and what's unanswered as questions", () => {
    const d = base();
    const f = d.slides.find((s) => s.id === "forms")!;
    expect(f.title).toBe("Your questions and concerns");
    expect(f.bullets.every((b) => !b.share && b.source === "form")).toBe(true);
    expect(f.bullets.map((b) => b.text).join(" ")).toContain("About 7 hours");
    const ask = d.slides.find((s) => s.id === "forms-ask")!;
    expect(ask.layout).toBe("questions");
    expect(ask.bullets.map((b) => b.text)).toContain("Have you registered for the meet?");
    expect(ask.bullets.every((b) => b.kind === "question" && !b.share)).toBe(true);
    // right after catching up
    const ids = d.slides.map((s) => s.id);
    expect(ids.indexOf("forms")).toBe(ids.indexOf("s-connect") + 1);
    // no forms, no forms slides
    expect(buildDeck(agendaOf(), { template: "check_in", now: NOW }).slides.some((s) => s.id.startsWith("forms"))).toBe(false);
  });

  it("only puts weigh-ins where there's a class to make (or a nutrition review)", () => {
    const meet = buildDeck(agendaOf(), { template: "competition_prep", event, now: NOW });
    expect(meet.slides.flatMap((s) => s.blocks).some((b) => b.kind === "visual" && b.visual === "bodyweight")).toBe(true);
    const plain = buildDeck(agendaOf(), { template: "competition_prep", event: { ...event, weightClass: null }, now: NOW });
    expect(plain.slides.flatMap((s) => s.blocks).some((b) => b.kind === "visual" && b.visual === "bodyweight")).toBe(false);
    // the countdown only with a dated event ahead
    expect(meet.slides[0]!.blocks.some((b) => b.kind === "visual" && b.visual === "countdown")).toBe(true);
    expect(buildDeck(agendaOf(), { template: "check_in", now: NOW }).slides[0]!.blocks).toEqual([]);
  });

  it("every template builds a deck with a title slide", () => {
    for (const t of DECK_TEMPLATE_KEYS) {
      const d = buildDeck(agendaOf(), { template: t, event, forms, now: NOW });
      expect(d.template).toBe(t);
      expect(d.slides[0]!.id).toBe("title");
      expect(new Set(d.slides.map((s) => s.id)).size).toBe(d.slides.length);
    }
  });
});

describe("mergeDeck", () => {
  it("the same plan changes nothing", () => {
    const prev = base();
    const { deck, changes } = mergeDeck(prev, base(), LATER);
    expect(changes).toEqual([]);
    expect(sameDeck(deck, prev)).toBe(true);
    expect(deck.updatedAt).toBe(prev.updatedAt);
  });

  it("an untouched slide follows its points; an edited one gets an update to review instead", () => {
    let prev = base();
    // the coach edits the recognize slide's title
    prev = applyDeckOp(prev, { op: "put_slide", id: "s-recognize", title: "Your wins" }, NOW);
    const next = base({
      goingWell: [
        { text: "Squat up 10 kg in 6 weeks", source: "record", slot: "win-squat" },
        { text: "Bench up 5 kg", source: "record", slot: "win-bench" },
      ],
      observations: [{ text: "2 of 12 planned workouts have no log in the last 4 weeks", source: "record", slot: "unlogged" }],
    });
    const { deck, changes } = mergeDeck(prev, next, LATER);
    // untouched: followed
    const evaluate = deck.slides.find((s) => s.id === "s-evaluate")!;
    expect(evaluate.bullets.map((b) => b.text).join()).toContain("2 of 12 planned workouts");
    // touched: unchanged, an update waits
    const recognize = deck.slides.find((s) => s.id === "s-recognize")!;
    expect(recognize.title).toBe("Your wins");
    expect(recognize.bullets.map((b) => b.text).join()).toContain("Squat up 7.5 kg");
    const updates = deckUpdates(deck);
    expect(updates.map((u) => u.slideId)).toEqual(["s-recognize"]);
    expect(updates[0]!.reason).toContain("1 new point");
    expect(updates[0]!.next.title).toBe("Your wins");
    expect(changes.some((c) => c.startsWith("Update to review"))).toBe(true);

    // applying it keeps the coach's title and brings the plan's points
    const applied = applyDeckOp(deck, { op: "apply_update", id: "s-recognize" }, LATER);
    const r = applied.slides.find((s) => s.id === "s-recognize")!;
    expect(r.title).toBe("Your wins");
    expect(r.bullets.map((b) => b.text)).toEqual(["Squat up 10 kg in 6 weeks", "Bench up 5 kg"]);
    expect(deckUpdates(applied)).toEqual([]);

    // a dismissed update isn't offered again for the same plan
    const dismissed = applyDeckOp(deck, { op: "dismiss_update", id: "s-recognize" }, LATER);
    expect(deckUpdates(mergeDeck(dismissed, next, LATER).deck)).toEqual([]);
  });

  it("never brings back a point the coach took off, never touches their slides, hidden slides or order", () => {
    let prev = base();
    const evaluate = prev.slides.find((s) => s.id === "s-evaluate")!;
    const gone = evaluate.bullets[0]!;
    prev = applyDeckOp(prev, { op: "bullet_remove", slideId: "s-evaluate", id: gone.id }, NOW);
    prev = applyDeckOp(prev, { op: "add_slide", id: "c-mine", afterId: "title", layout: "points", title: "My own slide" }, NOW);
    prev = applyDeckOp(prev, { op: "bullet_add", slideId: "c-mine", id: "b-1", text: "COACH-WROTE this" }, NOW);
    prev = applyDeckOp(prev, { op: "hide", id: "s-coach", hidden: true }, NOW);
    const ids = prev.slides.map((s) => s.id);
    const reordered = [ids[0]!, "s-execute", ...ids.slice(1).filter((x) => x !== "s-execute")];
    prev = applyDeckOp(prev, { op: "order", ids: reordered }, NOW);
    const { deck } = mergeDeck(prev, base(), LATER);
    expect(deck.slides.map((s) => s.id)).toEqual(prev.slides.map((s) => s.id));
    expect(deck.slides.find((s) => s.id === "s-evaluate")!.bullets.some((b) => b.id === gone.id)).toBe(false);
    expect(deckUpdates(deck).some((u) => u.slideId === "s-evaluate")).toBe(false);
    expect(deck.slides.find((s) => s.id === "c-mine")!.bullets[0]!.text).toBe("COACH-WROTE this");
    expect(deck.slides.find((s) => s.id === "s-coach")!.hidden).toBe(true);
  });

  it("adds a stage that appears where the plan puts it, and drops an untouched one that empties", () => {
    const prev = buildDeck(agendaOf({ goingWell: [] }), { template: "check_in", firstName: "Shaina", event, forms, now: NOW });
    expect(prev.slides.some((s) => s.id === "s-recognize")).toBe(false);
    const { deck, changes } = mergeDeck(prev, base(), LATER);
    const ids = deck.slides.map((s) => s.id);
    expect(ids).toContain("s-recognize");
    expect(ids.indexOf("s-recognize")).toBeLessThan(ids.indexOf("s-evaluate"));
    expect(deck.slides.find((s) => s.id === "s-recognize")!.addedAt).toBe(LATER);
    expect(changes).toContain("New slide: What's going well");

    const back = mergeDeck(deck, prev, LATER).deck;
    expect(back.slides.some((s) => s.id === "s-recognize")).toBe(false);
    // unless the coach worked on it
    const edited = applyDeckOp(deck, { op: "notes", id: "s-recognize", notes: "Mine" }, LATER);
    expect(mergeDeck(edited, prev, LATER).deck.slides.some((s) => s.id === "s-recognize")).toBe(true);
  });

  it("follows a plan point the coach rewrote in the plan editor, when the slide is untouched", () => {
    const agenda = agendaOf();
    const win = agenda.sections.find((s) => s.key === "recognize")!.items[0]!;
    const prev = buildDeck(agenda, { template: "check_in", now: NOW });
    const edited = applyAgendaOp(agenda, { op: "edit", id: win.id, text: "Squat up 7.5 kg, a lifetime best" }, NOW);
    const next = buildDeck(edited, { template: "check_in", now: NOW });
    expect(deckInputsHash({ agenda: edited, template: "check_in" })).not.toBe(deckInputsHash({ agenda, template: "check_in" }));
    const merged = mergeDeck(prev, next, LATER).deck;
    expect(merged.slides.find((s) => s.id === "s-recognize")!.bullets[0]!.text).toBe("Squat up 7.5 kg, a lifetime best");
  });
});

describe("applyDeckOp", () => {
  it("adds, duplicates, hides generated slides and deletes the coach's own", () => {
    let d = base();
    d = applyDeckOp(d, { op: "add_slide", id: "c-1", afterId: "s-coach", layout: "quote", title: "Trust the taper" }, NOW);
    const at = d.slides.findIndex((s) => s.id === "c-1");
    expect(d.slides[at - 1]!.id).toBe("s-coach");
    expect(d.slides[at]!.source).toBe("coach");
    d = applyDeckOp(d, { op: "duplicate", id: "s-evaluate", newId: "c-2" }, NOW);
    const copy = d.slides.find((s) => s.id === "c-2")!;
    expect(copy.source).toBe("coach");
    expect(copy.bullets.every((b) => b.edited && !/^(pt|fa|ask):/.test(b.id))).toBe(true);
    d = applyDeckOp(d, { op: "remove", id: "s-evaluate" }, NOW);
    expect(d.slides.find((s) => s.id === "s-evaluate")!.hidden).toBe(true);
    d = applyDeckOp(d, { op: "remove", id: "c-1" }, NOW);
    expect(d.slides.some((s) => s.id === "c-1")).toBe(false);
  });

  it("marks what the coach changed, and a no-op returns the same deck", () => {
    const d = base();
    const same = applyDeckOp(d, { op: "put_slide", id: "s-coach", title: d.slides.find((s) => s.id === "s-coach")!.title }, NOW);
    expect(same).toBe(d);
    expect(applyDeckOp(d, { op: "hide", id: "nope", hidden: true }, NOW)).toBe(d);
    const t = applyDeckOp(d, { op: "layout", id: "s-coach", layout: "split" }, NOW);
    const s = t.slides.find((x) => x.id === "s-coach")!;
    expect(s.layout).toBe("split");
    expect(s.edited).toContain("layout");
    expect(contentTouched(s)).toBe(true);
    const n = applyDeckOp(d, { op: "notes", id: "s-coach", notes: "Slow down here." }, NOW);
    const ns = n.slides.find((x) => x.id === "s-coach")!;
    expect(ns.notes).toBe("Slow down here.");
    expect(contentTouched(ns)).toBe(false);
  });

  it("edits bullets and blocks, and refuses a link that isn't https", () => {
    let d = base();
    d = applyDeckOp(d, { op: "bullet_add", slideId: "s-coach", id: "b-x", text: "Add a pause squat?" }, NOW);
    const b = d.slides.find((s) => s.id === "s-coach")!.bullets.find((x) => x.id === "b-x")!;
    expect(b.kind).toBe("question");
    expect(b.share).toBe(true);
    d = applyDeckOp(d, { op: "bullet_share", slideId: "s-coach", id: "b-x", share: false }, NOW);
    expect(d.slides.find((s) => s.id === "s-coach")!.bullets.find((x) => x.id === "b-x")!.share).toBe(false);
    const before = d;
    d = applyDeckOp(d, { op: "block_add", slideId: "s-coach", block: { id: "k-1", kind: "image", url: "javascript:alert(1)", share: true } }, NOW);
    expect(d).toBe(before);
    expect(safeUrl("http://example.com/a.png")).toBeNull();
    d = applyDeckOp(d, { op: "block_add", slideId: "s-coach", block: { id: "k-2", kind: "stat", label: "Squat", value: "180 kg", share: true } }, NOW);
    d = applyDeckOp(d, { op: "block_edit", slideId: "s-coach", id: "k-2", patch: { value: "182.5 kg" } }, NOW);
    expect(d.slides.find((s) => s.id === "s-coach")!.blocks.find((x) => x.id === "k-2")).toMatchObject({ value: "182.5 kg" });
    // a generated block can't be forged
    const g = applyDeckOp(d, { op: "block_add", slideId: "s-coach", block: { id: "g:s-coach:visual:records", kind: "visual", visual: "records", share: true } }, NOW);
    expect(g).toBe(d);
  });

  it("a template switch re-seeds only untouched generated slides", () => {
    const agenda = agendaOf();
    const seed = (key: Deck["template"]) => buildDeck(agenda, { template: key, firstName: "Shaina", event, forms, now: NOW });
    let d = seed("check_in");
    d = applyDeckOp(d, { op: "put_slide", id: "s-coach", title: "COACH-TITLE" }, NOW);
    d = applyDeckOp(d, { op: "add_slide", id: "c-9", afterId: "s-evaluate", layout: "points", title: "Extra" }, NOW);
    const next = applyDeckOp(d, { op: "template", key: "competition_prep" }, NOW, { seed });
    expect(next.template).toBe("competition_prep");
    expect(next.slides.find((s) => s.id === "s-coach")!.title).toBe("COACH-TITLE");
    expect(next.slides.some((s) => s.id === "c-9")).toBe(true);
    // the evaluate slide is the competition template's now
    expect(next.slides.find((s) => s.id === "s-evaluate")!.title).toBe("Where you are");
    // the competition template doesn't have a connect slide
    expect(next.slides.some((s) => s.id === "s-connect")).toBe(false);
  });

  it("accepting Cleo's draft uses its words, shown, and a refresh leaves them", () => {
    let d = base();
    const i = d.slides.findIndex((s) => s.id === "s-coach");
    d = { ...d, slides: d.slides.map((s, n) => (n === i ? { ...s, cleo: { draft: { title: "Stay the course", bullets: [{ text: "Same plan, sharper sleep", kind: "statement" }] }, at: NOW } } : s)) };
    const a = applyDeckOp(d, { op: "accept_cleo", id: "s-coach" }, NOW);
    const s = a.slides.find((x) => x.id === "s-coach")!;
    expect(s.source).toBe("cleo");
    expect(s.title).toBe("Stay the course");
    expect(s.bullets[0]!.share).toBe(true);
    expect(s.cleo ?? null).toBeNull();
    // the same ids however many times it's applied (the screen and the server agree)
    const b = applyDeckOp(d, { op: "accept_cleo", id: "s-coach" }, LATER);
    expect(b.slides.find((x) => x.id === "s-coach")!.bullets[0]!.id).toBe(s.bullets[0]!.id);
    const merged = mergeDeck(a, base(), LATER).deck;
    expect(merged.slides.find((x) => x.id === "s-coach")!.title).toBe("Stay the course");
  });

  it("undo and redo are diffs: back exactly, forward exactly", () => {
    const steps: DeckOp[][] = [
      [{ op: "add_slide", id: "c-1", afterId: "title", layout: "points", title: "Mine" }],
      [{ op: "bullet_add", slideId: "c-1", id: "b-1", text: "One" }],
      [{ op: "remove", id: "s-evaluate" }],
      [{ op: "order", ids: ["title", "s-coach"] }],
      [{ op: "remove", id: "c-1" }],
      [{ op: "meta", title: "Peak week" }],
    ];
    let d = base();
    for (const ops of steps) {
      const before = d;
      const after = ops.reduce((acc, op) => applyDeckOp(acc, op, NOW), before);
      const undone = deckDiffOps(after, before).reduce((acc, op) => applyDeckOp(acc, op, NOW), after);
      expect(stableJson({ ...undone, updatedAt: 0, titleEdited: 0 })).toBe(stableJson({ ...before, updatedAt: 0, titleEdited: 0 }));
      const redone = deckDiffOps(before, after).reduce((acc, op) => applyDeckOp(acc, op, NOW), undone);
      expect(stableJson({ ...redone, updatedAt: 0, titleEdited: 0 })).toBe(stableJson({ ...after, updatedAt: 0, titleEdited: 0 }));
      d = after;
    }
  });

  it("an update applied and undone comes back for review", () => {
    let prev = base();
    prev = applyDeckOp(prev, { op: "put_slide", id: "s-recognize", title: "Your wins" }, NOW);
    const next = base({ goingWell: [{ text: "Squat up 10 kg", source: "record", slot: "win-squat" }] });
    const withUpdate = mergeDeck(prev, next, LATER).deck;
    const applied = applyDeckOp(withUpdate, { op: "apply_update", id: "s-recognize" }, LATER);
    const undone = deckDiffOps(applied, withUpdate).reduce((acc, op) => applyDeckOp(acc, op, LATER), applied);
    expect(deckUpdates(undone).map((u) => u.slideId)).toEqual(["s-recognize"]);
  });
});

describe("athleteDeck (what the shared screen gets)", () => {
  it("never carries notes, hidden slides, private bullets or blocks, Cleo's drafts or updates", () => {
    let d = base();
    d = applyDeckOp(d, { op: "notes", id: "s-coach", notes: "SECRET-NOTES do not say this" }, NOW);
    d = applyDeckOp(d, { op: "add_slide", id: "c-hidden", afterId: "title", layout: "points", title: "HIDDEN-SLIDE-TITLE" }, NOW);
    d = applyDeckOp(d, { op: "hide", id: "c-hidden", hidden: true }, NOW);
    d = applyDeckOp(d, { op: "bullet_add", slideId: "s-coach", id: "b-p", text: "PRIVATE-BULLET just for me", share: false }, NOW);
    d = applyDeckOp(d, { op: "block_add", slideId: "s-coach", block: { id: "k-p", kind: "stat", label: "PRIVATE-STAT", value: "1", share: false } }, NOW);
    d = applyDeckOp(d, { op: "block_add", slideId: "s-coach", block: { id: "k-f", kind: "form_answer", formId: "form-precall", questionId: "q1", label: "Your words", share: true } }, NOW);
    const i = d.slides.findIndex((s) => s.id === "s-evaluate");
    d = { ...d, slides: d.slides.map((s, n) => (n === i ? { ...s, cleo: { draft: { title: "CLEO-DRAFT-TITLE", bullets: [{ text: "CLEO-DRAFT-BULLET", kind: "statement" }] }, at: NOW } } : s)) };
    d = applyDeckOp(d, { op: "put_slide", id: "s-recognize", title: "Wins" }, NOW);
    d = mergeDeck(d, base({ goingWell: [{ text: "PENDING-UPDATE-TEXT", source: "record", slot: "win-squat" }] }), LATER).deck;
    expect(deckUpdates(d).length).toBe(1);

    const out = athleteDeck(d);
    const json = JSON.stringify(out);
    for (const secret of [
      "SECRET-NOTES",
      "HIDDEN-SLIDE-TITLE",
      "PRIVATE-BULLET",
      "PRIVATE-STAT",
      "CLEO-DRAFT",
      "PENDING-UPDATE-TEXT",
      "PRIVATE-READ",
      "PRIVATE-ANSWER",
      "(For you)",
      "My read",
    ])
      expect(json).not.toContain(secret);
    for (const key of ['"notes"', '"source"', '"edited"', '"cleo"', '"pending"', '"pointId"', '"basis"', '"hidden"', '"share"'])
      expect(json).not.toContain(key);
    // a form answer shows only when the server resolved it, and only the shown one
    expect(out.flatMap((s) => s.blocks).some((b) => b.kind === "form_answer")).toBe(false);
    const resolved = athleteDeck(d, { answers: { "form-precall:q1": "I want to talk about openers" } });
    const fa = resolved.flatMap((s) => s.blocks).find((b) => b.kind === "form_answer");
    expect(fa).toMatchObject({ kind: "form_answer", value: "I want to talk about openers" });
    // hidden slides are left out, the rest keep their order and ids
    expect(out.map((s) => s.id)).toEqual(d.slides.filter((s) => !s.hidden).map((s) => s.id));
  });

  it("decisions and commitments show only when there are some, and only the owner's", () => {
    const d = base();
    const plain = athleteDeck(d);
    expect(plain.flatMap((s) => s.blocks).some((b) => b.kind === "decisions" || b.kind === "commitments")).toBe(false);
    const withThem = athleteDeck(d, {
      decisions: ["Openers 140 / 85 / 170"],
      commitments: [
        { owner: "athlete", text: "Log every session" },
        { owner: "coach", text: "COACH-TASK send the taper" },
      ],
    });
    const json = JSON.stringify(withThem);
    expect(json).toContain("Openers 140 / 85 / 170");
    expect(json).toContain("Log every session");
    expect(json).not.toContain("COACH-TASK");
  });

  it("the script follows the same slides by id", () => {
    let d = base();
    d = applyDeckOp(d, { op: "hide", id: "s-connect", hidden: true }, NOW);
    expect(deckScript(d).map((s) => s.id)).toEqual(athleteDeck(d).map((s) => s.id));
    expect(deckScript(d).every((s) => typeof s.notes === "string")).toBe(true);
  });
});

describe("reading and syncing", () => {
  it("reads a stored deck safely and falls back to the plan", () => {
    const d = base();
    const back = normalizeDeck(JSON.parse(JSON.stringify(d)));
    expect(sameDeck(back, d)).toBe(true);
    const odd = normalizeDeck({ slides: [{ id: "x", title: "T", layout: "nope", bullets: [{ id: "b", text: "" }] }] });
    expect(odd!.slides[0]).toMatchObject({ layout: "points", bullets: [] });
    expect(normalizeDeck(null)).toBeNull();
    const row = { agenda: agendaOf(), deck: null, purpose: "Meet prep", event: { title: "Total Fortification", kind: "competition", daysOut: 10 }, updated_at: NOW };
    expect(deckOf(row).template).toBe("competition_prep");
    expect(deckOf({ ...row, deck: d }).template).toBe("check_in");
  });

  it("slides from the plan (no deck on file) keep the old shared screen", () => {
    const s = slidesFromSections(
      { firstName: "Shaina", event: { title: "Total Fortification", daysOut: 10 }, minutes: 20, objective: "Lock in the peak", sections: [{ key: "recognize", title: "What's going well", minutes: 3, points: ["Squat up"], prompt: "p" }, { key: "execute", title: "Your plan", minutes: 4, points: [] }], agreed: ["Openers set"] },
      { 0: "countdown", 1: "records" },
    );
    expect(s.map((x) => x.id)).toEqual(["title", "s-recognize", "s-execute"]);
    expect(s[0]!.subtitle).toBe("Shaina, Lock in the peak");
    expect(s[1]!.blocks[0]).toMatchObject({ kind: "visual", visual: "records" });
    expect(s[2]!.blocks[0]).toMatchObject({ kind: "decisions", items: ["Openers set"] });
  });

  it("windows follow each other by slide id, then stage, never a wrong slide", () => {
    const deckSlides = [{ id: "title", stage: "title" }, { id: "forms", stage: null }, { id: "s-coach", stage: "coach" }];
    const planSlides = [{ key: "title" }, { key: "recognize" }, { key: "coach" }];
    expect(slideIndexFor(deckSlides, { id: "s-coach", index: 0 })).toBe(2);
    expect(slideIndexFor(planSlides, { id: "s-coach", stage: "coach", index: 1 })).toBe(2);
    // a slide the plan's script doesn't have: stay put
    expect(slideIndexFor(planSlides, { id: "forms", stage: null, index: 1 })).toBeNull();
    // an older message (index only)
    expect(slideIndexFor(planSlides, { index: 9 })).toBe(2);
  });
});

/* ------------------------------------------------------------------ */
/* Cleo's rewrite of one slide                                         */

describe("Cleo's slide rewrite", () => {
  it("only ever sees what the slide shows", () => {
    let d = base();
    d = applyDeckOp(d, { op: "bullet_add", slideId: "s-evaluate", id: "b-p", text: "PRIVATE-BULLET my read on her", share: false }, NOW);
    d = applyDeckOp(d, { op: "notes", id: "s-evaluate", notes: "SECRET-NOTES" }, NOW);
    const input = slideRewriteInput(d.slides.find((s) => s.id === "s-evaluate")!, "shorter");
    expect(input).toContain("3 of 12 planned workouts");
    expect(input).toContain("COACH'S INSTRUCTION: shorter");
    for (const secret of ["PRIVATE-BULLET", "PRIVATE-READ", "SECRET-NOTES"]) expect(input).not.toContain(secret);
  });

  it("keeps the slide's numbers and drops a point that adds one", () => {
    const slide = base().slides.find((s) => s.id === "s-evaluate")!;
    const ok = checkSlideDraft(
      '```json\n{"title": "Your training \u2014 lately", "subtitle": null, "bullets": [{"text": "3 of 12 workouts weren\'t logged", "kind": "statement"}, {"text": "You squatted 250 kg", "kind": "statement"}], "notes": "Let\'s look at logging."}\n```',
      slide,
    );
    expect(ok).not.toBeNull();
    expect(ok!.title).toBe("Your training, lately");
    expect(ok!.bullets.map((b) => b.text)).toEqual(["3 of 12 workouts weren't logged"]);
    expect(ok!.dropped).toBe(1);
    // a title with a number that isn't on the slide keeps the slide's own
    const t = checkSlideDraft('{"title": "Squat 300 kg", "bullets": [{"text": "Log every session"}]}', slide);
    expect(t!.title).toBe(slide.title);
    expect(checkSlideDraft("not json", slide)).toBeNull();
    expect(checkSlideDraft('{"title": ""}', slide)).toBeNull();
  });
});

describe("deckForRow", () => {
  it("builds from the plan with no deck on file, merges a stored one only when its inputs changed", () => {
    const agenda = agendaOf();
    const row = { agenda, deck: null, purpose: "check in", event: null, updated_at: NOW };
    const built = deckForRow(row, { firstName: "Shaina", forms }, NOW);
    expect(built.stored).toBe(false);
    const stored = { ...row, deck: built.deck };
    expect(deckForRow(stored, { firstName: "Shaina", forms }, LATER).changed).toBe(false);
    // forms that can't be read never merge
    expect(deckForRow(stored, { firstName: "Shaina", forms: null }, LATER).changed).toBe(false);
    const moreForms = [...forms, { ...forms[0]!, linkId: "link-3", formId: "form-3", answers: [{ id: "q9", label: "Goal", value: "Total 400" }] }];
    const merged = deckForRow(stored, { firstName: "Shaina", forms: moreForms }, LATER);
    expect(merged.changed).toBe(true);
    expect(merged.deck.slides.find((s) => s.id === "forms")!.bullets.some((b) => b.text.includes("Total 400"))).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* The shared screen's read, end to end (getPresentation)              */

const fake = vi.hoisted(() => {
  type Rows = Record<string, any[]>;
  const state: { rows: Rows } = { rows: {} };
  class Q {
    constructor(private table: string) {}
    private rows() {
      return state.rows[this.table] ?? [];
    }
    select() {
      return this;
    }
    eq() {
      return this;
    }
    in() {
      return this;
    }
    neq() {
      return this;
    }
    order() {
      return this;
    }
    limit() {
      return this;
    }
    maybeSingle() {
      return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
    }
    single() {
      return this.maybeSingle();
    }
    then(res: (v: any) => any, rej?: (e: any) => any) {
      return Promise.resolve({ data: this.rows(), error: null }).then(res, rej);
    }
  }
  const db = { from: (t: string) => new Q(t), rpc: () => Promise.resolve({ data: null, error: null }) };
  return { state, db };
});

// Calls & Meetings ships behind CALLS_MEETINGS_RELEASED (off until its schema is in):
// these tests cover the feature as it behaves once it's released.
vi.mock("@/lib/coaching-sessions/release", async (orig) => ({
  ...(await orig<typeof import("@/lib/coaching-sessions/release")>()),
  CALLS_MEETINGS_RELEASED: true,
  requireMeetingRelease: () => {},
  meetingProjection: (columns: string) => columns,
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: fake.db }));
vi.mock("@/lib/coaching-sessions/forms.ops.server", () => ({ meetingFormSummaries: async () => forms }));

describe("getPresentation with a deck on file", () => {
  it("returns only what the slides show, never the deck, its notes or anything hidden", async () => {
    let d = base();
    d = applyDeckOp(d, { op: "notes", id: "s-coach", notes: "SECRET-NOTES do not say this" }, NOW);
    d = applyDeckOp(d, { op: "add_slide", id: "c-hidden", afterId: "title", layout: "points", title: "HIDDEN-SLIDE-TITLE" }, NOW);
    d = applyDeckOp(d, { op: "hide", id: "c-hidden", hidden: true }, NOW);
    d = applyDeckOp(d, { op: "bullet_add", slideId: "s-coach", id: "b-p", text: "PRIVATE-BULLET just for me", share: false }, NOW);
    d = applyDeckOp(d, { op: "block_add", slideId: "s-coach", block: { id: "k-f", kind: "form_answer", formId: "form-precall", questionId: "q2", label: "Sleep", share: true } }, NOW);
    const session = {
      id: "11111111-1111-4111-8111-111111111111",
      client_id: "22222222-2222-4222-8222-222222222222",
      status: "ready",
      format: "call",
      agenda: agendaOf(),
      event: event,
      purpose: null,
      minutes: 20,
      deck: JSON.parse(JSON.stringify(d)),
      live: { decisions: ["Openers 140 / 85 / 170"], notes: "LIVE-NOTES private" },
      coach_notes: "COACH-NOTES private",
      updated_at: NOW,
    };
    fake.state.rows = {
      coaching_sessions: [session],
      clients: [{ first_name: "Shaina", preferred_name: null }],
      coaching_session_commitments: [
        { owner: "athlete", text: "Log every session", status: "open", confirmed: true },
        { owner: "coach", text: "COACH-TASK send the taper", status: "open", confirmed: true },
      ],
    };
    const { getPresentation } = await import("@/lib/coaching-sessions/sessions.ops.server");
    const out = await getPresentation({ supabase: fake.db, userId: "coach", trusted: true }, { sessionId: session.id });
    expect(Array.isArray(out.slides)).toBe(true);
    const json = JSON.stringify(out);
    for (const secret of ["SECRET-NOTES", "HIDDEN-SLIDE-TITLE", "PRIVATE-BULLET", "PRIVATE-READ", "PRIVATE-ANSWER", "COACH-NOTES", "LIVE-NOTES", "COACH-TASK", "(For you)"])
      expect(json).not.toContain(secret);
    expect(json).not.toContain('"notes"');
    // what the coach chose to show is there
    expect(json).toContain("About 7 hours");
    expect(json).toContain("Log every session");
    expect(json).toContain("Openers 140 / 85 / 170");
    expect(out.slides!.map((s) => s.id)).toEqual(d.slides.filter((s) => !s.hidden).map((s) => s.id));
  });
});
