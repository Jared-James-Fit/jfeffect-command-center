import { activityDayBefore, activityFromRow } from "@/lib/activity/external";
import { ACTIVITY_COLUMNS } from "@/lib/activity/queries";
import { latestPainProgress } from "@/lib/pain/progress";
import { localDay as dayIn } from "@/lib/pain/history";
/**
 * Recovery & Performance: the Workouts page's one section for "how recovered
 * am I" and "am I progressing" (it replaced the readiness row and the
 * Performance card, Nov 25 2026). On the page it's a summary: a small still
 * body coloured by recovery, today's score out of 100 for TODAY's workout
 * (today-recovery.ts), one status, this week's weight lifted in the athlete's
 * unit with the week's workouts, one short observation when there's
 * something to say and View all analytics. Tapping the body or the score
 * opens the full-screen recovery page (`RecoveryDetail`): the body to turn,
 * front / side / back, a tap on a muscle for its read, the factors and what
 * kind each is (a device, logged by you, estimated), pain always on top.
 *
 * Reported symptoms and estimated fatigue never share a look (Nov 26 2026):
 * fatigue is the muscles' solid colour (green, yellow, orange), worked out
 * from the log; what the athlete reported is drawn on the exact spot over it,
 * anywhere on the body (pain_reports through pain/symptoms.ts): rose hatching
 * for pain, a joint or numbness, blue for a headache, a dotted outline for
 * soreness they reported. A general symptom with no place (dizziness, nausea)
 * is a line of its own, never on a muscle. The full-screen body zooms to the
 * head, hands or feet in one tap.
 *
 * This file is lazy: the Workouts page paints and Start works before any of
 * it (or the 3D body) loads.
 */
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { format, startOfWeek, subDays } from "date-fns";
import { ChevronRight, Info } from "lucide-react";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { getClientResults } from "@/lib/pl-programs";
import { buildTrainingLoad } from "@/lib/analytics/training-load";
import { resultsToLoadSets } from "@/lib/analytics/training-load.queries";
import { buildMuscleRead } from "@/lib/analytics/muscle-read";
import { InfoTip } from "@/components/analytics/info-tip";
import { MuscleActivityContributions } from "@/components/analytics/muscle-activity-contributions";
import { RecoveryLogActions } from "@/components/workouts/recovery-log-actions";
import { BodyView, MuscleMap, useDark, useSupportCredit } from "@/components/analytics/muscle-map";
import { MARK_COLORS, type BodyMark } from "@/lib/body3d/paint";
import { classLabel } from "@/lib/pain/symptoms";
import type { FineMuscle } from "@/lib/analytics/training-load";
import type { SleepBucket } from "@/lib/analytics/recovery-score";
import {
  buildTodayRecovery,
  weightLiftedKg,
  whenWords,
  type FactorKind,
  type PainFlag,
  type RecentSet,
  type RecoveryState,
  type TodayRecovery,
} from "@/lib/analytics/today-recovery";

const sb = supabase as any;
const LB_PER_KG = 2.2046226;
const DAY = 86_400_000;
type Unit = "lb" | "kg";

/**
 * Estimated fatigue: green recovered, yellow moderate, orange elevated, grey no data. Concrete
 * colours for the 3D body. Red is never fatigue: a reported symptom is drawn over it (paint.ts).
 */
import { RECOVERY_COLORS } from "@/lib/analytics/body-palette";
export { RECOVERY_COLORS } from "@/lib/analytics/body-palette";
export const STATE_WORD: Record<RecoveryState, string> = {
  recovered: "Lower estimated fatigue",
  moderate: "Moderate fatigue",
  elevated: "Elevated fatigue",
  none: "No data",
};
const KIND_WORD: Record<FactorKind, string> = { device: "Measured", logged: "You logged", estimated: "Estimated" };
const BAND_TEXT = {
  recovered: "text-emerald-600 dark:text-emerald-400",
  moderate: "text-amber-600 dark:text-amber-400",
  elevated: "text-rose-600 dark:text-rose-400",
} as const;

