/**
 * One way for the app's coaching AI to call a model, whatever serves it.
 *
 * A model is named by where it's reached:
 *   "openai:gpt-6-astra"                OpenAI directly (OPENAI_API_KEY), Responses API;
 *                                       long calls run in background mode (submit, then poll),
 *                                       so no request has to stay open while the model thinks
 *   "gateway:openai/gpt-5.5"            an older name (the Lovable AI gateway is gone, Dec 2026):
 *   "gateway:google/gemini-3-flash-preview"  answered by OpenAI directly too, as "openai:gpt-5.5",
 *   "gateway:anthropic/claude-opus-5-5"      or, for a Google or Anthropic model, OpenAI's stand-in
 *                                            (toOpenAiRef, ./openai-model.ts)
 *
 * Every call returns the text, the tokens it used and how long it took, so cost
 * and speed can be measured per stage. Server only.
 */

import type { AiScope } from "@/lib/ai-consent/execution.server";
import { AI_PRICES, callCost, priceKeyOf } from "./ai-usage";
import { toOpenAiRef } from "./openai-model";

/**
 * "minimal": GPT-5's quickest setting, for a short answer someone is waiting on (exercise
 * search's "describe it"). Only GPT-5 / -mini / -nano take it; any other model gets "low"
 * (`effortFor`), so a fallback model is never refused for it.
 */
export type Effort = "minimal" | "low" | "medium" | "high";

/** The effort a model takes: "minimal" only where it exists. */
export function effortFor(id: string, effort: Effort | undefined): Exclude<Effort, "minimal"> | "minimal" | undefined {
  if (effort !== "minimal") return effort;
  return /(^|\/)gpt-5(-mini|-nano)?$/.test(id) ? "minimal" : "low";
}
/** `cached`: input tokens read from the prompt cache (charged at the cached rate, ai-usage.ts). */
export type ModelUsage = { input: number | null; output: number | null; reasoning: number | null; cached?: number | null };
export type ModelReply = { text: string; model: string; usage: ModelUsage; ms: number };
/** A file a model reads alongside the prompt (OpenAI direct only): a PDF, or a picture of a page. */
export type ModelFile = { kind: "pdf" | "image"; name: string; mime: string; base64: string };

export type ModelRequest = {
  system: string;
  prompt: string;
  scope: AiScope;
  /** PDFs and page photos the model reads. */
  files?: ModelFile[];
  /** Reasoning effort for models that take one (OpenAI reasoning models, Claude thinking). */
  effort?: Effort;
  maxOutputTokens?: number;
  /** Sync calls only: give up after this long. */
  timeoutMs?: number;
  temperature?: number;
  /**
   * What the call is for, kept on its ai_call_log row (the route's task, or a finer feature like
   * "recovery_write:workout_reply"), so usage and cost can be read per feature.
   */
  tag?: string;
  /** The ai-health probe only: goes around the circuit breaker (ai-health.server.ts). */
  skipBreaker?: boolean;
};

const OPENAI = "https://api.openai.com/v1";

async function authorizeModelRequest(ref: string, scope: AiScope) {
  if (scope === null) return;
  if (scope === undefined) throw new Error("AI data scope is missing.");
  const { requireAiTransfer } = await import("@/lib/ai-consent/execution.server");
  if (!ref.startsWith("openai:")) throw new Error("This model is unavailable for private records.");
  await requireAiTransfer(scope);
}

export class ModelHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function parseModelRef(ref: string): { via: "openai" | "gateway"; family: "openai" | "anthropic" | "google" | "other"; id: string } {
  const [via, ...rest] = ref.split(":");
  const id = rest.join(":");
  if (via === "openai") return { via: "openai", family: "openai", id };
  const family = id.startsWith("anthropic/") ? "anthropic" : id.startsWith("openai/") ? "openai" : id.startsWith("google/") ? "google" : "other";
  return { via: "gateway", family, id };
}

const isReasoning = (id: string) => /(^|\/)(gpt-5|gpt-6|o\d)/.test(id);

