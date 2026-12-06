import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({ select: () => ({ eq: () => ({ order: async () => ({ data: [], error: null }) }) }) }) } }));

vi.mock("@tanstack/react-start", async (original) => ({ ...(await original<any>()), useServerFn: (fn: any) => fn }));
vi.mock("@tanstack/react-router", async (original) => ({ ...(await original<any>()), useNavigate: () => () => undefined }));
vi.mock("@/lib/service-tier", async (original) => ({ ...(await original<any>()), useDigitalPaidAllowed: () => true }));
vi.mock("@/lib/client-pov-args", () => ({ usePovArgs: () => ({}), usePovFn: (fn: any) => fn }));
vi.mock("@/components/app-shell", () => ({ PageHeader: ({ title }: { title: string }) => createElement("h1", null, title) }));

const { MemberNutritionPage } = await import("@/components/nutrition/member-nutrition-page");
const { todayLocalISO } = await import("@/lib/today");
const { MealBuilder } = await import("@/components/nutrition-studio/meal-builder");
const { memberFoodLogPlan, trainingWeekdays } = await import("@/components/nutrition-studio/member-food-log-plan");

const DAY = `Meal 1
100 g cooked chicken breast
250 g cooked sweet potatoes

Approximate macros:
36 g protein
53 g carbohydrates
4 g fat

Meal 2 (Post-Workout)
1 scoop whey protein
1 medium banana
1 cup grandma's stew

Approximate macros:
40 g protein
50 g carbohydrates
10 g fat`;

function render(el: any) {
  const qc = new QueryClient();
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, el));
}

describe("the meal builder", () => {
  it("shows each meal, its foods by name, a kept line, and the day against its targets", () => {
    const html = render(createElement(MealBuilder, { notes: DAY, onChange: () => {}, targets: { calories: 1500, protein: 120 } }));
    expect(html.match(/data-meal-card/g)?.length).toBe(2);
    expect(html).toContain("Chicken breast, cooked");
    expect(html).toContain("Sweet potatoes, cooked");
    expect(html).toContain("Whey protein powder");
    expect(html).toContain("grandma&#x27;s stew");
    expect(html).toContain("not in the food list");
    expect(html).toContain("Post-Workout");
    // the day's meals as written (36+40 g protein) against its 1,500 kcal target
    expect(html).toContain("P 76");
    expect(html).toMatch(/kcal under 1,500/);
  });
});

describe("a member's food log reads their plan", () => {
  const plan = {
    days: [
      { id: "t", day_label: "Training day", use_on: "training", calories: 2500, protein: 180, carbs: 280, fats: 70, notes: DAY },
      { id: "r", day_label: "Rest day", use_on: "rest", calories: 2100, protein: 180, carbs: 180, fats: 70, notes: "Meal 1\n150 g cooked chicken breast" },
    ],
  };
  it("a training weekday gets the training day, any other the rest day", () => {
    const fl = memberFoodLogPlan(plan, trainingWeekdays(["Mon", "wednesday", "Fri"]))!;
    expect(fl.targetFor("2026-11-23")?.calories).toBe(2500); // Monday
    expect(fl.targetFor("2026-11-24")?.calories).toBe(2100); // Tuesday
    expect(fl.mealsFor("2026-11-23").length).toBeGreaterThan(0);
  });
  it("no plan, nothing changes", () => {
    expect(memberFoodLogPlan({ days: [] }, [])).toBeNull();
    expect(memberFoodLogPlan(null, [])).toBeNull();
  });
});

describe("the member Nutrition landing", () => {
  function landing(premium: boolean, targets: Record<string, number> | null) {
    const qc = new QueryClient();
    qc.setQueryData(["m-nutrition-context", "u1"], { userId: "u1", goals: [] });
    qc.setQueryData(["m-nutrition-targets", "u1"], targets);
    qc.setQueryData(["m-coach-meal-plan", null], null);
    qc.setQueryData(["nutrition-dashboard", todayLocalISO(), null], { meals: [], target: targets });
    qc.setQueryData(["my-premium", "u1", "nutrition"], { premium });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemberNutritionPage)));
  }

  it("gives a new free member their calculator and food log before optional manual planning", () => {
    const html = landing(false, null);
    expect(html).toContain("Get my targets");
    expect(html).toContain("Log food");
    const logButton = html.match(/<button[^>]*>(?:(?!<\/button>)[\s\S])*?Log food<\/button>/)?.[0];
    expect(logButton).toBeDefined();
    expect(logButton).not.toMatch(/\bdisabled=/);
    expect(html).toMatch(/<details(?![^>]*\bopen\b)[^>]*data-studio-empty/);
    expect(html.indexOf("Get my targets")).toBeLessThan(html.indexOf("Log food"));
    expect(html.indexOf("Log food")).toBeLessThan(html.indexOf("Meal planning tools"));
    expect(html).toContain('data-studio-option="build"');
    expect(html).toContain('data-studio-option="import"');
    expect(html).not.toContain('data-studio-option="cleo"');
  });

  it("keeps saved free targets available to recalculate and shows the draft option for Premium", () => {
    const targets = { calories: 2200, protein_g: 160, carbs_g: 230, fat_g: 70 };
    const free = landing(false, targets);
    expect(free).toContain("Daily Targets");
    expect(free).toContain("Recalculate");
    expect(free).not.toContain("Create with Cleo");
    expect(landing(true, targets)).toContain('data-studio-option="cleo"');
  });
});
