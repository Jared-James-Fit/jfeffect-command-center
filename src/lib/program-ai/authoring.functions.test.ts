import { beforeEach, expect, it, vi } from "vitest";
import type { ProgramSnapshot } from "./types";

const deps = vi.hoisted(() => ({ access: vi.fn(), load: vi.fn(), quality: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const builder = { middleware: () => builder, inputValidator: () => builder, handler: (fn: unknown) => fn };
    return builder;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/staff-client-access.server", () => ({ assertStaffReachesClient: deps.access }));
vi.mock("./load.server", () => ({ loadClientSnapshot: deps.load }));
vi.mock("@/lib/program-quality.server", () => ({ programQualityFor: deps.quality }));

import { getProgramAuthoringFn } from "./authoring.functions";
import { specialistQualityContext } from "./specialist-quality.server";

const focusId = "b1";
const snap = { blocks: [{ id: focusId, weeks: [] }] } as unknown as ProgramSnapshot;
const data = { clientId: "client", focusBlockId: focusId };
beforeEach(() => vi.resetAllMocks());

it("checks coach access before reading the selected program or saved roadmaps", async () => {
  deps.access.mockRejectedValue(new Error("Coach access required"));
  const db = { from: vi.fn() };
  await expect((getProgramAuthoringFn as any)({ context: { supabase: db, userId: "coach" }, data })).rejects.toThrow("Coach access required");
  expect(deps.load).not.toHaveBeenCalled();
  expect(db.from).not.toHaveBeenCalled();
});

it("reopens the latest saved outline for the selected program even after a later proposal superseded its turn", async () => {
  deps.load.mockResolvedValue({ snap });
  const saved = { id: "e1", created_at: "2026-11-01", answer: "Block 2 · Strength" };
  const q = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(),
    not: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: saved, error: null }),
  };
  const db = { from: vi.fn().mockReturnValue(q) };
  const status = await (getProgramAuthoringFn as any)({ context: { supabase: db, userId: "coach" }, data });
  expect(deps.load).toHaveBeenCalledWith(db, "client", {focusBlockId: focusId});
  expect(q.eq.mock.calls).toEqual([["target_kind", "client"], ["client_id", "client"]]);
  expect(q.or).toHaveBeenCalledWith("focus_block_id.in.(b1),and(focus_block_id.is.null,result->program->blocks->0->>id.in.(b1))");
  expect(q.not).toHaveBeenCalledWith("result->>extensionRoadmap", "is", null);
  expect(q.order).toHaveBeenCalledWith("created_at", {ascending: false});
  expect(status).toMatchObject({ ready: false, roadmap: { id: "e1", answer: saved.answer, createdAt: saved.created_at } });
});

it("shares measured gaps for this plan and omits an unrelated assignment's score", async () => {
  const quality = { score: 72, confidence: "moderate", verdict: {headline:"Revisit loading"}, opportunities: [{label:"Effort", title:"Several sets lack an effort target", why:"The athlete can't select a working weight."}] };
  deps.quality.mockResolvedValue({ quality, scoredBlockIds: [focusId] });
  const context = await specialistQualityContext({}, "client", snap);
  expect(context).toContain("72/100");
  expect(context).toContain("Several sets lack an effort target");
  deps.quality.mockResolvedValue({ quality, scoredBlockIds: [focusId, "other"] });
  expect(await specialistQualityContext({}, "client", snap)).toBeNull();
});
