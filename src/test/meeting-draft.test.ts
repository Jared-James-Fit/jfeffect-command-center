import { describe, expect, it } from "vitest";
import { prepLines } from "@/lib/coaching-sessions/brief";
import { athleteDeck, buildDeck, deckForRow, deckScript } from "@/lib/coaching-sessions/deck";
import {
  focusMeetingAgenda,
  readMeetingDraft,
  refreshFocusedAgenda,
} from "@/lib/coaching-sessions/meeting-draft";
import { SECTION_TITLES, type Agenda, type TalkingPoint } from "@/lib/coaching-sessions/prepare";

const now = "2026-12-02T15:00:00.000Z";
const point = (
  id: string,
  text: string,
  source: TalkingPoint["source"],
  share: boolean,
): TalkingPoint => ({
  id,
  text,
  source,
  kind: "statement",
  share,
  basis: "verified",
  status: "open",
});
const fact = point("recognize:squat", "Squat increased by 5 kg", "record", true);
const privatePoint = point("recognize:notes", "Private training concern", "coach", false);
const agenda: Agenda = {
  version: 2,
  minutes: 17,
  athleteShare: 0.25,
  objective: "Review",
  outcome: "",
  nextObjective: null,
  clarify: [],
  sections: [
    { key: "recognize", title: SECTION_TITLES.recognize, minutes: 17, items: [fact, privatePoint] },
  ],
};
const draft = {
  purpose: "Review squat consistency",
  topic: "training_feedback",
  eventKey: null,
  minutes: 17,
  outcome: "Agree on one change to the next week",
  sections: [
    {
      section: "connect",
      refs: [],
      say: "Ask how training fits this week.",
      ask: "",
      listen: "Any schedule constraints.",
    },
    {
      section: "recognize",
      refs: ["P1", "P2", "P999"],
      say: "Recognize the improvement on squat.",
      ask: "What made that change possible?",
      listen: "What the athlete wants to repeat.",
    },
    {
      section: "align",
      refs: [],
      say: "They performed 100 workouts.",
      ask: "What will you try this week?",
      listen: "Who owns each step.",
    },
  ],
};

describe("Cleo meeting draft", () => {
  it("validates the sequence, question shape and length of the private purpose", () => {
    expect(readMeetingDraft(JSON.stringify(draft))).not.toBeNull();
    expect(readMeetingDraft(JSON.stringify({ ...draft, purpose: "x".repeat(161) }))).toBeNull();
    expect(
      readMeetingDraft(JSON.stringify({ ...draft, sections: draft.sections.slice().reverse() })),
    ).toBeNull();
  });

  it("persists the agenda and exact record facts while keeping script and coach notes off the shared screen", () => {
    const focused = focusMeetingAgenda(
      agenda,
      prepLines(agenda, null),
      readMeetingDraft(JSON.stringify(draft))!,
      "Talk about squat",
    );
    const deck = buildDeck(focused, { purpose: draft.topic, firstName: "Sam", forms: [], now });
    const stored = JSON.parse(JSON.stringify({ deck, agenda: focused }));
    const reopened = deckForRow(stored, { forms: [], firstName: "Sam" }, now).deck;
    const shared = athleteDeck(reopened);
    const script = deckScript(reopened);
    expect(script.map((s) => s.id)).toEqual(shared.map((s) => s.id));
    expect(JSON.stringify(shared)).toContain(fact.text);
    expect(JSON.stringify(shared)).not.toMatch(
      /Private training concern|What made that change possible|Squat consistency/i,
    );
    expect(JSON.stringify(script)).toContain("What made that change possible?");
    expect(JSON.stringify(script)).not.toContain("100 workouts");
    expect(focused.sections.reduce((sum, s) => sum + s.minutes, 0)).toBe(17);
    expect(focused.sections.flatMap((s) => s.items).map((p) => p.id)).toEqual([
      fact.id,
      privatePoint.id,
    ]);
  });

  it("refreshes selected facts and withdraws removed facts without appending unrelated sections", () => {
    const focused = focusMeetingAgenda(
      agenda,
      prepLines(agenda, null),
      readMeetingDraft(JSON.stringify(draft))!,
      "Talk about squat",
    );
    const refreshed = refreshFocusedAgenda(focused, {
      ...agenda,
      sections: [
        {
          ...agenda.sections[0]!,
          items: [privatePoint, point("recognize:new", "Another record", "record", true)],
        },
      ],
    });
    expect(refreshed.guide).toEqual(focused.guide);
    expect(refreshed.sections[1]?.items.some((p) => p.id === fact.id)).toBe(false);
    expect(refreshed.sections[1]?.items.some((p) => p.id === "recognize:new")).toBe(false);
  });
});
