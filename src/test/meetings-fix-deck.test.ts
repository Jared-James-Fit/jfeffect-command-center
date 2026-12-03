/**
 * Review fixes for the meeting's presentation (Calls & Meetings, Dec 2 2026):
 *  - #0: a talking point the plan makes private (or no longer has) comes off
 *    the shared screen at once, on slides the coach touched and on Cleo's
 *    rewrites too, even when the forms can't be read; it never puts anything
 *    on the screen, and a point the coach showed against a private plan stays
 *    shown until the plan hides it again.
 *  - #16 / #19: accepting Cleo's rewrite (or Cleo applying it to an untouched
 *    slide) keeps the slide's private points and the coach's own notes.
 */
import { describe, expect, it } from "vitest";
import {
  applyCleoDraft,
  applyDeckOp,
  athleteDeck,
  buildDeck,
  deckForRow,
  deckScript,
  followPlanPrivacy,
  mergeDeck,
  normalizeDeck,
  sameDeck,
  type CleoDraft,
  type Deck,
  type DeckSlide,
  type MeetingFormSummary,
} from "@/lib/coaching-sessions/deck";
import {
  applyAgendaOp,
  planAgenda,
  type Agenda,
  type SessionPrep,
} from "@/lib/coaching-sessions/prepare";

const NOW = "2026-12-02T15:00:00.000Z";
const LATER = "2026-12-02T16:00:00.000Z";
const LATEST = "2026-12-02T17:00:00.000Z";

const prep = (over: Partial<SessionPrep> = {}): SessionPrep =>
  ({
    objective: "Lock in the peak for Total Fortification",
    outcome: "They leave knowing the last two weeks and the openers",
    connect: [
      { text: "How's the new job been?", source: "record", slot: "connect-job", kind: "question" },
    ],
    goingWell: [
      { text: "SENSITIVE weight up 3 kg", source: "record", slot: "win-weight" },
      { text: "Squat up 7.5 kg in 6 weeks", source: "record", slot: "win-squat" },
    ],
    observations: [
      {
        text: "3 of 12 planned workouts have no log in the last 4 weeks",
        source: "record",
        slot: "unlogged",
      },
    ],
    improve: [
      { text: "PRIVATE-READ weight trend sits above the class", source: "read", slot: "wm-trend" },
    ],
    recommendations: [
      { text: "Hold the plan steady through the taper", source: "read", slot: "rec-stay" },
    ],
    athleteNeeds: [],
    coachNeeds: [],
    clientActions: [
      { text: "Log every session, even short ones", source: "read", slot: "action-log" },
    ],
    coachActions: [],
    clarify: [],
    missing: [],
    decisions: [],
    milestones: [],
    nextObjective: "Openers settled by Dec 1",
    carriedOver: [],
    ...over,
  }) as SessionPrep;

const agendaOf = () =>
  planAgenda(prep(), { minutes: 20, format: "call", firstName: "Shaina", now: NOW });
const SENSITIVE = "recognize:win-weight";
const READ = "evaluate:wm-trend";

const forms: MeetingFormSummary[] = [
  {
    linkId: "link-1",
    formId: "form-precall",
    title: "Before our call",
    status: "submitted",
    required: false,
    answers: [
      {
        id: "q1",
        label: "What do you want to cover",
        value: "PRIVATE-ANSWER my knee has been sore",
      },
      { id: "q2", label: "Sleep", value: "About 7 hours" },
    ],
    unanswered: ["Have you registered for the meet"],
    submittedAt: NOW,
  },
];

const deckFor = (agenda: Agenda) =>
  buildDeck(agenda, { template: "check_in", firstName: "Shaina", forms, now: NOW });
const rowOf = (agenda: Agenda, deck: Deck) => ({
  agenda,
  deck: JSON.parse(JSON.stringify(deck)),
  purpose: null,
  event: null,
  updated_at: NOW,
});
const shared = (d: Deck) => JSON.stringify(athleteDeck(d));
const share = (a: Agenda, id: string, on: boolean) =>
  applyAgendaOp(a, { op: "share", id, share: on }, NOW);
