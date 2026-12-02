import { describe, expect, it } from "vitest";
import {
  addDays,
  candidatesFor,
  followUpOffset,
  planSuggestions,
  prepIsSufficient,
  sharedMeetingTitle,
  snoozeUntil,
  suggestMeetings,
  untouchedPrebuilt,
  urgencyOf,
  KIND_WORDS,
  type ClientFacts,
  type ExistingSuggestion,
} from "@/lib/coaching-sessions/suggestions";

const TODAY = "2026-12-02";
const NOW = new Date(`${TODAY}T18:00:00Z`);
const PRE_CALL = "c0a1e7e0-5a7e-4c0d-9f00-000000000e01";
const MEET_CHECKLIST = "c0a1e7e0-5a7e-4c0d-9f00-000000000d01";
const COMP_PLAN = "c0a1e7e0-5a7e-4c0d-9f00-000000000c01";
const FORMS = [
  { id: PRE_CALL, title: "Before our call", form_type: "pre_call", category: null, archived: false },
  { id: MEET_CHECKLIST, title: "Meet checklist", form_type: "meet_checklist", category: null, archived: false },
  { id: COMP_PLAN, title: "Competition calendar", form_type: "competition_strategy", category: null, archived: false },
];

let n = 0;
function client(over: Partial<ClientFacts> = {}): ClientFacts {
  n += 1;
  return {
    clientId: `c${n}`,
    firstName: "Sam",
    coachUserId: "coach-1",
    today: TODAY,
    service: "coaching",
    includedCalls: null,
    joinedOn: "2026-01-10",
    lastMeetingOn: "2026-11-20",
    meetingCount: 3,
    nextCallOn: null,
    nextCallBookedAt: null,
    openMeetingOn: null,
    meet: null,
    handling: null,
    programEnd: null,
    concern: null,
    followUp: null,
    nutritionDue: null,
    ...over,
  };
}

function existing(s: { clientId: string; dedupeKey: string; kind?: any; fingerprint?: string | null }, over: Partial<ExistingSuggestion> = {}): ExistingSuggestion {
  return {
    id: `s-${s.dedupeKey}`,
    clientId: s.clientId,
    coachUserId: "coach-1",
    kind: s.kind ?? "cadence",
    dedupeKey: s.dedupeKey,
    fingerprint: s.fingerprint ?? null,
    status: "open",
    snoozeUntil: null,
    decidedAt: null,
    createdAt: "2026-11-30T10:00:00Z",
    priority: 20,
    sessionId: null,
    ...over,
  };
}

