import { describe, expect, it, vi } from "vitest";
import { memorySb } from "../../scripts/replay/memory-sb";

const calls = vi.hoisted(() => ({ provider: vi.fn(), narrative: vi.fn(), release: vi.fn(), notify: vi.fn() }));
vi.mock("@/lib/ai-consent/consent.server", () => ({
  AiConsentError: class extends Error {},
  clientAllowsAi: async () => ({ ok: false, name: "Fixture athlete" }),
}));
vi.mock("@/lib/ai/ai-health.server", () => ({ assertProviderUp: calls.provider }));
vi.mock("@/lib/competition/load.server", () => ({
  loadCompetitionContext: async () => ({
    ctx: { competition: { weightClass: null }, athlete: { name: "Fixture athlete" } },
    competition: { release_policy: "auto", research: {} },
  }),
}));
vi.mock("@/lib/competition/brief", async (original) => ({
  ...await original<typeof import("@/lib/competition/brief")>(),
  buildBrief: () => ({
    forecast: { total: null, confidence: "low" }, landscape: { biggest: null }, watch: [],
    call: { recommend: false, reasons: [] }, missing: { essential: [] },
  }),
}));
vi.mock("@/lib/competition/write.server", () => ({
  writeNarrative: calls.narrative,
  internalCompetitionNarrative: () => ({
    model: "internal", narrative: { key_finding: "Review the grounded working strategy." },
    strategy: { checks: [], adjusted: {}, evidence: [] },
  }),
  athleteVersion: () => ({}),
}));
vi.mock("@/lib/competition/release.server", () => ({ logEvent: async () => undefined, release: calls.release }));
vi.mock("@/lib/push/app-events.server", () => ({ notifyAppEvent: calls.notify }));

import { processMilestone } from "@/lib/competition/worker.server";

describe("competition assessment with internal processing", () => {
  it("writes a reviewable draft without sending athlete data to an external model", async () => {
    const db = memorySb({ competitions: [{ id: "c1" }], competition_milestones: [{ id: "m1" }] });
    const result = await processMilestone(db as any, {
      id: "m1", competition_id: "c1", client_id: "x", kind: "confirm", attempts: 1, progress: null,
    });
    expect(result.status).toBe("ready");
    expect(calls.provider).not.toHaveBeenCalled();
    expect(calls.narrative).not.toHaveBeenCalled();
    expect(calls.release).not.toHaveBeenCalled();
    expect((await db.from("competition_assessments").select()).data).toEqual([expect.objectContaining({
      model: "internal", status: "ready", needs_approval: true,
    })]);
    expect((await db.from("competition_milestones").select()).data[0]).toMatchObject({ status: "ready", last_error: null });
  });
});
