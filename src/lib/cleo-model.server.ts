/**
 * Which model is Cleo's brain for one answer, and how it's called (Nov 18 2026).
 *
 * Cleo's models are the routing table's `assistant` route (src/lib/ai/routing.ts), with the admin's
 * override (app_settings.ai_routes) honoured like every other route:
 *   "openai:gpt-5.5"   the OpenAI key, Responses API: the model's reasoning is carried from one
 *                      look-up to the next (encrypted, nothing stored on OpenAI's side), and the
 *                      prompt is cached per person (promptCacheKey) so a follow-up starts faster;
 *   "gateway:…"        an older name, only for the benchmark (an admin override naming one is
 *                      dropped, openaiOnly). The Lovable gateway is gone (Dec 2026), so it runs on
 *                      OpenAI too: "gateway:openai/X" as X, a Google or Anthropic model as OpenAI's
 *                      stand-in (toOpenAiModelId, src/lib/ai/openai-model.ts).
 * Server only.
 */
import { resolveRoute, type Route } from "@/lib/ai/routing";
import type { Effort } from "@/lib/ai/model-client.server";
import { toOpenAiModelId } from "@/lib/ai/openai-model";

export type CleoModel = {
  ref: string;
  model: any;
  providerOptions?: Record<string, Record<string, any>>;
};

/** Cleo's models for this answer, best first. `asked` (a benchmark) replaces the route's list. */
export function cleoRoute(override: Partial<Record<string, string[]>> | null, asked?: { models?: string[]; effort?: Effort } | null): Route {
  // Cleo answers on the OpenAI key only (Nov 24 2026): an override naming a `gateway:` model is
  // dropped. Only the benchmark (`asked`) can still name one (run on OpenAI, cleoModel).
  const route = resolveRoute("assistant", override as any, { openaiOnly: true });
  const models = asked?.models?.filter((m) => /^(openai|gateway):[\w./-]+$/.test(m)) ?? [];
  return { ...route, models: models.length ? models : route.models, effort: asked?.effort ?? route.effort };
}

/** The AI SDK model for one ref, with the options that make it fast and keep its reasoning. */
export async function cleoModel(ref: string, opts: { effort: Effort; userId: string }): Promise<CleoModel> {
  const [via, ...rest] = ref.split(":");
  // every ref runs on OpenAI; a `gateway:` one as the OpenAI model that stands in for it
  const id = via === "openai" ? rest.join(":") : toOpenAiModelId(rest.join(":"));
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("AI is not configured (OPENAI_API_KEY missing).");
  // while OpenAI is known to be down (credits, the key), Cleo says so at once instead of waiting
  const { assertProviderUp } = await import("@/lib/ai/ai-health.server");
  await assertProviderUp("openai");
  const { createOpenAI } = await import("@ai-sdk/openai");
  const openai = createOpenAI({ apiKey: key });
  const reasoning = /^(gpt-5|gpt-6|o\d)/.test(id);
  return {
    ref,
    model: openai.responses(id),
    providerOptions: {
      openai: {
        // Client data stays off OpenAI's servers, as for every call answered in a request
        // (callModelNow); the reasoning still carries across tool steps, encrypted.
        store: false,
        ...(reasoning ? { reasoningEffort: opts.effort, include: ["reasoning.encrypted_content"] } : {}),
        // The same person's questions land on the same cache, so the instructions, the tools and
        // the chat so far are read from cache on a follow-up.
        promptCacheKey: `cleo:${opts.userId}`,
        parallelToolCalls: true,
      },
    },
  };
}

/** A failed model's error in one short line, and whether the next model is worth trying. */
export function cleoFailure(e: any): { status: number | null; timedOut: boolean; retry: boolean; quota: boolean } {
  const status = e?.statusCode ?? e?.status ?? e?.lastError?.statusCode ?? null;
  const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError" || /aborted|timed? ?out/i.test(String(e?.message ?? ""));
  const text = `${e?.message ?? ""} ${e?.responseBody ?? ""} ${e?.lastError?.responseBody ?? ""}`;
  const quota = /insufficient_quota|billing/i.test(text);
  // Refused (unknown model, a tool step it won't take), rate limited, down or too slow: the next model.
  const retry = timedOut || status === 400 || status === 404 || status === 422 || status === 429 || (status != null && status >= 500 && status < 600);
  return { status, timedOut, retry: retry && !quota, quota };
}