/** the muscle picked on the recovery page, kept for the visit */
let lastPicked: FineMuscle | null = null;

const localDay = (iso: string) => format(new Date(iso), "yyyy-MM-dd");

/** Everything today's recovery reads, from the queries the app already makes (the logged sets are analytics' own cache). */
export function useTodayRecovery(clientId: string, dayIds: string[], enabled = true, timezone?: string | null) {
  const today = timezone ? dayIn(new Date().toISOString(), timezone) : format(new Date(), "yyyy-MM-dd");
  const results = useQuery({
    queryKey: ["pl-results", clientId, null],
    enabled: enabled && !!clientId,
    staleTime: 30_000,
    queryFn: () => getClientResults(clientId),
  });
  const ids = useMemo(() => [...new Set(dayIds)].sort(), [dayIds]);
  const planned = useQuery({
    queryKey: ["today-planned-muscles", ids.join(",")],
    enabled: enabled && ids.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const { data } = await sb
        .from("pl_exercise_rows")
        .select("day_id, sets, exercises(muscle_group, primary_muscle_group, muscle_groups, secondary_muscle_groups, counts_toward_volume)")
        .in("day_id", ids);
      return ((data ?? []) as any[]).map((r) => ({
        sets: r.sets != null ? Number(r.sets) || null : null,
        primary: (r.exercises?.muscle_groups ?? []) as string[],
        secondary: (r.exercises?.secondary_muscle_groups ?? []) as string[],
        fallbackMuscle: r.exercises?.primary_muscle_group ?? r.exercises?.muscle_group ?? null,
        countsTowardVolume: r.exercises?.counts_toward_volume !== false,
      }));
    },
  });
  const signals = useQuery({
    queryKey: ["recovery-signals", clientId, today],
    enabled: enabled && !!clientId,
    staleTime: 60_000,
    queryFn: async () => {
      const since = (days: number) => new Date(Date.now() - days * DAY);
      const iso = (d: Date) => format(d, "yyyy-MM-dd");
      // each read on its own: one that fails (a table not there yet, RLS) only leaves its factor out
      const safe = async <T,>(p: PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> => {
        try {
          const { data, error } = await p;
          return error ? [] : (data ?? []);
        } catch {
          return [];
        }
      };
      const [checkouts, pain, cardio, sleep, energy, activities] = await Promise.all([
        safe<any>(sb.from("pl_workout_feedback")
          .select("created_at, sleep_bucket, recovery_today, fatigue_feel, session_rpe, pain, pain_area, pain_level")
          .eq("client_id", clientId).gte("created_at", since(14).toISOString())),
        // every column there is (the symptom column arrives with 20270603090000; older databases still read)
        (async () => {
          const query = (columns: string) => sb.from("pain_reports").select(columns)
            .eq("client_id", clientId).gte("reported_on", activityDayBefore(today, 21));
          const result = await query("*, pain_report_updates(created_at,status,score)");
          if (result.error?.code === "PGRST200" || result.error?.code === "42703") return safe<any>(query("*"));
          if (result.error) return [];
          return result.data ?? [];
        })(),
        safe<any>(sb.from("cardio_completions")
          .select("completed_date, duration_minutes, rpe, completed, skipped")
          .eq("client_id", clientId).gte("completed_date", iso(since(3)))),
        safe<any>(sb.from("progress_metrics")
          .select("entry_date, sleep_hours")
          .eq("client_id", clientId).gte("entry_date", iso(since(2))).not("sleep_hours", "is", null)),
        safe<any>(sb.from("nutrition_update_submissions")
          .select("submitted_at, energy_rating")
          .eq("client_id", clientId).gte("submitted_at", since(14).toISOString())),
        safe<any>(sb.from("external_activities").select(ACTIVITY_COLUMNS)
          .eq("client_id", clientId).is("deleted_at", null).gte("performed_on", activityDayBefore(today, 42))
          .order("performed_on", { ascending: false }).limit(400)),
      ]);
      return {
        checkouts: checkouts.map((c) => ({
          at: c.created_at,
          sleepBucket: (c.sleep_bucket ?? null) as SleepBucket | null,
          recovery: c.recovery_today != null ? Number(c.recovery_today) : null,
          fatigueFeel: c.fatigue_feel ?? null,
          sessionRpe: c.session_rpe != null ? Number(c.session_rpe) : null,
          pain: c.pain ?? null,
          painArea: c.pain_area ?? null,
          painLevel: c.pain_level != null ? Number(c.pain_level) : null,
        })),
        activities: activities.map(activityFromRow),
        pain: pain.map((p: any) => {
          const progress = latestPainProgress(p.pain_report_updates);
          return ({
          day: String(p.reported_on).slice(0, 10),
          reportId: p.id ?? null, reportedAt: p.reported_at ?? null,
          region: p.region,
          side: p.side ?? null,
          site: p.site ?? null,
          resolved: progress?.status === "resolved",
          score: progress?.score ?? (p.score != null ? Number(p.score) : null),
          severity: progress?.score != null ? (progress.score >= 7 ? "severe" : progress.score >= 4 ? "moderate" : "mild") : p.severity ?? null,
          feel: Array.isArray(p.feel) ? p.feel : [],
          timing: Array.isArray(p.timing) ? p.timing : [],
          symptom: p.symptom ?? null,
          });
        }),
        cardio: cardio.filter((c) => c.completed && !c.skipped).map((c) => ({ day: String(c.completed_date).slice(0, 10), minutes: c.duration_minutes != null ? Number(c.duration_minutes) : null, rpe: c.rpe != null ? Number(c.rpe) : null })),
        sleep: sleep.map((s) => ({ day: String(s.entry_date).slice(0, 10), hours: Number(s.sleep_hours) || 0 })),
        energy: energy.filter((e) => e.energy_rating != null).map((e) => ({ day: localDay(e.submitted_at), rating: Number(e.energy_rating) })),
      };
    },
  });

  const read = useMemo(() => {
    const rs = (results.data ?? []) as any[];
    const cutoff = Date.now() - 43 * DAY;
    const sets: RecentSet[] = [];
    const weekSets: Array<{ day: string; loadKg: number; reps: number }> = [];
    for (const r of rs) {
      if (!r?.date) continue;
      const ms = Date.parse(r.date);
      if (!(ms >= cutoff)) continue;
      const rpe = r.rpe != null && r.rpe !== "" ? parseFloat(String(r.rpe)) : null;
      const loadKg = r.counts_load === false ? 0 : (Number(r.load) || 0) / LB_PER_KG;
      sets.push({
        at: r.date,
        reps: Number(r.reps) || 0,
        rpe: rpe != null && Number.isFinite(rpe) ? rpe : null,
        loadKg,
        exercise: r.exercise_name ?? null,
        primary: Array.isArray(r.primary_muscles) ? r.primary_muscles : [],
        secondary: Array.isArray(r.secondary_muscles) ? r.secondary_muscles : [],
        fallbackMuscle: r.muscle_group ?? null,
        countsTowardVolume: r.counts_toward_volume !== false,
      });
      weekSets.push({ day: localDay(r.date), loadKg, reps: Number(r.reps) || 0 });
    }
    const recovery = buildTodayRecovery({
      now: Date.now(),
      today,
      planned: planned.data ?? [],
      sets,
      ...(signals.data ?? {}),
    });
    const weekStart = format(startOfWeek(new Date(), { weekStartsOn: 1 }), "yyyy-MM-dd");
    return { recovery, weekKg: weightLiftedKg(weekSets, weekStart, today), everLogged: rs.length > 0 };
  }, [results.data, planned.data, signals.data, today]);

  return {
    ...read,
    results: results.data,
    loading: results.isLoading || (ids.length > 0 && planned.isLoading) || signals.isLoading,
  };
}

