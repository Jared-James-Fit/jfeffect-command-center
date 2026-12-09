import { describe, expect, it } from "vitest";
import { periodDays, priorCoachingStart, totalCoachingDays, tenureLabel, type CoachingPeriod } from "@/lib/coaching-tenure";
const period = (start_on: string, end_on: string | null): CoachingPeriod => ({ id: start_on, coach_id: "coach", coach_name: "Coach", start_on, end_on, source: "tracked" });
describe("coaching tenure", () => {
  it("stops on pause or transfer and resumes without counting the gap", () => {
    expect(totalCoachingDays([period("2026-01-01","2026-02-01"), period("2026-03-01",null)],"2026-03-11")).toBe(41);
  });
  it("does not double-count a same-day handoff", () => {
    expect(totalCoachingDays([period("2026-01-01","2026-01-15"), period("2026-01-15",null)],"2026-01-21")).toBe(20);
  });
  it("accepts prior calendar duration and clamps leap/end-of-month days", () => {
    expect(priorCoachingStart("2026-03-31",0,1,0)).toBe("2026-02-28");
    expect(priorCoachingStart("2024-02-29",1,0,1)).toBe("2023-02-27");
    expect(priorCoachingStart("2026-01-01",-1,0,0)).toBeNull();
  });
  it("never displays negative days", () => {
    expect(periodDays(period("2026-12-01",null),"2026-11-01")).toBe(0);
    expect(tenureLabel(365 + 60)).toBe("1 yr 2 mo");
  });
});
