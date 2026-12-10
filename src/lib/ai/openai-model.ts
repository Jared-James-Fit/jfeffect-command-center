/**
 * Every AI call goes straight to OpenAI (OPENAI_API_KEY); the Lovable AI gateway is gone (Dec 2026).
 *
 * Settings and routes written before that can still name a gateway model ("google/gemini-3-flash-preview",
 * "anthropic/claude-opus-5-5", "gateway:openai/gpt-5.5"). These helpers turn any such name into the
 * OpenAI model that now answers it:
 *   "openai/gpt-5.5" / "gateway:openai/gpt-5.5"  → "gpt-5.5" (the same model, reached directly)
 *   a Google or Anthropic model (anything else with "/", or a bare gemini-/claude- id)
 *                                                → OPENAI_FALLBACK_MODEL (or OPENAI_TEXT_MODEL when set)
 *   a bare OpenAI id ("gpt-5-mini")              → unchanged
 */

/** The OpenAI model that stands in for a Google or Anthropic model a setting still names. */
export const OPENAI_FALLBACK_MODEL = "gpt-5-mini";

/** OPENAI_FALLBACK_MODEL, unless the OPENAI_TEXT_MODEL env var names another. */
export function openaiFallbackModel(): string {
  return (
    (typeof process !== "undefined" && process.env?.OPENAI_TEXT_MODEL?.trim()) ||
    OPENAI_FALLBACK_MODEL
  );
}

/** The OpenAI model id for any model name a setting or route holds (see the header). */
export function toOpenAiModelId(name: string | null | undefined): string {
  let id = String(name ?? "").trim();
  if (id.startsWith("openai:")) id = id.slice("openai:".length);
  else if (id.startsWith("gateway:")) id = id.slice("gateway:".length);
  if (id.startsWith("openai/")) id = id.slice("openai/".length);
  if (!id || id.includes("/") || /^(gemini|claude)/i.test(id)) return openaiFallbackModel();
  return id;
}

/** "openai:<id>" for any model ref ("openai:…" unchanged, "gateway:…" mapped as above). */
export function toOpenAiRef(ref: string): string {
  return ref.startsWith("openai:") ? ref : `openai:${toOpenAiModelId(ref)}`;
}
