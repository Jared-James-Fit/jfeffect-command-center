/**
 * The coach's Week / Month calendar on a client's page shows the workouts the
 * athlete logged themselves (Dec 12 2026: a member's logged workouts read as an
 * empty calendar of rest days), not the at-home backup sessions that stand in
 * for a program day, and the program list / bulk moves stay the program's.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@tanstack/react-start", () => {
  const chain: any = { middleware: () => chain, inputValidator: () => chain, handler: (fn: any) => fn };
  return { createServerFn: () => chain };
});

import { loadScheduleDays } from "@/lib/schedule-bulk.functions";

function fakeSupabase(tables: Record<string, any[]>) {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const q: any = {
        select: () => q,
        order: () => q,
        eq: (col: string, val: any) => { rows = rows.filter((r) => (r[col] ?? false) === val); return q; },
        in: (col: string, vals: any[]) => { rows = rows.filter((r) => vals.includes(r[col])); return q; },
        then: (res: any, rej: any) => Promise.resolve({ data: rows, error: null }).then(res, rej),
      };
      return q;
    },
  };
}

describe("coach calendar: logged workouts", () => {
  const sb = fakeSupabase({
    pl_weeks: [{ id: "w", block_id: "sessions", week_index: 1 }],
    pl_days: [
      { id: "logged", week_id: "w", archived: false, scheduled_date: "2026-12-08" },
      { id: "backup", week_id: "w", archived: false, at_home_backup_session_key: "k1", scheduled_date: "2026-12-09" },
      { id: "removed", week_id: "w", archived: false, deleted_at: "2026-12-10T00:00:00Z" },
      { id: "archived", week_id: "w", archived: true },
    ],
    pl_day_completions: [
      { id: "c1", day_id: "logged", completed_at: "2026-12-08T18:00:00Z" },
      { id: "c2", day_id: "backup", completed_at: "2026-12-09T18:00:00Z" },
    ],
    pl_scheduled_workouts: [{ id: "s1", client_id: "john", source_day_id: "logged", scheduled_date: "2026-12-08" }],
  });

  it("keeps only the workouts they logged, with their completions", async () => {
    const out = await loadScheduleDays(sb, "john", [{ id: "sessions" }], true);
    expect(out.days.map((d: any) => d.id)).toEqual(["logged"]);
    expect(out.completions.map((c: any) => c.id)).toEqual(["c1"]);
    expect(out.scheduledInstances.map((s: any) => s.id)).toEqual(["s1"]);
  });

  it("is merged into the calendar only", () => {
    const fn = readFileSync("src/lib/schedule-bulk.functions.ts", "utf8");
    expect(fn).toContain("loadScheduleDays(supabase, data.clientId, sessionBlocks, true)");
    expect(fn).toContain("return { client, ...program, logged };");
    const shell = readFileSync("src/components/schedule/ScheduleManagerShell.tsx", "utf8");
    expect(shell).toContain("days={cal.days}");
    expect(shell).toContain("completions={cal.completions}");
    expect(shell).toContain("<WeeklyScheduleEditor days={days} weeks={weeks}");
  });
});
