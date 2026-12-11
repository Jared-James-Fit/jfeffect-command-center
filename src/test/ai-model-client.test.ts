import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callModel, callModelNow, estimateCost, parseModelRef } from "@/lib/ai/model-client.server";

vi.mock("@/lib/ai-consent/consent.server", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/ai-consent/consent.server")>();
  return {
    ...original,
    requireClientAiConsent: async (id: string) => {
      if (id !== "allowed") throw new original.AiConsentError("Private external processing is off.");
    },
  };
});

/**
 * The model client against a stubbed network: every provider path builds the request each
 * model accepts and reads its reply (the worker tests mock this module away, so this is the
 * only place that would catch a missing or malformed path).
 */
type Seen = { url: string; body: any; headers: Record<string, string> };
let seen: Seen[] = [];
let replies: Array<(url: string) => unknown> = [];

beforeEach(() => {
  seen = [];
  replies = [];
  vi.stubEnv("OPENAI_API_KEY", "oa");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: any) => {
      seen.push({ url, body: init?.body ? JSON.parse(init.body) : null, headers: init?.headers ?? {} });
      const next = replies.shift();
      const json = next ? next(url) : {};
      return new Response(JSON.stringify(json), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1000 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("model client", () => {
  it("does not make a network request when the subject or provider is blocked", async () => {
    const base = { system: "s", prompt: "an athlete's records", skipBreaker: true };
    await expect(callModelNow("openai:gpt-5-mini", { ...base, scope: { clientId: "declined" } })).rejects.toMatchObject({ aiConsent: true });
    await expect(callModelNow("gateway:openai/gpt-5.5", { ...base, scope: { clientId: "allowed" } })).rejects.toThrow(/unavailable for private records/);
    expect(seen).toHaveLength(0);
  });

  it("reads model refs", () => {
    expect(parseModelRef("openai:gpt-6-astra")).toMatchObject({ via: "openai", id: "gpt-6-astra" });
    expect(parseModelRef("gateway:anthropic/claude-opus-5-5")).toMatchObject({ via: "gateway", family: "anthropic", id: "anthropic/claude-opus-5-5" });
    expect(parseModelRef("gateway:google/gemini-3-flash-preview")).toMatchObject({ via: "gateway", family: "google" });
  });

  it("an older gateway: ref runs on OpenAI directly: openai/X as X, Google and Anthropic on the stand-in", async () => {
    vi.stubEnv("OPENAI_TEXT_MODEL", "");
    const done = (text: string) => () => ({ id: "resp_g", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }], usage: { input_tokens: 10, output_tokens: 5, output_tokens_details: { reasoning_tokens: 2 } } });
    replies.push(() => ({ id: "resp_g", status: "queued" }));
    replies.push(done("hi"));
    const a = await callModel("gateway:openai/gpt-5.5", { system: "s", prompt: "p", scope: null, effort: "high", maxOutputTokens: 1000 });
    expect(a.text).toBe("hi");
    expect(a.usage).toEqual({ input: 10, output: 5, reasoning: 2, cached: null });
    expect(seen[0].url).toBe("https://api.openai.com/v1/responses");
    expect(seen[0].headers.Authorization).toBe("Bearer oa");
    expect(seen[0].body).toMatchObject({ model: "gpt-5.5", background: true, reasoning: { effort: "high" }, max_output_tokens: 1000 });

    replies.push(() => ({ id: "resp_g", status: "queued" }));
    replies.push(done("ok"));
    const g = await callModel("gateway:google/gemini-3-flash-preview", { system: "s", prompt: "p", scope: null, effort: "low", temperature: 0.2, maxOutputTokens: 500 });
    expect(g.text).toBe("ok");
    expect(seen[2].body).toMatchObject({ model: "gpt-5-mini", reasoning: { effort: "low" }, max_output_tokens: 500 });
    expect(seen[2].body.temperature).toBeUndefined();

    replies.push(done("{}"));
    const c = await callModelNow("gateway:anthropic/claude-opus-5-5", { system: "s", prompt: "p", scope: null, effort: "high", skipBreaker: true });
    expect(c.text).toBe("{}");
    expect(seen[4].url).toBe("https://api.openai.com/v1/responses");
    expect(seen[4].body).toMatchObject({ model: "gpt-5-mini", store: false, reasoning: { effort: "high" } });
    expect(seen.every((x) => x.url.startsWith("https://api.openai.com/"))).toBe(true);
  });

  it("OpenAI direct: submitted in background mode, then polled to the answer", async () => {
    replies.push(() => ({ id: "resp_1", status: "queued" }));
    replies.push(() => ({ id: "resp_1", status: "in_progress" }));
    replies.push(() => ({ id: "resp_1", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "plan" }] }], usage: { input_tokens: 7, output_tokens: 3 } }));
    const r = await callModel("openai:gpt-6-astra", { system: "s", prompt: "p", scope: null, effort: "high", maxOutputTokens: 9000, timeoutMs: 60_000 });
    expect(r.text).toBe("plan");
    expect(seen[0].url).toMatch(/\/responses$/);
    expect(seen[0].body).toMatchObject({ model: "gpt-6-astra", background: true, store: true, reasoning: { effort: "high" }, max_output_tokens: 9000 });
    expect(seen[1].url).toMatch(/\/responses\/resp_1$/);
  });

  it("estimates cost only from published prices", () => {
    expect(estimateCost("openai:gpt-6-astra", 100_000, 10_000)).toBe(1.5);
    expect(estimateCost("gateway:anthropic/claude-opus-5-5", 100_000, 10_000)).toBe(0.6);
    expect(estimateCost("gateway:openai/gpt-5.5", 100_000, 10_000)).toBe(0.8);
    expect(estimateCost("openai:gpt-image-9", 100_000, 10_000)).toBeNull();
  });
});
