import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const resolver = readFileSync(
  resolve(process.cwd(), "src/lib/nutrition-targets/member-targets.functions.ts"),
  "utf8",
);
const portalNutrition = readFileSync(
  resolve(process.cwd(), "src/routes/_authenticated/portal/nutrition-targets.tsx"),
  "utf8",
);
const hero = readFileSync(
  resolve(process.cwd(), "src/components/nutrition/TodaysPlanHero.tsx"),
  "utf8",
);

describe("client nutrition meal-plan access", () => {
  it("loads every saved day record from the visible active nutrition target", () => {
    expect(resolver).toContain(
      "nutrition_target_days(id, day_label, calories, protein, carbs, fats, fibre, steps, notes, sort_order, use_on, weekdays)",
    );
    expect(resolver).toContain('.eq("visible_to_client", true)');
    expect(resolver).toContain('.neq("status", "Archived")');
    expect(resolver).toContain("days: days.map");
  });

  it("selects exact plan-day records by ID instead of remapping saved titles", () => {
    expect(portalNutrition).toContain("resolvePlanDaySelection(");
    expect(portalNutrition).toContain("weekday: weekdayForISO(todayISO)");
    expect(portalNutrition).toContain("planChoices");
    expect(portalNutrition).toContain("onSelectPlan");
    expect(portalNutrition).toContain("days.find((candidate) => candidate.id === selection.selectedPlanDayId)");
    expect(portalNutrition).not.toContain("setManualDay");
  });

  it("renders exact coach-created titles as selector labels with stable IDs", () => {
    expect(hero).toContain("key={choice.id}");
    expect(hero).toContain("onSelectPlan(choice.id)");
    expect(hero).toContain("{choice.title}");
    expect(hero).toContain("display data only");
  });

  it("is a slim switch, not a hero: a date line, one row of chips, today's marked, Back to today only when another is on", () => {
    expect(hero).not.toContain("<Card");
    expect(hero).not.toContain("text-2xl");
    expect(hero).toContain("const picking = planChoices.length > 1 || (planChoices.length === 1 && !todayPlanId);");
    expect(hero).toContain("overflow-x-auto");
    expect(hero).toContain("{today && !on && <span");
    expect(hero).toContain("{isManual && (");
    expect(hero).toContain("onClick={onReturnToToday}");
    expect(portalNutrition).toContain("todayPlanId={selection.automaticPlanDayId}");
  });

  it("does not claim a generic day is missing before exposing the uploaded plan choices", () => {
    expect(portalNutrition).toContain("Select a plan day above to view its targets.");
    expect(portalNutrition).toContain("planChoices={planChoices}");
  });
});

describe("plan day rules reach every writer and the coach's editor", () => {
  const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
  it("the coach sets when each day is used and sees the week as the client will", () => {
    const dialog = read("src/components/nutrition-target-dialog.tsx");
    expect(dialog).toContain("<PlanDayWeekPreview");
    expect(dialog).toContain("<PlanDayUseEditor");
  });

  it("rewrites by delete + insert keep the coach's setting by name", () => {
    expect(read("src/lib/nutrition-updates.functions.ts")).toContain("carryPlanDayRules(oldDays");
    expect(read("src/lib/cleo-program.server.ts")).toContain("carryPlanDayRules(old,");
  });

  it("the grocery list shops each date for the day it gets", () => {
    expect(read("src/components/nutrition/GroceryListSheet.tsx")).toContain("buildGroceryList({ planDays, dayCounts, dates })");
  });
});
