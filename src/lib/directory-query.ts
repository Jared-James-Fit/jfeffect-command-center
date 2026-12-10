/**
 * Query settings the Clients and Members lists share (Dec 10 2026): rows stay
 * fresh for a minute (focusing the tab doesn't re-read every 10 s), the last
 * answer is kept for the next open, a failed read is tried twice more, and a
 * failed refresh never hides rows already on screen.
 */
import { loadErrorKind, statusOf } from "@/lib/loading/load-state";

export const DIRECTORY_STALE_MS = 60_000;
/** As long as the saved cache lives (query-persister's QUERY_PERSIST_MAX_AGE). */
export const DIRECTORY_CACHE_MS = 24 * 60 * 60 * 1000;
/** Query-key prefixes kept that long, so the saved copy survives to the next open. */
export const DIRECTORY_QUERY_PREFIXES = ["clients-directory", "admin-account-directory", "admin-coaches-mini"] as const;

/** Two more tries for anything that could pass; a refusal shows at once. */
export function directoryRetry(failureCount: number, error: unknown): boolean {
  const kind = loadErrorKind(error);
  if (kind === "forbidden" || kind === "not_found" || kind === "session") return false;
  const status = statusOf(error);
  if (status != null && status >= 400 && status < 500 && status !== 408 && status !== 429) return false;
  return failureCount < 2;
}

export type DirectoryListView = "rows" | "loading" | "error";

/** What the list shows: rows whenever there are any; the error card only with nothing to show. */
export function directoryListView(q: { hasData: boolean; isError: boolean; isFetching: boolean }): {
  view: DirectoryListView;
  refreshFailed: boolean;
} {
  if (q.hasData) return { view: "rows", refreshFailed: q.isError && !q.isFetching };
  if (q.isError && !q.isFetching) return { view: "error", refreshFailed: false };
  return { view: q.isError ? "error" : "loading", refreshFailed: false };
}
