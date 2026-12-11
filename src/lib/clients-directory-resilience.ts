/**
 * How the Clients and Members lists survive a busy database (Dec 10 2026).
 *
 * The lists failed when the database had no free connection for a moment (the
 * scheduled jobs share the same pool): one refused lookup out of ~25 failed the
 * whole request. So: the core read is tried again once, a roster that changed
 * between page reads is read again instead of refused, and the lookups that
 * only decorate rows (photos, service grouping, extra member rows) never fail
 * the request. Pure, so the server functions and the tests share it.
 */

const PERMISSION = /not authenticated|permission denied|forbidden|not allowed|unauthori[sz]ed|jwt/i;

/** Worth one more try: anything but a refusal of who's asking. */
export function isRetryableReadError(err: unknown): boolean {
  const e = (err ?? {}) as { message?: unknown; code?: unknown; status?: unknown };
  const code = typeof e.code === "string" ? e.code : "";
  if (code === "42501" || code === "PGRST301" || code === "PGRST302") return false;
  const status = typeof e.status === "number" ? e.status : null;
  if (status === 401 || status === 403) return false;
  return !PERMISSION.test(typeof e.message === "string" ? e.message : "");
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Run a read; on a failure that could pass, wait a beat and run it once more. */
export async function retryRead<T>(
  fn: () => Promise<T>,
  opts: { tries?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const tries = Math.max(1, opts.tries ?? 2);
  const sleep = opts.sleep ?? wait;
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (i === tries - 1 || !isRetryableReadError(err)) break;
      await sleep((opts.delayMs ?? 300) * (i + 1));
    }
  }
  throw last;
}

/** A Supabase `{ data, error }` answer as a value or a thrown error that keeps its code. */
export function unwrap<T>(res: { data: T; error: { message?: string; code?: string } | null }): T {
  if (res.error) throw Object.assign(new Error(res.error.message || "Database read failed"), { code: res.error.code });
  return res.data;
}

/** A lookup that only decorates rows: a failure is logged and the fallback used. */
export async function optionalStep<T>(
  name: string,
  fn: () => Promise<T>,
  fallback: T,
  log: (message: string, detail: unknown) => void = (m, d) => console.error(m, d),
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    log(`[directory] ${name} failed; rows returned without it`, err instanceof Error ? err.message : err);
    return fallback;
  }
}

/**
 * The whole roster. When a client changed between page reads the rows and the
 * total disagree: read once more and keep the fuller answer, never refuse.
 */
export async function readCompleteRoster<R>(read: () => Promise<{ rows: R[]; total: number }>): Promise<R[]> {
  const first = await read();
  if (first.rows.length === first.total) return first.rows;
  try {
    const second = await read();
    if (second.rows.length === second.total || second.rows.length >= first.rows.length) return second.rows;
  } catch {
    /* the first answer stands */
  }
  return first.rows;
}
