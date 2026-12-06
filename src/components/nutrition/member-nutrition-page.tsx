import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { PageHeader } from "@/components/app-shell";
import { usePremiumAccess } from "@/lib/premium/use-premium";
import { useCompactMemberView } from "@/lib/member-access";
import { useAuth } from "@/lib/auth";
import { NutritionDashboard, type NutritionTargets } from "@/components/nutrition/NutritionDashboard";
import { getActiveMemberTargets } from "@/lib/nutrition-targets/member-targets.functions";
import { MemberMealPlanPanel } from "@/components/nutrition/MemberMealPlanPanel";
import { SectionErrorBoundary } from "@/components/section-error-boundary";
import { Suspense } from "react";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { getCoachAssignedMealPlan } from "@/lib/nutrition-targets/member-targets.functions";
import { usePovArgs, usePovFn } from "@/lib/client-pov-args";
import { FoodLogPlanProvider } from "@/components/nutrition/food-log-context";
import { useMemberFoodLogPlan } from "@/components/nutrition-studio/member-food-log-plan";

const NutritionRoadmapCard = lazyWithRetry(() => import("@/components/nutrition-roadmap/roadmap-athlete").then((m) => ({ default: m.NutritionRoadmapCard })));

/**
 * Nutrition for a JF member (self-serve): suggested targets they calculate
 * themselves, the meal plan and the daily dashboard. Coaching clients see
 * their coach's targets instead (portal Nutrition picks by service tier).
 */
export function MemberNutritionPage() {
  const pov = usePovArgs();
  const povKey = pov.viewAsClientId ?? null;
  const freeMember = useCompactMemberView();
  const planningAccess = usePremiumAccess("nutrition", povKey);
  const getTargetsFn = usePovFn(useServerFn(getActiveMemberTargets));
  // Keyed per person: these are saved on the device, and another account
  // signed in on the same phone must never open on this one's numbers.
  const { user } = useAuth();
  const uid = (povKey ? pov.viewAsUserId : user?.id) ?? null;
  const targetsQ = useQuery({
    queryKey: ["m-nutrition-targets", uid],
    enabled: !!uid,
    queryFn: () => getTargetsFn({}),
    retry: false,
  });

  // their plan (their own from the Nutrition Studio, or one a coach assigned): the food log reads each day's targets and meals from it
  const planFn = usePovFn(useServerFn(getCoachAssignedMealPlan));
  const planQ = useQuery({
    queryKey: ["m-coach-meal-plan", povKey, uid],
    enabled: !!uid,
    queryFn: () => planFn({}),
    staleTime: 60_000,
  });
  const foodLogPlan = useMemberFoodLogPlan((planQ.data as any) ?? null);

  const saved = targetsQ.data ?? null;
  const targets: NutritionTargets | undefined = saved
    ? {
        calories: (saved as any).calories ?? null,
        protein: (saved as any).protein_g ?? null,
        carbs: (saved as any).carbs_g ?? null,
        fats: (saved as any).fat_g ?? null,
        water: (saved as any).water_ml
          ? `${(Number((saved as any).water_ml) / 1000).toFixed(1)}L`
          : null,
      }
    : undefined;

  if (povKey && !uid) {
    return <div><PageHeader title="Nutrition" /><p className="p-4 text-sm text-muted-foreground">This athlete hasn’t linked an account yet.</p></div>;
  }

  return (
    <div className="mx-auto w-full max-w-5xl pb-safe-bottom">
      <PageHeader title="Nutrition" />
      <SectionErrorBoundary label="Nutrition dashboard" className="mx-4 md:mx-6">
        <FoodLogPlanProvider value={foodLogPlan}>
          <NutritionDashboard
            viewer="member"
            userId={povKey ? undefined : uid ?? undefined}
            preview={!!povKey}
            freeMember={freeMember}
            targets={targets}
            hasCoachApprovedTargets={(saved as any)?.source === "coach"}
          >
            {planningAccess === true && (
              <SectionErrorBoundary label="Nutrition roadmap">
                <Suspense fallback={null}>
                  <NutritionRoadmapCard />
                </Suspense>
              </SectionErrorBoundary>
            )}
            <SectionErrorBoundary label="Meal plan">
              <MemberMealPlanPanel />
            </SectionErrorBoundary>
          </NutritionDashboard>
        </FoodLogPlanProvider>
      </SectionErrorBoundary>
    </div>
  );
}
