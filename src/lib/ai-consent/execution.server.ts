/**
 * Route an already authorized operation. The caller must first establish
 * record access with its normal session, RLS, or trusted job owner. A subject
 * identifies whose data would leave the app, independently of who requested it.
 */
import { AiConsentError, requireClientAiConsent, requireOwnAiConsent } from "./consent.server";
import { AiRouteUnavailable, classifyAiError, isProviderFailure } from "@/lib/ai/ai-errors";

export type AiSubject = { clientId: string } | { userId: string };
export type AiScope = AiSubject | readonly AiSubject[] | null;

export async function requireAiTransfer(scope: AiScope): Promise<void> {
  if (scope === null) return; // explicitly reviewed as public data or authorized staff work
  const subjects = Array.isArray(scope) ? scope as readonly AiSubject[] : [scope as AiSubject];
  if (!subjects.length) throw new Error("AI data scope is missing.");
  await Promise.all(subjects.map((subject) => {
    if (subject && "clientId" in subject) return requireClientAiConsent(subject.clientId);
    if (subject && "userId" in subject) return requireOwnAiConsent(subject.userId);
    throw new Error("AI data scope is missing.");
  }));
}

export function aiFallbackReason(error: unknown): "permission" | "provider" | null {
  if (error instanceof AiConsentError) return "permission";
  const kind = classifyAiError(error);
  if (error instanceof AiRouteUnavailable || isProviderFailure(kind) || kind === "timeout" || kind === "rate") return "provider";
  return null;
}

/**
 * Fallback runs only for an external permission or availability failure.
 * `provider: false` keeps the fallback to permission only: a background job
 * that parks while AI is down ("never a stand-in", AGENTS.md) gets the
 * provider's failure back and waits for AI instead of a template.
 */
export async function withInternalAiFallback<T>(
  external: () => Promise<T>,
  internal: (reason: "permission" | "provider") => T | Promise<T>,
  opts: { provider?: boolean } = {},
): Promise<T> {
  try {
    return await external();
  } catch (error) {
    const reason = aiFallbackReason(error);
    if (!reason || (reason === "provider" && opts.provider === false)) throw error;
    return internal(reason);
  }
}
