import { createElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const fixture = vi.hoisted(() => ({ preview: false }));
vi.mock("@/lib/client-impersonation", async (original) => ({
  ...(await original<any>()),
  usePortalUserId: () => fixture.preview ? "athlete" : "u1",
  useClientImpersonation: () => ({
    isImpersonating: fixture.preview,
    client: fixture.preview ? { id: "c1", user_id: "athlete", pov: { id: "preview1" } } : null,
  }),
}));

vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({ select: () => ({ eq: () => ({ order: async () => ({ data: [], error: null }) }) }) }) } }));

vi.mock("@tanstack/react-start", async (original) => ({ ...(await original<any>()), useServerFn: (fn: any) => fn }));
vi.mock("@tanstack/react-router", async (original) => ({ ...(await original<any>()), useNavigate: () => () => undefined }));
vi.mock("@/lib/service-tier", async (original) => ({ ...(await original<any>()), useDigitalPaidAllowed: () => true }));
vi.mock("@/lib/client-pov-args", () => ({ usePovArgs: () => fixture.preview ? { viewAsUserId: "athlete", viewAsClientId: "c1" } : {}, usePovFn: (fn: any) => fn }));
vi.mock("@/components/app-shell", () => ({ PageHeader: ({ title }: { title: string }) => createElement("h1", null, title) }));

const { foodLogDayKey } = await import("@/components/nutrition/food-log-context");
const { DailyNutritionPanel } = await import("@/components/nutrition/DailyNutritionPanel");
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
  it("a selected day supplies both targets and meals without changing the schedule for other log dates", () => {
    const fl = memberFoodLogPlan(plan, ["Monday"], { date: "2026-11-23", dayId: "r" })!;
    expect(fl.targetFor("2026-11-23")?.calories).toBe(2100);
    expect(fl.mealsFor("2026-11-23")).toEqual(fl.mealsFor("2026-11-24"));
    expect(fl.targetFor("2026-11-16")?.calories).toBe(2500);
    expect(fl.mealsFor("2026-11-16")).not.toEqual(fl.mealsFor("2026-11-23"));
  });
  it("no plan, nothing changes", () => {
    expect(memberFoodLogPlan({ days: [] }, [])).toBeNull();
    expect(memberFoodLogPlan(null, [])).toBeNull();
  });
});

