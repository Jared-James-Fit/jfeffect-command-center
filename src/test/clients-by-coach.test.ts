import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { coachGroups } from "@/lib/clients-by-coach";
import type { DirectoryRow } from "@/lib/clients-directory.functions";

const row = (id: string, coach: string | null, name: string) =>
  ({ id, assigned_coach_id: coach, coach_name: name, full_name: id }) as unknown as DirectoryRow;
const coaches = [
  { id: "jared", full_name: "Jared McIntyre" },
  { id: "shaina", full_name: "Shaina Sagar" },
  { id: "jarrett", full_name: "Jarrett Simard" },
];

describe("All clients, grouped by coach", () => {
  it("puts the admin's own clients first, then coaches A–Z, then no coach, keeping row order", () => {
    const rows = [row("a", "shaina", "Shaina Sagar"), row("b", null, ""), row("c", "jared", "Jared McIntyre"), row("d", "jarrett", "Jarrett Simard"), row("e", "jared", "Jared McIntyre")];
    const groups = coachGroups(rows, coaches, "jared");
    expect(groups.map((g) => [g.label, g.you, g.rows.map((r) => r.id)])).toEqual([
      ["Jared McIntyre", true, ["c", "e"]],
      ["Jarrett Simard", false, ["d"]],
      ["Shaina Sagar", false, ["a"]],
      ["No coach", false, ["b"]],
    ]);
  });

  it("names a coach who's no longer listed from the row", () => {
    expect(coachGroups([row("a", "old", "Former Coach")], coaches, null)[0].label).toBe("Former Coach");
  });

  it("the page offers My clients and All clients, and groups All clients by coach", () => {
    const page = readFileSync("src/routes/_authenticated/admin/clients.index.tsx", "utf8");
    expect(page).toContain('label: "My clients"');
    expect(page).toContain('label: "All clients"');
    expect(page).not.toContain('label: "All coaches"');
    expect(page).toContain("data-clients-by-coach");
  });
});
