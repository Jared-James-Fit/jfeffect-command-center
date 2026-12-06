import { withSevenDayAverage } from "@/lib/nutrition-targets/nutrition-progress";
import type { RoadmapRead } from "@/lib/nutrition-roadmap/types";
import { cleanWeighIns } from "@/lib/weight-management/trajectory";
import { addDays, daysBetween, fromKg, round, type WeightUnit } from "@/lib/weight-management/units";

export type RoadmapChartPoint = { date: string; x: number; value?: number; avg?: number; band?: [number, number] };
type WeighIn = { date: string; kg: number };

/** Plan-only dates belong to the shaded range. The observed curve stops across gaps longer than its seven-day window. */
export function roadmapChartPoints(plan: RoadmapRead["plan"], series: WeighIn[], unit: WeightUnit, today: string) {
  const history = withSevenDayAverage(cleanWeighIns(series).filter((p) => p.date <= today).map((p) => ({ date: p.date, value: fromKg(p.kg, unit) })));
  const firstPlanDate = plan.path[0]?.date ?? plan.madeOn;
  const earliest = history[0]?.date && history[0].date < firstPlanDate ? history[0].date : firstPlanDate;
  const historyStart = addDays(plan.madeOn, -42);
  const from = earliest < historyStart ? historyStart : earliest;
  const rows = new Map<string, RoadmapChartPoint>();
  const row = (date: string) => {
    let p = rows.get(date);
    if (!p) rows.set(date, (p = { date, x: daysBetween(from, date) }));
    return p;
  };
  // Without an overall weight target the sheet shows the current phase's target.
  // Stop its shaded range there too, before later maintenance or recovery phases.
  const phase = plan.goal?.kg == null ? plan.blocks.find((b) => b.status === "current" && b.weight) : null;
  const bandInUnit = (low: number, high: number): [number, number] => [round(fromKg(low, unit), 1), round(fromKg(high, unit), 1)];
  for (const p of plan.path) {
    if (p.date >= from && (!phase || p.date <= phase.end)) row(p.date).band = bandInUnit(p.lowKg, p.highKg);
  }
  if (plan.path.length && phase?.weight && phase.end >= from) {
    row(phase.end).band = bandInUnit(phase.weight.lowKg, phase.weight.highKg);
  }
  const visible = history.filter((p) => p.date >= from);
  visible.forEach((p, i) => {
    Object.assign(row(p.date), { avg: p.avg, value: round(p.value, 1) });
    const prev = visible[i - 1];
    if (!prev) return;
    const gap = daysBetween(prev.date, p.date);
    if (gap > 7) {
      row(addDays(prev.date, 1));
      return;
    }
    for (let d = 1; d < gap; d++) {
      const planPoint = rows.get(addDays(prev.date, d));
      if (planPoint) planPoint.avg = prev.avg + (p.avg - prev.avg) * d / gap;
    }
  });
  return [...rows.values()].sort((a, b) => a.x - b.x);
}
