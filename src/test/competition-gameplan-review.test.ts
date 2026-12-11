import { beforeEach, describe, expect, it, vi } from "vitest";
import { memorySb } from "../../scripts/replay/memory-sb";
import { ATTEMPT_CONFIRMATION_FORM, ATTEMPT_CONFIRMATION_QUESTION } from "@/lib/competition/attempt-confirmation";
import { readGameplan } from "@/lib/competition/gameplan";
import { captureAttemptStrategy, readMeetReviewToolbar, sendCompetitionNativeForm } from "@/lib/competition/workspace-forms.server";

const meet = { id: "meet", client_id: "athlete", name: "December Meet", meet_date: "2026-12-05",
  status: "upcoming", sport: "powerlifting", federation: "IPF" };
const workingPlan = readGameplan({
  attempts: { squat: { opener: 100, second: 110, third: 120, note: "Coach only" } },
  warmups: { squat: { rows: [{ kg: 80, reps: 1 }] } },
  coachNotes: ["This note should stay private"],
});
const saved = { id: "working-2", version: 2, status: "draft", plan: workingPlan, competition_id: meet.id };
const loadPrep = vi.fn(async () => ({
  competition: meet, plan: readGameplan({}), info: {}, checklist: [], timeline: { entries: [] }, today: "2026-12-04",
}));
const insertVersion = vi.fn(async (_db: unknown, _meet: unknown, plan: unknown) => ({ ...saved, plan }));
vi.mock("@/lib/competition/prep.server", () => ({
  loadPrep: () => loadPrep(),
  coachOfUser: async () => ({ first: "Alex" }),
  insertVersion: (...args: Parameters<typeof insertVersion>) => insertVersion(...args),
}));

const form = { id: ATTEMPT_CONFIRMATION_FORM, archived: false, kind: "native", recurrence: "none",
  visibility: "selected", settings: { attempt_confirmation: true } };
const question = { id: ATTEMPT_CONFIRMATION_QUESTION, form_id: form.id, archived_at: null };

function fixture(versions: (typeof saved)[] = []) {
  const rpc = vi.fn(() => ({ single: async () => ({ data: { sent: true, message_id: null }, error: null }) }));
  return { ...memorySb({ competitions: [meet], competition_gameplans: versions, clients: [{ id: meet.client_id }] }), rpc };
}

describe("Gameplan athlete review", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reports the missing registration and athlete account independently of the forms library", async () => {
    const db = memorySb({});
    await expect(readMeetReviewToolbar(db, meet, true, null)).resolves.toMatchObject({
      unavailable: { reason: expect.stringContaining("missing from the database"), recovery: "retry" }, review: null,
    });
    await expect(readMeetReviewToolbar(db, meet, false, null)).resolves.toMatchObject({
      unavailable: { recovery: "account" }, review: null,
    });
    await expect(readMeetReviewToolbar(memorySb({ nf_forms: [form], nf_questions: [question] }), meet, true, null))
      .resolves.toEqual({ unavailable: null, review: null });
    expect(db.writes).toEqual([]);
  });

  it("previews an unsaved working strategy without writing it or exposing private notes", async () => {
    const db = fixture();
    const selection = { versionId: null, workingPlan };
    await expect(captureAttemptStrategy(db, meet.id, "coach", true, selection)).resolves.toMatchObject({
      versionId: "unsaved", attempts: { squat: { opener: 100, note: null } },
      preparation: { warmups: { squat: { rows: [{ kg: 80, reps: 1 }] } } },
    });
    expect(insertVersion).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("captures the exact unsaved plan as a draft and sends that version through the native form RPC", async () => {
    const db = fixture();
    await expect(sendCompetitionNativeForm(db, {
      competitionId: meet.id, clientId: meet.client_id, actor: "coach", formId: form.id,
      meet: { name: meet.name, date: meet.meet_date }, chatNote: "Please review your plan.",
      selection: { versionId: null, workingPlan },
    })).resolves.toBe(true);
    expect(insertVersion).toHaveBeenCalledWith(db, meet, workingPlan, expect.objectContaining({
      status: "draft", expectedVersionId: null,
    }));
    expect(db.rpc).toHaveBeenCalledWith("competition_send_native_form", expect.objectContaining({
      _form: form.id, _strategy: expect.objectContaining({ versionId: saved.id, version: saved.version }),
    }));
  });

  it("rejects sending when the selected version changed after preview", async () => {
    const db = fixture([saved]);
    await expect(sendCompetitionNativeForm(db, {
      competitionId: meet.id, clientId: meet.client_id, actor: "coach", formId: form.id,
      meet: { name: meet.name, date: meet.meet_date }, selection: { versionId: "working-1" },
    })).rejects.toThrow(/working strategy changed/i);
    expect(db.rpc).not.toHaveBeenCalled();
    expect(insertVersion).not.toHaveBeenCalled();
  });
});
