import { format, parseISO } from "date-fns";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { roadmapChartPoints, type RoadmapChartPoint } from "@/lib/nutrition-roadmap/chart-points";
import type { RoadmapRead } from "@/lib/nutrition-roadmap/types";
import { todayLocalISO } from "@/lib/today";
import { addDays, daysBetween, fromKg, round, type WeightUnit } from "@/lib/weight-management/units";

const AXIS = { stroke: "var(--muted-foreground)", fontSize: 11, tickLine: false, axisLine: false } as const;
const dateLabel = (d: string) => format(parseISO(d), "MMM d");

export function RoadmapChart({ read, series, unit }: { read: RoadmapRead; series: { date: string; kg: number }[]; unit: WeightUnit }) {
  const today = todayLocalISO();
  const data = roadmapChartPoints(read.plan, series, unit, today);
  if (!data.length) return <p className="text-sm text-muted-foreground">Bodyweight progress will appear after the first weigh-in.</p>;

  const first = data[0];
  const last = data[data.length - 1];
  const samples = data.filter((p) => p.value != null);
  const latest = samples.at(-1);
  const hasRange = data.some((p) => p.band != null);
  const span = Math.max(1, last.x - first.x);
  const ticks = [...new Set([0, Math.round(span / 3), Math.round(2 * span / 3), span])].map((x) => first.x + x);
  const values = data.flatMap((p) => [...(p.avg != null ? [p.avg] : []), ...(p.band ?? [])]);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = Math.max(0.5, (hi - lo) * 0.12);
  const visibleToday = first.date < today && today < last.date;
  const label = latest ? `7-day average ${latest.avg} ${unit} on ${dateLabel(latest.date)}` : "No weigh-ins in this period";
  const estimate = read.progress.projected;
  const showEstimate = latest && estimate && estimate.date > today && read.progress.status !== "insufficient_data" && read.progress.status !== "needs_attention";

  return (
    <div className="min-w-0 space-y-2" data-roadmap-chart>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" data-chart-key>
        {latest && <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded-full bg-foreground" aria-hidden />7-day average</span>}
        {hasRange && <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-4 rounded-sm border border-primary/50 bg-primary/20" aria-hidden />Planned range</span>}
      </div>
      <div className="h-[182px] w-full" role="img" aria-label={`${label}.${hasRange ? " Shading shows the planned weight range." : ""}`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 14, right: 7, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="x" type="number" domain={[first.x, first.x + span]} ticks={ticks} minTickGap={12} tickFormatter={(x: number) => dateLabel(addDays(first.date, x - first.x))} {...AXIS} />
            <YAxis domain={[Math.floor(lo - pad), Math.ceil(hi + pad)]} width={48} tickCount={4} allowDecimals={false} tickFormatter={(v: number) => `${v} ${unit}`} {...AXIS} />
            {visibleToday && <ReferenceLine x={first.x + daysBetween(first.date, today)} stroke="var(--muted-foreground)" strokeOpacity={0.5} label={{ value: "Today", position: "insideTop", fill: "var(--muted-foreground)", fontSize: 10 }} />}
            {hasRange && <Area dataKey="band" type="linear" stroke="none" fill="var(--primary)" fillOpacity={0.2} connectNulls isAnimationActive={false} />}
            {latest && <Line dataKey="avg" type="linear" stroke="var(--foreground)" strokeWidth={2} dot={({ cx, cy, payload }) => payload?.value != null && cy != null ? <circle key={payload.date} cx={cx} cy={cy} r={2} fill="var(--foreground)" /> : <g key={payload?.date} />} isAnimationActive={false} />}
            <Tooltip
              cursor={{ stroke: "var(--border)" }}
              content={({ active, payload }) => {
                const p = active && (payload?.[0]?.payload as RoadmapChartPoint | undefined);
                if (!p || (p.value == null && !p.band)) return null;
                return (
                  <div className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs tabular-nums">
                    <div className="font-medium">{format(parseISO(p.date), "EEE, MMM d")}</div>
                    {p.value != null && <div>Weigh-in {p.value} {unit}</div>}
                    {p.value != null && <div>7-day average {p.avg} {unit}</div>}
                    {p.band && <div>Planned range {p.band[0]}–{p.band[1]} {unit}</div>}
                  </div>
                );
              }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {!latest && <p className="text-xs text-muted-foreground">No weigh-ins in this period.</p>}
      {showEstimate && (
        <details className="text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer py-2">Estimate at current pace</summary>
          <p>If the recent trend continues, the estimated range for {dateLabel(estimate.date)} is {round(fromKg(estimate.lowKg, unit), 1)}–{round(fromKg(estimate.highKg, unit), 1)} {unit}.</p>
        </details>
      )}
    </div>
  );
}