describe("what gets suggested, and when", () => {
  it("a quiet client is due a progress review after 6 weeks, never sooner", () => {
    expect(candidatesFor(client({ lastMeetingOn: addDays(TODAY, -41) }), FORMS)).toEqual([]);
    const [s] = candidatesFor(client({ lastMeetingOn: addDays(TODAY, -42) }), FORMS);
    expect(s.kind).toBe("cadence");
    expect(s.purpose).toBe("Progress review");
    expect(s.level).toBe("call");
    expect(s.minutes).toBe(20);
    expect(s.formId).toBe(PRE_CALL);
    expect(s.reasons[0]).toMatch(/Last meeting Oct 21 \(6 weeks ago\)/);
    expect(s.timing).toBe("In the next 2 weeks");
  });

  it("the cadence follows the service: 4 weeks on Coaching Plus, 8 on nutrition only", () => {
    expect(candidatesFor(client({ service: "plus", lastMeetingOn: addDays(TODAY, -28) }))[0]?.kind).toBe("cadence");
    expect(candidatesFor(client({ service: "plus", lastMeetingOn: addDays(TODAY, -28) }))[0]?.minutes).toBe(30);
    expect(candidatesFor(client({ service: "nutrition", lastMeetingOn: addDays(TODAY, -50) }))).toEqual([]);
    const [nut] = candidatesFor(client({ service: "nutrition", lastMeetingOn: addDays(TODAY, -56) }));
    expect(nut.purpose).toBe("Nutrition check-in");
    expect(nut.purposeKey).toBe("nutrition_review");
    expect(candidatesFor(client({ service: "lifestyle", lastMeetingOn: addDays(TODAY, -42) }))[0]?.kind).toBe("lifestyle");
  });

  it("a booked call in the next 14 days or a meeting in the last 10 covers everything routine", () => {
    const quiet = { lastMeetingOn: addDays(TODAY, -60) };
    expect(candidatesFor(client({ ...quiet, nextCallOn: addDays(TODAY, 14) }))).toEqual([]);
    expect(candidatesFor(client({ ...quiet, nextCallOn: addDays(TODAY, 15) }))[0]?.kind).toBe("cadence");
    expect(candidatesFor(client({ programEnd: { blockName: "Block 2", endDate: addDays(TODAY, 4) }, lastMeetingOn: addDays(TODAY, -9) }))).toEqual([]);
    expect(candidatesFor(client({ ...quiet, openMeetingOn: TODAY }))).toEqual([]);
  });

  it("onboarding: a new client with no meeting yet, in their first 3 weeks", () => {
    const fresh = client({ joinedOn: addDays(TODAY, -3), lastMeetingOn: null, meetingCount: 0 });
    const [s] = candidatesFor(fresh, FORMS);
    expect(s.kind).toBe("onboarding");
    expect(s.minutes).toBe(30);
    expect(s.timing).toBe("This week");
    expect(s.purposeKey).toBe("onboarding");
    expect(candidatesFor(client({ joinedOn: addDays(TODAY, -30), lastMeetingOn: null, meetingCount: 0 }))[0]?.kind).not.toBe("onboarding");
    expect(candidatesFor(client({ joinedOn: addDays(TODAY, -3), lastMeetingOn: null, meetingCount: 1 })).some((s) => s.kind === "onboarding")).toBe(false);
  });

  it("meet week is for messages: no call, not even a final prep", () => {
    const meet = { key: "competition:m1", title: "Provincials", date: addDays(TODAY, 6), competitionId: "m1", weightClass: "66", lastAboutOn: null };
    expect(candidatesFor(client({ meet, lastMeetingOn: addDays(TODAY, -60) }))).toEqual([]);
  });

  it("a red-flag concern gets through meet week and a recent meeting, as a short touch-base", () => {
    const meet = { key: "competition:m1", title: "Provincials", date: addDays(TODAY, 5), competitionId: "m1", weightClass: null, lastAboutOn: null };
    const [s] = candidatesFor(
      client({ meet, lastMeetingOn: addDays(TODAY, -2), concern: { kind: "pain", label: "Knee", at: addDays(TODAY, -1), reasons: ["severe"] } }),
      FORMS,
    );
    expect(s.kind).toBe("concern");
    expect(s.level).toBe("touch_base");
    expect(s.minutes).toBe(10);
    expect(s.timing).toBe("Today or tomorrow");
    expect(s.formId).toBeNull();
    expect(urgencyOf(s)).toBe("urgent");
    expect(s.reasons[0]).toBe("Flagged knee pain on Dec 1 (severe)");
  });

  it("a concern a booked call covers within 3 days isn't raised; an old one isn't either", () => {
    const concern = { kind: "pain" as const, label: "Back", at: addDays(TODAY, -1), reasons: ["red_flag"] };
    expect(candidatesFor(client({ concern, nextCallOn: addDays(TODAY, 2) }))).toEqual([]);
    expect(candidatesFor(client({ concern, nextCallOn: addDays(TODAY, 6) }))[0]?.kind).toBe("concern");
    expect(candidatesFor(client({ concern: { ...concern, at: addDays(TODAY, -8) } }))).toEqual([]);
  });

  it("a meet: the plan 3 to 8 weeks out, then a final prep in the last 3 weeks unless they just talked about it", () => {
    const meet = (days: number, lastAboutOn: string | null = null) => ({ key: "competition:m1", title: "Provincials", date: addDays(TODAY, days), competitionId: "m1", weightClass: "66", lastAboutOn });
    const plan = candidatesFor(client({ meet: meet(40) }), FORMS)[0];
    expect(plan.purpose).toBe("Meet plan for Provincials");
    expect(plan.formId).toBe(COMP_PLAN);
    expect(plan.eventKey).toBe("competition:m1");
    expect(plan.dedupeKey).toMatch(/:competition:competition:m1:plan$/);
    // already talked about it: no second plan meeting
    expect(candidatesFor(client({ meet: meet(40, addDays(TODAY, -20)) })).some((s) => s.kind === "competition")).toBe(false);
    const fin = candidatesFor(client({ meet: meet(15) }))[0];
    expect(fin.purpose).toBe("Final prep for Provincials");
    expect(fin.timing).toBe("Before Dec 9");
    expect(fin.priority).toBeGreaterThan(plan.priority);
    expect(candidatesFor(client({ meet: meet(15, addDays(TODAY, -12)) })).some((s) => s.kind === "competition")).toBe(false);
    expect(candidatesFor(client({ meet: meet(15, addDays(TODAY, -15)) }))[0]?.kind).toBe("competition");
    // nutrition only: only when there's a class to make
    expect(candidatesFor(client({ service: "nutrition", meet: { ...meet(30), weightClass: null } })).some((s) => s.kind === "competition")).toBe(false);
    expect(candidatesFor(client({ service: "nutrition", meet: meet(30) }))[0]?.purpose).toBe("Making weight for Provincials");
  });

  it("competition handling: a game day plan 8 to 21 days out, replacing the final prep", () => {
    const handling = { competitionId: "m1", meetTitle: "Provincials", meetDate: addDays(TODAY, 12), status: "preparing" };
    const meet = { key: "competition:m1", title: "Provincials", date: addDays(TODAY, 12), competitionId: "m1", weightClass: null, lastAboutOn: null };
    const list = candidatesFor(client({ handling, meet }), FORMS);
    expect(list[0].kind).toBe("handling");
    expect(list[0].formId).toBe(MEET_CHECKLIST);
    expect(list.some((s) => s.kind === "competition")).toBe(false);
    // a handling-only athlete gets that and nothing else (no cadence, no onboarding)
    const only = candidatesFor(client({ service: "handling", handling, joinedOn: addDays(TODAY, -2), lastMeetingOn: null, meetingCount: 0 }));
    expect(only.map((s) => s.kind)).toEqual(["handling"]);
    expect(candidatesFor(client({ service: "handling", handling: { ...handling, meetDate: addDays(TODAY, 30) } }))).toEqual([]);
    expect(candidatesFor(client({ service: "handling", handling: { ...handling, status: "completed" } }))).toEqual([]);
  });

  it("Coaching Plus: included calls about to lapse, never on other packages", () => {
    const calls = { left: 2, periodEnd: addDays(TODAY, 6), minutes: 30 };
    const [s] = candidatesFor(client({ service: "plus", includedCalls: calls }));
    expect(s.kind).toBe("included_calls");
    expect(s.reasons).toEqual(["2 included calls left this period", "The period ends Dec 8 and unused calls don't carry over"]);
    expect(candidatesFor(client({ service: "coaching", includedCalls: calls })).some((x) => x.kind === "included_calls")).toBe(false);
    expect(candidatesFor(client({ service: "plus", includedCalls: { ...calls, left: 0 } }))).toEqual([]);
    expect(candidatesFor(client({ service: "plus", includedCalls: { ...calls, periodEnd: addDays(TODAY, 20) } }))).toEqual([]);
  });

  it("a program running out with nothing after it: training clients only", () => {
    const programEnd = { blockName: "Strength Block", endDate: addDays(TODAY, 5) };
    const [s] = candidatesFor(client({ programEnd }));
    expect(s.kind).toBe("program_end");
    expect(s.purpose).toBe("Review Strength Block and plan what's next");
    expect(candidatesFor(client({ service: "nutrition", programEnd }))).toEqual([]);
    expect(candidatesFor(client({ programEnd: { ...programEnd, endDate: addDays(TODAY, 11) } }))).toEqual([]);
  });

  it("nutrition only: a review around the plan's next update", () => {
    const [s] = candidatesFor(client({ service: "nutrition", nutritionDue: { dueOn: addDays(TODAY, 3) }, lastMeetingOn: addDays(TODAY, -30) }));
    expect(s.kind).toBe("nutrition_review");
    expect(candidatesFor(client({ service: "nutrition", nutritionDue: { dueOn: addDays(TODAY, 3) }, lastMeetingOn: addDays(TODAY, -20) }))).toEqual([]);
  });

  it("a finished meeting's follow-up, timed from what was said", () => {
    expect(followUpOffset("in two weeks")).toBe(14);
    expect(followUpOffset("next week")).toBe(7);
    expect(followUpOffset("in 3 weeks")).toBe(21);
    expect(followUpOffset("this week")).toBe(0);
    expect(followUpOffset(null)).toBe(14);
    const followUp = { sessionId: "sess1", on: addDays(TODAY, -12), level: "call" as const, when: "in two weeks", why: "Check the new squat stance" };
    const [s] = candidatesFor(client({ lastMeetingOn: addDays(TODAY, -12), followUp }));
    expect(s.kind).toBe("followup");
    expect(s.purpose).toBe("Follow up: Check the new squat stance");
    expect(s.timing).toBe("Around Dec 4");
    // too early: not yet
    expect(candidatesFor(client({ lastMeetingOn: addDays(TODAY, -3), followUp: { ...followUp, on: addDays(TODAY, -3) } }))).toEqual([]);
    // they've met since: done
    expect(candidatesFor(client({ lastMeetingOn: addDays(TODAY, -2), followUp })).some((x) => x.kind === "followup")).toBe(false);
  });
});