const slide = (d: Deck, id: string) => d.slides.find((s) => s.id === id)!;
const bullet = (d: Deck, slideId: string, pointId: string) =>
  slide(d, slideId).bullets.find((b) => b.pointId === pointId)!;

describe("a point the plan makes private leaves the shared screen at once (#0)", () => {
  it("on a slide the coach touched, with the forms read or not", () => {
    const a0 = agendaOf();
    expect(
      a0.sections.find((s) => s.key === "recognize")!.items.find((i) => i.id === SENSITIVE)!.share,
    ).toBe(true);
    const touched = applyDeckOp(
      deckFor(a0),
      { op: "put_slide", id: "s-recognize", title: "Your wins" },
      NOW,
    );
    expect(shared(touched)).toContain("SENSITIVE");

    const a1 = share(a0, SENSITIVE, false);
    for (const inputs of [
      { firstName: "Shaina", forms },
      { firstName: "Shaina", forms: null },
    ]) {
      const r = deckForRow(rowOf(a1, touched), inputs, LATER);
      expect(r.changed).toBe(true);
      expect(shared(r.deck)).not.toContain("SENSITIVE");
      // the coach's edit stays, and the point is still on their slide, only off the screen
      expect(slide(r.deck, "s-recognize").title).toBe("Your wins");
      expect(bullet(r.deck, "s-recognize", SENSITIVE).share).toBe(false);
      // the shown point beside it is untouched
      expect(shared(r.deck)).toContain("Squat up 7.5 kg");
    }
  });

  it("on an untouched slide when the forms can't be read (nothing else is merged)", () => {
    const a0 = agendaOf();
    const d = deckFor(a0);
    const r = deckForRow(
      rowOf(share(a0, SENSITIVE, false), d),
      { firstName: "Shaina", forms: null },
      LATER,
    );
    expect(shared(r.deck)).not.toContain("SENSITIVE");
    expect(r.changed).toBe(true);
  });

  it("on the slide's update waiting for review, so applying it never puts the point back", () => {
    const a0 = agendaOf();
    let d = applyDeckOp(
      deckFor(a0),
      { op: "put_slide", id: "s-recognize", title: "Your wins" },
      NOW,
    );
    // a new point on the plan makes an update to review on the touched slide
    const a1 = applyAgendaOp(
      a0,
      { op: "add", section: "recognize", id: "c-new", text: "Bench up 5 kg", share: true },
      NOW,
    );
    d = deckForRow(rowOf(a1, d), { firstName: "Shaina", forms }, LATER).deck;
    expect(
      d.pending
        ?.find((x) => x.slideId === "s-recognize")!
        .next.bullets.find((b) => b.pointId === SENSITIVE)!.share,
    ).toBe(true);
    // then the plan hides a point (the forms can't be read, so nothing is merged again)
    d = deckForRow(
      rowOf(share(a1, SENSITIVE, false), d),
      { firstName: "Shaina", forms: null },
      LATEST,
    ).deck;
    const u = d.pending?.find((x) => x.slideId === "s-recognize");
    expect(u!.next.bullets.find((b) => b.pointId === SENSITIVE)!.share).toBe(false);
    const applied = applyDeckOp(d, { op: "apply_update", id: "s-recognize" }, LATEST);
    expect(shared(applied)).toContain("Bench up 5 kg");
    expect(shared(applied)).not.toContain("SENSITIVE");
  });

  it("never puts a point on the screen the plan only now shows (the coach reviews that)", () => {
    const a0 = agendaOf();
    expect(bullet(deckFor(a0), "s-evaluate", READ).share).toBe(false);
    const touched = applyDeckOp(
      deckFor(a0),
      { op: "put_slide", id: "s-evaluate", title: "Where you are" },
      NOW,
    );
    const a1 = share(a0, READ, true);
    for (const forms2 of [forms, null]) {
      const r = deckForRow(rowOf(a1, touched), { firstName: "Shaina", forms: forms2 }, LATER);
      expect(bullet(r.deck, "s-evaluate", READ).share).toBe(false);
      expect(shared(r.deck)).not.toContain("PRIVATE-READ");
    }
    // and it never raises anything on its own
    const passed = followPlanPrivacy(touched, a1, LATER);
    expect(bullet(passed, "s-evaluate", READ).share).toBe(false);
  });

  it("a point the coach shows in the deck while the plan keeps it private stays shown, until the plan hides it again", () => {
    const a0 = agendaOf();
    let d = applyDeckOp(
      deckFor(a0),
      { op: "bullet_share", slideId: "s-evaluate", id: `pt:${READ}`, share: true },
      NOW,
    );
    expect(shared(d)).toContain("PRIVATE-READ");
    // an unrelated change to the plan leaves the coach's choice alone
    let a = applyAgendaOp(
      a0,
      { op: "edit", id: "coach:rec-stay", text: "Hold it steady through the taper" },
      NOW,
    );
    let r = deckForRow(rowOf(a, d), { firstName: "Shaina", forms }, LATER);
    expect(shared(r.deck)).toContain("PRIVATE-READ");
    d = r.deck;
    // the plan shows it, then hides it again: that hide is the newest word, so it comes off
    a = share(a, READ, true);
    d = deckForRow(rowOf(a, d), { firstName: "Shaina", forms }, LATER).deck;
    expect(shared(d)).toContain("PRIVATE-READ");
    a = share(a, READ, false);
    r = deckForRow(rowOf(a, d), { firstName: "Shaina", forms }, LATEST);
    expect(shared(r.deck)).not.toContain("PRIVATE-READ");
    // and the coach can show it once more, which sticks
    d = applyDeckOp(
      r.deck,
      { op: "bullet_share", slideId: "s-evaluate", id: `pt:${READ}`, share: true },
      LATEST,
    );
    a = applyAgendaOp(a, { op: "edit", id: "coach:rec-stay", text: "Hold steady" }, LATEST);
    expect(
      shared(deckForRow(rowOf(a, d), { firstName: "Shaina", forms: null }, LATEST).deck),
    ).toContain("PRIVATE-READ");
  });

  it("a point the plan no longer has comes off too; showing it again sticks", () => {
    const a0 = agendaOf();
    const touched = applyDeckOp(
      deckFor(a0),
      { op: "put_slide", id: "s-recognize", title: "Your wins" },
      NOW,
    );
    const a1: Agenda = {
      ...a0,
      sections: a0.sections.map((s) => ({
        ...s,
        items: s.items.filter((i) => i.id !== SENSITIVE),
      })),
    };
    let d = deckForRow(rowOf(a1, touched), { firstName: "Shaina", forms }, LATER).deck;
    expect(shared(d)).not.toContain("SENSITIVE");
    d = applyDeckOp(
      d,
      { op: "bullet_share", slideId: "s-recognize", id: `pt:${SENSITIVE}`, share: true },
      LATER,
    );
    d = deckForRow(rowOf(a1, d), { firstName: "Shaina", forms }, LATEST).deck;
    expect(shared(d)).toContain("SENSITIVE");
  });

  it("Cleo's rewrite of a point the plan later makes private comes off the screen too", () => {
    const a0 = agendaOf();
    const d0 = deckFor(a0);
    const draft: CleoDraft = {
      title: "Your wins",
      bullets: [{ text: "CLEO-WORDS you gained weight and squat more", kind: "statement" }],
      notes: "Say it warmly.",
    };
    const i = d0.slides.findIndex((s) => s.id === "s-recognize");
    const withCleo: Deck = {
      ...d0,
      slides: d0.slides.map((s, n) => (n === i ? applyCleoDraft(s, draft, NOW) : s)),
    };
    expect(shared(withCleo)).toContain("CLEO-WORDS");
    // an unrelated plan change leaves Cleo's slide on the screen
    const same = deckForRow(
      rowOf(applyAgendaOp(a0, { op: "edit", id: "coach:rec-stay", text: "Steady" }, NOW), withCleo),
      { firstName: "Shaina", forms },
      LATER,
    );
    expect(shared(same.deck)).toContain("CLEO-WORDS");
    // the plan hides one of the points Cleo's words came from
    const r = deckForRow(
      rowOf(share(a0, SENSITIVE, false), withCleo),
      { firstName: "Shaina", forms: null },
      LATER,
    );
    expect(shared(r.deck)).not.toContain("CLEO-WORDS");
    expect(slide(r.deck, "s-recognize").bullets.some((b) => b.text.includes("CLEO-WORDS"))).toBe(
      true,
    );
  });

  it("a title whose line holds an objective that became private goes back to the plain line", () => {
    const a0 = agendaOf();
    const touched = applyDeckOp(
      deckFor(a0),
      { op: "put_slide", id: "title", title: "Meet prep" },
      NOW,
    );
    expect(slide(touched, "title").subtitle).toContain("lock in the peak");
    const a1: Agenda = { ...a0, objectivePrivate: true };
    const r = deckForRow(rowOf(a1, touched), { firstName: "Shaina", forms: null }, LATER);
    expect(shared(r.deck).toLowerCase()).not.toContain("lock in the peak");
    expect(slide(r.deck, "title").title).toBe("Meet prep");
    // a line the coach wrote is theirs
    const own = applyDeckOp(
      touched,
      { op: "put_slide", id: "title", subtitle: "We lock in the peak today" },
      NOW,
    );
    expect(
      slide(deckForRow(rowOf(a1, own), { firstName: "Shaina", forms: null }, LATER).deck, "title")
        .subtitle,
    ).toBe("We lock in the peak today");
  });

  it("a deck that already follows the plan isn't changed, so reads don't write", () => {
    const a0 = agendaOf();
    const d = deckFor(a0);
    expect(followPlanPrivacy(d, a0, LATER)).toBe(d);
    expect(deckForRow(rowOf(a0, d), { firstName: "Shaina", forms }, LATER).changed).toBe(false);
    expect(deckForRow(rowOf(a0, d), { firstName: "Shaina", forms: null }, LATER).changed).toBe(
      false,
    );
    // and a touched slide that follows the plan gets no update to review from the privacy record
    const touched = applyDeckOp(
      d,
      { op: "bullet_share", slideId: "s-evaluate", id: `pt:${READ}`, share: true },
      NOW,
    );
    const merged = mergeDeck(touched, d, LATER).deck;
    expect(merged.pending ?? []).toEqual([]);
  });

  it("the record survives being stored and read back", () => {
    const a0 = agendaOf();
    const d = applyDeckOp(
      deckFor(a0),
      { op: "bullet_share", slideId: "s-evaluate", id: `pt:${READ}`, share: true },
      NOW,
    );
    expect(bullet(d, "s-evaluate", READ).planShare).toEqual({ [READ]: false });
    const back = normalizeDeck(JSON.parse(JSON.stringify(d)))!;
    expect(sameDeck(back, d)).toBe(true);
    expect(bullet(back, "s-evaluate", READ).planShare).toEqual({ [READ]: false });
    const junk = normalizeDeck({
      ...JSON.parse(JSON.stringify(d)),
      slides: [
        {
          id: "x",
          title: "X",
          layout: "points",
          bullets: [
            {
              id: "b",
              text: "B",
              share: true,
              planShare: { "bad id!": true, ok: "yes", fine: false },
            },
          ],
        },
      ],
    })!;
    expect(junk.slides[0]!.bullets[0]!.planShare).toEqual({ fine: false });
  });
});

