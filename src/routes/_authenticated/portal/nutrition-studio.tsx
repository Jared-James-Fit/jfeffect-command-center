import { createFileRoute, Navigate } from "@tanstack/react-router";
import { PageBodySkeleton } from "@/components/route-pending";
import { usePremiumAccess } from "@/lib/premium/use-premium";
import { z } from "zod";
import { MemberPlanStudio } from "@/components/nutrition-studio/member-plan-studio";
import { NutritionStudioStart } from "@/components/nutrition-studio/studio-start";

// A member's own meal plan: build it, import one (?start=import) or have Cleo draft one (?start=cleo).
export const Route = createFileRoute("/_authenticated/portal/nutrition-studio")({
  validateSearch: z.object({ start: z.enum(["import", "cleo"]).optional() }),
  component: function NutritionStudioPage() {
    const { start } = Route.useSearch();
    if (start === "cleo") return <MealDraftRoute />;
    if (start === "import") return <NutritionStudioStart mode="import" />;
    return <MemberPlanStudio />;
  },
});

function MealDraftRoute() {
  const access = usePremiumAccess("nutrition");
  if (access === undefined) return <PageBodySkeleton />;
  if (!access) return <Navigate to="/portal/nutrition-targets" replace />;
  return <NutritionStudioStart mode="cleo" />;
}
