import { selectMeetStrategyFn } from "@/lib/competition/competition.functions";
/**
 * The meet-day command centre (Nov 24 2026): a handler's screen, full screen,
 * one-handed. Our athlete's attempts logged in two taps (weight, good or no
 * lift, optional RPE and bar speed), the next attempt the confirmed plan's
 * conditions point to, the warm-ups for the lift that's on, the live standings
 * from what's logged, and the exact deadlift for a placing, a qualifying total
 * or a record, worked out by code (scenarios.ts), never by a model. Nothing is
 * ever submitted to the meet: the official attempt is the coach's to hand in.
 *
 * Venues have bad signal: every entry shows at once and is kept on the phone
 * until the server has it (a queue retried when the connection's back; the
 * server keeps one row per lifter, lift and attempt, so a re-send never
 * duplicates). The last read of the plan stays on the phone for offline use.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Check, CloudOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/loading";
import { getMeetDayFn, meetExecutionFn, type MeetExecutionOperation } from "@/lib/competition/competition.functions";
import {
  deadliftForPlace,
  deadliftForTotal,
  deadliftToBeat,
  standings,
  bestMade,
  type Entrant,
  type LiveAttempt,
} from "@/lib/competition/scenarios";
import { LIFT_LABEL, type Lift } from "@/lib/competition/types";
import { readRules } from "@/lib/competition/rules";
import { competitionTargets, priorityLabel, targetLabel, type CompetitionTarget } from "@/lib/competition/record-opportunities";
import { ordinal } from "@/lib/competition/landscape";
import { cn } from "@/lib/utils";
import { nextGameplanAttempt } from "@/lib/competition/gameplan";
import { isMeetExecutionLive } from "@/lib/competition/meet-day-mode";
import { MeetDayNow } from "./prep/meet-day-now";
import { AttemptMatrix } from "./prep/attempt-matrix";
import { WORKSHEET_ATTEMPTS, type AttemptKey } from "@/lib/competition/worksheet";
import { nowInZone, readSchedule, toMinutes } from "@/lib/competition/event-timeline";
import { toast } from "sonner";


const LIFTS: Lift[] = ["squat", "bench", "deadlift"];
type Entry = {
  entrant: string;
  lift: Lift;
  attempt: number;
  kg: number | null;
  result: "good" | "no_lift" | "pending";
  rpe?: number | null;
  velocity?: number | null;
  note?: string | null;
  clientKey: string;
  pending?: boolean;
  expectedKey?: string | null;
  source?: string;
};
const keyOf = (e: Pick<Entry, "entrant" | "lift" | "attempt">) =>
  `${e.entrant}|${e.lift}|${e.attempt}`;

function useQueue(competitionId: string) {
  const storeKey = `jf-meetday-queue:${competitionId}`;
  const read = (): Entry[] => {
    try {
      return JSON.parse(localStorage.getItem(storeKey) ?? "[]");
    } catch {
      return [];
    }
  };
  const write = (xs: Entry[]) => {
    try {
      localStorage.setItem(storeKey, JSON.stringify(xs));
    } catch {
      // storage full or blocked: the entry stays on screen and is retried while the page is open
    }
  };
  return { read, write };
}

/** The next attempt the confirmed plan's conditions point to, from how the last one went. */
export function nextFromPlan(
  plan: any,
  lift: Lift,
  attempts: LiveAttempt[],
  rpes: Array<number | null>,
  increment: number,
): { kg: number | null; why: string } {
  const a = plan?.attempts?.lifts?.[lift];
  if (!a) return { kg: null, why: "No plan for this lift" };
  const taken = attempts.filter((x) => x.result === "good" || x.result === "no_lift");
  if (!taken.length) return { kg: a.opener, why: "The planned opener" };
  const i = taken.length; // next attempt index (1 = second)
  if (i >= 3) return { kg: null, why: "All three taken" };
  const last = taken[taken.length - 1];
  const rpe = rpes[taken.length - 1];
  if (last.result === "no_lift")
    return { kg: last.kg, why: "Missed: repeat the same weight (it can't go lower)" };
  const path =
    rpe == null
      ? a.pathways.balanced
      : rpe <= 7
        ? a.pathways.aggressive
        : rpe <= 8.5
          ? a.pathways.balanced
          : a.pathways.conservative;
  const pick = Math.max(path[i], (last.kg ?? 0) + increment);
  const why =
    rpe == null
      ? "Balanced pathway (no RPE logged)"
      : rpe <= 7
        ? `RPE ${rpe}: aggressive pathway`
        : rpe <= 8.5
          ? `RPE ${rpe}: balanced pathway`
          : `RPE ${rpe}: conservative pathway`;
  return { kg: pick, why };
}

