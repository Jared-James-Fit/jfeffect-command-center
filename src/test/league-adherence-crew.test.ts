import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { leagueRulesFor } from "@/lib/league-points";
import { heroState, adherenceTarget } from "@/lib/league-boost";
import { pointsBySource } from "@/lib/league-insights";

describe("expanded league rules", () => {
  it("does not advertise new awards until the database activation month", () => {
    const start = "2027-01-01";
    expect(leagueRulesFor("2026-12-01",start,start).some(r => r.key === "cardio")).toBe(false);
    expect(leagueRulesFor("2027-01-01",start,null).some(r => r.key === "crew_like")).toBe(false);
    const rules = Object.fromEntries(leagueRulesFor(start,start,start).map(r => [r.key,r.points]));
    expect(rules).toMatchObject({workout:10,logging:5,cardio:15,crew_like:1,crew_comment:3,community:15});
  });
  it("uses exact 90% thresholds and doesn't call the logging match unlocked prematurely", () => {
    expect(adherenceTarget(12)).toBe(11);
    const row = {boost_status:"ready" as const,needed_workouts:0,month_start:"2027-01-01",adherence_starts:"2027-01-01",eligible_workouts:12};
    expect(heroState({...row,eligible_fully_logged:10}).headline).toBe("Workout match unlocked");
    expect(heroState({...row,eligible_fully_logged:11}).headline).toBe("Both matches unlocked");
  });
  it("counts cardio once and keeps Crew engagement in the community total", () => {
    const points = pointsBySource({workout_points:120,logging_points:60,bodyweight_points:50,improvement_points:10,
      match_points:120,community_points:60,cardio_points:15});
    expect(points.cardio).toBe(15);
    expect(points.community).toBe(60);
    expect(Object.values(points).reduce((a,b)=>a+b,0)).toBe(435);
  });
  it("requires a frozen prescribed cardio week, caps engagement, and archives closed awards", () => {
    const sql = readFileSync("supabase/migrations/20271216090000_performance_league_adherence_crew.sql","utf8");
    expect(sql).toContain("sum(c.done)*10>=sum(c.expected)*9");
    expect(sql).toContain("<=CASE w.kind WHEN 'crew_like' THEN 15 ELSE 5 END");
    expect(sql).toContain("a.source_key=p.id::text AND a.league_month<b.month_start");
    expect(sql).toContain("pc.person_id<>p.author_id");
    expect(sql).toContain("league_adherence_award_archive");
    expect(sql).toContain("t.logging_match_qualified");
    expect(sql).toContain("s.projected_match");
  });
});
