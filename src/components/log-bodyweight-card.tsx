import { useMemo, useState } from "react";
import { latestLoggedUnit, useBodyweightUnit } from "@/lib/use-bodyweight-unit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ActionButton } from "@/components/action-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Scale, Check, TrendingDown, TrendingUp, Target } from "lucide-react";
import { Link } from "@tanstack/react-router";
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, ReferenceLine, ReferenceArea,
} from "recharts";
import { toast } from "sonner";
import { format, parseISO } from "date-fns";
import { useAuth } from "@/lib/auth";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BodyweightGoalCard } from "@/components/bodyweight-goal-card";
import {
  acknowledgementForLog, averageOfLast, computeGoalProgress, convertWeight,
  filterByRange, formatWeight, normalizedBodyweightSeries, weeklyChange,
  type ProgressMetric, type RangeValue, type WeightUnit,
} from "@/lib/progress-metrics";
import { bodyweightQueryKey, listBodyweight, logBodyweight, type ProgressBodyweight } from "@/lib/progress";
import { useBodyweightGoal } from "@/lib/use-bodyweight-goal";
import { todayLocalISO } from "@/lib/today";

interface Props {
  clientId: string;
  defaultUnit?: WeightUnit;
  recap?: boolean;
  onConfirmed?: () => void;
}

const COMPACT_RANGES: { value: RangeValue; label: string }[] = [
  { value: "7", label: "7D" },
  { value: "30", label: "30D" },
  { value: "90", label: "90D" },
];