export function MeetDayCommandCentre({ competitionId }: { competitionId: string }) {
  const read = useServerFn(getMeetDayFn);
  const execute = useServerFn(meetExecutionFn);
  const selectStrategy = useServerFn(selectMeetStrategyFn);
  const qc = useQueryClient();
  const queue = useQueue(competitionId);
  const q = useQuery({
    queryKey: ["competition-meetday", competitionId],
    queryFn: () => read({ data: { competitionId } }),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
  const [local, setLocal] = useState<Record<string, Entry>>({});
  const [lift, setLift] = useState<Lift>("squat");
  const [busy, setBusy] = useState(false);
  const flushing = useRef(false);
  const viewKey = `jf-meetday-view:${competitionId}`;
  const queryKey = ["competition-meetday", competitionId] as const;
  const selectLift = (value: Lift) => {
    setLift(value);
    try { sessionStorage.setItem(viewKey, value); } catch { /* selection is still available on screen */ }
  };
  // the first time the log is read, open on the lift they're on (the first with an attempt to take)
  const placed = useRef(false);
  useEffect(() => {
    if (placed.current || !q.data) return;
    placed.current = true;
    const done = (l: Lift) =>
      ((q.data as any).log ?? []).filter(
        (e: any) =>
          e.entrant === "us" && e.lift === l && (e.result === "good" || e.result === "no_lift"),
      ).length >= 3;
    const on = (["squat", "bench", "deadlift"] as Lift[]).find((l) => !done(l));
    let saved: string | null = null;
    try { saved = sessionStorage.getItem(viewKey); } catch { /* use the active lift */ }
    if (LIFTS.includes(saved as Lift)) setLift(saved as Lift);
    else if (on) setLift(on);
    // and on the meet's own objective: the place it's for, else the qualifying total
    const c = (q.data as any).competition ?? {};
    if (c.target_place) setGoal(`place:${c.target_place}`);
    else if (c.objective === "qualify" && c.qualification_total_kg) setGoal("qualify");
    else if (c.target_total_kg) setGoal("target");
  }, [q.data, viewKey]);
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  const [assume, setAssume] = useState<"current" | "ceiling">("ceiling");
  const [goal, setGoal] = useState<string>("");
  const [customTotal, setCustomTotal] = useState("");
  const [chosenNext, setChosenNext] = useState<{ lift: Lift; key: AttemptKey; kg: number } | null>(null);

  // entries waiting on the server come back after a reload
  useEffect(() => {
    const waiting = queue.read();
    if (waiting.length)
      setLocal((m) => ({
        ...Object.fromEntries(waiting.map((e) => [keyOf(e), { ...e, pending: true }])),
        ...m,
      }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [competitionId]);

  const send = useCallback(async (operation: MeetExecutionOperation, message?: string) => {
    const saved = await execute({ data: { competitionId, operation } });
    if (saved.conflict) return saved;
    if (saved.event != null && message) {
      const event = saved.event;
      toast.success(message, {
        duration: 8500,
        action: { label: "Undo", onClick: async () => {
          try {
            const result = await execute({ data: { competitionId, operation: { action: "undo", stateId: event, expectedEvent: event } } });
            if (result.conflict) throw new Error(result.conflict);
            toast.success("Execution restored");
          } catch (error) {
            toast.error(error instanceof Error ? error.message : "Undo could not be saved");
          } finally {
            void qc.invalidateQueries({ queryKey: ["competition-meetday", competitionId] });
            void qc.invalidateQueries({ queryKey: ["my-meet", competitionId] });
          }
        } },
      });
    }
    return saved;
  }, [competitionId, execute, qc]);

  const flush = useCallback(async () => {
    if (flushing.current || !navigator.onLine) return;
    flushing.current = true;
    try {
      while (queue.read().length) {
        const entry = queue.read()[0];
        if (entry.kg == null) {
          queue.write(queue.read().filter(row => row.clientKey !== entry.clientKey));
          setLocal(current => Object.fromEntries(Object.entries(current).filter(([, row]) => row.clientKey !== entry.clientKey)));
          continue;
        }
        const saved = await send({ ...entry, action: "attempt", kg: entry.kg }, entry.result === "pending" ? "Submission recorded" : "Attempt saved");
        queue.write(queue.read().filter(row => row.clientKey !== entry.clientKey));
        if (saved.conflict) toast.error(saved.conflict);
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["competition-meetday", competitionId] }),
          qc.invalidateQueries({ queryKey: ["my-meet", competitionId] }),
        ]);
        setLocal(current => Object.fromEntries(Object.entries(current).filter(([, row]) => row.clientKey !== entry.clientKey)));
      }
    } catch {
      // Keep the write queued when the connection drops between recording and acknowledgment.
    } finally {
      flushing.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [competitionId, send, qc]);

  const changeExecution = async (operation: MeetExecutionOperation, message: string) => {
    if (busy || flushing.current || queue.read().length) {
      toast.error("Wait for pending attempts to sync");
      return;
    }
    setBusy(true);
    try {
      const result = await send(operation, message);
      if (result.conflict) throw new Error(result.conflict);
      await Promise.all([
        qc.invalidateQueries({ queryKey }),
        qc.invalidateQueries({ queryKey: ["my-meet", competitionId] }),
      ]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn’t save the change");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const on = () => {
      setOnline(true);
      void flush();
    };
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const t = window.setInterval(() => void flush(), 15_000);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      window.clearInterval(t);
    };
  }, [flush]);

  const record = (e: Omit<Entry, "clientKey">) => {
    if (!live || busy) return;
    const previous = merged.get(keyOf(e));
    const entry: Entry = { ...e, expectedKey: previous?.clientKey ?? null, clientKey: crypto.randomUUID(), pending: true };
    setLocal((m) => ({ ...m, [keyOf(e)]: entry }));
    queue.write([...queue.read(), entry]);
    void flush();
  };

  const data = q.data as any;
  const rules = data ? readRules(data.competition?.rules, data.competition?.federation) : null;

  // server rows overlaid by what's on this phone and not yet confirmed
  const merged = useMemo(() => {
    const m = new Map<string, Entry>();
    for (const r of (data?.log ?? []) as any[])
      m.set(keyOf(r), {
        entrant: r.entrant,
        lift: r.lift,
        attempt: r.attempt,
        kg: r.kg != null ? Number(r.kg) : null,
        result: r.result,
        rpe: r.rpe,
        velocity: r.velocity,
        note: r.note,
        source: r.source,
        clientKey: r.client_key ?? r.id,
      });
    for (const [k, e] of Object.entries(local)) if (e.pending) m.set(k, e);
    return m;
  }, [data, local]);

  const attemptsOf = (entrant: string, l: Lift): LiveAttempt[] =>
    [1, 2, 3].map((n) => {
      const e = merged.get(`${entrant}|${l}|${n}`);
      return { kg: e?.kg ?? null, result: e?.result ?? null };
    });
  const bestOf = (entrant: string, l: Lift): number | null => {
    const made = attemptsOf(entrant, l)
      .filter((x) => x.result === "good" && x.kg != null)
      .map((x) => x.kg as number);
    return made.length ? Math.max(...made) : null;
  };
  const rpesOf = (entrant: string, l: Lift) =>
    [1, 2, 3].map((n) => merged.get(`${entrant}|${l}|${n}`)?.rpe ?? null);

  const entrants: Entrant[] = useMemo(() => {
    if (!data) return [];
    return [
      {
        id: "us",
        name: data.athlete,
        us: true,
        bodyweight:
          data.competition?.weigh_in_kg != null ? Number(data.competition.weigh_in_kg) : null,
        attempts: {
          squat: attemptsOf("us", "squat"),
          bench: attemptsOf("us", "bench"),
          deadlift: attemptsOf("us", "deadlift"),
        },
      },
      ...((data.field ?? []) as any[]).map((f) => ({
        id: f.id,
        name: f.name,
        bodyweight: f.bodyweight != null ? Number(f.bodyweight) : null,
        attempts: {
          squat: attemptsOf(f.id, "squat"),
          bench: attemptsOf(f.id, "bench"),
          deadlift: attemptsOf(f.id, "deadlift"),
        },
      })),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, merged]);

  if (q.isLoading) {
    return (
      <div className="fixed inset-0 z-50 space-y-3 bg-background p-4">
        <Skeleton className="h-10 w-1/2" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (!data || !rules)
    return (
      <div className="fixed inset-0 z-50 bg-background p-4">
        <ErrorState error={q.error} what="the meet day" onRetry={() => void q.refetch()} />
      </div>
    );

  const comp = data.competition;
  const privateNotes: string[] | undefined = data.approvedPlan?.doc.coachNotes;
  const historical = comp.status !== "upcoming";
  const schedule = readSchedule(comp.schedule);
  const localNow = nowInZone(comp.timezone);
  const existingExecution = Boolean(schedule.progress?.length || merged.size);
  const live = isMeetExecutionLive(schedule, !!merged.size, localNow.date, comp.meet_date);
  const history: NonNullable<typeof q.data>["executionHistory"] = data.executionHistory ?? [];
  const latest = history[0]?.id ?? null;
  const clockStart = toMinutes(comp.weigh_in_at ?? comp.lifting_start);
  const outside = localNow.date < comp.meet_date || localNow.date > (comp.meet_end_date ?? comp.meet_date)
    || schedule.verified?.weigh_in_at && localNow.date === comp.meet_date && clockStart != null && Math.abs(localNow.minutes - clockStart) > 360;
  const start = () => {
    if (outside && !window.confirm("The venue clock is outside the scheduled meet window. Start live Meet Day now?")) return;
    void changeExecution({ action: "start" }, "Live Meet Day started");
  };
  const plan = data.plan;
  const chooseStrategy = async (versionId: string) => {
    if (!online || historical) return;
    if (live && !window.confirm("Switch the strategy for future attempts? Recorded attempts will stay in place.")) return;
    try {
      await selectStrategy({ data: { competitionId, versionId } });
      await q.refetch();
      void qc.invalidateQueries({ queryKey: ["my-meet", competitionId] });
      toast.success("Meet Day strategy selected");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn’t switch strategies.");
    }
  };
  const table = standings(entrants);
  const us = table.find((s) => s.id === "us");
  const highDl = plan?.forecast?.lifts?.deadlift?.range?.high ?? null;
  const liveTargets: CompetitionTarget[] = data.targets ?? competitionTargets(comp, rules);
  const priorities = [...(data.approvedPlan?.doc.priorities ?? [])].sort((a, b) => Number(!!b.important) - Number(!!a.important));
  const places = [...new Set([1, 2, 3, ...priorities.flatMap(goal => goal.kind === "placing" && goal.place ? [goal.place] : [])])];
  const extraTotals = [
    ...liveTargets.flatMap(target => target.lift === "total" && target.kind === "record" && target.required != null
      ? [{ id: target.id, title: targetLabel(target), kg: target.required }] : []),
    ...priorities.flatMap(goal => (goal.kind === "qualifying" || goal.kind === "record" && (goal.lift ?? "total") === "total") && goal.kg
      ? [{ id: `goal-${goal.id}`, title: priorityLabel(goal), kg: goal.kg }] : []),
  ];
  const need = (() => {
    if (goal.startsWith("place:"))
      return deadliftForPlace({
        entrants,
        usId: "us",
        place: Number(goal.slice(6)),
        rules,
        assume,
        ourHighDeadlift: highDl,
      });
    if (goal.startsWith("beat:"))
      return deadliftToBeat({
        entrants,
        usId: "us",
        rivalId: goal.slice(5),
        rules,
        assume,
        ourHighDeadlift: highDl,
      });
    if (goal === "qualify" && comp.qualification_total_kg)
      return deadliftForTotal({
        entrant: entrants[0],
        target: Number(comp.qualification_total_kg),
        rules,
        goal: "Qualify",
        ourHighDeadlift: highDl,
      });
    if (goal === "target" && comp.target_total_kg)
      return deadliftForTotal({
        entrant: entrants[0],
        target: Number(comp.target_total_kg),
        rules,
        goal: "Target total",
        ourHighDeadlift: highDl,
      });
    const additional = extraTotals.find(target => goal === `total:${target.id}`);
    if (additional) return deadliftForTotal({ entrant: entrants[0], target: additional.kg, rules,
      goal: additional.title, ourHighDeadlift: highDl });
    if (goal === "custom" && Number(customTotal) > 0)
      return deadliftForTotal({
        entrant: entrants[0],
        target: Number(customTotal),
        rules,
        goal: `${customTotal} kg total`,
        ourHighDeadlift: highDl,
      });
    return null;
  })();
  const attempts = attemptsOf("us", lift);
  const nextIndex = attempts.findIndex(attempt => attempt.result !== "good" && attempt.result !== "no_lift");
  const taken = attempts.slice(0, nextIndex < 0 ? 3 : nextIndex).flatMap((attempt, index) =>
    attempt.result === "good" || attempt.result === "no_lift"
      ? [{ kg: attempt.kg, result: attempt.result, note: merged.get(`us|${lift}|${index + 1}`)?.note }]
      : []);
  const lastRpe = rpesOf("us", lift)[taken.length - 1] ?? null;
  const oldPlan = plan?.attempts?.lifts?.[lift];
  const plannedLine = data.approvedPlan?.doc.attempts[lift] ?? (oldPlan ? {
    opener: oldPlan.opener, second: oldPlan.pathways.balanced[1], third: oldPlan.pathways.balanced[2],
    openerAlternative: oldPlan.openerConservative, openerHigher: oldPlan.openerHigher,
    secondRange: [oldPlan.second.low, oldPlan.second.high] as [number, number],
    thirdRange: [oldPlan.third.low, oldPlan.third.high] as [number, number],
    status: "estimated" as const, source: "records" as const,
  } : undefined);
  const previousKg = taken.at(-1)?.kg;
  const similarRpes = ((plan?.training?.[lift] ?? []) as { kg: number; reps: number; rpe: number | null }[])
    .filter(session => session.reps === 1 && session.rpe != null && previousKg != null && Math.abs(session.kg - previousKg) <= rules.incrementKg * 2)
    .slice(0, 5).map(session => session.rpe!).sort((a, b) => a - b);
  const referenceRpe = similarRpes.length >= 2 ? similarRpes[Math.floor(similarRpes.length / 2)] : null;
  const advised = nextGameplanAttempt(plannedLine, taken, lastRpe, rules.incrementKg, referenceRpe);
  const liveRecords = liveTargets.filter(target => target.lift === lift && target.kind === "record" && target.required != null);
  const bestRecorded = bestMade(attempts);
  const objectiveKg = lift === "deadlift" && nextIndex === 2 && taken.at(-1)?.result === "good" && need?.possible === true
    && advised.options.includes(need.deadlift ?? 0) ? need.deadlift : null;
  const next = objectiveKg != null ? { ...advised, kg: objectiveKg, why: "Supported attempt for the selected total or placing goal" } : advised;
  const currentKey = WORKSHEET_ATTEMPTS[nextIndex];
  const chosenKg = chosenNext?.lift === lift && chosenNext.key === currentKey && next.options.includes(chosenNext.kg) ? chosenNext.kg : null;
  const selectionLine = plannedLine && chosenKg != null && currentKey ? { ...plannedLine, selectedWeights: { ...plannedLine.selectedWeights, [currentKey]: chosenKg } } : plannedLine;
  const submitted = nextIndex >= 0 && attempts[nextIndex].result === "pending";
  const conflict = live && attempts.some((attempt, index) => index > 0 &&
    (attempt.result === "good" || attempt.result === "no_lift") &&
    (!(attempts[index - 1].result === "good" || attempts[index - 1].result === "no_lift")
      || attempt.kg != null && attempts[index - 1].kg != null &&
       attempt.kg < attempts[index - 1].kg! + (attempts[index - 1].result === "good" ? rules.incrementKg : 0) - 0.001));
  const approvedWarmup = data.approvedPlan?.doc.warmups[lift];
  const warm = approvedWarmup ? { sets: approvedWarmup.rows, timing: null } : plan?.warmups?.[lift];
  const pendingCount = Object.values(local).filter((e) => e.pending).length;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background" data-meet-day>
      <header className="flex items-center gap-2 border-b border-border px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <Link
          to="/admin/clients/$id"
          params={{ id: comp.client_id }}
          search={{ tab: "competition", competition: competitionId, section: "gameday" }}
          className="grid h-10 w-10 place-items-center rounded-lg hover:bg-muted"
          aria-label="Back"
        >
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold">
            {data.athlete} · {comp.name}
          </p>
          <p className="truncate text-[12px] text-muted-foreground">
            {data.approvedPlan ? `${data.approvedPlan.final ? "Final" : "Working"} strategy v${data.approvedPlan.version}` : plan
              ? plan.confirmed
                ? `Confirmed game plan v${plan.version}`
                : `Game plan v${plan.version}, not approved yet`
              : "No game plan"}{" "}
            · {rules.confirmed ? "rules confirmed" : "rules not confirmed"}
          </p>
        </div>
        {!online || pendingCount ? (
          <span
            className="flex items-center gap-1 rounded-full border border-warning/50 px-2 py-1 text-[11px] text-warning"
            data-meet-day-offline
          >
            <CloudOff className="h-3.5 w-3.5" />{" "}
            {pendingCount ? `${pendingCount} to send` : "Offline"}
          </span>
        ) : null}
      </header>

      <div className="flex-1 overflow-y-auto px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
        <div className="mx-auto max-w-2xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            {historical ? <p className="font-medium">{comp.results?.total != null ? `Official total ${comp.results.total} kg` : "Historical meet"} · Read-only</p>
              : live ? <p className="font-medium">Live execution</p>
              : <Button size="sm" disabled={busy || !online} onClick={start}>Start live attempt logging</Button>}
            {comp.weigh_in_kg != null ? <p className="text-muted-foreground">Weigh-in {comp.weigh_in_kg} kg</p> : null}
          </div>
          {/* what's on now and next (the timeline, the gameplan's warm-ups and racks, what's logged) */}
          <MeetDayNow
            competitionId={competitionId}
            clientId={comp.client_id ?? null}
            who="coach"
            executionVersionId={data.approvedPlan?.id}
            live={live}
            busy={busy}
            onProgress={historical ? undefined : (anchor, at) => void changeExecution({ action: "progress", anchor, at }, at ? "Timing saved" : "Timing cleared")}
            onTask={historical ? undefined : (key, done) => void changeExecution({ action: "task", key, done }, "Task updated")}
            logged={[...merged.values()]
              .filter((e) => e.entrant === "us" && e.result)
              .map((e) => ({ lift: e.lift, attempt: e.attempt, kg: e.kg, result: e.result }))}
          />
          {privateNotes?.length ? <details className="text-sm">
            <summary className="cursor-pointer font-medium">Private coaching notes</summary>
            <ul className="mt-1 list-inside list-disc text-muted-foreground">
              {privateNotes.map((note, index) => <li key={index}>{note}</li>)}
            </ul>
          </details> : null}
          {!historical && [data.finalStrategy, data.workingStrategy].some(item => item && item.id !== data.approvedPlan?.id) ? <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Change execution strategy</summary>
            <div className="mt-2 flex flex-wrap gap-2">
              {data.finalStrategy && data.finalStrategy.id !== data.approvedPlan?.id ? <Button size="sm" variant="outline" disabled={!online || busy}
                onClick={() => void chooseStrategy(data.finalStrategy!.id)}>Use final v{data.finalStrategy.version}</Button> : null}
              {data.workingStrategy && data.workingStrategy.id !== data.approvedPlan?.id ? <Button size="sm" variant="outline" disabled={!online || busy}
                onClick={() => void chooseStrategy(data.workingStrategy!.id)}>Use working v{data.workingStrategy.version}</Button> : null}
            </div>
          </details> : null}
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Execution history and recovery</summary>
            <ul className="mt-2 divide-y divide-border">
              {history.map(event => (
                <li key={event.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
                  <span>{new Date(event.at).toLocaleString()} · {event.operation} {event.lift ?? event.anchor?.replaceAll("_", " ") ?? event.task?.replaceAll("_", " ")} {event.attempt}</span>
                  <Button size="sm" variant="ghost" disabled={historical || !online || busy || !!pendingCount} onClick={() => {
                    if (window.confirm("Restore the execution state from before this action? Later entries will be preserved in history.")) {
                      void changeExecution({ action: "restore", stateId: event.id, expectedEvent: latest }, "Execution restored");
                    }
                  }}>Restore before</Button>
                </li>
              ))}
              {!history.length ? <li className="py-2 text-muted-foreground">{existingExecution ? "Earlier execution entries are on file. Reset saves a recovery snapshot first." : "No execution changes recorded yet."}</li> : null}
            </ul>
            {live || existingExecution ? <Button size="sm" variant="outline" disabled={historical || !online || busy || !!pendingCount} onClick={() => {
              if (window.confirm("Reset saved Meet Day attempts, timing and tasks? This state can be restored from history.")) {
                void changeExecution({ action: "reset", expectedEvent: latest }, "Meet Day reset");
              }
            }}>Reset Meet Day execution</Button> : null}
            <Button size="sm" variant="ghost" disabled={busy || !online} onClick={() => { void q.refetch(); void qc.invalidateQueries({ queryKey: ["my-meet", competitionId] }); }}>Reload saved meet data</Button>
          </details>
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-secondary p-1" role="tablist">
            {LIFTS.map((l) => (
              <button
                key={l}
                type="button"
                role="tab"
                aria-selected={lift === l}
                onClick={() => selectLift(l)}
                className={cn(
                  "h-11 rounded-lg text-[15px]",
                  lift === l ? "bg-background font-semibold shadow-sm" : "text-muted-foreground",
                )}
              >
                {LIFT_LABEL[l]}
              </button>
            ))}
          </div>

          <section className="rounded-2xl border border-border bg-card p-3" data-meet-day-us>
            <div className="flex items-baseline justify-between">
              <h2 className="text-[16px] font-semibold">{LIFT_LABEL[lift]}</h2>
              <p className="text-[13px] text-muted-foreground">
                {historical && comp.results?.total != null ? "Official total " : "Recorded total "}
                <span className="font-semibold text-foreground tabular-nums">
                  {historical && comp.results?.total != null ? comp.results.total : us?.subtotal ?? 0} kg
                </span>
                {us?.place ? ` · ${ordinal(us.place)}` : ""}
              </p>
            </div>
            {liveRecords.length ? <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">Record opportunities · {liveRecords.length}</summary>
              {liveRecords.map(record => <p key={record.id}>{bestRecorded != null && record.required != null && bestRecorded >= record.required
                ? `${record.title} · Threshold met in the live log` : targetLabel(record)}</p>)}
            </details> : null}
            {next.kg == null && next.why === "All three taken" ? (
              <div className="mt-3 rounded-xl bg-muted/60 p-3" data-lift-done>
                <p className="text-[12px] text-muted-foreground">{LIFT_LABEL[lift]} done</p>
                <p className="text-[26px] font-semibold tabular-nums leading-tight">
                  {bestOf("us", lift) != null ? `${bestOf("us", lift)} kg` : "No lift made"}
                </p>
                <p className="text-[12px] text-muted-foreground">Best made of three</p>
              </div>
            ) : (
              <div className="mt-3 rounded-xl bg-muted/60 p-3">
                <p className="text-[12px] text-muted-foreground">{submitted ? "Submitted weight" : live ? "Recommended next" : "Planned next"}</p>
                <p className="text-[26px] font-semibold tabular-nums leading-tight">
                  {submitted ? `${attempts[nextIndex].kg} kg` : next.kg != null ? `${next.kg} kg` : "—"}
                </p>
                <p className="text-[12px] text-muted-foreground">
                  {submitted ? "Record the platform result when it comes in." : next.why}
                  {live && !submitted && nextIndex > 0 && rules.declareSeconds
                    ? ` · declare within ${rules.declareSeconds >= 60 ? `${rules.declareSeconds / 60} minute` : `${rules.declareSeconds} s`}`
                    : ""}
                </p>
              </div>
            )}
            <div className="mt-3">
              <AttemptMatrix line={selectionLine} lift={lift} step={rules.incrementKg}
                available={(key, kg) => live && !busy && !submitted && key === currentKey && next.options.includes(kg)}
                onSelect={(key, kg) => setChosenNext({ lift, key, kg })} />
            </div>
            {conflict ? <p className="mt-2 text-xs text-warning" role="status">A saved attempt follows a gap or conflicts with a corrected weight. Review the affected rows. Later results are still saved.</p> : null}
            {(live || historical) ? <div className="mt-3 space-y-2">
              {[1, 2, 3].map(n => {
                const entry = merged.get(`us|${lift}|${n}`) ?? null;
                return (
                  <AttemptRow
                    key={`${lift}-${n}`}
                    n={n}
                    entry={entry}
                    suggested={n === nextIndex + 1 ? next.kg : null}
                    chosen={n === nextIndex + 1 ? chosenKg : null}
                    editable={!historical && !busy && entry?.source !== "official" && (entry != null || n === nextIndex + 1)}
                    onSave={value => record({ entrant: "us", lift, attempt: n, ...value })}
                    onClear={entry && !historical ? () => void changeExecution({ action: "clear", entrant: "us", lift, attempt: n, expectedKey: entry.clientKey }, "Attempt cleared") : undefined}
                  />
                );
              })}
            </div> : null}
          </section>

          {warm ? (
            <section className="rounded-2xl border border-border bg-card p-3">
              <h3 className="text-[15px] font-semibold">Warm-ups</h3>
              <ol className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[14px] sm:grid-cols-3">
                {warm.sets.map((s: any, i: number) => (
                  <li key={i} className="tabular-nums">
                    <span className="font-medium">{s.kg}</span> × {s.reps}
                    <span className="ml-1 text-[12px] text-muted-foreground">
                      {s.minutesBefore} min
                    </span>
                  </li>
                ))}
              </ol>
              {warm.timing?.[1] ? (
                <p className="mt-2 text-[12px] text-muted-foreground">{warm.timing[1]}</p>
              ) : null}
            </section>
          ) : null}

          <section className="rounded-2xl border border-border bg-card p-3" data-meet-day-standings>
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold">Standings</h3>
              <div className="inline-flex rounded-lg bg-secondary p-0.5 text-[12px]">
                {(["current", "ceiling"] as const).map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => setAssume(a)}
                    className={cn(
                      "rounded-md px-2 py-1",
                      assume === a
                        ? "bg-background font-medium shadow-sm"
                        : "text-muted-foreground",
                    )}
                  >
                    {a === "current" ? "As it stands" : "If declared attempts go"}
                  </button>
                ))}
              </div>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Logged by hand here. Live results platforms aren't connected; projections are shown
              only before someone lifts.
            </p>
            <ul className="mt-2 divide-y divide-border">
              {table.map((s) => {
                const f = (data.field as any[]).find((x) => x.id === s.id);
                return (
                  <li key={s.id} className={cn("py-2", s.us && "font-medium")}>
                    <div className="flex items-center justify-between gap-2 text-[14px]">
                      <span className="min-w-0 truncate">
                        {s.place ? `${s.place}. ` : ""}
                        {s.name}
                        {s.us ? " (ours)" : ""}
                        {s.bodyweight ? (
                          <span className="ml-1 text-[12px] font-normal text-muted-foreground">
                            {s.bodyweight} kg BW
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {s.bombed ? (
                          "No total"
                        ) : s.total != null ? (
                          `${s.total} kg`
                        ) : s.subtotal ? (
                          `${s.subtotal} so far`
                        ) : f?.projection ? (
                          <span className="text-muted-foreground">
                            proj. {f.projection.expected}
                          </span>
                        ) : (
                          "—"
                        )}
                        {assume === "ceiling" && s.ceiling && s.ceiling !== s.total ? (
                          <span className="ml-1 text-[12px] text-muted-foreground">
                            → {s.ceiling}
                          </span>
                        ) : null}
                      </span>
                    </div>
                    {live && !s.us ? (
                      <RivalRow
                        key={lift}
                        entry={(n) => merged.get(`${s.id}|${lift}|${n}`) ?? null}
                        onSave={(n, e) => record({ entrant: s.id, lift, attempt: n, ...e })}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="rounded-2xl border border-border bg-card p-3" data-meet-day-scenarios>
            <h3 className="text-[15px] font-semibold">What do we need?</h3>
            <select
              className="mt-2 h-11 w-full rounded-lg border border-input bg-background px-3 text-[15px]"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            >
              <option value="">Choose a goal</option>
              {places.map((p) => (
                <option key={p} value={`place:${p}`}>
                  {ordinal(p)} place
                </option>
              ))}
              {(data.field as any[]).map((f) => (
                <option key={f.id} value={`beat:${f.id}`}>
                  Beat {f.name}
                </option>
              ))}
              {comp.qualification_total_kg ? (
                <option value="qualify">Qualifying total ({comp.qualification_total_kg} kg)</option>
              ) : null}
              {comp.target_total_kg ? (
                <option value="target">Target total ({comp.target_total_kg} kg)</option>
              ) : null}
              {extraTotals.map(target => <option key={target.id} value={`total:${target.id}`}>{target.title}</option>)}
              <option value="custom">A total…</option>
            </select>
            {goal === "custom" ? (
              <input
                className="mt-2 h-11 w-full rounded-lg border border-input bg-background px-3 text-[15px]"
                inputMode="decimal"
                placeholder="Total in kg"
                value={customTotal}
                onChange={(e) => setCustomTotal(e.target.value)}
              />
            ) : null}
            {need ? (
              <div
                className={cn(
                  "mt-3 rounded-xl p-3",
                  need.possible ? "bg-muted/60" : "bg-warning/10",
                )}
              >
                <p className="text-[12px] text-muted-foreground">Deadlift needed</p>
                <p className="text-[26px] font-semibold tabular-nums leading-tight">
                  {need.deadlift != null ? `${need.deadlift} kg` : "—"}
                </p>
                <p className="text-[13px]">{need.why}</p>
                {need.total ? (
                  <p className="text-[12px] text-muted-foreground">Total {need.total} kg</p>
                ) : null}
              </div>
            ) : (
              <p className="mt-2 text-[13px] text-muted-foreground">Pick a goal.</p>
            )}
            <p className="mt-2 text-[11px] text-muted-foreground">
              Worked out from the attempts logged here and the rules on file
              {rules.confirmed ? "" : " (not confirmed for this meet)"}. Never submitted for you.
            </p>
          </section>

          {bestMade(attemptsOf("us", "deadlift")) != null && us?.total ? (
            <p className="text-center text-[13px] text-muted-foreground">
              Final total {us.total} kg. Save the results from the Competition tab's History to
              write the debrief.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function AttemptRow({
  n,
  entry,
  suggested,
  chosen,
  onSave,
  editable,
  onClear,
}: {
  n: number;
  entry: Entry | null;
  suggested: number | null;
  chosen?: number | null;
  editable: boolean;
  onClear?: () => void;
  onSave: (e: {
    kg: number | null;
    result: Entry["result"];
    rpe?: number | null;
    velocity?: number | null;
    note?: string | null;
  }) => void;
}) {
  const [kg, setKg] = useState<string>(entry?.kg != null ? String(entry.kg) : "");
  const [rpe, setRpe] = useState<string>(entry?.rpe != null ? String(entry.rpe) : "");
  const knownReason = /^(Technical|Command|Strength|Equipment|Unknown):\s*/;
  const [note, setNote] = useState((entry?.note ?? "").replace(knownReason, ""));
  const [reason, setReason] = useState((entry?.note ?? "").match(knownReason)?.[1] ?? "");
  useEffect(() => { if (chosen != null && !entry) setKg(String(chosen)); }, [chosen, entry]);
  useEffect(() => {
    setKg(entry?.kg == null ? "" : String(entry.kg));
    setRpe(entry?.rpe == null ? "" : String(entry.rpe));
    setNote((entry?.note ?? "").replace(knownReason, ""));
    setReason((entry?.note ?? "").match(knownReason)?.[1] ?? "");
  }, [entry?.kg, entry?.rpe, entry?.note]);
  const val = kg.trim() ? Number(kg) : suggested;
  const valid = editable && val != null && val > 0 && val <= 600 && (!rpe || Number(rpe) >= 1 && Number(rpe) <= 10);
  const save = (result: Entry["result"]) => {
    const text = result === "no_lift" && reason ? `${reason}: ${note.trim()}`.trim() : note.trim();
    onSave({ kg: val, result, rpe: Number(rpe) || null, note: text.slice(0, 500) || null });
  };
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 rounded-lg border p-2",
        entry?.result === "good"
          ? "border-success/50"
          : entry?.result === "no_lift"
            ? "border-destructive/40"
            : "border-border",
      )}
      data-attempt-row={n}
    >
      <span className="w-7 text-center text-[13px] text-muted-foreground">{n}</span>
      <input
        className="h-11 w-24 rounded-lg border border-input bg-background px-2 text-[17px] font-semibold tabular-nums"
        inputMode="decimal"
        placeholder={suggested != null ? String(suggested) : "kg"}
        value={kg}
        onChange={(e) => setKg(e.target.value)}
        aria-label={`Attempt ${n} kg`}
        disabled={!editable}
      />
      <div className="ml-auto flex gap-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={cn(
            "h-11 w-12",
            entry?.result === "good" &&
              "border-success bg-success/15 text-success hover:bg-success/20",
          )}
          disabled={!valid}
          onClick={() => save("good")}
          aria-label="Good lift"
        >
          <Check className="h-5 w-5" />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={cn(
            "h-11 w-12",
            entry?.result === "no_lift" && "border-destructive text-destructive",
          )}
          disabled={!valid}
          onClick={() => save("no_lift")}
          aria-label="No lift"
        >
          <X className="h-5 w-5" />
        </Button>
      </div>
      {editable ? <details className="w-full text-xs text-muted-foreground">
        <summary className="cursor-pointer">{entry?.result === "pending" ? "Submitted · details" : "Attempt details"}</summary>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <input className="h-9 w-16 rounded border border-input bg-background px-2" inputMode="decimal" placeholder="RPE" value={rpe}
            onChange={event => setRpe(event.target.value)} aria-label={`Attempt ${n} RPE`} />
          <input className="h-9 min-w-32 flex-1 rounded border border-input bg-background px-2" value={note}
            onChange={event => setNote(event.target.value)} maxLength={500} aria-label={`Attempt ${n} technical note`}
            placeholder="Optional coaching note" />
          <select className="h-9 rounded border border-input bg-background px-2" value={reason}
            onChange={event => setReason(event.target.value)} aria-label={`Attempt ${n} miss reason`}>
            <option value="">Miss reason (optional)</option>
            {["Technical", "Command", "Strength", "Equipment", "Unknown"].map(reason => <option key={reason}>{reason}</option>)}
          </select>
          {entry?.result !== "good" && entry?.result !== "no_lift" ? <Button size="sm" variant="ghost" disabled={!valid} onClick={() => save("pending")}>Mark submitted</Button> : null}
          {onClear ? <Button size="sm" variant="ghost" disabled={entry?.pending} onClick={onClear}>Clear</Button> : null}
        </div>
      </details> : null}
      {entry?.pending ? <span className="text-[10px] text-muted-foreground">saving</span> : null}
    </div>
  );
}

function RivalRow({
  entry,
  onSave,
}: {
  entry: (n: number) => Entry | null;
  onSave: (n: number, e: { kg: number | null; result: Entry["result"] }) => void;
}) {
  return (
    <div className="mt-1 flex gap-1">
      {[1, 2, 3].map((n) => {
        const e = entry(n);
        return <RivalCell key={n} e={e} onSave={(x) => onSave(n, x)} />;
      })}
    </div>
  );
}

function RivalCell({
  e,
  onSave,
}: {
  e: Entry | null;
  onSave: (x: { kg: number | null; result: Entry["result"] }) => void;
}) {
  const [kg, setKg] = useState(e?.kg != null ? String(e.kg) : "");
  useEffect(() => {
    if (e?.kg != null) setKg(String(e.kg));
  }, [e?.kg]);
  const next = (r: Entry["result"] | null): Entry["result"] =>
    r === "pending" || r == null ? "good" : r === "good" ? "no_lift" : "pending";
  return (
    <div
      className={cn(
        "flex flex-1 items-center gap-1 rounded-lg border px-1",
        e?.result === "good"
          ? "border-success/50"
          : e?.result === "no_lift"
            ? "border-destructive/40"
            : "border-border",
      )}
    >
      <input
        className="h-9 w-full min-w-0 bg-transparent px-1 text-[13px] tabular-nums outline-none"
        inputMode="decimal"
        placeholder="kg"
        value={kg}
        onChange={(x) => setKg(x.target.value)}
        onBlur={() =>
          Number(kg) > 0 &&
          Number(kg) !== e?.kg &&
          onSave({ kg: Number(kg), result: e?.result ?? "pending" })
        }
      />
      <button
        type="button"
        className="h-9 shrink-0 px-1 text-[11px] text-muted-foreground"
        disabled={!(Number(kg) > 0)}
        onClick={() => onSave({ kg: Number(kg), result: next(e?.result ?? null) })}
        aria-label="Change result"
      >
        {e?.result === "good" ? "✓" : e?.result === "no_lift" ? "✗" : "…"}
      </button>
    </div>
  );
}
