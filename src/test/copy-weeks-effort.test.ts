import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Coach feedback (Dec 2026): carrying a new exercise into later weeks copied
// its RPE into every week, and each week had to be fixed by hand.
describe("a new exercise carried into later weeks offers its effort week by week", () => {
  const editor = readFileSync("src/route-pages/_authenticated/admin/program-library_.$templateId.tsx", "utf8");
  const copied = editor.slice(editor.indexOf("const undoCopies = () =>"), editor.indexOf("// Week notes / phase"));

  it("the 'too' toast opens Progress across weeks on that exercise, with Undo beside it", () => {
    expect(copied).toContain('op.kind === "add" || op.kind === "duplicate" ? applyRowOp(before, op)?.added[0]');
    expect(copied).toMatch(/label: `\$\{effortField\(newRow\) === "rir" \? "RIR" : "RPE"\} by week`/);
    expect(copied).toContain("onClick: () => setProgressAt({ week: wi, dayIndex, pos })");
    expect(copied).toContain('cancel: { label: "Undo", onClick: undoCopies }');
  });

  it("other edits keep the plain Undo", () => {
    expect(copied).toContain('showRowScopeToast(message, { duration: 6000, action: { label: "Undo", onClick: undoCopies } })');
  });
});
