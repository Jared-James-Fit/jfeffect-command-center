/**
 * The one line at the top of the athlete-information card after something is
 * added (pure): the newest file that's finished being read, said for what
 * actually happened to it. A file that couldn't be read says so (with why,
 * until it's read again or deleted); one only partly read says what's
 * missing; footage kept for reference is only that; a file read and used is
 * confirmed as incorporated into the athlete's preparation, with the meet
 * details to confirm mentioned only when there are some. Older files are in
 * the list below it.
 */
import type { SourceSummary } from "./types";

export const LATEST_FOR_MS = 6 * 3600_000;

export type LatestLine = {
  sourceId: string;
  name: string;
  tone: "failed" | "partial" | "ok";
  /** what happened, after the file's name */
  text: string;
  /** what it means, quieter (the reason, the impact, what to do) */
  tail: string | null;
};

type SourceLike = {
  id: string;
  status: string;
  file_name?: string | null;
  error?: string | null;
  summary?: (Partial<SourceSummary> & { line?: string }) | null;
  analyzed_at?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
};

const FINISHED = new Set(["ready", "waiting_consent", "stored", "failed"]);

/** How much a summary read that's used for the athlete beyond meet details waiting to be confirmed. */
function usedCount(s: Partial<SourceSummary> | null | undefined): number {
  const all = Object.values(s?.counts ?? {}).reduce((a: number, n) => a + (Number(n) || 0), 0);
  return all - (s?.meetDetails ?? 0);
}

/** Sources newest first (as the card has them). Null when there's nothing recent to say. */
export function latestLine(sources: SourceLike[], o: { now: number; athleteFirst: string; meetDetailsToConfirm: boolean }): LatestLine | null {
  const s = sources.find((x) => FINISHED.has(x.status));
  if (!s) return null;
  const name = s.file_name || "Your note";
  // a file that couldn't be read is said until it's read again or deleted: it needs the coach
  if (s.status === "failed") return { sourceId: s.id, name, tone: "failed", text: "couldn't be read.", tail: s.error?.trim() || "Open it to try again." };
  const at = Date.parse(String(s.analyzed_at ?? s.updated_at ?? s.created_at ?? ""));
  if (!Number.isFinite(at) || o.now - at >= LATEST_FOR_MS) return null;
  const line = s.summary?.line?.trim() || null;
  if (s.status === "waiting_consent") return { sourceId: s.id, name, tone: "partial", text: line ? `partly read: ${line}.` : "partly read.", tail: s.error?.trim() || null };
  if (!line) return null;
  // footage and other files kept for reference: only that, never "read"
  if (s.status === "stored") return { sourceId: s.id, name, tone: "ok", text: `${line}.`, tail: null };
  const impact = s.summary?.impact;
  const tails: string[] = [];
  if (impact?.before && impact?.after) tails.push(`Expected total ${impact.before} → ${impact.after} kg.`);
  else if (usedCount(s.summary) > 0) tails.push(`Incorporated into ${o.athleteFirst}'s preparation.`);
  if (o.meetDetailsToConfirm && (s.summary?.meetDetails ?? 0) > 0) tails.push("Confirm the meet details below.");
  return { sourceId: s.id, name, tone: "ok", text: `${line}.`, tail: tails.join(" ") || null };
}