export function LogBodyweightCard({ clientId, defaultUnit = "lb", recap = false, onConfirmed }: Props) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [weight, setWeight] = useState("");
  const [date, setDate] = useState(todayLocalISO());
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [range, setRange] = useState<RangeValue>("30");
  const [goalOpen, setGoalOpen] = useState(false);

  const { data: rows = [] } = useQuery({
    queryKey: bodyweightQueryKey(user?.id ?? "anonymous"),
    enabled: !!user?.id,
    queryFn: () => listBodyweight(user!.id),
  });
  // kg / lb is remembered on the account every time it's toggled
  const lastLoggedUnit = useMemo(() => latestLoggedUnit((rows as ProgressBodyweight[]).map((r) => ({ date: r.logged_date, unit: r.weight_unit }))), [rows]);
  const { unit, setUnit } = useBodyweightUnit(user?.id, { lastLogged: lastLoggedUnit, fallback: defaultUnit });

  const metricRows = useMemo(
    () => (rows as ProgressBodyweight[]).map((row) => ({
      id: row.id,
      entry_date: row.logged_date,
      bodyweight: row.weight_value,
      bodyweight_unit: row.weight_unit,
    } as ProgressMetric)),
    [rows],
  );

  const { data: goal = null } = useBodyweightGoal(clientId);

  const series = useMemo(() => normalizedBodyweightSeries(metricRows, unit), [metricRows, unit]);
  const chartSeries = useMemo(
    () => filterByRange(series, range).map((p) => ({ date: p.date, value: Number(p.value.toFixed(1)) })),
    [series, range],
  );
  const latest = series[series.length - 1] ?? null;
  const avg7 = averageOfLast(series, 7);
  const change = weeklyChange(series);
  const progress = computeGoalProgress(goal, series, unit);

  const goalTarget = goal ? convertWeight(goal.value, goal.unit, unit) : null;
  const goalMax = goal?.value_max != null ? convertWeight(goal.value_max, goal.unit, unit) : null;

  const save = async () => {
    const v = Number(weight);
    if (!weight || Number.isNaN(v) || v <= 0) {
      throw new Error("Enter a valid bodyweight.");
    }
    setSaving(true);
    try {
      if (!user?.id) throw new Error("Not signed in.");
      const saved = await logBodyweight({
        user_id: user.id,
        weight_value: v,
        weight_unit: unit,
        logged_date: date,
        note: null,
      });

      toast.success(acknowledgementForLog({
        prior: latest?.value ?? null,
        next: convertWeight(v, unit, unit),
        goal,
        displayUnit: unit,
      }));
      setWeight("");
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 1400);
      qc.invalidateQueries({ queryKey: bodyweightQueryKey(user.id) });
      qc.invalidateQueries({ queryKey: ["combined-bodyweight", user.id] });
      qc.invalidateQueries({ queryKey: ["athlete-rankings-monthly"] });
      qc.invalidateQueries({ queryKey: ["athlete-rankings-monthly-raw"] });
      qc.invalidateQueries({ queryKey: ["athlete-rankings-monthly-view"] });
      if (!saved?.id?.startsWith("pending-")) {
        void qc.invalidateQueries({ queryKey: ["workout-recap-league"] });
        onConfirmed?.();
      }
      qc.refetchQueries({ queryKey: ["athlete-rankings-monthly-raw"], type: "active" });
      qc.refetchQueries({ queryKey: ["athlete-rankings-monthly-view"], type: "active" });
    } finally {
      setSaving(false);
    }
  };

  const trendIcon = change == null ? null : change <= 0 ? (
    <TrendingDown className="h-3 w-3 text-primary" />
  ) : (
    <TrendingUp className="h-3 w-3 text-muted-foreground" />
  );

  return (
    <Card className={`relative overflow-hidden border-border bg-card p-5 space-y-4 card-hover ${justSaved ? "ring-1 ring-primary/60" : ""}`}>
      {justSaved && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center bg-background/40 backdrop-blur-[1px] animate-fade-in">
          <div className="flex flex-col items-center gap-1 text-primary animate-scale-in">
            <div className="grid h-10 w-10 place-items-center rounded-full bg-primary/15 ring-1 ring-primary/40">
              <Check className="h-5 w-5" />
            </div>
            <span className="text-[10px] font-bold uppercase tracking-widest">Saved</span>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scale className="h-4 w-4 text-primary" />
          <h3 className="text-xs uppercase tracking-widest text-muted-foreground">Log Weight</h3>
        </div>
        <Link to="/portal/progress" search={{ action: "bodyweight" } as never} className="text-xs text-primary hover:underline">View history</Link>
      </div>

      {/* Mini sparkline + range toggle */}
      {!recap && <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-widest text-muted-foreground">Trend</span>
          <div className="flex items-center gap-1 rounded-full border border-border bg-secondary/40 p-0.5">
            {COMPACT_RANGES.map((r) => (
              <button
                key={r.value}
                type="button"
                onClick={() => setRange(r.value)}
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest transition ${
                  range === r.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                }`}
              >{r.label}</button>
            ))}
          </div>
        </div>
        <div className="relative h-[110px] w-full">
          {chartSeries.length === 0 ? (
            <div className="absolute inset-0 rounded-md border border-dashed border-border/60 bg-secondary/20" />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartSeries} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="bwGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="var(--primary)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="date" hide />
                <YAxis domain={["auto", "auto"]} hide />
                {goal && goal.type === "maintain" && goalMax != null && goalTarget != null && (
                  <ReferenceArea
                    y1={Math.min(goalTarget, goalMax)}
                    y2={Math.max(goalTarget, goalMax)}
                    fill="var(--primary)"
                    fillOpacity={0.08}
                  />
                )}
                {goal && goal.type !== "maintain" && goalTarget != null && (
                  <ReferenceLine y={goalTarget} stroke="var(--primary)" strokeDasharray="4 4" strokeOpacity={0.6} />
                )}
                <Tooltip
                  contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }}
                  labelFormatter={(d) => format(parseISO(d as string), "MMM d")}
                  formatter={(v: unknown) => [`${v} ${unit}`, "Bodyweight"]}
                />
                <Area
                  type="monotone" dataKey="value"
                  stroke="var(--primary)" strokeWidth={2}
                  fill="url(#bwGrad)"
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
          {chartSeries.length < 2 && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center px-4 text-center text-[11px] text-muted-foreground">
              {chartSeries.length === 0
                ? "Log your first bodyweight to start your trend."
                : "Add a few more weigh-ins to see your trend."}
            </div>
          )}
        </div>
      </div>}

      <div className="grid gap-2 sm:grid-cols-[1fr_80px_auto]">
        <div>
          <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">Weight</Label>
          <Input type="number" step="0.1" inputMode="decimal" placeholder="e.g. 182.4" value={weight} onChange={(e) => setWeight(e.target.value)} />
        </div>
        <div>
          <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">Unit</Label>
          <Select value={unit} onValueChange={(v) => setUnit(v as WeightUnit)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="lb">lb</SelectItem>
              <SelectItem value="kg">kg</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">Date</Label>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>

      <ActionButton onAction={save} disabled={saving} loadingLabel="Saving…" successLabel="Saved" successToast={false} className="w-full bg-primary font-semibold btn-press">
        Save Bodyweight
      </ActionButton>

      <div className="grid grid-cols-3 gap-2 border-t border-border pt-3 text-center">
        <Mini label="Latest" value={latest ? formatWeight(latest.value, unit) : "—"} />
        <Mini label="7-day avg" value={avg7 != null ? formatWeight(avg7, unit) : "—"} />
        <Mini
          label="Weekly change"
          value={change != null ? `${change > 0 ? "+" : ""}${change.toFixed(1)} ${unit}` : "—"}
          icon={trendIcon}
        />
      </div>

      {/* Goal section — always visible, set or edit inline */}
      <div className="rounded-md border border-border bg-secondary/30 px-3 py-2.5 text-xs">
        {goal ? (
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Target className="h-3.5 w-3.5 shrink-0 text-primary" />
              <div className="min-w-0">
                <div className="truncate">
                  <span className="text-muted-foreground">Goal </span>
                  <span className="font-bold">
                    {goal.type === "maintain" && goal.value_max != null
                      ? `${goal.value}–${goal.value_max} ${goal.unit}`
                      : `${goal.value} ${goal.unit}`}
                  </span>
                </div>
                <div className={`truncate text-[11px] ${
                  progress.state === "ahead" || progress.state === "in_range" || progress.state === "at_goal"
                    ? "text-primary" : "text-muted-foreground"
                }`}>
                  {progress.status || "—"}
                </div>
              </div>
            </div>
            <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={() => setGoalOpen(true)}>
              Edit Goal
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Target className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="truncate text-muted-foreground">No bodyweight goal set yet.</span>
            </div>
            <Button size="sm" className="h-7 bg-primary px-2 text-[11px] font-semibold btn-press" onClick={() => setGoalOpen(true)}>
              Set Goal
            </Button>
          </div>
        )}
      </div>

      <Dialog open={goalOpen} onOpenChange={setGoalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{goal ? "Edit bodyweight goal" : "Set bodyweight goal"}</DialogTitle>
          </DialogHeader>
          <BodyweightGoalCard
            clientId={clientId}
            goal={goal}
            series={series}
            displayUnit={unit}
          />
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function Mini({ label, value, icon }: { label: string; value: string; icon?: React.ReactNode }) {
  return (
    <div>
      <div className="text-[9px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className="flex items-center justify-center gap-1 text-sm font-bold">{icon}{value}</div>
    </div>
  );
}
