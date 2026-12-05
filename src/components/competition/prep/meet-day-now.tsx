import { targetLabel, type CompetitionTarget } from "@/lib/competition/record-opportunities";
/**
 * Meet-Day Mode's "now" panel (Nov 26 2026): what matters this minute, read
 * from the timeline, the approved gameplan and what's been logged
 * (`meetDayView`): the stage, the next thing and when, the lift that's on with
 * its attempts, the next warm-up's weight and reps, the rack heights, and what
 * changed. The same panel for the coach (who can mark when a flight actually
 * started, so the later times move) and the athlete (read-only). It reads the
 * meet the athlete's way (`getMyMeetFn`), which their phone keeps for the
 * venue, and refreshes every half minute.
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { getMyMeetFn } from "@/lib/competition/handling.functions";
import { clock, hhmm, nowInZone, readSchedule } from "@/lib/competition/event-timeline";
import { isMeetExecutionLive, meetDayView, STAGE_WORD, type LoggedAttempt } from "@/lib/competition/meet-day-mode";
import { readGameplan } from "@/lib/competition/gameplan";
import { cn } from "@/lib/utils";
import { PrepReferences } from "./prep-references";

export const myMeetKey = (competitionId: string, clientId: string | null) => ["my-meet", competitionId, clientId] as const;

const LIFT_WORD = { squat: "Squat", bench: "Bench", deadlift: "Deadlift" } as const;

/** The approved plan's cues for the lift that's on (their coach's, from uploaded information). */
function cuesFor(data: any, lift: "squat" | "bench" | "deadlift"): string[] {
  const plan = data?.plan?.doc ? readGameplan(data.plan.doc) : null;
  return plan?.cues?.[lift] ?? [];
}

