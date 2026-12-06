import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Calculator, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CookbookToolTile } from "./CookbookSheet";
import { NutritionToolsCard } from "./NutritionToolsCard";
import { ensureWaterTarget, formatWater } from "@/lib/water";
import { WaterTargetDialog } from "@/components/progress/water-target-dialog";
import { useAuth } from "@/lib/auth";
import { MacroTargetsChart, type TargetExtra } from "./MacroTargetsChart";
import { TargetsHistorySparkline } from "./TargetsHistorySparkline";
import { CoachTargetChangeBanner } from "./CoachTargetChangeBanner";
import { RecentAdherenceWidget } from "./RecentAdherenceWidget";
import { SectionErrorBoundary } from "@/components/section-error-boundary";
import { MacroCalculatorDialog } from "./MacroCalculatorDialog";
import { DailyNutritionPanel, SupplementSetupTile } from "./DailyNutritionPanel";

export type NutritionTargets = {
  calories?: number | string | null;
  protein?: number | string | null;
  carbs?: number | string | null;
  fats?: number | string | null;
  water?: number | string | null;
  sleep?: number | string | null;
};

export function NutritionDashboard({
  viewer,
  userId,
  freeMember = false,
  preview = false,
  targets,
  recipesAnchorId = "recipes",
  children,
  hasCoachApprovedTargets,
}: {
  viewer: "member" | "client";
  userId?: string;
  freeMember?: boolean;
  preview?: boolean;
  targets?: NutritionTargets;
  recipesAnchorId?: string;
  children?: ReactNode;
  hasCoachApprovedTargets?: boolean;
}) {
  return (
    <div className="space-y-6 p-4 pb-28 md:p-6 md:pb-12">
      {viewer === "member" && !preview && (
        <SectionErrorBoundary label="Coach updates">
          <CoachTargetChangeBanner />
        </SectionErrorBoundary>
      )}
      <div id="targets" className="scroll-mt-20">
        <SectionErrorBoundary label="Targets">
          {preview && !targets ? null : viewer === "member" && !hasCoachApprovedTargets && !preview ? (
            <SuggestedTargetsSection targets={targets} userId={userId} />
          ) : (
            <TargetsStrip
              targets={targets}
              userId={userId}
              badge={viewer === "member" ? <TargetBadge>{hasCoachApprovedTargets ? "Set by coach" : "Suggested"}</TargetBadge> : undefined}
            />
          )}
        </SectionErrorBoundary>
      </div>
      <SectionErrorBoundary label="Daily nutrition">
        <section aria-labelledby="food-log-title">
          <h2 id="food-log-title" className="mb-2 text-base font-semibold">
            Food log
          </h2>
          <DailyNutritionPanel freeMember={freeMember} />
        </section>
      </SectionErrorBoundary>
      {viewer === "member" && !freeMember && !preview && (
        <SectionErrorBoundary label="Target history">
          <TargetsHistorySparkline />
        </SectionErrorBoundary>
      )}
      {viewer === "client" && (
        <SectionErrorBoundary label="Adherence">
          <RecentAdherenceWidget />
        </SectionErrorBoundary>
      )}
      {children}
      <div id={recipesAnchorId} className="scroll-mt-20">
        <SectionErrorBoundary label="Nutrition tools">
          <NutritionToolsCard
            viewer={viewer}
            showCalculator={viewer === "client"}
            hasCoachApprovedTargets={hasCoachApprovedTargets}
            tiles={<>
              <CookbookToolTile viewer={viewer} />
              {freeMember && !preview && <SupplementSetupTile />}
            </>}
            footer={freeMember && !preview && <TargetsHistorySparkline compact />}
          />
        </SectionErrorBoundary>
      </div>
    </div>
  );
}

