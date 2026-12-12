/**
 * Dec 12 2026: setting every selected cell to one value was Cmd/Ctrl+Enter only, so nobody
 * found it. The Sheet toolbar has a Set button now: select cells (in a week, or one exercise
 * across weeks), Set, type the value, Apply. It writes through the same applyEdits as typing,
 * so it's one undo step and autosaves like any edit.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync("src/components/program-editor/program-sheet.tsx", "utf8");

describe("Sheet view: Set the selection", () => {
  it("a Set button sits in the toolbar, only live with more than one cell selected", () => {
    expect(src).toMatch(/disabled=\{!multi\}[^>]*data-sheet-set\b/);
    expect(src).toMatch(/<PencilLine[^>]*\/> Set\n/);
  });
  it("Apply writes the value into every selected cell through applyEdits, and closes only if it took", () => {
    expect(src).toMatch(/if \(applyEdits\(cellsOfBox\(\)\.map\(\(\[r, c\]\) => \(\{ r, c, text \}\)\)\)\) setSetOpen\(false\)/);
  });
  it("the form says how many cells it sets and won't apply nothing", () => {
    expect(src).toMatch(/Set \{cells\} cells to/);
    expect(src).toMatch(/disabled=\{!value\.trim\(\)\}>Apply/);
  });
});
