import { useEffect, useMemo, useRef, useState } from "react";
import { HomeCardHeader, HOME_CARD_ACTION } from "@/components/home/home-card-header";
import { latestLoggedUnit, useBodyweightUnit } from "@/lib/use-bodyweight-unit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ActionButton } from "@/components/action-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Scale, TrendingDown, TrendingUp, Plus, History } from "lucide-react";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import {
  convertWeight, filterByRange, formatWeight,
  type WeightUnit,
} from "@/lib/progress-metrics";
import { useBodyweightGoal } from "@/lib/use-bodyweight-goal";
import { todayLocalISO } from "@/lib/today";
import { logBodyweight } from "@/lib/progress";
import { combinedBodyweightQueryKey, getCombinedBodyweightSeries } from "@/lib/bodyweight";
import { BodyweightSheetHeader } from "@/components/bodyweight/bodyweight-sheet-header";
import { BodyweightHistorySheet } from "@/components/bodyweight/bodyweight-history-sheet";

import { HomeNutritionGoal, MemberHomeGoal } from "@/components/home/home-nutrition-goal";
import { buildTrajectory } from "@/lib/weight-management/trajectory";
import { daysBetween, fmtDay } from "@/lib/weight-management/units";
import { ROADMAP_ROOT } from "@/components/nutrition-roadmap/roadmap-queries";

interface Props {
  clientId: string;
  userId: string;
  defaultUnit?: WeightUnit;
  serviceTier?: "coaching" | "self_serve";
}