function SuggestedTargetsSection({
  targets,
  userId,
}: {
  targets?: NutritionTargets;
  userId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const hasSuggestion = Boolean(
    targets && [targets.calories, targets.protein, targets.carbs, targets.fats].some((v) => v != null),
  );

  // after a save the new numbers are what they look at
  useEffect(() => {
    if (!justSaved) return;
    document.getElementById("targets")?.scrollIntoView({ behavior: "smooth", block: "start" });
    const t = window.setTimeout(() => setJustSaved(false), 1800);
    return () => window.clearTimeout(t);
  }, [justSaved]);

  const calculator = (
    <MacroCalculatorDialog
      open={open}
      onOpenChange={setOpen}
      viewer="member"
      hasCoachApprovedTargets={false}
      onSaved={() => setJustSaved(true)}
    />
  );

  if (!hasSuggestion) {
    return (
      <>
        <Card className="p-4">
          {/* "suggested", never a coach's targets: the label stays (a member sets these themselves) */}
          <div className="text-xs text-muted-foreground">Suggested Nutrition Targets</div>
          <div className="mt-0.5 text-base font-semibold leading-tight">Get your daily calories and macros</div>
          <p className="mt-1 text-[13px] text-muted-foreground">
            Six quick answers about you and your goal. We fill in what we already know.
          </p>
          <Button onClick={() => setOpen(true)} className="mt-3 h-11 w-full font-bold">
            <Calculator className="mr-2 h-4 w-4" /> Get my targets
          </Button>
          <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
            These are general educational estimates, not medical advice.
          </p>
        </Card>
        {calculator}
      </>
    );
  }

  return (
    <>
      <TargetsStrip
        targets={targets}
        userId={userId}
        highlight={justSaved}
        badge={<TargetBadge>Suggested</TargetBadge>}
        action={
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-2.5 py-1 text-[11px] font-semibold text-foreground transition hover:border-primary/50 active:scale-[0.97]"
          >
            <RefreshCw className="h-3 w-3" /> Recalculate
          </button>
        }
        footnote="From your body data and goal: general educational estimates, not medical advice."
      />
      {calculator}
    </>
  );
}

function TargetBadge({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
      {children}
    </span>
  );
}

function TargetsStrip({
  targets,
  userId,
  badge,
  action,
  footnote,
  highlight,
}: {
  targets?: NutritionTargets;
  userId?: string;
  badge?: ReactNode;
  action?: ReactNode;
  footnote?: string;
  highlight?: boolean;
}) {
  const { user, role } = useAuth();
  const [waterOpen, setWaterOpen] = useState(false);

  // Single source of truth for water target: progress_water_targets.active_ml.
  // Falls back to the legacy nutrition_targets.water string only if we
  // have no synced user id (rare — viewing a target preview without auth).
  const waterQ = useQuery({
    queryKey: ["water-target", userId],
    enabled: !!userId,
    queryFn: () => ensureWaterTarget(userId!),
    staleTime: 30_000,
  });

  const syncedWaterValue = waterQ.data ? formatWater(waterQ.data.active_ml, "L") : null;
  const waterSourceLabel =
    waterQ.data?.target_source === "coach" ? "Set by coach"
    : waterQ.data?.target_source === "admin" ? "Set by admin"
    : waterQ.data?.target_source === "user" ? "Custom"
    : "Daily target";

  const viewerRole: "owner" | "admin" | "coach" =
    role === "admin" ? "admin" : role === "coach" ? "coach" : "owner";

  const waterValue = syncedWaterValue ?? (targets?.water != null ? String(targets.water) : null);
  const extras: TargetExtra[] = [];
  if (waterValue || userId) {
    extras.push({
      label: "Water",
      value: waterValue ?? "—",
      note: syncedWaterValue ? waterSourceLabel : undefined,
      onClick: userId ? () => setWaterOpen(true) : undefined,
    });
  }
  if (targets?.sleep != null) extras.push({ label: "Sleep", value: String(targets.sleep) });

  return (
    <Card className={cn("space-y-4 p-4 transition-shadow duration-500 md:p-5", highlight && "ring-2 ring-primary")}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="text-sm font-semibold">Daily Targets</div>
          {badge}
        </div>
        {action}
      </div>
      <MacroTargetsChart
        calories={targets?.calories}
        protein={targets?.protein}
        carbs={targets?.carbs}
        fats={targets?.fats}
        extras={extras}
      />
      {footnote && <p className="text-[10px] leading-snug text-muted-foreground">{footnote}</p>}
      {userId && user?.id && (
        <WaterTargetDialog
          open={waterOpen}
          onOpenChange={setWaterOpen}
          userId={userId}
          currentUserId={user.id}
          viewerRole={viewerRole}
        />
      )}
    </Card>
  );
}
