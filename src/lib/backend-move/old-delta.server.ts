/**
 * Reads rows that the old (Lovable Cloud) database took between the export the
 * new project was restored from and the cutover, one table and one page at a
 * time, for the backend-move workflow's gap merge (scripts/backend-move/merge-delta.py).
 * It reads the old project's REST API with the old service key, which the Worker
 * keeps as LINK_SIGNING_KEY; the key never leaves the Worker. Read-only.
 */

export const OLD_PROJECT_URL = "https://ojrsinmwkqfuukfmtryx.supabase.co";
export const OLD_DELTA_PAGE = 500;

export type OldDeltaRequest = { table?: unknown; since?: unknown; until?: unknown; offset?: unknown };
export type OldDeltaPage = { rows: unknown[]; done: boolean; stamp: "created_or_updated" | "created" } | { error: string };
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const TABLE = /^[a-z][a-z0-9_]{0,62}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export async function oldDeltaPage(req: OldDeltaRequest, key: string, fetcher: Fetcher): Promise<OldDeltaPage> {
  const { table, since, until, offset } = req;
  if (typeof table !== "string" || !TABLE.test(table)) return { error: "bad_table" };
  if (typeof since !== "string" || !ISO.test(since) || typeof until !== "string" || !ISO.test(until))
    return { error: "bad_window" };
  if (!(Date.parse(since) < Date.parse(until))) return { error: "bad_window" };
  const off = offset === undefined ? 0 : offset;
  if (typeof off !== "number" || !Number.isInteger(off) || off < 0 || off > 1_000_000) return { error: "bad_offset" };

  const s = encodeURIComponent(since);
  const u = encodeURIComponent(until);
  const created = `and(created_at.gt.${s},created_at.lte.${u})`;
  const updated = `and(updated_at.gt.${s},updated_at.lte.${u})`;
  const headers = { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" };
  const page = `&order=created_at.asc&offset=${off}&limit=${OLD_DELTA_PAGE}`;

  let stamp: "created_or_updated" | "created" = "created_or_updated";
  let res = await fetcher(`${OLD_PROJECT_URL}/rest/v1/${table}?select=*&or=(${created},${updated})${page}`, { headers });
  if (res.status === 400) {
    // No updated_at on this table: created rows only.
    stamp = "created";
    res = await fetcher(`${OLD_PROJECT_URL}/rest/v1/${table}?select=*&${created.slice(4, -1).replace(",", "&")}${page}`, { headers });
  }
  if (!res.ok) return { error: `old_api_${res.status}` };
  const rows = (await res.json()) as unknown[];
  if (!Array.isArray(rows)) return { error: "old_api_shape" };
  return { rows, done: rows.length < OLD_DELTA_PAGE, stamp };
}
