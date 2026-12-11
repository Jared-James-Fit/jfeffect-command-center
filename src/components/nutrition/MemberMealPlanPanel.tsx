import { makeAndDeliverPdf } from "@/lib/pdf/deliver";
import { usePovArgs } from "@/lib/client-pov-args";
import { useState, useMemo } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ChevronDown, Download, FileText, Loader2, Utensils } from "lucide-react";
import { MealPlanReader } from "@/components/nutrition/MealPlanReader";
import type { MemberPlanDay } from "@/components/nutrition-studio/member-food-log-plan";
import type { getCoachAssignedMealPlan } from "@/lib/nutrition-targets/member-targets.functions";
import { Link } from "@tanstack/react-router";
import { StudioStartOptions } from "@/components/nutrition-studio/member-plan-studio";
import { GroceryListEntryCard } from "@/components/nutrition/GroceryListSheet";

type MemberMealPlan = NonNullable<Awaited<ReturnType<typeof getCoachAssignedMealPlan>>>;

export function MemberMealPlanPanel({ plan, selectedDayId }: { plan: MemberMealPlan | null; selectedDayId: string | null }) {
  const pov = usePovArgs();
  const povKey = pov.viewAsClientId ?? null;
  const povUserId = pov.viewAsUserId ?? null;
  const days: MemberPlanDay[] = plan?.days ?? [];
  const active = days.find((d) => d.id === selectedDayId);
  const anyNotes = useMemo(() => days.some((d) => d.notes && String(d.notes).trim()), [days]);
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    if (!plan) return;
    setDownloading(true);
    try {
      await makeAndDeliverPdf("Nutrition plan", async () => {
        const { mealPlanPdfFile } = await import("@/lib/nutrition-targets/meal-plan-pdf");
        return mealPlanPdfFile({
          client_name: (plan as any).client_name ?? null,
          coach_name: (plan as any).coach_name ?? null,
          updated_at: (plan as any).updated_at ?? null,
          start_date: (plan as any).start_date ?? null,
          end_date: (plan as any).end_date ?? null,
          phase: plan.phase ?? null,
          goal: plan.goal ?? null,
          structure: plan.structure ?? null,
          water: plan.water ?? null,
          sleep: (plan as any).sleep ?? null,
          client_notes: plan.client_notes ?? null,
          food_weighing_rules: (plan as any).food_weighing_rules ?? null,
          supplements: (plan as any).supplements ?? null,
          days: days as any[],
        });
      });
    } finally {
      setDownloading(false);
    }
  };

  // no plan yet: a JF member makes their own (Nutrition Studio); a coach previewing sees nothing to do
  if (!plan || (!days.length && !plan.pdf_signed_url && !plan.client_notes)) {
    if (povKey) return null;
    return (
      <details className="group rounded-xl border border-border bg-card" data-studio-empty>
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
          Meal planning tools
          <ChevronDown aria-hidden className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <div className="px-4 pb-4"><StudioStartOptions /></div>
      </details>
    );
  }

  return (
    <div id="meal-plan" className="scroll-mt-24">
      <Card className="p-4 md:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="grid h-9 w-9 place-items-center rounded-lg bg-primary/15 text-primary">
              <Utensils className="h-4 w-4" />
            </div>
            <div>
              <div className="text-base font-semibold">Meal plan</div>
              <div className="text-[11px] text-muted-foreground">
                {[plan.phase, plan.goal, plan.structure].filter(Boolean).join(" · ") || ((plan as any).own ? "Your plan" : "Assigned by your coach")}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(plan as any).own && !povKey && (
              <Button asChild size="sm" variant="outline" className="gap-1.5" data-edit-own-plan>
                <Link to="/portal/nutrition-studio">Edit plan</Link>
              </Button>
            )}
            {plan.pdf_signed_url && (
              <Button asChild size="sm" variant="default" className="gap-1.5">
                <a href={plan.pdf_signed_url} target="_blank" rel="noreferrer" download={plan.pdf_name || "meal-plan.pdf"}>
                  <FileText className="h-3.5 w-3.5" /> Download PDF
                </a>
              </Button>
            )}
            <Button
              size="sm"
              variant={plan.pdf_signed_url ? "outline" : "default"}
              className="gap-1.5"
              onClick={handleDownload}
              disabled={downloading}
            >
              {downloading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {downloading ? "Preparing…" : "Download Plan"}
            </Button>
          </div>
        </div>

        {active && (
          <div className="space-y-4">
            {active.notes && active.notes.trim() ? (
              <MealPlanReader text={String(active.notes)} water={plan.water ?? null} />
            ) : !anyNotes && !plan.pdf_signed_url ? (
              <div className="text-xs text-muted-foreground">
                {(plan as any).own ? "No meals on this day yet. Edit your plan to add them." : "Your coach hasn't added meal details for this day yet."}
              </div>
            ) : null}
          </div>
        )}

        {plan.client_notes && (
          <div className="rounded-md border border-border bg-secondary/20 px-3 py-2 text-xs whitespace-pre-wrap">
            <div className="mb-1 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Coach Notes</div>
            {plan.client_notes}
          </div>
        )}
        {anyNotes && (plan as any).client_id && <GroceryListEntryCard clientId={(plan as any).client_id} viewAsUserId={povUserId} />}
      </Card>
    </div>
  );
}