export function BodyweightSummaryCard({ clientId, userId, serviceTier, defaultUnit = "lb" }: Props) {
  const qc = useQueryClient();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [weight, setWeight] = useState("");
  const [date, setDate] = useState(todayLocalISO());
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const { data: rows = [] } = useQuery({
    queryKey: combinedBodyweightQueryKey(userId),
    enabled: !!userId,
    queryFn: () => getCombinedBodyweightSeries(userId, 200),
  });
  // kg / lb is remembered on the account every time it's toggled
  const lastLoggedUnit = useMemo(() => latestLoggedUnit(rows), [rows]);
  const { unit, setUnit } = useBodyweightUnit(userId, { lastLogged: lastLoggedUnit, fallback: defaultUnit });
  const { data: goal = null, isPending: goalLoading } = useBodyweightGoal(clientId);

  const today = todayLocalISO();
  const series = useMemo(
    () => rows.filter((row) => row.date <= today && Number.isFinite(row.value) && row.value > 0).map((row) => ({ date: row.date, value: convertWeight(row.value, row.unit, unit) })),
    [rows, today, unit],
  );
  const sparkSeries = useMemo(
    () => filterByRange(series, "30").map((p) => ({ d: p.date, v: Number(p.value.toFixed(1)) })),
    [series],
  );
  const latest = series[series.length - 1] ?? null;
  const trend = useMemo(() => buildTrajectory({
    today,
    weighIns: series.map((p) => ({ date: p.date, kg: convertWeight(p.value, unit, "kg") })),
  }), [series, today, unit]);
  const recent = latest && daysBetween(latest.date, today) < 7;
  const avg7 = recent && trend.average7 ? convertWeight(trend.average7.kg, "kg", unit) : null;
  const change = recent && trend.weeklyChangeKg != null ? convertWeight(trend.weeklyChangeKg, "kg", unit) : null;
  const goalProps = { clientId, unit, goal, goalLoading };

  const todayEntry = rows.find((row) => row.date === date && row.source === "progress_bodyweight");

  const openSheet = () => {
    const entry = rows.find((row) => row.date === today && row.source === "progress_bodyweight");
    setWeight(entry?.value != null
      ? String(convertWeight(entry.value, entry.unit, unit))
      : "");
    setDate(todayLocalISO());
    setSheetOpen(true);
  };

  // Allow the Action Centre "Bodyweight Update" task to open the log sheet
  // in-place without navigating away from the home page.
  useEffect(() => {
    const onOpen = () => openSheet();
    window.addEventListener("portal:log-bodyweight", onOpen);
    return () => window.removeEventListener("portal:log-bodyweight", onOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, today, unit]);

  const save = async () => {
    const v = Number(weight);
    if (!weight || !Number.isFinite(v) || v <= 0) throw new Error("Enter a valid bodyweight.");
    if (!date || date > todayLocalISO()) throw new Error("Choose today or an earlier date.");
    setSaving(true);
    try {
      if (!userId) throw new Error("Not signed in.");
      await logBodyweight({
        user_id: userId,
        weight_value: v,
        weight_unit: unit,
        logged_date: date,
        note: null,
      });
      toast.success("Bodyweight saved");
      setSheetOpen(false);
      window.setTimeout(() => {
        qc.invalidateQueries({ queryKey: combinedBodyweightQueryKey(userId) });
        qc.invalidateQueries({ queryKey: ROADMAP_ROOT });
      }, 280);
    } finally {
      setSaving(false);
    }
  };

  const trendIcon = change == null || Math.abs(change) < 0.05 ? null : change <= 0
    ? <TrendingDown className="h-3.5 w-3.5 text-muted-foreground" />
    : <TrendingUp className="h-3.5 w-3.5 text-muted-foreground" />;

  const hasData = series.length > 0;

  return (
    <Card id="bodyweight-card" className="border-border bg-card p-5">
      <HomeCardHeader
        icon={Scale}
        title="Bodyweight"
        action={
          <Button type="button" variant="ghost" size="sm" className={HOME_CARD_ACTION} onClick={() => setHistoryOpen(true)}>
            <History className="h-3.5 w-3.5" /> History
          </Button>
        }
      />

      {hasData ? (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            <Mini label="Latest" value={latest ? formatWeight(latest.value, unit) : "—"} note={latest && latest.date !== today ? fmtDay(latest.date, today) : undefined} />
            <Mini label="7-day avg" value={avg7 != null ? formatWeight(avg7, unit) : "—"} />
            <Mini
              label="Weekly change"
              value={change != null ? `${change > 0 ? "+" : ""}${change.toFixed(1)} ${unit}` : "—"}
              icon={trendIcon}
            />
          </div>

          {sparkSeries.length >= 2 && (
            <div className="mt-3 h-[64px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={sparkSeries} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="bwSpark" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="var(--primary)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="d" hide />
                  <YAxis domain={["auto", "auto"]} hide />
                  <Area type="monotone" dataKey="v" stroke="var(--primary)" strokeWidth={2}
                    fill="url(#bwSpark)" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}

        </>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">Track your weight over time — log your first weigh-in to get started.</p>
      )}

      {serviceTier === "self_serve"
        ? <MemberHomeGoal {...goalProps} />
        : <HomeNutritionGoal {...goalProps} showRoadmap={serviceTier === "coaching"} />}

      {/* secondary like Water's quick adds: Home's one red action is today's workout */}
      <Button
        onClick={openSheet}
        variant="secondary"
        className="mt-4 h-11 w-full text-sm font-semibold"
      >
        <Plus className="mr-1.5 h-4 w-4" />
        {hasData ? "Log Weight" : "Log First Weight"}
      </Button>

      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent
          side="bottom"
          hideCloseButton
          className="gap-0 rounded-t-2xl p-0"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            window.setTimeout(() => inputRef.current?.focus(), 220);
          }}
        >
          <BodyweightSheetHeader title="Log Bodyweight" />
          <div className="space-y-4 p-5 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
            <div>
              <Label className="text-xs uppercase tracking-widest text-muted-foreground">Weight</Label>
              <Input
                ref={inputRef}
                type="text"
                inputMode="decimal"
                pattern="[0-9]*\.?[0-9]*"
                enterKeyHint="done"
                placeholder="e.g. 182.4"
                className="h-12 text-lg"
                value={weight}
                onChange={(e) => {
                  const next = e.target.value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1");
                  setWeight(next);
                }}
                onKeyDown={(e) => { if (e.key === "Enter" && weight && !saving) save(); }}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs uppercase tracking-widest text-muted-foreground">Unit</Label>
                <Select value={unit} onValueChange={(v) => setUnit(v as WeightUnit)}>
                  <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="lb">lb</SelectItem>
                    <SelectItem value="kg">kg</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs uppercase tracking-widest text-muted-foreground">Date</Label>
                <Input type="date" max={today} className="h-11" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
            {todayEntry && (
              <div className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs">
                You already logged a weight for this date. Saving will update it.
              </div>
            )}
            <ActionButton
              onAction={save}
              disabled={saving}
              loadingLabel="Saving…"
              successLabel="Saved"
              successToast={false}
              className="h-12 w-full bg-primary font-semibold"
            >
              Save Bodyweight
            </ActionButton>
          </div>
        </SheetContent>
      </Sheet>
      <BodyweightHistorySheet open={historyOpen} onOpenChange={setHistoryOpen} rows={rows} unit={unit} />
    </Card>
  );
}

function Mini({ label, value, icon, note }: { label: string; value: string; icon?: React.ReactNode; note?: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className="mt-0.5 flex items-center justify-center gap-1 text-sm font-bold">{icon}{value}</div>
      {note && <div className="text-xs text-muted-foreground">{note}</div>}
    </div>
  );
}