describe("Cleo's rewrite keeps what the slide kept to itself (#16, #19)", () => {
  const draft: CleoDraft = {
    title: "What you told me",
    bullets: [{ text: "You want to talk about recovery", kind: "statement" }],
    notes: "CLEO-NOTES go gently.",
  };

  it("the client's answers stay on the forms slide, off the shared screen", () => {
    const d = deckFor(agendaOf());
    const forms0 = slide(d, "forms");
    expect(forms0.bullets.length).toBeGreaterThan(0);
    const out = applyCleoDraft(forms0, draft, NOW);
    for (const b of forms0.bullets) expect(out.bullets.find((x) => x.id === b.id)).toEqual(b);
    expect(out.bullets[0]!.text).toBe("You want to talk about recovery");
    expect(out.bullets[0]!.share).toBe(true);
    const screen = JSON.stringify(athleteDeck({ ...d, slides: [out] }));
    expect(screen).not.toContain("PRIVATE-ANSWER");
    expect(screen).toContain("You want to talk about recovery");
  });

  it("private points stay, and still reach the script's questions", () => {
    const d = deckFor(agendaOf());
    const connect = slide(d, "s-connect");
    expect(connect.bullets.every((b) => !b.share)).toBe(true);
    const out = applyCleoDraft(connect, draft, NOW);
    expect(out.bullets.filter((b) => !b.share).map((b) => b.id)).toEqual(
      connect.bullets.map((b) => b.id),
    );
    const script = deckScript({ ...d, slides: [out] })[0]!;
    expect(script.ask).toContain("How's the new job been?");
    // the slide is Cleo's now, so a refresh leaves it (with its private points)
    const merged = mergeDeck(
      { ...d, slides: d.slides.map((s) => (s.id === "s-connect" ? out : s)) },
      deckFor(agendaOf()),
      LATER,
    ).deck;
    expect(slide(merged, "s-connect").bullets.filter((b) => !b.share).length).toBe(
      connect.bullets.length,
    );
  });

  it("Accept keeps the coach's own notes; notes made from the plan take Cleo's", () => {
    const d = deckFor(agendaOf());
    const mine = applyDeckOp(d, { op: "notes", id: "s-coach", notes: "MY-NOTES keep these" }, NOW);
    const withDraft = (x: Deck): Deck => ({
      ...x,
      slides: x.slides.map((s) => (s.id === "s-coach" ? { ...s, cleo: { draft, at: NOW } } : s)),
    });
    const kept = slide(
      applyDeckOp(withDraft(mine), { op: "accept_cleo", id: "s-coach" }, NOW),
      "s-coach",
    );
    expect(kept.notes).toBe("MY-NOTES keep these");
    expect(kept.title).toBe("What you told me");
    const plan = slide(
      applyDeckOp(withDraft(d), { op: "accept_cleo", id: "s-coach" }, NOW),
      "s-coach",
    );
    expect(plan.notes).toBe("CLEO-NOTES go gently.");
    expect(plan.edited).toContain("notes");
    // no notes in the draft: the plan's stay and aren't marked as the coach's
    const none = applyCleoDraft(slide(d, "s-coach"), { ...draft, notes: null }, NOW);
    expect(none.notes).toBe(slide(d, "s-coach").notes);
    expect(none.edited).not.toContain("notes");
  });

  it("never at the cost of a point that stays, and never two bullets with one id", () => {
    const base = deckFor(agendaOf());
    const many: DeckSlide = {
      ...slide(base, "s-connect"),
      bullets: Array.from({ length: 19 }, (_, n) => ({
        id: `fa:f:q${n}`,
        text: `Answer ${n}`,
        kind: "statement" as const,
        share: false,
        source: "form" as const,
      })),
    };
    const out = applyCleoDraft(
      many,
      {
        title: "T",
        bullets: [
          { text: "One", kind: "statement" },
          { text: "Two", kind: "statement" },
        ],
      },
      NOW,
    );
    expect(out.bullets.filter((b) => !b.share)).toHaveLength(19);
    expect(out.bullets).toHaveLength(20);
    // a hidden bullet from an earlier rewrite with the same id as the new one
    const first = applyCleoDraft(slide(base, "s-coach"), draft, NOW);
    const hidden = { ...first, bullets: first.bullets.map((b) => ({ ...b, share: false })) };
    const again = applyCleoDraft({ ...hidden, source: "generated", edited: [] }, draft, LATER);
    const ids = again.bullets.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(again.bullets.filter((b) => b.share)).toHaveLength(1);
  });
});