describe("the member Nutrition landing", () => {
  function landingPage(premium: boolean, targets: Record<string, number> | null, day: Record<string, unknown> = {}, paid = false, showLog = false) {
    const qc = new QueryClient();
    const uid = fixture.preview ? "athlete" : "u1";
    const clientId = fixture.preview ? "c1" : null;
    const accessKey = ["current-member-access", uid, false];
    qc.setQueryData(fixture.preview ? ["pov-crew", "preview1", uid, clientId, "pov-access", false] : accessKey, {
      member: { subscription_status: paid ? "Active" : "Free", stripe_subscription_id: paid ? "sub" : null },
      access: premium ? [{ active: true, access_level_key: "jf_premium" }] : [],
    });
    qc.setQueryData(["m-nutrition-targets", uid], targets);
    qc.setQueryData(["m-coach-meal-plan", clientId, uid], null);
    qc.setQueryData(foodLogDayKey(todayLocalISO(), "u1", clientId, fixture.preview ? uid : null), { meals: [], target: targets, ...day });
    qc.setQueryData(["m-targets-history", "u1"], [
      { id: "current", calories: 1800, created_at: "2026-12-06T12:00:00Z" },
      { id: "older", calories: 2500, created_at: "2026-11-01T12:00:00Z" },
    ]);
    if (fixture.preview) {
      const scope = ["pov-crew", "preview1", uid, clientId];
      qc.setQueryData([...scope, "m-targets-history"], [
        { id: "athlete-current", calories: 2345, created_at: "2026-12-06T12:00:00Z" },
        { id: "athlete-older", calories: 2010, created_at: "2026-11-01T12:00:00Z" },
      ]);
      qc.setQueryData([...scope, "coach-target-change"], { current: { calories: 2345, input_snapshot: { note: "Athlete update" } } });
      qc.setQueryData(["coach-target-change", "u1"], { current: { calories: 9081, input_snapshot: { note: "Staff update" } } });
    }
    const planningKey = ["my-premium", "u1", "nutrition"];
    qc.setQueryData(fixture.preview ? ["pov-crew", "preview1", uid, clientId, ...planningKey, clientId] : planningKey, { premium });
    qc.setQueryData(["nutrition-roadmap", "me", "u1", null], {
      state: "no_goal", selfCoached: true, canEdit: true, unit: "kg", goal: {},
    });
    return (
      <QueryClientProvider client={qc}>
        {showLog ? <DailyNutritionPanel freeMember={!paid} /> : <MemberNutritionPage />}
      </QueryClientProvider>
    );
  }

  function landing(premium: boolean, targets: Record<string, number> | null, day: Record<string, unknown> = {}) {
    return renderToStaticMarkup(landingPage(premium, targets, day));
  }

  it("omits a cached roadmap for Free and shows the goal action for Premium", async () => {
    for (const premium of [false, true]) {
      const stream = await renderToReadableStream(landingPage(premium, null));
      await stream.allReady;
      const html = await new Response(stream).text();
      expect(html.includes('data-roadmap-card="no-goal"')).toBe(premium);
      expect(html.includes("Set a goal")).toBe(premium);
    }
  });

  it("gives a new free member their calculator and food log before optional manual planning", () => {
    const html = landing(false, null);
    expect(html).toContain("Get my targets");
    expect(html).toContain("Log food");
    const logButton = html.match(/<button[^>]*>(?:(?!<\/button>)[\s\S])*?Log food(?:(?!<\/button>)[\s\S])*?<\/button>/)?.[0];
    expect(logButton).toBeDefined();
    expect(logButton).not.toMatch(/\bdisabled=/);
    expect(html).toMatch(/<details(?![^>]*\bopen\b)[^>]*data-studio-empty/);
    expect(html.indexOf("Get my targets")).toBeLessThan(html.indexOf("Log food"));
    expect(html.indexOf("Log food")).toBeLessThan(html.indexOf("Meal planning tools"));
    expect(html).toContain('data-studio-option="build"');
    expect(html).toContain('data-studio-option="import"');
    expect(html).not.toContain('data-studio-option="cleo"');
  });

  it("only shows daily trackers with entries on Free and keeps first-time setup in the tools", () => {
    const fresh = landing(false, null);
    for (const label of ["Open Cookbook", "Nutrition Help", "Track a supplement", "Target history"]) {
      expect(fresh).toContain(label);
    }
    for (const marker of ["data-food-log-meals", "data-food-log-week", "data-food-log-supplements", "vs first"]) {
      expect(fresh).not.toContain(marker);
    }
    expect(fresh).toMatch(/<details(?![^>]*\bopen\b)[^>]*data-target-history/);
    expect(fresh).toContain("2,500 kcal");

    const meal = { id: "meal1", name: "Lunch", calories: 400, protein_g: 30, logged_at: new Date().toISOString() };
    const daily = {
      meals: [meal], weekMeals: [meal], supplements: [{ id: "s1", name: "Creatine", daily_target_count: 1 }],
    };
    const tracked = landing(false, null, daily);
    expect(tracked).toContain("400 kcal");
    expect(tracked).not.toContain("data-food-log-meals");
    const openedLog = renderToStaticMarkup(landingPage(false, null, daily, false, true));
    for (const marker of ["data-food-log-meals", "data-food-log-week", "data-food-log-supplements", "Lunch", "Creatine"]) {
      expect(openedLog).toContain(marker);
    }
    expect(tracked).not.toContain("Track a supplement");
    expect(landing(true, null)).toContain("Calorie target history");
  });

  it("keeps a paying member's daily view when their account has no AI planning grant", () => {
    const paid = renderToStaticMarkup(landingPage(false, null, {}, true));
    expect(paid).toContain("Calorie target history");
    expect(paid).not.toContain("data-food-log-week");
    expect(renderToStaticMarkup(landingPage(false, null, {}, true, true))).toContain("data-food-log-week");
    expect(paid).not.toContain("Create with Cleo");
  });

  it("reads a free athlete's targets in a preview without staff history or self-only planning tools", () => {
    fixture.preview = true;
    try {
      const html = landing(false, { calories: 2345, protein_g: 160, carbs_g: 240, fat_g: 75 });
      expect(html).toContain("2,345");
      expect(html).toContain("2,010 kcal");
      expect(html).toContain("Athlete update");
      for (const text of ["Recalculate", "2,500 kcal", "Staff update", 'aria-label="Dismiss"', "Track a supplement", "data-studio-empty", "data-food-log-week"]) {
        expect(html).not.toContain(text);
      }
    } finally {
      fixture.preview = false;
    }
  });

  it("keeps saved free targets available to recalculate and shows the draft option for Premium", () => {
    const targets = { calories: 2200, protein_g: 160, carbs_g: 230, fat_g: 70 };
    const free = landing(false, targets);
    expect(free).toContain("data-daily-targets");
    expect(free).toContain("Daily targets");
    expect(free).toContain("Recalculate");
    expect(free).not.toContain("Create with Cleo");
    expect(landing(true, targets)).toContain('data-studio-option="cleo"');
  });
});