async function post(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<any> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) throw new ModelHttpError(res.status, `${res.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

function openaiHeaders(): Record<string, string> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OPENAI_API_KEY is not configured.");
  return { Authorization: `Bearer ${key}` };
}

function responseText(j: any): string {
  if (typeof j?.output_text === "string" && j.output_text) return j.output_text;
  return (Array.isArray(j?.output) ? j.output : [])
    .flatMap((o: any) => (Array.isArray(o?.content) ? o.content : []))
    .filter((c: any) => c?.type === "output_text" || typeof c?.text === "string")
    .map((c: any) => c.text ?? "")
    .join("");
}
function responseUsage(j: any): ModelUsage {
  return { input: j?.usage?.input_tokens ?? null, output: j?.usage?.output_tokens ?? null, reasoning: j?.usage?.output_tokens_details?.reasoning_tokens ?? null, cached: j?.usage?.input_tokens_details?.cached_tokens ?? null };
}
/** The Responses API's input: the prompt, or the prompt and its files as one user turn. */
function openaiInput(r: ModelRequest): unknown {
  if (!r.files?.length) return r.prompt;
  return [
    {
      role: "user",
      content: [
        { type: "input_text", text: r.prompt },
        ...r.files.map((f) =>
          f.kind === "pdf"
            ? { type: "input_file", filename: f.name, file_data: `data:${f.mime};base64,${f.base64}` }
            : { type: "input_image", image_url: `data:${f.mime};base64,${f.base64}`, detail: "high" },
        ),
      ],
    },
  ];
}

function openaiBody(id: string, r: ModelRequest, background: boolean): Record<string, unknown> {
  return {
    model: id,
    instructions: r.system,
    input: openaiInput(r),
    ...(isReasoning(id) ? { reasoning: { effort: effortFor(id, r.effort) ?? "medium" } } : r.temperature != null ? { temperature: r.temperature } : {}),
    ...(r.maxOutputTokens ? { max_output_tokens: r.maxOutputTokens } : {}),
    ...(background ? { background: true, store: true } : {}),
  };
}

/** Start a long OpenAI call that runs on OpenAI's side; poll it with `pollBackground`. */
export async function submitBackground(ref: string, r: ModelRequest): Promise<{ id: string }> {
  const m = parseModelRef(ref);
  if (m.via !== "openai") throw new Error(`${ref} can't run in background mode.`);
  if (!r.skipBreaker) await breaker(ref);
  await authorizeModelRequest(ref, r.scope);
  const j = await post(`${OPENAI}/responses`, openaiHeaders(), openaiBody(m.id, r, true), 30_000);
  if (!j?.id) throw new Error("OpenAI didn't return a response id.");
  return { id: String(j.id) };
}

export type BackgroundState =
  /** `phase`: OpenAI's own word for it, "queued" (not started yet) or "in_progress" (thinking); unknown when the poll itself failed. */
  | { status: "running"; phase?: "queued" | "in_progress" }
  | { status: "done"; reply: Omit<ModelReply, "model" | "ms"> }
  | { status: "failed"; error: string };

export async function pollBackground(id: string): Promise<BackgroundState> {
  let res: Response;
  try {
    res = await fetch(`${OPENAI}/responses/${encodeURIComponent(id)}`, { headers: openaiHeaders(), signal: AbortSignal.timeout(30_000) });
  } catch {
    // a dropped poll says nothing about the response, which keeps running on OpenAI's side:
    // asking again is free, submitting a second model would pay twice
    return { status: "running" };
  }
  const text = await res.text();
  // same for a moment's overload or rate limit on the poll itself (never a quota or a refused key)
  if (!res.ok && (res.status >= 500 || (res.status === 429 && !/insufficient_quota|no credits/i.test(text)))) return { status: "running" };
  if (!res.ok) return { status: "failed", error: `${res.status} ${text.slice(0, 300)}` };
  const j = JSON.parse(text);
  if (j.status === "completed") return { status: "done", reply: { text: responseText(j), usage: responseUsage(j) } };
  if (j.status === "failed" || j.status === "cancelled" || j.status === "incomplete") return { status: "failed", error: `${j.status}: ${String(j.error?.message ?? j.incomplete_details?.reason ?? "").slice(0, 300)}` };
  return j.status === "queued" || j.status === "in_progress" ? { status: "running", phase: j.status } : { status: "running" };
}

/** The circuit breaker (ai-health.server.ts): refuses a call while its provider is known to be down. */
async function breaker(ref: string): Promise<void> {
  const { assertProviderUp, providerOf } = await import("./ai-health.server");
  await assertProviderUp(providerOf(ref));
}

/** Keeps the call on record (ai_call_log) and moves its provider's health; never throws. */
async function record(ref: string, r: ModelRequest, t0: number, out: { ok: true; usage: ModelUsage } | { ok: false; error: unknown }): Promise<void> {
  try {
    const { recordAiCall } = await import("./ai-health.server");
    await recordAiCall({ model: ref, task: r.tag ?? null, ok: out.ok, error: out.ok ? undefined : out.error, usage: out.ok ? out.usage : null, ms: Date.now() - t0, probe: r.tag === "probe" });
  } catch {
    // a lost log row never fails the call
  }
}