/** The colour a muscle is drawn in for its estimated fatigue (no data grey); what was reported is drawn over it. */
export function useRecoveryColor(recovery: TodayRecovery | null) {
  const dark = useDark();
  const colorOf = useMemo(() => {
    const p = RECOVERY_COLORS[dark ? "dark" : "light"];
    return (m: FineMuscle) => {
      const r = recovery?.muscles[m];
      if (!r) return p.none;
      return p[r.state];
    };
  }, [recovery, dark]);
  const marks = useMemo(() => recoveryMarks(recovery), [recovery]);
  return { colorOf, dark, marks };
}

/** What was reported, as marks on the body: every place it has, never a general symptom with none. */
export function recoveryMarks(r: TodayRecovery | null): BodyMark[] {
  if (!r) return [];
  const at = (f: PainFlag, tone: BodyMark["tone"]): BodyMark | null =>
    f.region === "other" || f.region === "general" ? null : { region: f.region, site: f.site, side: f.side, tone };
  return [
    ...r.reported.map((f) => at(f, "reported")),
    ...r.general.map((f) => at(f, "general")),
    ...r.pain.map((f) => at(f, "limit")),
  ].filter((m): m is BodyMark => !!m);
}

function scoreWords(r: TodayRecovery): { big: ReactNode; status: string } {
  if (r.score == null) {
    return {
      big: <span className="text-muted-foreground">–</span>,
      status: r.reason === "break" ? "No recent training" : "Not enough data yet",
    };
  }
  return { big: r.score, status: r.status };
}

