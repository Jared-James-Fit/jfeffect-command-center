import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Target } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { usePovTarget } from "@/lib/pov/pov-target";
import { usePremiumAccess } from "@/lib/premium/use-premium";
import { convertWeight, formatWeight, type BodyweightGoal, type WeightUnit } from "@/lib/progress-metrics";
import type { RoadmapPlan } from "@/lib/nutrition-roadmap/types";
import { formatRoadmapGoalWeight, roadmapGoalWeights } from "@/lib/nutrition-roadmap/view";
import { fmtDay } from "@/lib/weight-management/units";
import { todayLocalISO } from "@/lib/today";
import { ROADMAP_ROOT } from "@/components/nutrition-roadmap/roadmap-queries";

interface GoalProps {
  clientId: string;
  unit: WeightUnit;
  goal: BodyweightGoal | null;
  goalLoading?: boolean;
}

export function MemberHomeGoal(props: GoalProps) {
  const access = usePremiumAccess("nutrition");
  return <HomeNutritionGoal {...props} showRoadmap={access === true} />;
}

export function HomeNutritionGoal({ clientId, unit, goal, goalLoading, showRoadmap }: GoalProps & { showRoadmap: boolean }) {
  const target = usePovTarget();
  const today = todayLocalISO();
  // Home needs only the active revision. Opening the dashboard must never start a roadmap.
  const { data } = useQuery({
    queryKey: [...ROADMAP_ROOT, "home", ...target.key([clientId])],
    enabled: showRoadmap && target.ready,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("nutrition_roadmap_revisions")
        .select("goal:plan->goal,blocks:plan->blocks")
        .eq("client_id", clientId).eq("status", "active")
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return data as Pick<RoadmapPlan, "goal" | "blocks"> | null;
    },
  });
  if (goalLoading || !target.ready) return null;
  const plan = showRoadmap ? data : null;
  if (plan && Array.isArray(plan.blocks)) {
    const block = plan.blocks.find((phase) => phase.start <= today && today <= phase.end) ?? null;
    const { final, phase } = roadmapGoalWeights({ plan, currentBlock: block }, goal && { ...goal, valueMax: goal.value_max }, unit);
    const weight = final ?? phase;
    const title = weight?.label ?? block?.title ?? plan.goal?.label ?? "Nutrition goal";
    const date = weight ? weight.date : plan.goal?.date;
    const detail = [weight && formatRoadmapGoalWeight(weight, unit), date && `by ${fmtDay(date, today)}`].filter(Boolean).join(" ");
    return (
      <Link to="/portal/nutrition-targets" hash="nutrition-goal" className="mt-3 flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 py-2 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring">
        <Target className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 text-sm"><span className="block text-xs text-muted-foreground">{title}</span><span className="font-semibold tabular-nums">{detail || "View nutrition goal"}</span></span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </Link>
    );
  }
  if (!goal) return null;
  const goalWeight = (n: number) => convertWeight(n, goal.unit, unit);
  const upper = goal.type === "maintain" ? goal.value_max : null;
  const range = upper != null && upper !== goal.value;
  const value = range
    ? `${goalWeight(Math.min(goal.value, upper)).toFixed(1)}–${formatWeight(goalWeight(Math.max(goal.value, upper)), unit)}`
    : formatWeight(goalWeight(goal.value), unit);
  return (
    <div className="mt-3 flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 py-2">
      <Target className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="text-sm"><div className="text-xs text-muted-foreground">{range ? "Goal range" : "Bodyweight goal"}</div>
        <span className="font-semibold tabular-nums">{value}</span>
        {goal.date && <span className="text-muted-foreground"> by {fmtDay(goal.date, today)}</span>}
      </div>
    </div>
  );
}
