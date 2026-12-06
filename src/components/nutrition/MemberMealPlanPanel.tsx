import { makeAndDeliverPdf } from "@/lib/pdf/deliver";
import { useAuth } from "@/lib/auth";
import { usePovArgs, usePovFn } from "@/lib/client-pov-args";
import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ChevronDown, Download, FileText, Loader2, Utensils } from "lucide-react";
import { MacroTargetsChart } from "@/components/nutrition/MacroTargetsChart";
import { MealPlanReader } from "@/components/nutrition/MealPlanReader";
import { getCoachAssignedMealPlan } from "@/lib/nutrition-targets/member-targets.functions";
import { cn } from "@/lib/utils";
import { Link } from "@tanstack/react-router";
import { StudioStartOptions } from "@/components/nutrition-studio/member-plan-studio";
import { GroceryListEntryCard } from "@/components/nutrition/GroceryListSheet";

export function MemberMealPlanPanel() {
  const fn = usePovFn(useServerFn(getCoachAssignedMealPlan));
  const { user } = useAuth();
  const pov = usePovArgs();
  const povKey = pov.viewAsClientId ?? null;
  const povUserId = pov.viewAsUserId ?? null;
  const uid = (povKey ? povUserId : user?.id) ?? null;
  const q = useQuery({
    queryKey: ["m-coach-meal-plan", povKey, uid],
    enabled: !!uid,
    queryFn: () => fn({}),
    staleTime: 60_000,
  });

  const plan = q.data;
  const days = plan?.days ?? [];
  const [activeIdx, setActiveIdx] = useState(0);
  const idx = Math.min(activeIdx, Math.max(0, days.length - 1));
  const active = days[idx];
  const anyNotes = useMemo(() => days.some((d: any) => d.notes && String(d.notes).trim()), [days]);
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

  if (q.isLoading) return null;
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
    <div>
      <Card className="p-4 md:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="grid h-9 w-9 place-items-center rounded-lg bg-primary/15 text-primary">
              <Utensils className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold">Your Meal Plan</div>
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

        {days.length > 1 && (
          <div className="flex flex-wrap gap-1.5">
            {days.map((d: any, i: number) => (
              <button
                key={d.id ?? i}
                onClick={() => setActiveIdx(i)}
                className={cn(
                  "rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-wider transition",
                  i === idx
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-secondary/40 text-muted-foreground hover:text-foreground",
                )}
              >
                {d.day_label}
              </button>
            ))}
          </div>
        )}

        {active && (
          <div className="space-y-4">
            {(active.calories != null ||
              active.protein != null ||
              active.carbs != null ||
              active.fats != null) && (
              <MacroTargetsChart
                calories={active.calories}
                protein={active.protein}
                carbs={active.carbs}
                fats={active.fats}
                fibre={active.fibre}
              />
            )}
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