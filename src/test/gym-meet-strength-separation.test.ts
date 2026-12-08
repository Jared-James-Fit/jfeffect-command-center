import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { normalizeAllRow } from "@/lib/strength-board";
import { glOf, splitOf } from "@/lib/strength-split";
const migration = readFileSync(new URL("../../supabase/migrations/20271208090100_separate_gym_and_meet_strength.sql", import.meta.url), "utf8");
describe("Separate gym and meet leaderboards", () => {
  it("ranks gym-only data, builds estimates from eligible rep sets, and keeps meet RPC untouched", () => {
    expect(migration).toContain("get_strength_board_gym");
    expect(migration).not.toContain("strength_board_meet_lifts()");
    expect(migration).toContain("where v.reps between 1 and 10");
    expect(migration).toContain("sum(b.e1rm_kg)");
    expect(migration).toContain("public.league_in_audience(s.client_id, _audience)");
    expect(migration).toContain("revoke all on function");
  });
  it("marks gym estimates and never gives them official GL", () => {
    const row = normalizeAllRow({person:"c:sample",client_id:"sample",source:"training",lift:"total",kg:390,bw_kg:80,sex:"male",squat_kg:130,bench_kg:100,deadlift_kg:160,squat_reps:5,bench_reps:3,deadlift_reps:4,gym_details:[]});
    expect(row.estimated_total).toBe(true);
    expect(splitOf(row)?.total).toBe(390);
    expect(splitOf(row)?.singles).toBe(false);
    expect(glOf(row)).toBeNull();
  });
});
