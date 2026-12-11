import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: unknown) => options }));
vi.mock("@/lib/lift-analysis/worker-oidc.server", () => ({
  authorizeWorker: async () => ({ ok: true, claims: { run_id: "worker-test" } }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: mocks }));
import { Route } from "@/routes/api/public/hooks/velocity-worker";

const video = "bb800000-0000-4000-8000-000000000001";
const lease = "bb800000-0000-4000-8000-000000000002";
const { POST } = (Route as unknown as {
  server: { handlers: { POST: (input: { request: Request }) => Promise<Response> } };
}).server.handlers;
function send(payload: object) {
  return POST({ request: new Request("https://app.test/api/public/hooks/velocity-worker", {
    method: "POST", body: JSON.stringify(payload),
  }) });
}

describe("roll a worker without interrupting an in-flight video", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.rpc.mockResolvedValue({ data: [], error: null });
  });
  it("stops an outdated worker at its next claim before leasing any more work", async () => {
    expect((await send({ action: "claim", max: 1 })).status).toBe(410);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect((await send({ action: "claim", max: 1, plateIdentity: true })).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("velocity_worker_claim", { _limit: 1, _worker: "gh:worker-test" });
  });
  it("allows the older worker to finish its lease, discarding a legacy automatic overlay", async () => {
    const get = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) };
    mocks.from.mockReturnValue(get);
    expect((await send({ action: "heartbeat", set_video_id: video, lease_id: lease })).status).toBe(200);
    expect((await send({ action: "commit", set_video_id: video, lease_id: lease,
      result: { engine: "bar-path/8g", units: "mm", plate: { source: "auto", confirmed: false } } })).status).toBe(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith("velocity_worker_commit", expect.objectContaining({
      _video: video, _lease: lease, _outcome: "no_reading",
      _result: { engine: "bar-path/server", status: "needs_tap", why: "needs_confirm", suggestions: [] },
    }));
  });
  it("does not overwrite anything when the saved path could not be read", async () => {
    mocks.from.mockReturnValue({ select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ error: new Error("temporarily unavailable") }) });
    const response = await send({ action: "commit", set_video_id: video, lease_id: lease,
      result: { status: "failed" } });
    expect(response.status).toBe(500);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