describe("the sweep keeps it few", () => {
  it("one suggestion per client: the most pressing", () => {
    const c = client({ lastMeetingOn: addDays(TODAY, -60), programEnd: { blockName: "B", endDate: addDays(TODAY, 3) } });
    const out = suggestMeetings({ now: NOW, clients: [c], existing: [], forms: FORMS });
    expect(out.map((s) => s.kind)).toEqual(["program_end"]);
  });

  it("a coach sees at most 6, most pressing first, a concern always gets through", () => {
    const quiet = Array.from({ length: 8 }, (_, i) => client({ lastMeetingOn: addDays(TODAY, -(43 + i * 7)) }));
    const urgent = client({ concern: { kind: "checkin", label: "Weekly check-in", at: TODAY, reasons: ["urgent"] } });
    const plan = planSuggestions({ now: NOW, clients: [...quiet, urgent], existing: [], forms: FORMS });
    expect(plan.insert).toHaveLength(6);
    expect(plan.suggestions[0].kind).toBe("concern");
    // the longest-quiet clients first among the routine ones
    expect(plan.insert.filter((s) => s.kind === "cadence").map((s) => s.clientId)).toEqual(quiet.slice(3).reverse().map((c) => c.clientId));
    // already full: a concern still gets in, a routine one waits
    const full = quiet.slice(0, 6).map((c) => existing({ clientId: c.clientId, dedupeKey: `${c.clientId}:cadence:routine` }));
    const more = planSuggestions({ now: NOW, clients: [...quiet, urgent], existing: full, forms: FORMS });
    expect(more.insert.map((s) => s.kind)).toEqual(["concern"]);
    expect(more.suggestions).toHaveLength(7);
  });

  it("what's already open counts toward the cap, and stays", () => {
    const quiet = Array.from({ length: 7 }, () => client({ lastMeetingOn: addDays(TODAY, -50) }));
    const open = quiet.slice(0, 6).map((c) => existing({ clientId: c.clientId, dedupeKey: `${c.clientId}:cadence:routine` }));
    const plan = planSuggestions({ now: NOW, clients: quiet, existing: open, forms: FORMS });
    expect(plan.insert).toEqual([]);
    expect(plan.update).toHaveLength(6);
    expect(plan.suggestions).toHaveLength(6);
  });

  it("a dismissed suggestion never comes back for 30 days, unless what prompted it changed", () => {
    const c = client({ lastMeetingOn: addDays(TODAY, -50) });
    const [s] = candidatesFor(c, FORMS);
    const gone = existing({ clientId: c.clientId, dedupeKey: s.dedupeKey, fingerprint: s.fingerprint }, { status: "dismissed", decidedAt: "2026-11-20T10:00:00Z" });
    expect(suggestMeetings({ now: NOW, clients: [c], existing: [gone], forms: FORMS })).toEqual([]);
    // 31 days later it may come back
    expect(suggestMeetings({ now: NOW, clients: [c], existing: [{ ...gone, decidedAt: "2026-10-31T10:00:00Z" }], forms: FORMS })).toHaveLength(1);
    // a meeting since changes the fingerprint: a new cadence later is a new suggestion
    const later = client({ clientId: c.clientId, lastMeetingOn: addDays(TODAY, -45) });
    expect(suggestMeetings({ now: NOW, clients: [later], existing: [gone], forms: FORMS })).toHaveLength(1);
  });

  it("a suggestion that no longer applies expires, with its pre-built meeting", () => {
    const c = client({ lastMeetingOn: addDays(TODAY, -3) });
    const old = existing({ clientId: c.clientId, dedupeKey: `${c.clientId}:cadence:routine` }, { sessionId: "pre-1" });
    const plan = planSuggestions({ now: NOW, clients: [c], existing: [old], forms: FORMS });
    expect(plan.expire).toEqual([{ id: old.id, reason: "No longer applies", sessionId: "pre-1" }]);
    expect(plan.suggestions).toEqual([]);
  });

  it("a call booked after the suggestion marks it booked", () => {
    const c = client({ lastMeetingOn: addDays(TODAY, -50), nextCallOn: addDays(TODAY, 4), nextCallBookedAt: "2026-12-01T09:00:00Z" });
    const old = existing({ clientId: c.clientId, dedupeKey: `${c.clientId}:cadence:routine` }, { createdAt: "2026-11-29T09:00:00Z", sessionId: "pre-2" });
    const plan = planSuggestions({ now: NOW, clients: [c], existing: [old], forms: FORMS });
    expect(plan.booked).toEqual([{ id: old.id, sessionId: "pre-2" }]);
    expect(plan.expire).toEqual([]);
  });

  it("booked for a call further out: it isn't suggested again while that call is ahead", () => {
    const c = client({ lastMeetingOn: addDays(TODAY, -50), nextCallOn: addDays(TODAY, 20), nextCallBookedAt: "2026-12-01T09:00:00Z" });
    const key = `${c.clientId}:cadence:routine`;
    const old = existing({ clientId: c.clientId, dedupeKey: key }, { createdAt: "2026-11-29T09:00:00Z" });
    const first = planSuggestions({ now: NOW, clients: [c], existing: [old], forms: FORMS });
    expect(first.booked.map((b) => b.id)).toEqual([old.id]);
    expect(first.insert).toEqual([]);
    const later = planSuggestions({ now: NOW, clients: [c], existing: [{ ...old, status: "booked", decidedAt: "2026-12-01T10:00:00Z" }], forms: FORMS });
    expect(later.insert).toEqual([]);
    // once that call has been and gone, it can come back (from a new meeting date)
    const after = planSuggestions({ now: NOW, clients: [{ ...c, nextCallOn: null, nextCallBookedAt: null }], existing: [{ ...old, status: "booked", decidedAt: "2026-12-01T10:00:00Z" }], forms: FORMS });
    expect(after.insert.map((s) => s.kind)).toEqual(["cadence"]);
  });

  it("a snoozed suggestion stays quiet until its date, then opens again", () => {
    const c = client({ lastMeetingOn: addDays(TODAY, -50) });
    const key = `${c.clientId}:cadence:routine`;
    const snoozed = existing({ clientId: c.clientId, dedupeKey: key }, { status: "snoozed", snoozeUntil: addDays(TODAY, 2) });
    const a = planSuggestions({ now: NOW, clients: [c], existing: [snoozed], forms: FORMS });
    expect(a.suggestions).toEqual([]);
    expect(a.update[0].patch.status).toBeUndefined();
    const b = planSuggestions({ now: NOW, clients: [c], existing: [{ ...snoozed, snoozeUntil: TODAY }], forms: FORMS });
    expect(b.update[0].patch.status).toBe("open");
    expect(b.suggestions).toHaveLength(1);
  });

  it("a concern outranks a routine suggestion already open for the client", () => {
    const c = client({ lastMeetingOn: addDays(TODAY, -50), concern: { kind: "pain", label: "Shoulder", at: TODAY, reasons: ["stopped"] } });
    const old = existing({ clientId: c.clientId, dedupeKey: `${c.clientId}:cadence:routine` });
    const plan = planSuggestions({ now: NOW, clients: [c], existing: [old], forms: FORMS });
    expect(plan.expire.map((e) => e.reason)).toEqual(["A concern came up for this client"]);
    expect(plan.insert.map((s) => s.kind)).toEqual(["concern"]);
  });

  it("a client no longer in the sweep has their suggestion expired", () => {
    const old = existing({ clientId: "gone", dedupeKey: "gone:cadence:routine" });
    expect(planSuggestions({ now: NOW, clients: [], existing: [old] }).expire.map((e) => e.id)).toEqual([old.id]);
  });
});

