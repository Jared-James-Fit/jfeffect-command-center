/**
 * A JF member's food log reads their own plan the way a coaching client's reads
 * their coach's: each date's targets from the plan day for that day (their
 * training days decide training or rest, `pickPlanDayForDate`), and that day's
 * meals to log in one tap. With no plan, the food log keeps their own
 * calculated targets, as before.
 */
import type { Database } from "@/integrations/supabase/types";
import { resolveClientNutritionDay, resolvePlanDaySelection, weekdayForISO } from "@/lib/client-nutrition-day";
import { planMealsFromNotes } from "@/lib/food-log-plan";
import { readPlanSupplements } from "@/lib/nutrition-targets/supplements";
import { targetFromPlanDay, type PlanMeal } from "@/lib/food-log";
import type { FoodLogPlan } from "@/components/nutrition/food-log-context";

type StoredPlanDay = Database["public"]["Tables"]["nutrition_target_days"]["Row"];
export type MemberPlanDay = Pick<StoredPlanDay, "id" | "day_label"> & Partial<StoredPlanDay>;

const FULL = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** The training days a member committed to, as full weekday names. */
export function trainingWeekdays(days: string[] | null | undefined): string[] {
  const out = new Set<string>();
  for (const d of days ?? []) {
    const k = String(d).trim().toLowerCase().slice(0, 3);
    const full = FULL.find((f) => f.toLowerCase().startsWith(k));
    if (full) out.add(full);
  }
  return FULL.filter((f) => out.has(f));
}

/** Match the day by its saved ID so the targets, reader and food log use the same choice. */
export function memberPlanSelection(days: MemberPlanDay[], training: string[], dateISO: string, manualDayId: string | null = null, highDays?: string[] | null) {
  const weekday = weekdayForISO(dateISO);
  const resolution = resolveClientNutritionDay({
    dateISO, preferredHighDays: highDays, workoutDates: training.includes(weekday) ? [dateISO] : [],
    scheduleKnown: training.length > 0,
  });
  const selection = resolvePlanDaySelection(days, { ...resolution, weekday }, manualDayId);
  // Older single-day member plans were applied every day, even when named "Training Day".
  if (days.length === 1 && !selection.automaticPlanDayId) {
    return { ...selection, resolution, automaticPlanDayId: days[0].id, selectedPlanDayId: days[0].id, isManual: false };
  }
  return { ...selection, resolution };
}

/** A manual day on the Nutrition page changes today's log only. Backdated logs use their own schedule. */
export function memberFoodLogPlan(plan: { days?: MemberPlanDay[] | null; supplements?: unknown } | null | undefined, training: string[], selected?: { date: string; dayId: string | null }, highDays?: string[] | null): FoodLogPlan | null {
  const days = Array.isArray(plan?.days) ? plan!.days! : [];
  if (!days.length) return null;
  const dayFor = (dateISO: string) => {
    const { selectedPlanDayId } = memberPlanSelection(days, training, dateISO, selected?.date === dateISO ? selected.dayId : null, highDays);
    return days.find((d) => d.id === selectedPlanDayId) ?? null;
  };
  const meals = new Map<string, PlanMeal[]>();
  return {
    targetFor: (dateISO: string) => targetFromPlanDay(dayFor(dateISO)),
    mealsFor: (dateISO: string): PlanMeal[] => {
      const pd = dayFor(dateISO);
      if (!pd) return [];
      const key = String(pd.id ?? pd.day_label ?? "");
      if (!meals.has(key)) meals.set(key, planMealsFromNotes(pd.notes));
      return meals.get(key)!;
    },
    supplements: readPlanSupplements((plan?.supplements as any) ?? null).items.map((x) => x.name),
  };
}
