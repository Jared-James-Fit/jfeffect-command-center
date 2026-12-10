import { createOpenAI } from "@ai-sdk/openai";
import { OPENAI_FALLBACK_MODEL } from "@/lib/ai/openai-model";

/**
 * The AI SDK provider for app-internal server fns: OpenAI directly (OPENAI_API_KEY).
 * The Lovable AI gateway this module used to reach is gone (Dec 2026).
 *
 * Server-only: reads `process.env.OPENAI_API_KEY`. Never import this
 * module from `*.functions.ts` at module scope — require it inside the
 * handler so it never ships to client bundles.
 */

export function createOpenAiProvider(): ReturnType<typeof createOpenAI> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) {
    throw new Error("OPENAI_API_KEY is not configured. OpenAI cannot be reached.");
  }
  return createOpenAI({ apiKey: key });
}

/**
 * Default chat/text model when no setting names one. Stored settings may still name a
 * gateway model ("google/gemini-3-flash-preview"); map them with `toOpenAiModelId`.
 */
export const DEFAULT_AI_MODEL = OPENAI_FALLBACK_MODEL;