export function MeetDayNow({
  competitionId,
  clientId,
  who,
  logged: extraLogged,
  live,
  busy,
  onProgress,
  onTask,
  executionVersionId,
}: {
  competitionId: string;
  clientId: string | null;
  who: "coach" | "athlete";
  executionVersionId?: string;
  /** attempts logged on this phone and not on the server yet */
  logged?: LoggedAttempt[];
  live?: boolean;
  busy?: boolean;
  onProgress?: (anchor: string, at: string | null) => void;
  onTask?: (key: "md_weighed_in" | "md_handed_in" | "md_ate" | "md_warmup_room", done: boolean) => void;
}) {
  const read = useServerFn(getMyMeetFn);
  const q = useQuery({
    queryKey: who === "coach" ? [...myMeetKey(competitionId, clientId), "execution", executionVersionId ?? null] : myMeetKey(competitionId, clientId),
    queryFn: () => read({ data: { competitionId, clientId, readOnly: true, coachExecution: who === "coach", executionVersionId } }),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setTick((x) => x + 1), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const data = q.data as any;
  const view = useMemo(() => {
    if (!data) return null;
    const server: LoggedAttempt[] = ((data.meetLog ?? []) as any[]).map((r) => ({
      lift: r.lift,
      attempt: r.attempt,
      kg: r.kg != null ? Number(r.kg) : null,
      result: r.result,
    }));
    const byKey = new Map<string, LoggedAttempt>();
    for (const r of [...server, ...(extraLogged ?? [])]) byKey.set(`${r.lift}|${r.attempt}`, r);
    const schedule = readSchedule(data.competition?.schedule);
    const now = nowInZone(data.tz);
    return meetDayView({
      timeline: data.timeline,
      plan: data.plan?.doc ? readGameplan(data.plan.doc) : null,
      now,
      logged: [...byKey.values()],
      completedWarmups: schedule.progress?.map(row => row.anchor),
      active: live ?? isMeetExecutionLive(schedule, !!byKey.size, now.date, data.competition.meet_date),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, extraLogged, tick, live]);

  if (!data || !view) return null;
  const nextIn = view.nextInMinutes;
  const schedule = readSchedule(data.competition?.schedule);
  const mark = (anchor: string) => onProgress?.(anchor, hhmm(nowInZone(data.tz).minutes));
  const essentials = (data.readiness?.outstanding ?? []).filter((item: { priority: string; due: string }) => item.priority === "critical" && item.due <= data.today);
  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4" data-meet-day-now>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-[12px] font-medium uppercase tracking-wide text-muted-foreground">Now</p>
        <p className="text-[12px] text-muted-foreground">{clock(nowInZone(data.tz).minutes)}</p>
      </div>
      <p className="text-base font-semibold leading-tight" data-meet-stage={view.stage}>
        {STAGE_WORD[view.stage]}
      </p>
      {view.next ? (
        <p className="text-[15px]" data-meet-next>
          Next: <span className="font-medium">{view.next.label}</span>
          {view.next.at != null ? ` at ${clock(view.next.at)}` : ""}
          {nextIn != null ? (
            <span className={cn("text-muted-foreground", nextIn < 0 && "text-warning")}>
              {" "}
              · {nextIn >= 0 ? `in ${nextIn} min` : `${-nextIn} min late`}
            </span>
          ) : null}
          {view.next.status !== "confirmed" ? <span className="text-[12px] text-muted-foreground"> (est.)</span> : null}
        </p>
      ) : null}

      {view.nextWarmup ? (
        <div className="rounded-xl bg-muted/50 p-3" data-next-warmup>
          <p className="text-[12px] text-muted-foreground">
            Next warm-up · {view.nextWarmup.index} of {view.nextWarmup.of}
            {view.nextWarmup.at != null ? ` · ~${clock(view.nextWarmup.at)}` : ""}
          </p>
          <p className="text-lg font-semibold leading-tight tabular-nums">
            {view.nextWarmup.kg} kg × {view.nextWarmup.reps}
          </p>
          {live && onProgress ? <Button className="mt-1" size="sm" variant="outline" disabled={busy} onClick={() => mark(view.nextWarmup!.key)}>Mark warm-up done</Button> : null}
        </div>
      ) : null}

      {view.lift && who === "athlete" ? (
        <div data-meet-attempts>
          <p className="mb-1 text-[12.5px] text-muted-foreground">{LIFT_WORD[view.lift]} attempts</p>
          <div className="grid grid-cols-3 gap-2">
            {view.attempts.map((a) => (
              <div
                key={a.attempt}
                className={cn(
                  "rounded-xl border p-2 text-center",
                  a.result === "good" ? "border-success/50" : a.result === "no_lift" ? "border-destructive/50" : "border-border",
                )}
              >
                <p className="text-[11px] text-muted-foreground">{a.attempt === 1 ? "Opener" : a.attempt === 2 ? "2nd" : "3rd"}</p>
                <p className="text-[18px] font-semibold tabular-nums">{a.kg ?? "–"}</p>
                <p className={cn("text-[11px]", a.result === "good" ? "text-success" : a.result === "no_lift" ? "text-destructive" : "text-muted-foreground")}>
                  {a.result === "good" ? "Good" : a.result === "no_lift" ? "No lift" : a.result === "pending" ? "Pending" : "Planned"}
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {view.rack ? (
        <p className="text-[14px]" data-meet-rack>
          <span className="text-muted-foreground">Rack: </span>
          {view.rack}
        </p>
      ) : null}
      {view.lift && cuesFor(data, view.lift).length ? (
        <p className="text-[14px]" data-meet-cues>
          <span className="text-muted-foreground">Cues: </span>
          <span className="block space-y-1">{cuesFor(data, view.lift).map((cue,i)=><span className="block" key={i}>· {cue}</span>)}</span>
        </p>
      ) : null}
      {who === "coach" && view.lift && data.executionContext ? (() => {
        const { feedback, targets } = data.executionContext;
        const lift = view.lift!;
        const related = (feedback?.items ?? []).filter((item: { key: string }) => item.key.startsWith(`${lift}.`));
        const relevant = (targets as CompetitionTarget[]).filter(target => target.lift === lift || target.lift === "total");
        if (!related.length && !relevant.length) return null;
        return <details className="text-sm" data-meet-lift-context>
          <summary className="cursor-pointer text-muted-foreground">{LIFT_WORD[lift]} feedback and targets</summary>
          <ul className="mt-1 space-y-1">
            {related.map((item: { key: string; label: string; requested: string | null; note: string | null }) =>
              <li key={item.key}>{item.label} · Athlete suggestion{item.requested ? ` · ${item.requested}` : ""}{item.note ? ` · ${item.note}` : ""}</li>)}
            {relevant.map(target => <li key={target.id}>{targetLabel(target)}</li>)}
          </ul>
        </details>;
      })() : null}
      {who === "coach" && live && <details><summary className="cursor-pointer text-sm text-muted-foreground">Lift references</summary><PrepReferences key={competitionId} competitionId={competitionId} /></details>}
      {!live && who === "coach" && essentials.length ? (
        <details className="text-sm">
          <summary className="cursor-pointer">{essentials.length} essentials due</summary>
          <ul className="mt-1 list-inside list-disc">{essentials.map((item: { key: string; label: string }) => <li key={item.key}>{item.label}</li>)}</ul>
        </details>
      ) : null}
      {view.changes.length ? (
        <ul className="space-y-0.5 text-[13px] text-warning" data-meet-changes>
          {view.changes.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      ) : null}

      {live && onProgress ? (
        <div className="flex flex-wrap gap-1.5 border-t border-border pt-2" data-meet-progress>
          <span className="w-full text-[12px] text-muted-foreground">Mark what just started (later times move with it)</span>
          {view.stage === "before" || view.stage === "weigh_in" ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => mark("weigh_in")}>
              Weigh-in started
            </Button>
          ) : null}
          {(["squat", "bench", "deadlift"] as const).map((l) =>
            view.lift === l || (!view.lift && (view.next?.lift ?? "squat") === l) || (view.lift === "squat" && l === "bench") || (view.lift === "bench" && l === "deadlift") ? (
              <Button key={l} size="sm" variant="outline" disabled={busy} onClick={() => mark(`${l}_flight`)}>
                {LIFT_WORD[l]} flight started
              </Button>
            ) : null,
          )}
          <details className="w-full text-sm">
            <summary className="cursor-pointer text-muted-foreground">Timing and meet-day tasks</summary>
            {(schedule.progress ?? []).map(event => (
              <label key={event.anchor} className="flex flex-wrap items-center gap-2 py-1">
                <span className="flex-1">{event.anchor.replaceAll("_", " ")}</span>
                <input type="time" key={event.at} defaultValue={event.at} disabled={busy} onBlur={change => {
                  if (change.target.value && change.target.value !== event.at) onProgress(event.anchor, change.target.value);
                }} />
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => onProgress(event.anchor, null)}>Clear timing</Button>
              </label>
            ))}
            {(["md_weighed_in", "md_handed_in", "md_ate", "md_warmup_room"] as const).map(key => {
              const item = (data.checklist ?? []).find((row: { key: string }) => row.key === key);
              return item ? <label key={key} className="flex items-center gap-2 py-1"><input type="checkbox" checked={item.state === "done"} disabled={busy}
                onChange={event => onTask?.(key, event.target.checked)} />{item.label}</label> : null;
            })}
          </details>
        </div>
      ) : null}
    </section>
  );
}
