/**
 * Meet-Day Mode (pure, tested in competition-handling.test.ts): what matters
 * right now, read from the timeline, the gameplan and what's been logged on the
 * day. One answer for each question a handler asks under pressure: what stage
 * is it, what's next and when, which lift is on, which attempts are coming,
 * which warm-up is next (weight and reps), the rack heights, and what changed.
 */
import type { StoredSchedule, Timeline, TimelineEntry } from "./event-timeline";
import { rackText, type GameplanDoc } from "./gameplan";
import type { Lift } from "./types";

export type MeetStage = "preview" | "before" | "weigh_in" | "between" | Lift | "done";
export const STAGE_WORD: Record<MeetStage, string> = {
  preview: "Live execution hasn’t started",
  before: "Before weigh-in",
  weigh_in: "Weigh-in",
  between: "Between lifts",
  squat: "Squat",
  bench: "Bench",
  deadlift: "Deadlift",
  done: "Finished",
};

export type LoggedAttempt = { lift: Lift; attempt: number; kg: number | null; result: "good" | "no_lift" | "pending" };

export function isMeetExecutionLive(schedule: StoredSchedule, hasAttempts: boolean, today: string, meetDate: string) {
  return !!schedule.liveStartedAt || (hasAttempts || !!schedule.progress?.length) && today >= meetDate;
}

export type MeetDayView = {
  stage: MeetStage;
  current: TimelineEntry | null;
  next: TimelineEntry | null;
  /** minutes until the next entry starts (negative: running late) */
  nextInMinutes: number | null;
  lift: Lift | null;
  attempts: Array<{ attempt: number; kg: number | null; result: "good" | "no_lift" | "pending" | "planned" }>;
  nextWarmup: { key: string; kg: number; reps: number; at: number | null; index: number; of: number } | null;
  rack: string | null;
  /** schedule changes the day's progression made, newest first */
  changes: string[];
};

function liftOf(e: TimelineEntry | null | undefined): Lift | null {
  return e?.lift ?? (e?.group === "squat" || e?.group === "bench" || e?.group === "deadlift" ? e.group : null);
}

export function meetDayView(input: {
  timeline: Timeline;
  plan: GameplanDoc | null;
  now: { date: string; minutes: number };
  logged?: LoggedAttempt[];
  completedWarmups?: string[];
  active?: boolean;
}): MeetDayView {
  const { now } = input;
  const timed = input.timeline.entries.filter((e) => e.at != null);
  const key = (e: TimelineEntry) => `${e.date}|${String(e.at).padStart(5, "0")}`;
  const nowKey = `${now.date}|${String(now.minutes).padStart(5, "0")}`;
  const past = timed.filter((e) => key(e) <= nowKey);
  const future = timed.filter((e) => key(e) > nowKey);
  const logged = input.logged ?? [];

  const active = input.active ?? true;
  const anchors = input.completedWarmups ?? [];
  const lifts = ["squat", "bench", "deadlift"] as const;
  const madeOrMissed = (l: Lift) => logged.filter(x => x.lift === l && x.attempt <= 3 && x.result !== "pending").length;
  const evidence = (l: Lift) => madeOrMissed(l) > 0 || anchors.some(key => key.startsWith(`${l}_`))
    || input.active === undefined && past.some(entry => liftOf(entry) === l);
  const latestLift = active ? [...lifts].reverse().find(evidence) : undefined;
  const lift = latestLift && madeOrMissed(latestLift) < 3 ? latestLift : null;
  const lastPast = past[past.length - 1] ?? null;
  const allDone = lifts.every(l => madeOrMissed(l) >= 3);
  const stage: MeetStage = !active ? "preview" : allDone || anchors.includes("finish") ? "done" : lift
    ?? (latestLift ? "between" : anchors.includes("weigh_in") || input.active === undefined && past.some(entry => entry.kind === "weigh_in") ? "weigh_in" : "before");

  const requiredIndex = lift ? [1, 2, 3].find(n => !logged.some(record => record.lift === lift && record.attempt === n && record.result !== "pending")) : null;
  const nextLift = latestLift && !lift ? lifts[lifts.indexOf(latestLift) + 1] : null;
  const pending = new Set(anchors);
  const next = stage === "done" ? null
    : lift
      ? input.timeline.entries.find(entry => liftOf(entry) === lift && entry.kind === "warmup_set"
          && !pending.has(entry.key) && madeOrMissed(lift) === 0 && (input.active !== undefined || key(entry) >= nowKey))
        ?? input.timeline.entries.find(entry => entry.key === `${lift}_${requiredIndex}`) ?? null
      : nextLift
        ? input.timeline.entries.find(entry => liftOf(entry) === nextLift && entry.kind === "warmup") ?? null
        : future.find(entry => entry.kind !== "warmup_set" && !pending.has(entry.key))
          ?? (stage === "preview" ? input.timeline.entries.find(entry => entry.key === "weigh_in") ?? null : null);
  const nextInMinutes = next && next.date === now.date && next.at != null ? next.at - now.minutes : null;

  const plan = input.plan;
  const attempts = lift
    ? [1, 2, 3].map((n) => {
        const got = logged.find((x) => x.lift === lift && x.attempt === n);
        const planned = plan?.attempts[lift]?.[n === 1 ? "opener" : n === 2 ? "second" : "third"] ?? null;
        return {
          attempt: n,
          kg: got?.kg ?? planned,
          result: (got ? got.result : "planned") as "good" | "no_lift" | "pending" | "planned",
        };
      })
    : [];

  let nextWarmup: MeetDayView["nextWarmup"] = null;
  const wuLift = lift ?? nextLift ?? (stage === "preview" || stage === "before" || stage === "weigh_in" ? "squat" : null);
  if (wuLift && !logged.some((x) => x.lift === wuLift && x.result !== "pending")) {
    const sets = timed.filter((e) => e.kind === "warmup_set" && liftOf(e) === wuLift);
    const idx = sets.findIndex((e) => key(e) >= nowKey);
    const rows = plan?.warmups[wuLift]?.rows ?? [];
    const completed = new Set(input.completedWarmups ?? []);
    const startFrom = input.active === true ? 0 : idx >= 0 ? idx : sets.length ? -1 : 0;
    const lastCompleted = rows.reduce((last, _, index) => completed.has(`${wuLift}_wu_${index + 1}`) ? index : last, -1);
    const i = lastCompleted >= 0 ? lastCompleted + 1 : startFrom;
    if (i >= 0 && rows[i]) nextWarmup = {
      key: `${wuLift}_wu_${i + 1}`, kg: rows[i].kg, reps: rows[i].reps,
      at: sets.find(set => set.key === `${wuLift}_wu_${i + 1}`)?.at ?? null,
      index: i + 1, of: rows.length,
    };
  }
  const rackLift = lift ?? wuLift;
  const rack = rackLift && rackLift !== "deadlift" ? rackText(plan?.equipment.racks[rackLift]) || null : null;
  const sh = input.timeline.shift;
  const changes =
    sh != null && Math.abs(sh) >= 5
      ? [`Running about ${Math.abs(sh)} minutes ${sh > 0 ? "behind" : "ahead of"} the estimate; later times moved`]
      : [];
  const conflicts = input.timeline.entries
    .filter((e) => e.conflict)
    .map((e) => `${e.label}: the estimate now differs from the confirmed time`);
  return {
    stage,
    current: active ? lastPast : null,
    next,
    nextInMinutes,
    lift,
    attempts,
    nextWarmup,
    rack,
    changes: [...conflicts, ...changes],
  };
}
