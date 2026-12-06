import { useState } from "react";
import { format, parseISO } from "date-fns";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { roadmapChartPoints, type RoadmapChartPoint } from "@/lib/nutrition-roadmap/chart-points";
import type { RoadmapRead } from "@/lib/nutrition-roadmap/types";
import { todayLocalISO } from "@/lib/today";
import { addDays, daysBetween, fromKg, round, type WeightUnit } from "@/lib/weight-management/units";

const AXIS = { stroke: "var(--muted-foreground)", fontSize: 11, tickLine: false, axisLine: false } as const;
const dateLabel = (date: string) => format(parseISO(date), "MMM d, yyyy");

function DayValues({ point, band, unit, rangeLabel }: { point: RoadmapChartPoint; band: [number, number] | null; unit: WeightUnit; rangeLabel: string }) {
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-2 py-1 text-sm tabular-nums">
      {point.value != null && <>
        <div><dt className="text-xs text-muted-foreground">Weigh-in</dt><dd>{point.value} {unit}</dd></div>
        <div><dt className="text-xs text-muted-foreground">7-day average</dt><dd>{point.avg} {unit}</dd></div>
      </>}
      {band && <div><dt className="text-xs text-muted-foreground">{rangeLabel}</dt><dd>{band[0]}–{band[1]} {unit}</dd></div>}
    </dl>
  );
}

/** The approved band is drawn linearly between its weekly points. Read the same range on a weigh-in date. */
function rangeAt(point: RoadmapChartPoint, rangePoints: RoadmapChartPoint[]): [number, number] | null {
  if (point.band) return point.band;
  const index = rangePoints.findIndex((p) => p.x > point.x);
  if (index < 1) return null;
  const left = rangePoints[index - 1];
  const right = rangePoints[index];
  if (!left.band || !right.band) return null;
  const part = (point.x - left.x) / (right.x - left.x);
  return [round(left.band[0] + part * (right.band[0] - left.band[0]), 1), round(left.band[1] + part * (right.band[1] - left.band[1]), 1)];
}