/** Readiness is estimated even when some inputs were logged or measured. */
function basisWords(r: TodayRecovery): string {
  if (r.score == null) return r.reason === "break" ? "Nothing to recover from" : "Log a few workouts and check-outs";
  return "Estimated from your logs";
}

export function RecoveryPerformanceSection({
  clientId,
  dayIds,
  onOpenRecovery,
  onLogActivity,
  onReportSymptom,
  timezone,
  analyticsTo = "/portal/workouts/analytics",
  analyticsClientId,
}: {
  clientId: string;
  accountUnit: Unit;
  /** today's planned workouts (what the score is for) */
  dayIds: string[];
  /** this week's (Mon–Sun) planned workouts and how many are done */
  week: { planned: number; done: number } | null;
  onOpenRecovery: () => void;
  onLogActivity?: () => void;
  onReportSymptom?: () => void;
  timezone?: string | null;
  analyticsTo?: string;
  analyticsClientId?: string;
}) {
  const { recovery, loading, results } = useTodayRecovery(clientId, dayIds, true, timezone);
  const { colorOf, marks } = useRecoveryColor(recovery);
  const [recovering, setRecovering] = useState(true);
  const [credit] = useSupportCredit();
  const today = format(new Date(), "yyyy-MM-dd");
  const start = format(subDays(new Date(), 6), "yyyy-MM-dd");
  const read = useMemo(() => {
    const sets = resultsToLoadSets((results ?? []) as any[]).filter(s => s.day >= start && s.day <= today);
    const load = buildTrainingLoad({ sets, plan: [], today, range: { start, end: today } });
    return buildMuscleRead({ muscles: load.muscles, sets, weeks: 1, partial: false, profile: "general", start, end: today, today, coached: false, supportCredit: credit });
  }, [results, start, today, credit]);

  // Keep the body map reachable for clients with duration-only regional training.
  const { big, status } = scoreWords(recovery);

  return (
    <section className="space-y-2 rounded-2xl border border-border bg-card px-3 pb-2 pt-1 sm:px-4" aria-labelledby="recovery-performance-title" data-recovery-performance={loading ? "loading" : ""}>
      <div className="-mb-1 flex items-center justify-between gap-2">
        <h2 id="recovery-performance-title" className="min-w-0 text-[15px] font-semibold">Body analytics</h2>
        {analyticsClientId ? (
          <Link to="/admin/client-programs/$clientId/analytics" params={{ clientId: analyticsClientId }} className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-view-analytics>
            Full analytics <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        ) : analyticsTo ? (
          <Link to={analyticsTo as any} className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-view-analytics>
            Full analytics <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        ) : null}
      </div>
      <RecoveryLogActions onLogActivity={onLogActivity} onReportSymptom={onReportSymptom} />
      {loading ? <div className="h-[320px] rounded-xl bg-muted/30 jf-skeleton" aria-hidden /> : <MuscleMap
        compact read={read} coached={false} credit={credit}
        regionalResults={results ?? []} regionalClientId={clientId} start={start} end={today}
        recoveryMap={{ active: recovering, onToggle: setRecovering, data: recovery, loading, colorOf, marks }}
        recoverySummary={
          <button type="button" onClick={onOpenRecovery} className="mx-auto flex min-h-11 flex-col items-center gap-0.5 py-1" data-recovery-open aria-label="Estimated recovery details">
            <span className="text-xs text-muted-foreground">Estimated readiness <Info className="inline h-3 w-3" aria-hidden /></span>
            <span className="flex items-baseline gap-1 tabular-nums" data-recovery-score>
              <span className="text-3xl font-bold tracking-tight">{big}</span>
              {recovery.score != null && <span className="text-xs text-muted-foreground">/100</span>}
            </span>
            <span className={cn("text-sm font-medium", recovery.band ? BAND_TEXT[recovery.band] : "text-muted-foreground")} data-recovery-status>{status}</span>
            {recovery.score != null && recovery.confidence === "low" && <span className="text-xs text-muted-foreground">Limited data</span>}
          </button>
        }
      />}
    </section>
  );
}

