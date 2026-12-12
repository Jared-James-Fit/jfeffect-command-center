import type { DirectoryRow } from "@/lib/clients-directory.functions";

export type CoachGroup = { key: string; label: string; you: boolean; rows: DirectoryRow[] };

/** Rows in coach sections: the admin's own first, then coaches A–Z, then clients with no coach. Row order kept within each. */
export function coachGroups(
  rows: DirectoryRow[],
  coaches: { id: string; full_name: string | null }[],
  ownCoachId: string | null,
): CoachGroup[] {
  const byId = new Map<string, CoachGroup>();
  for (const r of rows) {
    const id = r.assigned_coach_id ?? "";
    let g = byId.get(id);
    if (!g) {
      const coach = coaches.find((c) => c.id === id);
      g = {
        key: id || "none",
        label: id ? (coach?.full_name || r.coach_name || "Coach") : "No coach",
        you: !!id && id === ownCoachId,
        rows: [],
      };
      byId.set(id, g);
    }
    g.rows.push(r);
  }
  return [...byId.values()].sort((a, b) =>
    a.you !== b.you ? (a.you ? -1 : 1)
    : (a.key === "none") !== (b.key === "none") ? (a.key === "none" ? 1 : -1)
    : a.label.localeCompare(b.label));
}
