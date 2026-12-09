import {describe,it,expect} from "vitest";
import {BASELINE,chartPercent,chartTest,diagnose,snapshotErrors,type LabMetric} from "@/lib/formula-lab";
import {percentOf1RM,estimate1RMWithRpe} from "@/lib/analytics/e1rm";
describe("Formula Lab baseline and isolated drafts",()=>{
  it("matches the existing chart for the full supported range",()=>{
    for(let reps=1;reps<=25;reps++) for(let rpe=3;rpe<=10;rpe+=.5) {
      const actual=chartPercent(BASELINE,reps,rpe), expected=percentOf1RM(reps,10-rpe);
      if(expected==null)expect(actual).toBeNull();else expect(actual).toBeCloseTo(expected,10);
    }
    expect(chartTest(BASELINE,200,5,8,3,8)?.max).toBe(estimate1RMWithRpe(200,5,8));
  });
  it("rejects a malformed chart and invalid fatigue",()=>{
    expect(snapshotErrors({...BASELINE,rpeChart:[1]}).length).toBeGreaterThan(0);
    expect(snapshotErrors({...BASELINE,fatigue:{...BASELINE.fatigue,backoffFatigue:-1}}).length).toBeGreaterThan(0);
    expect(snapshotErrors(BASELINE)).toEqual([]);
  });
  it("separates usage, evidence and directional error",()=>{
    const m:LabMetric={dimension:"exercise",key:"a",label:"Squat",opportunities:30,offered:20,off:5,unavailable:5,logged:15,applied:3,exact:3,in_range:3,heavier:7,lighter:2,effort_samples:12,effort_hits:9,rated_heavier_hits:6,rated_lighter_hits:0,mean_deviation:5};
    expect(diagnose(m).message).toContain("underprediction");
    expect(diagnose({...m,off:20}).message).toContain("disabled");
    expect(diagnose({...m,opportunities:3}).priority).toBe(0);
  });
});
