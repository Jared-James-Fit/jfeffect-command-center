import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MacroTargetsChart } from "@/components/nutrition/MacroTargetsChart";

function visibleText(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

describe("the shared daily macro targets", () => {
  it.each([
    { calories: 1840, protein: 167, carbs: 185, fats: 48, shares: [36, 40, 24] },
    { calories: 1800, protein: 150, carbs: 150, fats: 67, shares: [33, 33, 34] },
    { calories: 2200, protein: 100, carbs: 150, fats: 0, shares: [40, 60, 0] },
  ])("shows grams first and the share of macro calories for a $calories kcal day", ({ shares, ...targets }) => {
    const html = renderToStaticMarkup(<MacroTargetsChart compact {...targets} />);
    // Read each macro separately. Targets sometimes differ from the energy in their gram totals.
    const pieces = html.split(/<dt\b/).slice(1).map(visibleText);
    [targets.protein, targets.carbs, targets.fats].forEach((grams, index) => {
      expect(pieces[index]).toMatch(new RegExp(`${grams} g[\\s\\S]*?${shares[index]}\\s*%`));
    });
  });

  it("keeps a partial prescription readable without inventing a percentage split", () => {
    const html = renderToStaticMarkup(<MacroTargetsChart compact calories={1800} protein={150} />);
    expect(visibleText(html)).toContain("150 g");
    expect(visibleText(html)).not.toMatch(/\d\s*%/);
  });
});
