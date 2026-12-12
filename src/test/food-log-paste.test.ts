/**
 * Food pasted into the food log (Smart Import, Dec 12 2026): meals at their
 * headers, each line worked out from the studio's foods, written macros kept,
 * nothing guessed, logged together with one Undo.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pasteMealMacros, pasteMealText, readPastedFood } from "@/lib/food-log-paste";
import { BUILTIN_FOODS } from "@/lib/nutrition-studio/foods";

const read = (t: string) => readPastedFood(t, BUILTIN_FOODS, []);

describe("reading pasted food", () => {
  const day = read(`Breakfast
3 large eggs
2 slices whole wheat bread
black coffee

Lunch: chicken bowl
200g chicken breast
150g white rice cooked
1 tbsp olive oil
salt

Snack
1 protein bar
40P / 30C / 10F`);

  it("splits meals at their headers and names them", () => {
    expect(day.map((m) => m.title)).toEqual(["Breakfast", "Lunch · chicken bowl", "Snack"]);
  });

  it("works each food out from its amount; seasoning and black coffee count as nothing", () => {
    const lunch = day[1];
    expect(lunch.lines.map((l) => l.food)).toEqual(["Chicken breast, cooked", "White rice, cooked", "Olive oil (or any cooking oil)", null]);
    expect(lunch.lines[3].macros).toEqual({ kcal: 0, protein: 0, carbs: 0, fat: 0 });
    const m = pasteMealMacros(lunch)!;
    expect(Math.round(m.kcal)).toBe(644);
    expect(Math.round(m.protein)).toBe(66);
  });

  it("keeps a meal's own written macros as written", () => {
    expect(pasteMealMacros(day[2])).toEqual({ protein: 40, carbs: 30, fat: 10, kcal: 370 });
  });

  it("never guesses a line it can't read: the meal waits until it's dropped or typed", () => {
    const [m] = read("2 eggs\n1 cup oats\n250ml milk");
    expect(m.lines[1].macros).toBeNull();
    expect(pasteMealMacros(m)).toBeNull();
    const dropped = new Set([1]);
    expect(pasteMealMacros(m, dropped)).not.toBeNull();
    expect(pasteMealText(m, dropped)).toBe("2 eggs\n250ml milk");
    expect(pasteMealMacros(m, new Set(), { kcal: 500, protein: 30, carbs: 50, fat: 15 })).toEqual({ kcal: 500, protein: 30, carbs: 50, fat: 15 });
  });

  it("a paste with no headers is one meal named by its foods", () => {
    const [m] = read("2 eggs\n250ml milk");
    expect(m.title).toMatch(/Eggs/);
  });

  it("their own foods are read before the staples", () => {
    const mine = { ...BUILTIN_FOODS.find((f) => f.id.startsWith("b:"))!, id: "c:1", name: "House oats", lineName: "my oats", per100: [400, 10, 70, 7] as [number, number, number, number], each: null, perServing: undefined };
    const [m] = readPastedFood("100g my oats", [...BUILTIN_FOODS, mine as any], [mine as any]);
    expect(m.lines[0].food).toBe("House oats");
    expect(Math.round(m.lines[0].macros!.kcal)).toBe(400);
  });
});

describe("the Paste tab", () => {
  const panel = readFileSync(path.resolve(process.cwd(), "src/components/nutrition/DailyNutritionPanel.tsx"), "utf8");
  const ctx = readFileSync(path.resolve(process.cwd(), "src/components/nutrition/food-log-context.tsx"), "utf8");
  it("sits beside Quick add and Describe, logging on the sheet's day", () => {
    expect(panel).toMatch(/"quick", "paste"/);
    expect(panel).toContain('<PasteFoodTab loggedAt={when}');
  });
  it("logs every meal with one Undo, and never twice after a part-way failure", () => {
    expect(ctx).toMatch(/export function useLogFoods\(\)[\s\S]*crypto\.randomUUID\(\)[\s\S]*Promise\.all\(ids\.map/);
    expect(ctx).toMatch(/return saved;/);
  });
});
