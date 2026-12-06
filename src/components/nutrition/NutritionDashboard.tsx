import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Calculator, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CookbookToolTile } from "./CookbookSheet";
import { NutritionToolsCard } from "./NutritionToolsCard";
import { ensureWaterTarget, formatWater, getWaterTarget } from "@/lib/water";
import { WaterTargetDialog } from "@/components/progress/water-target-dialog";
import { useAuth } from "@/lib/auth";
import type { TargetExtra } from "./MacroTargetsChart";
import { TargetsHistorySparkline } from "./TargetsHistorySparkline";
import { CoachTargetChangeBanner } from "./CoachTargetChangeBanner";
import { SectionErrorBoundary } from "@/components/section-error-boundary";
import { MacroCalculatorDialog } from "./MacroCalculatorDialog";
import { SupplementSetupTile } from "./DailyNutritionPanel";
import { DailyTargetsCard } from "./DailyTargetsCard";

export type NutritionTargets = {
  calories?: number | string | null;
  protein?: number | string | null;
  carbs?: number | string | null;
  fats?: number | string | null;
  fibre?: number | string | null;
  steps?: number | string | null;
  water?: string | null;
  sleep?: number | string | null;
};

export function NutritionDashboard({
  userId, preview, freeMember, targets, source, canCalculate, calculatorInTools,
  showMealLink, heading, emptyState, children,
}: {
  userId: string;
  freeMember: boolean;
  preview: boolean;
  targets?: NutritionTargets;
  source: string;
  canCalculate: boolean;
  calculatorInTools: boolean;
  showMealLink: boolean;
  heading: ReactNode;
  emptyState?: ReactNode;
  children?: ReactNode;
}) {
  const { user } = useAuth();
  const [calcOpen, setCalcOpen] = useState(false);
  const [waterOpen, setWaterOpen] = useState(false);
  const waterQ = useQuery({
    queryKey: preview ? ["water-target-preview", user?.id, userId] : ["water-target", userId],
    queryFn: () => preview ? getWaterTarget(userId) : ensureWaterTarget(userId),
    staleTime: 30_000,
  });
  const water = waterQ.data;
  const waterValue = water ? formatWater(water.active_ml, "L") : targets?.water;
  const extras: TargetExtra[] = [];
  if (targets?.fibre != null) extras.push({ label: "Fibre", value: `${targets.fibre} g` });
  if (waterValue || !preview) {
    extras.push({ label: "Water", value: waterValue || "—", onClick: preview ? undefined : () => setWaterOpen(true) });
  }
  if (targets?.sleep != null) extras.push({ label: "Sleep", value: String(targets.sleep) });
  if (targets?.steps != null) extras.push({ label: "Steps", value: Number(targets.steps).toLocaleString() });
  const canRecalculate = canCalculate && !calculatorInTools;
  const showCalculator = canRecalculate && !emptyState;
  const action = showMealLink ? (
    <a href="#meal-plan" className="inline-flex min-h-11 items-center rounded-md px-2 text-sm font-semibold text-primary focus-visible:ring-2 focus-visible:ring-ring">
      View meals
    </a>
  ) : showCalculator && targets ? (
    <button type="button" onClick={() => setCalcOpen(true)} className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-sm font-semibold text-primary focus-visible:ring-2 focus-visible:ring-ring">
      <RefreshCw className="size-3.5" aria-hidden /> Recalculate
    </button>
  ) : undefined;

  return (
    <div className="space-y-4 px-4 pb-[max(6rem,env(safe-area-inset-bottom))] pt-4 md:px-6">
      {heading}
      <div id="targets" className="scroll-mt-20">
        <SectionErrorBoundary label="Targets">
          <DailyTargetsCard
            targets={targets && !emptyState ? { ...targets, extras } : undefined}
            freeMember={freeMember}
            source={targets && !emptyState ? source : undefined}
            action={action}
            details={source === "Suggested" && targets && !emptyState ? <p className="text-xs text-muted-foreground">Calculated from your body data and goal. These are general educational estimates.</p> : undefined}
          >
            {emptyState || (!targets && (
              showCalculator ? <div>
                <h3 className="text-base font-semibold">Get your daily calories and macros</h3>
                <p className="mt-1 text-sm text-muted-foreground">Suggested Nutrition Targets use your body data and goal.</p>
                <Button onClick={() => setCalcOpen(true)} className="mt-3 h-11"><Calculator className="mr-2 size-4" />Get my targets</Button>
                <p className="mt-2 text-xs text-muted-foreground">These are general educational estimates, not medical advice.</p>
              </div> : <p className="text-sm text-muted-foreground">No daily targets have been set yet.</p>
            ))}
          </DailyTargetsCard>
        </SectionErrorBoundary>
      </div>
      <SectionErrorBoundary label="Coach updates"><CoachTargetChangeBanner /></SectionErrorBoundary>
      {children}
      <section id="recipes" className="scroll-mt-20">
        <SectionErrorBoundary label="Nutrition tools">
          <NutritionToolsCard
            viewer="member" showCalculator={calculatorInTools || (showMealLink && showCalculator && !!targets)}
            tiles={<>
              <CookbookToolTile viewer="member" />
              {freeMember && !preview && <SupplementSetupTile />}
            </>}
            footer={freeMember && <TargetsHistorySparkline compact />}
          />
        </SectionErrorBoundary>
      </section>
      {!freeMember && <SectionErrorBoundary label="Target history"><TargetsHistorySparkline /></SectionErrorBoundary>}
      {canRecalculate && <MacroCalculatorDialog open={calcOpen} onOpenChange={setCalcOpen} viewer="member" hasCoachApprovedTargets={false} />}
      {!preview && user && waterOpen && <WaterTargetDialog open={waterOpen} onOpenChange={setWaterOpen} userId={userId} currentUserId={user.id} viewerRole="owner" />}
    </div>
  );
}
