/**
 * A workout an athlete logs themselves for an earlier day counts on that day
 * in their analytics (Dec 12 2026: Dec 7 and 8 back-filled on Dec 10 read as
 * Dec 10, so the coach's "Days trained" said 2 for 3). Program workouts keep
 * the time the set was done.
 */
import { describe, expect, it } from "vitest";
import { resultTrainingDate } from "@/lib/pl-programs";

const local = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const sessions = { source_template_block_key: "at_home_backup_sessions_v1" };
const set = (scheduled: string | null, block: any, key: string | null = null) => ({
  completed_at: "2026-12-10T20:27:40.010+00:00",
  pl_exercise_rows: { pl_days: { scheduled_date: scheduled, at_home_backup_session_key: key, pl_weeks: { pl_blocks: block } } },
});

describe("when a set was trained", () => {
  it("puts a back-logged workout's sets on its own day, at the time they were entered", () => {
    const at = resultTrainingDate(set("2026-12-07", sessions));
    expect(local(at)).toBe("2026-12-07");
    const entered = new Date("2026-12-10T20:27:40.010Z");
    expect(new Date(at).getHours()).toBe(entered.getHours());
    expect(new Date(at).getMinutes()).toBe(entered.getMinutes());
  });
  it("leaves a logged workout done on its day alone", () => {
    const r = set(local("2026-12-10T20:27:40.010Z"), sessions);
    expect(resultTrainingDate(r)).toBe(r.completed_at);
  });
  it("leaves program workouts and at-home backups on the time the set was done", () => {
    expect(resultTrainingDate(set("2026-12-07", { source_template_block_key: null }))).toBe("2026-12-10T20:27:40.010+00:00");
    expect(resultTrainingDate(set("2026-12-07", sessions, "backup-1"))).toBe("2026-12-10T20:27:40.010+00:00");
    expect(resultTrainingDate(set(null, sessions))).toBe("2026-12-10T20:27:40.010+00:00");
    expect(resultTrainingDate({ completed_at: "2026-12-10T20:27:40Z" })).toBe("2026-12-10T20:27:40Z");
  });
});
