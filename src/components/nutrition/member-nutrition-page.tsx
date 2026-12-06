import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Suspense, useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { PageHeader } from "@/components/app-shell";
import { ErrorState } from "@/components/loading/load-states";
import { usePremiumAccess } from "@/lib/premium/use-premium";
import { useCompactMemberView } from "@/lib/member-access";
import { useAuth } from "@/lib/auth";
import { NutritionDashboard, type NutritionTargets } from "@/components/nutrition/NutritionDashboard";
import { getActiveMemberTargets, getCoachAssignedMealPlan } from "@/lib/nutrition-targets/member-targets.functions";
import { MemberMealPlanPanel } from "@/components/nutrition/MemberMealPlanPanel";
import { SectionErrorBoundary } from "@/components/section-error-boundary";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { usePovArgs, usePovFn } from "@/lib/client-pov-args";
import { FoodLogPlanProvider, targetFromDashboard } from "@/components/nutrition/food-log-context";
import { memberFoodLogPlan, memberPlanSelection, trainingWeekdays, type MemberPlanDay } from "@/components/nutrition-studio/member-food-log-plan";
import { NutritionTodayHeading, TodaysPlanHero } from "@/components/nutrition/TodaysPlanHero";
import { TargetsCardSkeleton } from "@/components/nutrition/nutrition-skeleton";
import { portalNutritionCtxQuery } from "@/lib/portal-page-queries";
import { todayLocalISO } from "@/lib/today";

const NutritionRoadmapCard = lazyWithRetry(() => import("@/components/nutrition-roadmap/roadmap-athlete").then((m) => ({ default: m.NutritionRoadmapCard })));

export function MemberNutritionPage() {
  const pov = usePovArgs();
  const { user } = useAuth();
  const povKey = pov.viewAsClientId ?? null;
  const uid = (povKey ? pov.viewAsUserId : user?.id) ?? null;
  if (!uid) {
    return <div><PageHeader title="Nutrition" />{povKey && <p className="p-4 text-sm text-muted-foreground">This athlete hasn’t linked an account yet.</p>}</div>;
  }
  return <MemberNutrition key={JSON.stringify([user?.id, povKey, uid])} uid={uid} povKey={povKey} />;
}

