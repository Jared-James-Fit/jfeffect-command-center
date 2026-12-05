import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ decision: null as null | { granted: boolean; text_version: number }, linked: true, rpcAllowed: false, unavailable: false }));
const provider = vi.hoisted(() => ({ submit: vi.fn(), poll: vi.fn(), cancel: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (name: string) => ({
      data: name === "ai_consent_ok_for_client" ? { ok: db.rpcAllowed, name: "Client" } : db.rpcAllowed,
      error: db.unavailable ? { message: "unreachable" } : null,
    }),
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: table === "clients" ? { user_id: db.linked ? "user" : null } : db.decision,
            error: null,
          }),
        }),
      }),
    }),
  },
}));
vi.mock("@/lib/ai/model-client.server", () => ({
  submitBackground: provider.submit,
  pollBackground: provider.poll,
  cancelBackground: provider.cancel,
  callModel: vi.fn(),
  ModelHttpError: class extends Error {},
  parseModelRef: (ref: string) => ({ via: ref.split(":")[0] }),
}));
vi.mock("@/lib/ai/ai-health.server", () => ({ recordAiCall: vi.fn() }));

import { withInternalAiFallback, requireAiTransfer } from "@/lib/ai-consent/execution.server";
import { clientAllowsAi, userAllowsAi } from "@/lib/ai-consent/consent.server";
import { stagedCall, WaitingForModel, type CallState } from "@/lib/ai/staged-call.server";
import { DEFAULT_ROUTES } from "@/lib/ai/routing";

beforeEach(() => {
  db.decision = null;
  db.linked = true;
  db.rpcAllowed = false;
  db.unavailable = false;
  vi.resetAllMocks();
});

describe("AI transfer permission", () => {
  it.each([{ granted: false, text_version: 1 }, null])("falls back with decision %j and makes no external request", async (decision) => {
    db.decision = decision;
    const send = vi.fn();
    await expect(withInternalAiFallback(async () => {
      await requireAiTransfer({ clientId: "client" });
      return send();
    }, () => "internal")).resolves.toBe("internal");
    expect(send).not.toHaveBeenCalled();
  });

  it("can dispatch with an explicit current grant", async () => {
    db.rpcAllowed = true;
    db.decision = { granted: true, text_version: 1 };
    await expect(requireAiTransfer({ clientId: "client" })).resolves.toBeUndefined();
    expect(await userAllowsAi("user")).toBe(true);
  });

  it("honors an explicit withdrawal even when the legacy linked-account exemption returns true", async () => {
    db.rpcAllowed = true;
    db.decision = { granted: false, text_version: 1 };
    expect(await userAllowsAi("user")).toBe(false);
    expect((await clientAllowsAi("client")).ok).toBe(false);
  });

  it("requires a recorded privacy decision before transferring an athlete record without a login", async () => {
    db.linked = false;
    db.rpcAllowed = true;
    expect((await clientAllowsAi("historical-record")).ok).toBe(false);
  });

  it("fails closed when permission is unreadable", async () => {
    db.unavailable = true;
    await expect(requireAiTransfer({ clientId: "client" })).rejects.toThrow(/couldn’t be verified/);
  });

  it("cancels a staged call on withdrawal and never polls or resubmits it", async () => {
    db.rpcAllowed = true;
    db.decision = { granted: true, text_version: 1 };
    const state: CallState = {};
    const opts = {
      state,
      key: "plan",
      route: DEFAULT_ROUTES.nutrition,
      scope: { clientId: "client" },
      req: { system: "s", prompt: "p", effort: "low" as const },
      save: vi.fn(async () => undefined),
      poll: { ms: 0, every: 0 },
      backgroundLimitMs: 1000,
      syncTimeoutMs: 1000,
    };
    provider.submit.mockResolvedValue({ id: "existing" });
    provider.poll.mockResolvedValue({ status: "running" });
    await expect(stagedCall(opts)).rejects.toBeInstanceOf(WaitingForModel);
    db.decision = { granted: false, text_version: 1 };
    await expect(stagedCall(opts)).rejects.toThrow(/External AI is off/);
    expect(provider.submit).toHaveBeenCalledTimes(1);
    expect(provider.poll).toHaveBeenCalledTimes(1);
    expect(provider.cancel).toHaveBeenCalledWith("existing");
    expect(state.pending?.plan).toBeUndefined();
  });
});