describe("helpers", () => {
  it("snooze dates", () => {
    expect(snoozeUntil(TODAY, 1)).toBe("2026-12-03");
    expect(snoozeUntil(TODAY, 7)).toBe("2026-12-09");
  });

  it("a pre-built meeting is untouched until the coach opens, books, edits or notes it", () => {
    const base = { auto_prepared: true, status: "ready", pt_session_id: null, scheduled_at: null, coach_reviewed_at: null, deck_updated_at: null, coach_notes: null, live: {} };
    expect(untouchedPrebuilt(base)).toBe(true);
    expect(untouchedPrebuilt({ ...base, coach_reviewed_at: "2026-12-01T00:00:00Z" })).toBe(false);
    expect(untouchedPrebuilt({ ...base, pt_session_id: "pt" })).toBe(false);
    expect(untouchedPrebuilt({ ...base, deck_updated_at: "2026-12-01T00:00:00Z" })).toBe(false);
    expect(untouchedPrebuilt({ ...base, live: { notes: "said hi" } })).toBe(false);
    expect(untouchedPrebuilt({ ...base, live: { key: "k" } })).toBe(true);
    expect(untouchedPrebuilt({ ...base, auto_prepared: false })).toBe(false);
  });

  it("a plan is worth pre-building with three sourced items", () => {
    const item = (text: string) => ({ text, source: "record" });
    expect(prepIsSufficient({ goingWell: [item("a"), item("b")] })).toBe(false);
    expect(prepIsSufficient({ goingWell: [item("a")], observations: [item("b")], improve: [item("c")] })).toBe(true);
    expect(prepIsSufficient({ goingWell: [item("a"), item("b"), { text: "c", source: "record", clarify: true }] })).toBe(false);
    expect(prepIsSufficient(null)).toBe(false);
  });
});

