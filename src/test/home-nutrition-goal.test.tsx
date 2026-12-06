import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { HomeNutritionGoal, MemberHomeGoal } from "@/components/home/home-nutrition-goal";

vi.mock("@/components/nutrition-roadmap/roadmap-queries", () => ({ ROADMAP_ROOT: ["nutrition-roadmap"] }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/pov/pov-target", () => ({ usePovTarget: () => ({ ready: true, key: (key: string[]) => [...key, "user"] }) }));
vi.mock("@/lib/premium/use-premium", () => ({ usePremiumAccess: () => false }));
vi.mock("@/lib/today", () => ({ todayLocalISO: () => "2026-12-06" }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, hash, children }: { to: string; hash: string; children: ReactNode }) => <a href={`${to}#${hash}`}>{children}</a>,
}));

const phase = { start: "2026-11-10", end: "2027-01-11", title: "Controlled fat loss", weight: { targetKg: 72.9 } };
const props = { clientId: "client", unit: "lb", goal: null } as const;

function renderGoal(element: ReactNode, goal: { kg: number | null; date: string | null }, blocks = [phase]) {
  const cache = new QueryClient();
  cache.setQueryData(["nutrition-roadmap", "home", "client", "user"], { goal, blocks });
  return renderToStaticMarkup(<QueryClientProvider client={cache}>{element}</QueryClientProvider>);
}

describe("the Home link to an approved nutrition goal", () => {
  it("opens the Nutrition detail and displays the phase target for an event without a final weight", () => {
    const html = renderGoal(<HomeNutritionGoal {...props} showRoadmap />, { kg: null, date: null });
    expect(html).toContain("/portal/nutrition-targets#nutrition-goal");
    expect(html).toContain("Phase target");
    expect(html).toContain("160.7 lb by Jan 11, 2027");
  });

  it("uses the current saved target and its date when an approved plan contains only a phase", () => {
    const saved = { type: "lose", value: 145.5, unit: "lb", date: "2027-02-07" } as const;
    const html = renderGoal(<HomeNutritionGoal {...props} goal={saved} showRoadmap />, { kg: null, date: null });
    expect(html).toContain("145.5 lb by Feb 7, 2027");
    expect(html).not.toMatch(/160.7 lb|Jan 11/);
    expect(html).toContain("#nutrition-goal");
  });

  it("uses a final goal over the phase target and preserves an undated goal", () => {
    const html = renderGoal(<HomeNutritionGoal {...props} unit="kg" showRoadmap />, { kg: 70, date: null });
    expect(html).toContain("Goal weight");
    expect(html).toContain("70 kg");
    expect(html).not.toContain("Jan 11");
  });

  it("a free membership never exposes a cached coaching plan and keeps its personal goal range", () => {
    const html = renderGoal(<MemberHomeGoal {...props} unit="kg" goal={{ type: "maintain", value: 70, value_max: 72, unit: "kg" }} />, { kg: 66, date: null });
    expect(html).toContain("Goal range");
    expect(html).toContain("70.0–72.0 kg");
    expect(html).not.toMatch(/<a\b|66 kg/);
  });
});
