/**
 * What the food log knows from outside it: a coaching client's plan (each
 * date's targets from the coach's plan day, that day's meals to log in one
 * tap, the supplements the coach picked) and the one query every food-log
 * surface reads (the log sheet, the Nutrition page's intake card, the
 * Cookbook's "Log this meal"), keyed by the person's own day.
 *
 * Members have no plan here: their targets come with the day's data (their
 * own suggested targets), exactly as before.
 */

import { createContext, useCallback, useContext, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { isTransientError, withRetry } from "@/lib/retry";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { useAuth } from "@/lib/auth";
import { POV_VIEW_ONLY_MESSAGE } from "@/lib/pov/pov-rules";
import { usePovArgs, usePovFn } from "@/lib/client-pov-args";
import { deleteMeal, getNutritionDashboard, logMeal } from "@/lib/nutrition-dashboard.functions";
import { localDayBounds, targetFromPlanDay, weekStartFor, type DayTarget, type PlanMeal } from "@/lib/food-log";

export type FoodLogPlan = {
  /** The coach's targets for a date (its plan day), or null when the plan has none for it. */
  targetFor: (date: string) => DayTarget | null;
  /** The plan day's meals with their macros, for "From your plan". */
  mealsFor: (date: string) => PlanMeal[];
  /** Names of the supplements the coach picked (to add to the daily checklist in one tap). */
  supplements: string[];
};

const FoodLogPlanContext = createContext<FoodLogPlan | null>(null);

export function FoodLogPlanProvider({ value, children }: { value: FoodLogPlan | null; children: ReactNode }) {
  return <FoodLogPlanContext.Provider value={value}>{children}</FoodLogPlanContext.Provider>;
}

export function useFoodLogPlan(): FoodLogPlan | null {
  return useContext(FoodLogPlanContext);
}

export const FOOD_LOG_KEY = "nutrition-dashboard";

export const foodLogDayKey = (date: string, userId?: string | null, viewAsClientId?: string | null, viewAsUserId?: string | null) =>
  [FOOD_LOG_KEY, userId ?? null, viewAsClientId ?? null, viewAsUserId ?? null, date] as const;

/** One day of the food log (and the week behind it), the person's own calendar day. */
export function useFoodLogDay(date: string, enabled = true) {
  const getDashboard = usePovFn(useServerFn(getNutritionDashboard));
  const { user } = useAuth();
  const { client } = useClientImpersonation();
  const pov = usePovArgs();
  return useQuery({
    queryKey: foodLogDayKey(date, user?.id, pov.viewAsClientId, pov.viewAsUserId),
    enabled: enabled && !!user && (!client || (!!client.pov?.id && !!pov.viewAsUserId)),
    queryFn: () => {
      const { start, end } = localDayBounds(date);
      return getDashboard({ data: { date, dayStart: start, dayEnd: end, weekStart: weekStartFor(date) } });
    },
    retry: false,
    staleTime: 30_000,
  });
}

/** The day's target: the coach's plan day when there's a plan, else the member's own targets. */
export function targetFromDashboard(row: any): DayTarget | null {
  return targetFromPlanDay(row && {
    calories: row.calories,
    protein: row.protein_g,
    carbs: row.carbs_g,
    fats: row.fat_g,
    day_label: "Your targets",
  });
}

export type MealToLog = {
  name: string;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  source: "preset" | "manual" | "ai";
  preset_id?: string | null;
  raw_text?: string | null;
  save_as_preset?: boolean;
  /** When it was eaten: undefined = now. */
  logged_at?: string;
};

/**
 * Log a meal and say so with Undo, from anywhere (the Food Log, the
 * Cookbook's "Log this meal"). Resolves true when it saved.
 */
export function useLogFood() {
  const { client } = useClientImpersonation();
  const viewOnly = !!client && (!client.user_id || client.pov?.mode !== "edit");
  const log = usePovFn(useServerFn(logMeal));
  const del = usePovFn(useServerFn(deleteMeal));
  const qc = useQueryClient();
  return useCallback(
    async (meal: MealToLog): Promise<boolean> => {
      if (viewOnly) {
        toast.info(POV_VIEW_ONLY_MESSAGE);
        return false;
      }
      const refresh = () => qc.invalidateQueries({ queryKey: [FOOD_LOG_KEY] });
      try {
        // One id per meal logged: a dropped connection is retried, and a retry
        // whose first try already landed comes back as that same entry.
        const withId = { ...meal, id: crypto.randomUUID() };
        const row: any = await withRetry(() => log({ data: withId }), { retries: 2, shouldRetry: (e) => isTransientError(e) });
        void refresh();
        toast.success(`Logged ${meal.name}`, {
          description: `${Math.round(meal.calories).toLocaleString("en-CA")} kcal · ${Math.round(meal.protein_g)} g protein${
            meal.save_as_preset ? " · saved for next time" : ""
          }`,
          action: row?.id
            ? {
                label: "Undo",
                onClick: () => void del({ data: { id: row.id } }).then(refresh, () => toast.error("Couldn't undo that")),
              }
            : undefined,
        });
        return true;
      } catch (e: any) {
        toast.error(e?.message ?? "Couldn't log that");
        return false;
      }
    },
    [viewOnly, log, del, qc],
  );
}

/**
 * Log several meals at once (a pasted day): one toast with one Undo for all
 * of them. Resolves how many saved, in order, so a failure part-way keeps the
 * rest to try again without logging the first ones twice.
 */
export function useLogFoods() {
  const { client } = useClientImpersonation();
  const viewOnly = !!client && (!client.user_id || client.pov?.mode !== "edit");
  const log = usePovFn(useServerFn(logMeal));
  const del = usePovFn(useServerFn(deleteMeal));
  const qc = useQueryClient();
  return useCallback(
    async (meals: MealToLog[]): Promise<number> => {
      if (viewOnly) {
        toast.info(POV_VIEW_ONLY_MESSAGE);
        return 0;
      }
      const refresh = () => qc.invalidateQueries({ queryKey: [FOOD_LOG_KEY] });
      const ids: string[] = [];
      let saved = 0;
      try {
        for (const meal of meals) {
          const withId = { ...meal, id: crypto.randomUUID() };
          const row: any = await withRetry(() => log({ data: withId }), { retries: 2, shouldRetry: (e) => isTransientError(e) });
          saved++;
          if (row?.id) ids.push(row.id);
        }
      } catch (e: any) {
        void refresh();
        toast.error(`${saved ? `Logged ${saved} of ${meals.length}. ` : ""}${e?.message ?? "Couldn't log that"}`);
        return saved;
      }
      void refresh();
      const kcal = meals.reduce((n, m) => n + m.calories, 0);
      const protein = meals.reduce((n, m) => n + m.protein_g, 0);
      toast.success(meals.length === 1 ? `Logged ${meals[0].name}` : `Logged ${meals.length} meals`, {
        description: `${Math.round(kcal).toLocaleString("en-CA")} kcal · ${Math.round(protein)} g protein`,
        action: ids.length
          ? {
              label: "Undo",
              onClick: () =>
                void Promise.all(ids.map((id) => del({ data: { id } }))).then(refresh, () => {
                  void refresh();
                  toast.error("Couldn't undo all of that");
                }),
            }
          : undefined,
      });
      return saved;
    },
    [viewOnly, log, del, qc],
  );
}