function MemberNutrition({ uid, povKey }: { uid: string; povKey: string | null }) {
  const freeMember = useCompactMemberView();
  const planningAccess = usePremiumAccess("nutrition", povKey);
  const getTargetsFn = usePovFn(useServerFn(getActiveMemberTargets));
  const targetsQ = useQuery({
    queryKey: ["m-nutrition-targets", uid],
    queryFn: () => getTargetsFn({}),
    retry: false,
  });
  const planFn = usePovFn(useServerFn(getCoachAssignedMealPlan));
  const planQ = useQuery({
    queryKey: ["m-coach-meal-plan", povKey, uid],
    queryFn: () => planFn({}),
    staleTime: 60_000,
  });
  const plan = planQ.data ?? null;
  const days: MemberPlanDay[] = plan?.days ?? [];
  const today = todayLocalISO();
  const scheduleQ = useQuery({ ...portalNutritionCtxQuery(uid), enabled: days.length > 0 });
  const training = useMemo(() => trainingWeekdays(scheduleQ.data?.committedTrainingDays), [scheduleQ.data?.committedTrainingDays]);
  const highDays = scheduleQ.data?.preferredHighDays;
  const [manual, setManual] = useState<{ date: string; id: string } | null>(null);
  const selection = memberPlanSelection(days, training, today, manual?.date === today ? manual.id : null, highDays);
  const day = days.find((d) => d.id === selection.selectedPlanDayId);
  const foodLogPlan = useMemo(
    () => memberFoodLogPlan(plan, training, { date: today, dayId: selection.selectedPlanDayId }, highDays),
    [plan, training, today, selection.selectedPlanDayId, highDays],
  );
  const planned = foodLogPlan?.targetFor(today);
  const pending = targetsQ.data?.pending_review === true;
  const saved = pending ? null : targetsQ.data;
  // The legacy server fallback reads the first plan day. A multi-day plan must use the selected day.
  const personal = saved && !(days.length && saved.source === "coach" && !("id" in saved)) ? saved : null;
  const macros = planned ?? targetFromDashboard(personal);
  const targets: NutritionTargets | undefined = macros ? {
    calories: macros.calories, protein: macros.protein, carbs: macros.carbs, fats: macros.fat,
    water: planned ? plan?.water : personal?.water_ml ? `${Number(personal.water_ml) / 1000} L` : null,
    fibre: day?.fibre, steps: day?.steps,
  } : undefined;
  const coachTargets = planned ? !plan?.own : personal?.source === "coach";
  const source = planned ? (plan?.phase || (plan?.own ? "Your meal plan" : "Set by coach"))
    : coachTargets ? "Set by coach" : personal?.source === "manual" ? "Set by you" : "Suggested";
  const loading = (planQ.isPending && !plan) || (!planned && targetsQ.isPending) || (!!days.length && scheduleQ.isPending && !manual);
  const hasPlan = !!plan && (days.length > 0 || !!plan.pdf_signed_url || !!plan.client_notes);
  const dayLabel = format(parseISO(today), "EEE, MMM d");
  const canCalculate = !povKey && !pending && !coachTargets && (!hasPlan || !!plan?.own);
  let emptyState;
  if (loading) {
    emptyState = <TargetsCardSkeleton />;
  } else if (!targets && (targetsQ.isError || planQ.isError)) {
    emptyState = <ErrorState size="inline" what="your nutrition targets" error={targetsQ.error ?? planQ.error} onRetry={() => { void targetsQ.refetch(); void planQ.refetch(); }} />;
  } else if (!targets && pending) {
    emptyState = <p className="text-sm text-muted-foreground">Your targets are awaiting coach review.</p>;
  } else if (!targets && hasPlan) {
    emptyState = <p className="text-sm text-muted-foreground">{day ? "This plan day has no calorie or macro targets." : "No targets are assigned for this day."}</p>;
  }

  return (
    <div className="mx-auto w-full max-w-5xl pb-safe-bottom">
      <PageHeader title="Nutrition" />
      <SectionErrorBoundary label="Nutrition dashboard">
        <FoodLogPlanProvider value={foodLogPlan}>
          <NutritionDashboard
            userId={uid} preview={!!povKey} freeMember={freeMember}
            targets={targets} source={source} canCalculate={canCalculate}
            calculatorInTools={canCalculate && hasPlan && (!!planned || !!emptyState)}
            emptyState={emptyState}
            showMealLink={!!day?.notes?.trim() || !!plan?.pdf_signed_url}
            heading={days.length ? (
              <TodaysPlanHero
                dateLabel={dayLabel}
                planChoices={days.map((d) => ({ id: d.id, title: d.day_label }))}
                automaticDayType={selection.dayType} selectedPlanId={selection.selectedPlanDayId}
                todayPlanId={selection.automaticPlanDayId} isManual={selection.isManual}
                onSelectPlan={(id) => setManual({ date: today, id })}
                onReturnToToday={() => setManual(null)} resolution={selection.resolution.dayType === selection.dayType ? selection.resolution : null}
              />
            ) : <NutritionTodayHeading dateLabel={dayLabel} />}
          >
            {planningAccess === true && (
              <SectionErrorBoundary label="Nutrition roadmap">
                <Suspense fallback={null}><NutritionRoadmapCard /></Suspense>
              </SectionErrorBoundary>
            )}
            <SectionErrorBoundary label="Meal plan">
              {planQ.isError && !plan ? <ErrorState what="your meal plan" error={planQ.error} onRetry={planQ.refetch} />
                : !planQ.isPending && <MemberMealPlanPanel plan={plan} selectedDayId={selection.selectedPlanDayId} />}
            </SectionErrorBoundary>
          </NutritionDashboard>
        </FoodLogPlanProvider>
      </SectionErrorBoundary>
    </div>
  );
}