describe("the title a suggested meeting shows the client", () => {
  it("neutral words per kind, never the coach-only purpose", () => {
    const why = "she sounded overwhelmed by work and may drop the cut";
    const [f] = candidatesFor(
      client({ lastMeetingOn: addDays(TODAY, -12), followUp: { sessionId: "m0", on: addDays(TODAY, -12), level: "call", when: "in two weeks", why } }),
      FORMS,
    );
    expect(f.kind).toBe("followup");
    expect(f.purpose).toContain(why); // the coach's, kept on the meeting
    const title = sharedMeetingTitle(f.kind, f.level);
    expect(title).toBe("Follow-up call");
    expect(title).not.toMatch(/overwhelmed|cut/);
    expect(sharedMeetingTitle("followup", "touch_base")).toBe("Quick follow-up");
    const [concern] = candidatesFor(client({ concern: { kind: "pain", label: "Knee", at: TODAY, reasons: ["severe"] } }), FORMS);
    expect(concern.purpose).toMatch(/knee/);
    expect(sharedMeetingTitle(concern.kind, concern.level)).toBe("Quick check-in");
    // every kind has one, plain, with nothing about the client in it
    for (const kind of Object.keys(KIND_WORDS)) {
      const t = sharedMeetingTitle(kind, "call");
      expect(t.trim().length).toBeGreaterThan(2);
      expect(t).not.toMatch(/—|their|pain|Sam/i);
    }
    expect(sharedMeetingTitle("something_new", null)).toBe("Check-in");
  });
});
