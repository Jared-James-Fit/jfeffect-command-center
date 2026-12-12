import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parseLibraryView, programPreview } from "@/lib/programs/library-preview";
import { SHARING_LEVELS, sharingChangeNote } from "@/lib/programs/sharing-levels";

const row = (name: string, extra: Record<string, unknown> = {}) => ({ exercise_name: name, sets: 3, reps_text: "5", ...extra });

describe("library card preview", () => {
  it("reads the first week of the first active block of a v2 program", () => {
    const tpl = {
      id: "t1",
      template_type: "full_prep",
      payload: {
        schema_version: 2,
        blocks: [
          { id: "old", name: "Old", order_index: 0, archived: true, weeks: [{ week_index: 1, days: [{ title: "Gone", rows: [row("Nope")] }] }] },
          {
            id: "b", name: "Strength", order_index: 1,
            weeks: [
              { week_index: 1, days: [
                { title: "Squat day", rows: [row("Back Squat", { rpe: 7 }), row("Leg Press", { reps_text: "10", rir: 2 })] },
                { title: "Bench day", rows: [row("Bench Press", { percentage: 75 })] },
              ] },
              { week_index: 2, days: [{ title: "Later", rows: [row("Week two")] }] },
            ],
          },
        ],
      },
    };
    const p = programPreview(tpl);
    expect(p.empty).toBe(false);
    expect(p.lines).toEqual([
      { kind: "day", label: "Squat day" },
      { kind: "row", name: "Back Squat", sets: "3", reps: "5", effort: "@7" },
      { kind: "row", name: "Leg Press", sets: "3", reps: "10", effort: "2 RIR" },
      { kind: "day", label: "Bench day" },
      { kind: "row", name: "Bench Press", sets: "3", reps: "5", effort: "75%" },
    ]);
  });

  it("reads legacy single-block payloads and never runs past the line limit", () => {
    const days = Array.from({ length: 5 }, (_, i) => ({ day_index: i + 1, rows: Array.from({ length: 6 }, (_, j) => row(`Ex ${i}.${j}`)) }));
    const p = programPreview({ id: "t2", template_type: "block", payload: { weeks_data: [{ week_index: 1, days }] } }, 8);
    expect(p.lines.length).toBeLessThanOrEqual(8);
    expect(p.lines[0]).toEqual({ kind: "day", label: "Day 1" });
    expect(p.lines.filter((l) => l.kind === "day").length).toBeGreaterThan(1);
  });

  it("shows an empty program as empty, and survives junk", () => {
    expect(programPreview({ id: "t3", template_type: "block", payload: {} }).empty).toBe(true);
    expect(programPreview(null).empty).toBe(true);
    expect(programPreview({ id: "t4", template_type: "block", payload: { weeks_data: ["x"] } }).empty).toBe(true);
  });

  it("defaults to the grid and remembers list", () => {
    expect(parseLibraryView(null)).toBe("grid");
    expect(parseLibraryView("list")).toBe("list");
    expect(parseLibraryView("junk")).toBe("grid");
  });

  it("the library offers the toggle and renders previews from the live template", () => {
    const src = readFileSync("src/route-pages/_authenticated/admin/program-library.tsx", "utf8");
    expect(src).toContain("data-library-view-toggle");
    expect(src).toContain("<SheetPreview tpl={tpl} />");
    expect(src).toContain("saveLibraryView(v)");
  });
});

describe("manage sharing", () => {
  it("is one level for coaches: only me, preview and copy, edit", () => {
    expect(SHARING_LEVELS.map((l) => l.key)).toEqual(["private", "community", "team"]);
  });

  it("says what a change does, and that unsharing never touches copies or history", () => {
    expect(sharingChangeNote("team", "team")).toBeNull();
    expect(sharingChangeNote("private", "community")).toMatch(/latest version/);
    expect(sharingChangeNote("team", "private")).toMatch(/logged workouts stay/);
    expect(sharingChangeNote("team", "community")).toMatch(/no longer edit/);
  });

  it("the row menu has one Manage sharing item instead of separate share items", () => {
    const src = readFileSync("src/route-pages/_authenticated/admin/program-library.tsx", "utf8");
    expect(src).toContain("Manage sharing");
    expect(src).not.toContain("Share with community");
    expect(src).not.toContain("Move to Personal");
  });

  it("the database lets an owner coach share to community and keep editing it", () => {
    const sql = readFileSync("drizzle/migrations/0058_coach_community_sharing.sql", "utf8");
    expect(sql).not.toMatch(/visibility <> 'community'/);
    expect(sql).not.toMatch(/Community publication is managed by the administrator/);
    expect(sql).toMatch(/Only the owner may change program access/);
    expect(sql).toMatch(/Only an administrator may change program ownership/);
  });
});
