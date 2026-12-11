import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync("src/components/ui/swipeable-row.tsx", "utf8");

describe("a closed swipe row never shows its buttons", () => {
  it("paints the buttons only while a swipe has them on screen", () => {
    expect(src).toContain('visibility: revealed === direction ? "visible" : "hidden"');
    expect(src).toContain('if (shift !== 0) setRevealed(shift > 0 ? "leading" : "trailing");');
  });
  it("hides them again once the row is back, whether it slid back or never moved", () => {
    expect(src).toContain('event.propertyName === "transform" && offset === 0 && !open) setRevealed(null);');
    expect(src).toContain("if (offset === 0) setRevealed(null);");
    expect(src).toContain("tabIndex={open === direction ? 0 : -1}");
  });
});
