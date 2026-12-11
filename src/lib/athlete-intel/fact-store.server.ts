/**
 * The fact store, read (server only, no other dependencies): what the shared
 * modules need from Athlete Intelligence (the competition context, the
 * gameplan draft, the client brief). Kept apart from intel.server.ts so those
 * modules never pull the upload, link and question code (or anything it
 * imports) into a bundle that doesn't need it.
 */
import type { Fact } from "./types";

type Db = any;

export function rowToFact(r: any): Fact {
  return {
    id: r.id,
    client_id: r.client_id,
    competition_id: r.competition_id ?? null,
    source_id: r.source_id ?? null,
    kind: r.kind,
    lift: r.lift ?? null,
    date: r.date ? String(r.date).slice(0, 10) : null,
    data: r.data ?? {},
    quote: r.quote ?? null,
    location: r.location ?? null,
    confidence: r.confidence ?? "medium",
    scope: r.scope ?? "athlete",
    provider: r.provider ?? "unknown",
    provider_name: r.provider_name ?? null,
    basis: r.basis ?? "source",
    status: r.status ?? "active",
    dedupe_key: r.dedupe_key,
    received_at: r.received_at ?? r.created_at ?? new Date().toISOString(),
    also_sources: Array.isArray(r.also_sources) ? r.also_sources : [],
    corrects_id: r.corrects_id ?? null,
  };
}

export const DEAD_SOURCE = new Set(["deleted", "replaced"]);

/** The ids of the athlete's sources that still count (present, and not deleted or replaced). */
export async function liveSourceIds(sb: Db, clientId: string): Promise<Set<string>> {
  const srcs = await pageAll(sb.from("athlete_intel_sources").select("id, status").eq("client_id", clientId).order("created_at"));
  return new Set(srcs.filter((s: any) => !DEAD_SOURCE.has(s.status)).map((s: any) => s.id as string));
}

/**
 * Whether a stored fact stands on a live source: the coach's own (no source),
 * or its own source or any other upload that said the same thing still counts.
 * A source gone for good (purged) isn't in the live set, so an id it left
 * behind in `also_sources` never keeps a fact counting.
 */
export function standsOnLive(r: { source_id?: string | null; also_sources?: string[] | null }, live: Set<string>): boolean {
  if (!r.source_id) return true;
  return live.has(r.source_id) || ((r.also_sources ?? []) as string[]).some((id) => live.has(id));
}

/** The facts that stand on a live source (or none: the coach's own), in the given statuses. */
export async function loadFacts(sb: Db, clientId: string, statuses: Array<"active" | "superseded" | "dismissed"> = ["active"]): Promise<Fact[]> {
  const [live, rows] = await Promise.all([
    liveSourceIds(sb, clientId),
    pageAll(sb.from("athlete_intel_facts").select("*").eq("client_id", clientId).in("status", statuses).order("created_at")),
  ]);
  return rows.filter((r: any) => standsOnLive(r, live)).map(rowToFact);
}

/**
 * Everything read from one source, whatever its status, for its sheet: the
 * facts it owns and the ones it said that another upload said first (merged
 * into that one), oldest first. Paged, never capped by the athlete's total.
 */
export async function loadSourceFacts(sb: Db, clientId: string, sourceId: string): Promise<Fact[]> {
  const rows = await pageAll(
    sb
      .from("athlete_intel_facts")
      .select("*")
      .eq("client_id", clientId)
      .in("status", ["active", "superseded", "dismissed"])
      .or(`source_id.eq.${sourceId},also_sources.cs.{${sourceId}}`)
      .order("created_at"),
    20000,
  );
  return rows.map(rowToFact);
}

async function pageAll(q: any, cap = 8000): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await q.range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}
