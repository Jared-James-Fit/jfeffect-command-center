import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { TrendingUp, TrendingDown, Minus, ChevronDown } from "lucide-react";
import { usePovFn } from "@/lib/client-pov-args";
import { usePovTarget } from "@/lib/pov/pov-target";
import { getMemberTargetsHistory } from "@/lib/nutrition-targets/member-targets.functions";

type Row = {
  id: string;
  calories: number | null;
  protein_g: number | null;
  created_at: string;
  source: string | null;
  goal: string | null;
};

/** Compact trend chart of the member's calorie target over time. */
export function TargetsHistorySparkline({ compact = false }: { compact?: boolean }) {
  const target = usePovTarget();
  const fn = usePovFn(useServerFn(getMemberTargetsHistory));
  const { data, isLoading } = useQuery({
    queryKey: target.key(["m-targets-history"]),
    enabled: target.ready,
    queryFn: () => fn({}) as Promise<Row[]>,
    staleTime: 60_000,
    retry: false,
  });

  if (isLoading || !Array.isArray(data) || data.length < 2) return null;

  if (compact) {
    return (
      <details className="group border-t border-border" data-target-history>
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
          Target history <ChevronDown aria-hidden className="h-4 w-4 text-muted-foreground group-open:rotate-180" />
        </summary>
        <ul className="divide-y divide-border">
          {data.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-2 py-2 text-sm">
              <time dateTime={row.created_at} className="text-muted-foreground">{new Date(row.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</time>
              <span className="font-medium tabular-nums">{row.calories != null ? `${row.calories.toLocaleString()} kcal` : "—"}</span>
            </li>
          ))}
        </ul>
      </details>
    );
  }

  // Server returns newest first — flip to chronological for the chart.
  const rows = [...data].reverse();
  const values = rows.map((r) => {
    const n = Number(r?.calories ?? 0);
    return Number.isFinite(n) ? n : 0;
  });
  if (!values.length) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = Math.max(1, max - min);
  const W = 240;
  const H = 48;
  const stepX = values.length > 1 ? W / (values.length - 1) : 0;
  const points = values
    .map((v, i) => `${(i * stepX).toFixed(1)},${(H - ((v - min) / range) * H).toFixed(1)}`)
    .join(" ");

  const first = values[0];
  const last = values[values.length - 1];
  const delta = last - first;
  const pct = first > 0 ? (delta / first) * 100 : 0;
  const TrendIcon = delta > 0 ? TrendingUp : delta < 0 ? TrendingDown : Minus;
  const trendColor =
    delta > 0 ? "text-emerald-500" : delta < 0 ? "text-amber-500" : "text-muted-foreground";

  const latest = rows[rows.length - 1];
  const latestDate = (() => {
    if (!latest?.created_at) return "";
    const d = new Date(latest.created_at);
    if (isNaN(d.getTime())) return "";
    try {
      return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } catch {
      return "";
    }
  })();

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-xs uppercase tracking-wide text-muted-foreground">
            Calorie target history
          </div>
          <div className="mt-0.5 text-lg font-bold leading-none">
            {last.toLocaleString()}{" "}
            <span className="text-xs font-normal text-muted-foreground">cal · {latestDate}</span>
          </div>
          <div className={`mt-1 flex items-center gap-1 text-xs font-semibold ${trendColor}`}>
            <TrendIcon className="h-3.5 w-3.5" />
            {delta > 0 ? "+" : ""}
            {delta.toLocaleString()} cal ({pct > 0 ? "+" : ""}
            {pct.toFixed(1)}%) vs first
          </div>
        </div>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-12 w-40 text-primary"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polyline
            points={points}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {values.map((v, i) => (
            <circle
              key={i}
              cx={(i * stepX).toFixed(1)}
              cy={(H - ((v - min) / range) * H).toFixed(1)}
              r={i === values.length - 1 ? 3 : 1.8}
              fill="currentColor"
            />
          ))}
        </svg>
      </div>
      <div className="mt-2 text-[11px] text-muted-foreground">
        {rows.length} target {rows.length === 1 ? "version" : "versions"} tracked
      </div>
    </Card>
  );
}