/** The full-screen recovery page's content: the body to work with, the score, pain, and what went into it. */
export function RecoveryDetail({
  clientId,
  dayIds,
  workoutTitle,
  onReportSymptom,
  timezone,
  analyticsTo = "/portal/workouts/analytics",
}: {
  clientId: string;
  dayIds: string[];
  workoutTitle: string | null;
  onReportSymptom?: () => void;
  timezone?: string | null;
  analyticsTo?: string;
}) {
  const { recovery, loading } = useTodayRecovery(clientId, dayIds, true, timezone);
  const { colorOf, dark, marks } = useRecoveryColor(recovery);
  // the muscle picked stays picked for the visit (closing and reopening the page keeps it)
  const [picked, setPicked] = useState<FineMuscle | null>(() => lastPicked);
  const pick = (m: FineMuscle | null) => {
    lastPicked = m;
    setPicked(m);
  };
  if (loading) return <div className="h-[520px] rounded-2xl bg-muted/30 jf-skeleton" aria-hidden />;
  const { big, status } = scoreWords(recovery);
  const pm = picked ? recovery.muscles[picked] : null;
  const today = format(new Date(), "yyyy-MM-dd");

  return (
    <div className="space-y-5" data-recovery-detail>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1 tabular-nums">
            <span className="text-[44px] font-bold leading-none tracking-tight">{big}</span>
            <span className="text-[14px] font-medium text-muted-foreground">/100</span>
          </div>
          <div className={cn("mt-1 text-[17px] font-semibold", recovery.band ? BAND_TEXT[recovery.band] : "")}>{status}</div>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {recovery.scope === "workout" ? `For today's workout${workoutTitle ? `: ${workoutTitle}` : ""}` : "For training in general (no workout today)"}
            {" · "}
            {basisWords(recovery)}
          </p>
        </div>
        <InfoTip label="How recovery is worked out" title="How recovery is worked out">
          <p>Muscle fatigue is estimated from your recent sets and external activities, based on effort and time since the activity. Sets are compared with your usual workload for that muscle. The score weighs the muscles today's workout uses, then what you logged: sleep, how recovered you felt, cardio, energy and pain.</p>
          <p className="mt-2">It's an estimate from your logs, never a measurement of your body, and it never changes your program. Pain, joint discomfort or numbness on a muscle today's workout uses always shows and keeps the score down. Soreness or tightness you report confirms the fatigue already counted (never twice). A headache, dizziness or nausea is listed apart and isn't counted as muscle fatigue.</p>
        </InfoTip>
      </div>

      {onReportSymptom && <button type="button" onClick={onReportSymptom} className="min-h-11 text-sm font-medium text-muted-foreground">+ Report symptom</button>}

      {[...recovery.pain, ...recovery.general, ...recovery.reported].length > 0 && (
        <details className="border-t border-border/60">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Pain &amp; discomfort · {recovery.pain.length + recovery.general.length + recovery.reported.length} recent reports</summary>
          <ul className="divide-y divide-border/60" data-recovery-pain-list>
            {[...recovery.pain, ...recovery.general, ...recovery.reported].sort((a,b)=>Number(b.severe)-Number(a.severe)||b.day.localeCompare(a.day)).map((p,i)=>(
              <li key={p.label+p.day+i} className="flex items-center justify-between gap-3 py-2 text-sm" data-recovery-flag={p.cls}>
                <span><span className="block font-medium">{p.label}</span><span className="text-xs text-muted-foreground">{classLabel(p.cls)} · {whenWords(p.day,today)}</span></span>
                <span className="shrink-0 text-xs tabular-nums">{p.score!=null?p.score+"/10":"Not rated"}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">Past reports are not confirmation of current symptoms.</p>
        </details>
      )}
      {recovery.pain.some(p=>p.severe)&&<p className="text-xs text-rose-600 dark:text-rose-300">A severe symptom was recently reported.</p>}

      <div>
        <BodyView
          colorOf={colorOf}
          picked={picked}
          onPick={pick}
          dark={dark}
          heightClass="h-[clamp(260px,40dvh,340px)] md:h-[420px]"
          ariaLabel="Your muscles coloured by estimated fatigue, with what you reported marked on the spot. Drag to turn, pinch to zoom, tap a muscle for its recovery."
          marks={marks}
          focusAreas compactControls
        />
        <details className="mt-2 space-y-1.5 text-[12px] text-muted-foreground" data-recovery-legend><summary className="mx-auto w-fit cursor-pointer py-2">Colour key</summary>
          <p className="font-medium text-foreground/80">Estimated fatigue</p>
          <ul className="flex flex-wrap gap-x-3 gap-y-1" aria-label="Estimated fatigue colours">
            {(["recovered", "moderate", "elevated", "none"] as const).map((s) => (
              <li key={s} className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: RECOVERY_COLORS[dark ? "dark" : "light"][s] }} aria-hidden />
                {STATE_WORD[s]}
              </li>
            ))}
          </ul>
          {marks.length > 0 && (
            <>
              <p className="pt-1 font-medium text-foreground/80">What you reported (striped on the spot)</p>
              <ul className="flex flex-wrap gap-x-3 gap-y-1" aria-label="Reported symptom marks" data-recovery-mark-legend>
                {(
                  [
                    ["limit", "Pain, joint or numbness"],
                    ["general", "Headache"],
                    ["reported", "Soreness or tightness"],
                  ] as const
                )
                  .filter(([t]) => marks.some((m) => m.tone === t))
                  .map(([t, label]) => (
                    <li key={t} className="inline-flex items-center gap-1.5">
                      <span
                        className={cn("h-2.5 w-3.5 rounded-sm border", t === "reported" && "border-dashed")}
                        style={{
                          borderColor: MARK_COLORS[dark ? "dark" : "light"][t],
                          background: t === "reported" ? "transparent" : `repeating-linear-gradient(45deg, ${MARK_COLORS[dark ? "dark" : "light"][t]} 0 2px, transparent 2px 4px)`,
                        }}
                        aria-hidden
                      />
                      {label}
                    </li>
                  ))}
              </ul>
            </>
          )}
        </details>
      </div>

      {pm ? (
        <div className="rounded-2xl border border-border p-4" data-recovery-muscle={pm.muscle}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[16px] font-semibold">{pm.muscle}</h3>
            <button type="button" onClick={() => pick(null)} className="h-9 rounded-lg px-2 text-[13px] text-muted-foreground hover:text-foreground">Close</button>
          </div>
          <p className="mt-0.5 text-[14px] font-medium">
            {STATE_WORD[pm.state]}
            {pm.pain ? " · pain flagged" : pm.reported ? ` · you reported it ${pm.reported === "fatigue" ? "tired" : pm.reported === "tightness" ? "tight" : "sore"}` : ""}
          </p>
          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 text-[13px]">
            <Fact label="Last trained" value={pm.lastTrained ? whenWords(pm.lastTrained, today) : "Not in 6 weeks"} />
            <Fact label="Sets, last 3 days" value={pm.sets72h ? String(pm.sets72h) : "None"} />
            <Fact label="Today's workout" value={pm.todayShare ? `${Math.round(pm.todayShare * 100)}% of its work` : "Doesn't use it"} />
            {pm.mainExercise && <Fact label="Most from" value={pm.mainExercise} />}
          </dl>
          <MuscleActivityContributions muscle={pm} />
          {[...recovery.pain, ...recovery.reported].filter((report) => report.muscles.includes(pm.muscle)).map((report, index) => (
            <p className="mt-2 text-xs text-muted-foreground" key={report.reportId ?? index}>{report.label} · {classLabel(report.cls)} · {whenWords(report.day, today)}</p>
          ))}
        </div>
      ) : (
        <p className="text-[13px] text-muted-foreground">Tap a muscle to see how recovered it is.</p>
      )}

      {recovery.relevant.length > 0 && (
        <details>
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Muscle list</summary>
          <ul className="divide-y divide-border/60">
            {recovery.relevant.slice(0, 8).map((m) => {
              const r = recovery.muscles[m];
              return (
                <li key={m}>
                  <button type="button" onClick={() => pick(m)} className="flex min-h-11 w-full items-center gap-2 text-left text-[14px]">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: colorOf(m) ?? undefined }} aria-hidden />
                    <span className="flex-1">{m}</span>
                    <span className="text-[13px] text-muted-foreground">{r.pain ? "Pain flagged" : r.reported ? `${STATE_WORD[r.state]} · reported` : STATE_WORD[r.state]}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {recovery.score != null && (recovery.confidence !== "high" || recovery.missing.length > 0) && (
        <p className="text-[12.5px] text-muted-foreground" data-recovery-confidence={recovery.confidence}>
          {recovery.confidence === "low" ? "Low confidence" : recovery.confidence === "medium" ? "Medium confidence" : "High confidence"}
          {recovery.missing.length ? `: ${recovery.missing.join("; ").toLowerCase()}.` : "."}
        </p>
      )}

      {recovery.factors.length > 0 && (
        <details data-recovery-factors>
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Recovery factors</summary>
          <ul className="divide-y divide-border/60">
            {recovery.factors.map((f) => (
              <li key={f.key} className="flex items-start gap-2 py-2 text-[14px]">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{f.label}</div>
                  <div className="text-[13px] text-muted-foreground">{f.detail}</div>
                </div>
                <div className="shrink-0 text-right">
                  {f.effect !== 0 && <div className="text-[13px] font-semibold tabular-nums">{f.effect > 0 ? `+${f.effect}` : f.effect}</div>}
                  <div className="text-[11px] text-muted-foreground" data-factor-kind={f.kind}>{KIND_WORD[f.kind]}</div>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}

      <Link
        to={analyticsTo as any}
        className="flex min-h-12 items-center justify-between rounded-2xl border border-border px-4 text-[15px] font-semibold"
        data-view-analytics
      >
        View all analytics <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
      </Link>
    </div>
  );
}


function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd className="truncate font-medium">{value}</dd>
    </div>
  );
}

