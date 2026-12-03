/**
 * Where an uploaded source stands in the background read, read one way by the
 * worker, the server's view, the hook's due check (its SQL twin,
 * athlete_intel_due in 20271208090100_athlete_intel_pipeline.sql) and the card
 * (pure, Dec 2 2026):
 *
 *  - in flight: an upload that may still land, a read waiting or under way, a
 *    retry that's due. Only these keep the card saying "Reading…" and
 *    refreshing; an upload nobody finished, or a read the worker can't get to
 *    any more, never spins forever.
 *  - stuck: queued or reading but untouched for a while: Read again offered.
 *  - a read that failed is said in plain words: the provider's failures (no
 *    credits, a refused key, an outage, the breaker) never use an attempt and
 *    keep the call in flight; anything else is the job's, uses one, and the
 *    next try asks a model again.
 */
import { classifyAiError, isProviderFailure, type AiFailureKind } from "@/lib/ai/ai-errors";

/** A source reading this long untouched was cut off: the worker picks it up again (and counts it). */
export const STALE_READ_MS = 4 * 60_000;
/** The worker (and the due check) only looks at sources touched within this. */
export const CLAIM_WINDOW_MS = 7 * 86_400_000;
/** An upload this old isn't on its way any more: no longer "uploading" on screen, and no longer a duplicate. */
export const UPLOAD_STALE_MS = 30 * 60_000;
/** An upload this old was abandoned: the worker takes it (a file that landed and can be read) or removes it. */
export const UPLOAD_SWEEP_MS = 6 * 3_600_000;
/** A source queued this long hasn't been picked up: Read again offered. */
export const QUEUED_STUCK_MS = 10 * 60_000;
/** A source waiting for AI permission is checked again this often… */
export const CONSENT_RECHECK_MS = 10 * 60_000;
/** …for this long after it was added (opening the card checks it any time). */
export const CONSENT_RECHECK_DAYS = 60;
/** Three real failures stop a source (cut-offs and job errors; a provider failure never counts). */
export const MAX_ATTEMPTS = 3;
export const FAST_POLL_MS = 4_000;
export const SLOW_POLL_MS = 60_000;
/** What Read again takes (and the card offers it on), beyond a stuck read. */
export const READ_AGAIN = ["failed", "waiting_ai", "waiting_consent", "ready", "stored"] as const;

type SourceLike = { status: string; created_at?: string | null; updated_at?: string | null };

const ageMs = (iso: string | null | undefined, now: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? now - t : Infinity;
};

/** Still on its way: an upload that may yet land, a read queued or under way, a retry within the worker's window. */
export function inFlight(s: SourceLike, now = Date.now()): boolean {
  switch (s.status) {
    case "uploading":
      return ageMs(s.created_at ?? s.updated_at, now) < UPLOAD_STALE_MS;
    case "queued":
    case "reading":
    case "waiting_ai":
      return ageMs(s.updated_at, now) < CLAIM_WINDOW_MS;
    default:
      return false;
  }
}

/** Queued or reading, but nothing has touched it for a while (or the worker's window passed). */
export function stuckRead(s: SourceLike, now = Date.now()): boolean {
  if (s.status === "queued") return ageMs(s.updated_at, now) >= QUEUED_STUCK_MS;
  if (s.status === "reading") return ageMs(s.updated_at, now) >= STALE_READ_MS;
  return false;
}

/** Read again can start it over. */
export function canReadAgain(s: SourceLike, now = Date.now()): boolean {
  return (READ_AGAIN as readonly string[]).includes(s.status) || stuckRead(s, now);
}

/** How often the card refreshes: quickly while something's moving, slowly while only waiting on AI, else not at all. */
export function pollEvery(sources: SourceLike[], now = Date.now()): number | false {
  const live = sources.filter((s) => inFlight(s, now));
  if (live.some((s) => s.status !== "waiting_ai")) return FAST_POLL_MS;
  return live.length ? SLOW_POLL_MS : false;
}

/**
 * What a failed AI read means. `provider`: every model's failure was the
 * provider's (credits, a refused key, an outage, the breaker): no attempt is
 * used and the call in flight is kept. Otherwise it's the job's (`kind`: a
 * rate limit, a timeout, an unusable answer, anything else). `answered`: the
 * model answered and its answer couldn't be used, so a retry asks again rather
 * than re-reading the same answer.
 */
export function readFailure(e: unknown): {
  provider: boolean;
  kind: AiFailureKind;
  answered: boolean;
} {
  const ex = e as { tried?: unknown; errors?: unknown; noOpenAiCredits?: unknown } | null;
  const exhausted = !!ex && Array.isArray(ex.tried) && Array.isArray(ex.errors);
  if (!exhausted) {
    const kind = classifyAiError(e);
    return { provider: isProviderFailure(kind), kind, answered: !isProviderFailure(kind) };
  }
  const kinds = (ex!.errors as unknown[]).map((m) => classifyAiError(String(m)));
  if (ex!.noOpenAiCredits === true) return { provider: true, kind: "credits", answered: false };
  if (kinds.length && kinds.every(isProviderFailure))
    return { provider: true, kind: kinds[kinds.length - 1], answered: false };
  return {
    provider: false,
    kind: kinds.filter((k) => !isProviderFailure(k)).pop() ?? "other",
    answered: false,
  };
}