export function RoadmapChart({ read, series, unit, showProjection = true }: { read: RoadmapRead; series: { date: string; kg: number }[]; unit: WeightUnit; showProjection?: boolean }) {
  const [selectedDate, setSelectedDate] = useState("");
  const today = todayLocalISO();
  const data = roadmapChartPoints(read.plan, series, unit, today);
  const dates = data.filter((p) => p.value != null || p.band);
  if (!dates.length) return <p className="text-sm text-muted-foreground">Bodyweight progress will appear after the first weigh-in.</p>;

  const first = dates[0];
  const last = dates[dates.length - 1];
  const samples = dates.filter((p) => p.value != null);
  const latest = samples.at(-1);
  const rangePoints = dates.filter((p) => p.band);
  const rangeEnd = rangePoints.at(-1);
  const phaseOnly = read.plan.goal?.kg == null && read.currentBlock?.weight != null;
  const rangeLabel = phaseOnly ? "Phase range" : "Planned range";
  if (dates.length === 1) {
    return <div data-roadmap-chart>
      <p className="text-sm font-medium">{dateLabel(first.date)}</p>
      <DayValues point={first} band={first.band ?? null} unit={unit} rangeLabel={rangeLabel} />
    </div>;
  }

  const selected = dates.find((p) => p.date === selectedDate);
  const todayX = first.x + daysBetween(first.date, today);
  const span = last.x - first.x;
  const midpoint = todayX > first.x + span * 0.22 && todayX < last.x - span * 0.22 ? todayX : Math.round(first.x + span / 2);
  const ticks = [...new Set([first.x, midpoint, last.x])];
  const crossesYear = first.date.slice(0, 4) !== last.date.slice(0, 4);
  const values = data.flatMap((p) => [...(p.avg != null ? [p.avg] : []), ...(p.band ?? [])]);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = Math.max(0.5, (hi - lo) * 0.12);
  const latestWords = latest ? `7-day average ${latest.avg} ${unit} on ${dateLabel(latest.date)}.` : "No weigh-ins in this period.";
  const rangeWords = rangeEnd ? `${rangeLabel} through ${dateLabel(rangeEnd.date)}` : "";
  const estimate = read.progress.projected;
  const showEstimate = showProjection && latest && estimate && estimate.date > today && read.progress.status !== "insufficient_data" && read.progress.status !== "needs_attention";

  return (
    <div className="min-w-0 space-y-2" data-roadmap-chart>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" data-chart-key>
        {latest && <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded-full bg-foreground" aria-hidden />7-day average</span>}
        {rangeEnd && <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-sm border border-primary/50 bg-primary/20" aria-hidden />{rangeWords}</span>}
      </div>
      <div className="h-[182px] w-full" role="img" aria-label={`${latestWords} ${rangeWords}`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}
            onClick={(state) => {
              const x = state?.activeLabel;
              if (typeof x !== "number") return;
              const nearest = dates.reduce((a, b) => Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a);
              setSelectedDate(nearest.date);
            }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="x" type="number" domain={[first.x, last.x]} ticks={ticks} minTickGap={9} tickFormatter={(x: number) => {
              const date = addDays(first.date, x - first.x);
              return format(parseISO(date), crossesYear && (x === first.x || x === last.x) ? "MMM d ’yy" : "MMM d");
            }} {...AXIS} />
            <YAxis domain={[Math.floor(lo - pad), Math.ceil(hi + pad)]} width={48} tickCount={4} allowDecimals={false} tickFormatter={(v: number) => `${v} ${unit}`} {...AXIS} />
            {rangeEnd && <Area dataKey="band" type="linear" stroke="none" fill="var(--primary)" fillOpacity={0.2} activeDot={false} connectNulls isAnimationActive={false} />}
            {latest && <Line dataKey="avg" type="linear" stroke="var(--foreground)" strokeWidth={2} activeDot={false} dot={({ cx, cy, payload }) => payload?.value != null && cy != null ? <circle key={payload.date} cx={cx} cy={cy} r={2} fill="var(--foreground)" /> : <g key={payload?.date} />} isAnimationActive={false} />}
            {selected ? <ReferenceLine x={selected.x} stroke="var(--muted-foreground)" strokeDasharray="3 3" /> :
              first.date < today && today < last.date && <ReferenceLine x={todayX} stroke="var(--muted-foreground)" strokeOpacity={0.5} label={{ value: "Today", position: "insideTop", fill: "var(--muted-foreground)", fontSize: 10 }} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {!latest && <p className="text-sm text-muted-foreground">No weigh-ins in this period.</p>}
      <div className="border-t border-border pt-1">
        <select aria-label="View chart values by date" className="min-h-11 max-w-full cursor-pointer rounded-sm bg-background pr-1 text-sm text-foreground focus-visible:outline-ring" value={selected?.date ?? ""} onChange={(e) => setSelectedDate(e.target.value)}>
          <option value="">View values by date</option>
          {dates.map((p) => <option key={p.date} value={p.date}>{dateLabel(p.date)}</option>)}
        </select>
        <div aria-live="polite" aria-atomic="true">
          {selected && <>
            <span className="sr-only">{dateLabel(selected.date)}</span>
            <DayValues point={selected} band={rangeAt(selected, rangePoints)} unit={unit} rangeLabel={rangeLabel} />
          </>}
        </div>
      </div>
      {showEstimate && (
        <details className="text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer py-2">Estimate at current pace</summary>
          <p>If the recent trend continues, the estimated range for {dateLabel(estimate.date)} is {round(fromKg(estimate.lowKg, unit), 1)}–{round(fromKg(estimate.highKg, unit), 1)} {unit}.</p>
        </details>
      )}
    </div>
  );
}
