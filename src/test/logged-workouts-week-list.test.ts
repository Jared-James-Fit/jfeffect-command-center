import { describe, expect, it, vi } from "vitest";
import { buildWorkoutDateMap } from "@/lib/workout-calendar";
import { buildWeekSplit, inWeekSplit } from "@/lib/workouts/week-split";
import { AT_HOME_BACKUP_SESSIONS_KEY } from "@/lib/at-home-backup";

// A member who logs his own workouts (no coach program), Dec 7–11 2026, read
// from the live database on Dec 12: one "Logged workouts" block, 15 workouts,
// 12 finished. In an admin's POV the Workouts list showed Rest Day all week
// while the strip showed them. This runs the page's own read, date map and
// list against that data.
const CLIENT = "client-logs-own";
const DAYS: Array<[string, string, boolean]> = [
  ["d01", "2026-12-07", false], ["d02", "2026-12-07", true], ["d03", "2026-12-07", true], ["d04", "2026-12-07", true],
  ["d05", "2026-12-08", true], ["d06", "2026-12-08", false], ["d07", "2026-12-08", true], ["d08", "2026-12-08", true],
  ["d09", "2026-12-09", false],
  ["d10", "2026-12-11", true], ["d11", "2026-12-11", true], ["d12", "2026-12-11", true], ["d13", "2026-12-11", true],
  ["d14", "2026-12-11", true], ["d15", "2026-12-11", true],
];

type Row = Record<string, any>;
const db: Record<string, Row[]> = {
  pl_blocks: [{ id: "logged", client_id: CLIENT, client_visible: true, status: "Active", name: "Logged workouts", sort_order: 0, created_at: "2026-12-07", source_template_block_key: AT_HOME_BACKUP_SESSIONS_KEY }],
  pl_weeks: [{ id: "w1", block_id: "logged", week_index: 1 }],
  pl_days: DAYS.map(([id, date]) => ({ id, week_id: "w1", day_index: 1, title: "Workout", scheduled_date: date, archived: false, deleted_at: null, at_home_backup_session_key: null })),
  pl_exercise_rows: [],
  pl_row_results: [],
  pl_scheduled_workouts: DAYS.map(([id, date]) => ({ id: `s-${id}`, client_id: CLIENT, source_day_id: id, scheduled_date: date, scheduled_time: null, order_index: 0, schedule_source: "logged", note: null, created_at: `${date}T12:00:00Z` })),
  pl_day_completions: DAYS.filter(([, , done]) => done).map(([id, date]) => ({ id: `c-${id}`, day_id: id, client_id: CLIENT, completed_at: `${date}T20:00:00Z`, in_progress_at: `${date}T19:00:00Z`, started_at: `${date}T19:00:00Z`, scheduled_workout_id: `s-${id}`, logging_percentage: 100 })),
  pl_workout_feedback: [],
};

function builder(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let range: [number, number] | null = null;
  let nested = false;
  const b: any = {
    select: (cols: string) => { if (cols.includes("pl_weeks(")) nested = true; return b; },
    eq: (col: string, v: any) => { if (!col.includes(".")) filters.push((r) => r[col] === v); return b; },
    neq: (col: string, v: any) => { filters.push((r) => r[col] !== v); return b; },
    in: (col: string, vs: any[]) => { const set = new Set(vs); filters.push((r) => set.has(r[col])); return b; },
    is: () => b, not: () => b, order: () => b, limit: () => b,
    range: (f: number, t: number) => { range = [f, t]; return b; },
    then: (res: any, rej: any) => {
      let rows = (db[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (nested) rows = rows.map((blk) => ({ ...blk, pl_weeks: db.pl_weeks.filter((w) => w.block_id === blk.id).map((w) => ({ ...w, pl_days: db.pl_days.filter((d) => d.week_id === w.id).map((d) => ({ ...d, pl_exercise_rows: [] })) })) }));
      if (range) rows = rows.slice(range[0], range[1] + 1);
      return Promise.resolve({ data: rows, error: null }).then(res, rej);
    },
  };
  return b;
}
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (t: string) => builder(t) } }));

describe("a member's self-logged workouts on the Workouts list", () => {
  it("each day lists its workouts, finished ones done, none of them a rest day", async () => {
    const { getClientWorkouts } = await import("@/lib/pl-programs");
    const items = (await getClientWorkouts(CLIENT, { includeAtHomeBackupSessions: true }) as any[]).filter((it) => it.day?.id);
    expect(items).toHaveLength(15);
    const byDate = buildWorkoutDateMap(items, null);
    const week = buildWeekSplit({
      weekStart: new Date(2026, 11, 7),
      byDate,
      today: new Date(2026, 11, 12),
      now: new Date(2026, 11, 12, 9, 0),
      include: inWeekSplit,
    });
    const perDay = week.rows.map((r) => [r.iso, r.entries.length, r.entries.filter((e) => e.done).length]);
    expect(perDay).toEqual([
      ["2026-12-07", 4, 3], ["2026-12-08", 4, 3], ["2026-12-09", 1, 0], ["2026-12-10", 0, 0],
      ["2026-12-11", 6, 6], ["2026-12-12", 0, 0], ["2026-12-13", 0, 0],
    ]);
    expect(week.done).toBe(12);
  });
});
