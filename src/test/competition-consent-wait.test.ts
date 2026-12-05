import { describe, expect, it, vi } from "vitest";
import { AiConsentError } from "@/lib/ai-consent/consent.server";
import { processMilestone } from "@/lib/competition/worker.server";

const calls = vi.hoisted(() => ({ model: vi.fn(), release: vi.fn() }));
vi.mock("@/lib/competition/load.server", () => ({
  loadCompetitionContext: async () => ({
    ctx: { today: "2026-12-04", athlete: { name: "Athlete" }, competition: { weightClass: null } },
    competition: { release_policy: "auto_routine", research: { alternatives_checked_at: new Date().toISOString() } },
  }),
}));
vi.mock("@/lib/competition/brief", () => ({
  buildBrief: () => ({ watch: [], call: {}, forecast: {}, landscape: {}, missing: { essential: [] } }),
  headline: () => "Competition preparation",
  urgency: () => "routine",
}));
vi.mock("@/lib/competition/write.server", () => ({
  NarrativeRejected: class extends Error {},
  writeNarrative: calls.model,
  internalNarrative: () => ({
    narrative: { key_finding: "Competition preparation", coach_notification: "Draft ready" },
    model: "internal",
    strategy: { checks: [], adjusted: {}, evidence: [] },
  }),
  athleteVersion: () => ({}),
}));
vi.mock("@/lib/competition/release.server", () => ({ release: calls.release, logEvent: vi.fn() }));
vi.mock("@/lib/push/app-events.server", () => ({ notifyAppEvent: vi.fn() }));

describe("competition drafts without an external transfer decision", () => {
  it("keeps a draft for approval even when routine updates can normally auto-release", async () => {
    calls.model.mockRejectedValueOnce(new AiConsentError("External processing is off"));
    const inserts: Array<Record<string, unknown>> = [];
    const sb = {
      from: () => {
        const builder = Object.fromEntries(["select", "eq", "neq", "order", "in", "update"].map(method => [
          method, () => builder,
        ]));
        return Object.assign(builder, {
          limit: async () => ({ data: [] }),
          insert: (row: Record<string, unknown>) => {
            inserts.push(row);
            return builder;
          },
          single: async () => ({ data: { id: "draft" }, error: null }),
        });
      },
    };
    const result = await processMilestone(sb, { id: "m1", competition_id: "c1", client_id: "x", kind: "update", attempts: 1, progress: null });
    expect(result).toEqual({ status: "ready", assessmentId: "draft" });
    expect(inserts).toEqual([expect.objectContaining({ needs_approval: true, model: "internal", status: "ready" })]);
    expect(calls.release).not.toHaveBeenCalled();
  });
});
