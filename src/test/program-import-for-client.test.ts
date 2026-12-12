/**
 * A coach imports a program for a client (Dec 12 2026): the member importer,
 * saved as a hidden draft on the client's Training tab instead of the coach's
 * own My programs, every week as written, never with another coach's private
 * exercises.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { foreignExercises } from "@/lib/program-import/client-import.functions";

const read = (p: string) => readFileSync(path.resolve(process.cwd(), p), "utf8");
const server = read("src/lib/program-import/client-import.functions.ts");
const review = read("src/components/program-import/import-review.tsx");
const editor = read("src/components/athlete-programs/use-program-editor.ts");
const tab = read("src/components/clients/client-training-tab.tsx");
const route = read("src/routes/_authenticated/admin/client-programs.$clientId.import.tsx");

describe("whose exercises a client's imported program may use", () => {
  const rows = [
    { id: "g", name: "Back Squat", owner_user_id: null },
    { id: "c", name: "Coach Pause Squat", owner_user_id: "coach" },
    { id: "m", name: "Client Band Pull", owner_user_id: "client-user" },
    { id: "x", name: "Other Coach Press", owner_user_id: "other-coach" },
  ];
  it("the app library, the coach's own and the client's own are fine", () => {
    expect(foreignExercises(rows.slice(0, 3), ["coach", "client-user"])).toEqual([]);
  });
  it("another coach's private exercise is refused", () => {
    expect(foreignExercises(rows, ["coach", "client-user"])).toEqual(["Other Coach Press"]);
  });
  it("a client without a login still allows the coach's own", () => {
    expect(foreignExercises(rows.slice(0, 2), ["coach", null])).toEqual([]);
  });
});

describe("saving an import into a client's account", () => {
  it("is for the client's assigned coach or an admin, with the caller's own unsaved import", () => {
    expect(server).toContain('rpc("is_assigned_coach"');
    expect(server).toMatch(/_role: "admin"/);
    expect(server).toContain("imp.user_id !== userId");
    expect(server).toContain('imp.status === "saved"');
  });
  it("cleans the plan like a member's save and writes every week with the member start's own rows", () => {
    expect(server).toContain('rpc("athlete_program_clean_plan"');
    expect(server).toContain('rpc("athlete_program_insert_rows"');
    expect(server).toMatch(/for \(const \[wi, w\] of b\.weeks\.entries\(\)\)/);
  });
  it("is a hidden draft the coach schedules, and nothing running is touched", () => {
    expect(server).toContain('status: "Draft"');
    expect(server).toContain("client_visible: false");
    expect(server).toContain("start_date: null");
    expect(server).toMatch(/program_intel_jobs[\s\S]*status: "ready"[\s\S]*blockIds: created/);
    expect(server).not.toMatch(/archived: true/);
  });
  it("rolls the blocks back if any part fails", () => {
    expect(server).toMatch(/catch \(e\) \{\s*for \(const id of created\) await admin\.from\("pl_blocks"\)\.delete\(\)/);
  });
});

describe("the coach's import screens", () => {
  it("open from the client's Training tab", () => {
    expect(tab).toContain('data-testid="training-import"');
    expect(tab).toMatch(/title="Import a program"[\s\S]*\/admin\/client-programs\/\$clientId\/import/);
    expect(route).toContain("ImportTargetProvider");
  });
  it("save through the client import, not My programs", () => {
    expect(editor).toMatch(/if \(opts\.saveElsewhere\) \{[\s\S]*await opts\.saveElsewhere\(draft\)/);
    expect(review).toMatch(/saveElsewhere: target[\s\S]*saveForClient\(\{ data: \{ importId: row\.id, clientId: target\.clientId/);
    expect(review).toContain("Save as a draft for");
  });
});