/**
 * Stops a background response nobody will read any more (a caller gave up on it): a response
 * left running finishes and is billed for nothing. Never throws.
 */
export async function cancelBackground(id: string): Promise<void> {
  try {
    await fetch(`${OPENAI}/responses/${encodeURIComponent(id)}/cancel`, { method: "POST", headers: openaiHeaders(), signal: AbortSignal.timeout(10_000) });
  } catch {
    // best effort
  }
}

/** One synchronous call (OpenAI direct runs in background mode and is polled here, up to timeoutMs). */
export async function callModel(ref: string, r: ModelRequest): Promise<ModelReply> {
  const t0 = Date.now();
  // health and the call log follow the model that actually answers (always OpenAI now)
  const target = toOpenAiRef(ref);
  if (!r.skipBreaker) await breaker(target);
  try {
    const reply = await callModelOnce(ref, r, t0);
    await record(target, r, t0, { ok: true, usage: reply.usage });
    return reply;
  } catch (e) {
    await record(target, r, t0, { ok: false, error: e });
    throw e;
  }
}

async function callModelOnce(ref: string, r: ModelRequest, t0: number): Promise<ModelReply> {
  // a `gateway:` ref (an older name) never carried private records, and still doesn't
  if (parseModelRef(ref).via !== "openai" && r.scope !== null) throw new Error("This model is unavailable for private records.");
  let out: Omit<ModelReply, "model" | "ms">;
  const { id } = await submitBackground(toOpenAiRef(ref), { ...r, skipBreaker: true });
  const limit = r.timeoutMs ?? 170_000;
  for (;;) {
    await new Promise((res) => setTimeout(res, 3000));
    const st = await pollBackground(id);
    if (st.status === "done") {
      out = st.reply;
      break;
    }
    if (st.status === "failed") throw new Error(`${ref}: ${st.error}`);
    if (Date.now() - t0 > limit) {
      // given up on: stop it on OpenAI's side too, or it keeps running and is billed
      await cancelBackground(id);
      throw new Error(`${ref}: no answer within ${Math.round(limit / 1000)}s`);
    }
  }
  return { ...out, model: ref, ms: Date.now() - t0 };
}

/**
 * A short call answered inside this request (no background mode, nothing
 * stored on OpenAI's side): quick interactive tasks a person is waiting on,
 * like estimating a meal's macros. Long or slow work uses `callModel`.
 */
export async function callModelNow(ref: string, r: ModelRequest): Promise<ModelReply> {
  const t0 = Date.now();
  const target = toOpenAiRef(ref);
  if (!r.skipBreaker) await breaker(target);
  try {
    const reply = await callModelNowOnce(ref, r, t0);
    await record(target, r, t0, { ok: true, usage: reply.usage });
    return reply;
  } catch (e) {
    await record(target, r, t0, { ok: false, error: e });
    throw e;
  }
}

async function callModelNowOnce(ref: string, r: ModelRequest, t0: number): Promise<ModelReply> {
  // a `gateway:` ref is refused for private records here, as before; it then runs on OpenAI
  await authorizeModelRequest(ref, r.scope);
  const { id } = parseModelRef(toOpenAiRef(ref));
  const timeoutMs = r.timeoutMs ?? 30_000;
  const j = await post(`${OPENAI}/responses`, openaiHeaders(), { ...openaiBody(id, r, false), store: false }, timeoutMs);
  if (j?.status && j.status !== "completed") {
    throw new Error(`${ref}: ${j.status}${j?.incomplete_details?.reason ? ` (${j.incomplete_details.reason})` : ""}`);
  }
  const out: Omit<ModelReply, "model" | "ms"> = { text: responseText(j), usage: responseUsage(j) };
  return { ...out, model: ref, ms: Date.now() - t0 };
}

/**
 * Published list prices, US$ per million tokens (input, output): one table for every estimate,
 * `AI_PRICES` in ai-usage.ts, with its sources. Any other model shows its tokens without a price
 * rather than a guess.
 */

export const PRICE_PER_MTOK: Record<string, { input: number; output: number }> = AI_PRICES;

export function priceKey(model: string): string {
  return priceKeyOf(model);
}

/** Estimated US$ for one call's tokens, or null when the model has no price on file. */
export function estimateCost(model: string, inputTokens: number | null, outputTokens: number | null): number | null {
  const c = callCost(model, { input: inputTokens, output: outputTokens });
  return c == null ? null : Math.round(c * 1000) / 1000;
}
