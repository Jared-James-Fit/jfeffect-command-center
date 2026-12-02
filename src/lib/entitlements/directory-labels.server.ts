import type { DirectoryRow } from "@/lib/clients-directory.functions";
import { loadEntitlementsMany } from "./entitlements.server";

/**
 * Each row on the page says what the client receives, read from their purchases and access through the
 * caller's own login (RLS: a coach only their clients). Best effort: a failed read leaves the old line.
 */
export async function withServiceLabels<T extends { rows: DirectoryRow[]; nutritionRows?: DirectoryRow[] }>(db: any, result: T): Promise<T> {
  const rows = [...result.rows, ...(result.nutritionRows ?? [])];
  if (!rows.length) return result;
  try {
    const ents = await loadEntitlementsMany(db, rows.map((r) => r.id));
    const label = (r: DirectoryRow): DirectoryRow => ({ ...r, service_label: ents.get(r.id)?.serviceLabel ?? null });
    return { ...result, rows: result.rows.map(label), ...(result.nutritionRows ? { nutritionRows: result.nutritionRows.map(label) } : {}) };
  } catch (e) {
    console.warn("[clients] service labels unavailable", e);
    return result;
  }
}