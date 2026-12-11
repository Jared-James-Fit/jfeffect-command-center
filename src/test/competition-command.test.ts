import { describe, expect, it, vi } from "vitest";
import { competitionCommand, meetDayEntry } from "@/lib/competition/command-summary";
import { athleteGameplan, emptyGameplan, readGameplan } from "@/lib/competition/gameplan";
import type { PrepItem } from "@/lib/competition/prep-checklist";
import { readAssignedCompetitionForms } from "@/lib/competition/workspace-forms.server";

const meet = { status: "upcoming", meet_date: "2026-12-05", schedule: {} };
const essential: PrepItem = {
  key: "clean_sport", label: "Clean Sport", stage: "early", priority: "critical", owner: "athlete",
  state: "open", auto: true, due: "2026-12-04", remind: [], evidence: "expired",
};

describe("competition command center", () => {
  it("keeps preview and first entry separate from live execution and history", () => {
    expect(meetDayEntry(meet, "2026-12-04", false).state).toBe("preview");
    expect(meetDayEntry(meet, "2026-12-05", false).state).toBe("ready");
    expect(meetDayEntry({ ...meet, schedule: { liveStartedAt: "2026-12-05T16:20:00Z" } }, "2026-12-05", false).state).toBe("live");
    expect(meetDayEntry({ ...meet, status: "completed" }, "2027-01-01", true).state).toBe("history");
  });

  it("prioritizes eligibility and coach review while distinguishing a private revision from the shared plan", () => {
    const input = { today: "2026-12-04", entry: "preview" as const, essentials: [essential],
      forms: [{ status: "awaiting" }], hasDraft: false, hasLogin: true, finalVersion: 4, sharedVersion: 3 };
    expect(competitionCommand(input)).toMatchObject({ next: "preparation", awaiting: 1, plan: "Final v4 private · Athlete has v3" });
    expect(competitionCommand({ ...input, essentials: [], forms: [{ status: "needs_review" }] })).toMatchObject({ next: "forms", review: 1 });
    expect(competitionCommand({ ...input, entry: "live" }).next).toBe("gameday");
    expect(competitionCommand({ ...input, essentials: [], hasLogin: false, forms: [] }).next).toBe("gameday");
  });

  it("keeps private coaching notes on the strategy and strips them from the athlete package", () => {
    const plan = { ...emptyGameplan(), coachNotes: ["Discuss tactical choices privately"], why: ["Private evidence"], instructions: ["Have your sleeves ready"] };
    expect(readGameplan(plan).coachNotes).toEqual(plan.coachNotes);
    expect(athleteGameplan(plan)).toMatchObject({ why: [], instructions: plan.instructions });
    expect(athleteGameplan(plan)).not.toHaveProperty("coachNotes");
  });

  it("recognizes an original scoped checklist message and retains the submitted form as the response source", async () => {
    const formId = "3642d12f-76fe-4be3-b6bd-d831b7f81c8a";
    const form = { id: formId, title: "Prep checklist", form_type: "meet_checklist" };
    const sentAt = "2026-12-01T22:08:00Z";
    const message = { id: "original", created_at: sentAt, attachments: [{ kind: "form_request", competition_id: "current", form_id: formId }] };
    const submissions = [{ id: "response", form_id: formId, status: "reviewed", submitted_at: "2026-12-02T08:00:00Z", form }];
    const source = (withResponse: boolean) => {
      const tables: Record<string, unknown[]> = { nf_assignments: [], messages: [message], nf_forms: [form], nf_submissions: withResponse ? submissions : [] };
      const contains = vi.fn();
      const from = (table: string) => {
        const query = {
          select: () => query, eq: () => query, or: () => query, order: () => query, in: () => query,
          contains: (column: string, value: string) => { contains(column, value); return query; },
          then: (resolve: (data: { data: unknown[] }) => unknown) => resolve({ data: tables[table] }),
        };
        return query;
      };
      return { from, contains };
    };
    const sent = source(false);
    expect(await readAssignedCompetitionForms(sent, "current", "athlete")).toMatchObject([
      { id: formId, status: "awaiting", messageId: "original", sentAt, submissionId: null, canOpen: false },
    ]);
    expect(sent.contains).toHaveBeenCalledWith("attachments", JSON.stringify([{ kind: "form_request", competition_id: "current" }]));
    expect(await readAssignedCompetitionForms(source(true), "current", "athlete")).toMatchObject([
      { id: formId, status: "reviewed", messageId: "original", sentAt, submissionId: "response", canOpen: true },
    ]);
    expect(await readAssignedCompetitionForms(source(false), "next", "athlete")).toEqual([]);
  });
});
