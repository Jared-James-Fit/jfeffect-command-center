/** Formula Lab: immutable baseline metadata, isolated draft calculator and outcome diagnostics.
 * Changing a draft NEVER changes the production engine. Production release requires
 * integrating and validating the candidate in load-suggestion.ts and analytics/e1rm.ts.
 * Update the engine revision whenever those algorithms change.
 */
export const FORMULA_ENGINE_VERSION = "rpe-load-2026-12-08";
export const BASELINE = {
  "schema": 1,
  "engine": "rpe-load-2026-12-08",
  "fallback": "epley",
  "rpeChart": [
    1,
    0.955,
    0.922,
    0.892,
    0.863,
    0.837,
    0.811,
    0.786,
    0.762,
    0.739,
    0.707,
    0.68
  ],
  "history": {
    "windowDays": 56,
    "maxSessions": 8,
    "minSessions": 2,
    "minSpanDays": 6,
    "earlyMaxDays": 28,
    "earlySpread": 0.08,
    "historySpread": 0.05,
    "todaySpread": 0.035,
    "historyAlpha": 0.5,
    "todayAlpha": 0.8
  },
  "competition": {
    "alpha": 0.85,
    "halfLifeDays": 3,
    "repKernel": 0.5,
    "rpeKernel": 0.5
  },
  "other": {
    "alpha": 0.3,
    "halfLifeDays": 2,
    "repKernel": 1,
    "rpeKernel": 1
  },
  "fatigue": {
    "setFatigue": 0.035,
    "backoffFatigue": 0.06,
    "dayFactorMax": 0.08,
    "dayFactorTrustSame": 0.8,
    "dayFactorTrustFamily": 0.5
  },
  "effort": {
    "minRpe": 3,
    "maxSetReps": 30,
    "maxEffectiveReps": 30,
    "maxEasierCredit": 2,
    "easierBand": 1.5,
    "bodyweightExponent": 0.67,
    "bodyweightMaxRatioShift": 0.12
  },
  "warmup": {
    "defaultRpe": 7,
    "maxReps": 8,
    "spreadPerRir": 0.035,
    "unreadableRpe": 5,
    "companionGap": 0.075,
    "nudgeDown": -0.06,
    "nudgeUp": 0.03,
    "nudgeWeight": 0.5,
    "trustFromRpe": 7,
    "trustFullRpe": 8,
    "hardMaxUp": 0.075,
    "relevantFrom": 0.6,
    "relevantFull": 0.75,
    "coldStartFactor": 0.96,
    "coldStartSpread": 0.08,
    "coldStartMaxRatio": 1.25
  },
  "progression": {
    "maxDays": 28,
    "maxJump": 0.25,
    "effortSlack": 0.5,
    "pickRangeMaxLoads": 7,
    "audiblePercent": 0.025
  }
};
export type FormulaSnapshot = typeof BASELINE;
export const SECTIONS = ["history","competition","other","fatigue","effort","warmup","progression"] as const;
export const SOURCE_FILES = ["src/lib/analytics/e1rm.ts","src/lib/load-suggestion.ts","src/lib/exercise-blocks.ts","src/lib/workouts/card-suggestion.ts"];
export function snapshotErrors(s: FormulaSnapshot): string[] {
  const errors: string[] = [];
  if (!Array.isArray(s.rpeChart) || s.rpeChart.length !== 12 || s.rpeChart[0] !== 1 ||
    s.rpeChart.some((v,i,a)=>!Number.isFinite(v)||v<=0||v>1||(i>0&&v>=a[i-1]))) errors.push("RPE chart must start at 1 and contain 12 strictly decreasing positive fractions.");
  if (!["epley","brzycki"].includes(s.fallback)) errors.push("Choose a supported fallback.");
  for (const section of SECTIONS) {
    for (const key of Object.keys(BASELINE[section])) {
      const value = (s[section] as Record<string,number>)?.[key];
      if (!Number.isFinite(value)) errors.push(section+"."+key+" must be finite.");
    }
  }
  if (s.effort.minRpe<1 || s.effort.minRpe>10 || s.effort.maxEffectiveReps<12 || s.effort.maxEffectiveReps>60) errors.push("Invalid effort bounds.");
  for (const value of [s.fatigue.setFatigue,s.fatigue.backoffFatigue,s.fatigue.dayFactorMax,s.history.historySpread,s.history.todaySpread]) if(value<0||value>=.5) errors.push("Fatigue and spread must be between 0 and 0.5.");
  return errors;
}
export function chartPercent(s: FormulaSnapshot, reps:number, rpe:number):number|null {
  if(!Number.isFinite(reps)||!Number.isFinite(rpe)||reps<1||rpe<1||rpe>10) return null;
  const e=reps+10-rpe, a=s.rpeChart;
  if(e<1||e>s.effort.maxEffectiveReps) return null;
  if(e<=a.length){const l=Math.floor(e),h=Math.ceil(e);return a[l-1]+(a[h-1]-a[l-1])*(e-l);}
  return a[a.length-1]*(1+a.length/30)/(1+e/30);
}
export function chartTest(s:FormulaSnapshot,load:number,reps:number,rpe:number|null,targetReps:number,targetRpe:number) {
  if(snapshotErrors(s).length||!Number.isFinite(load)||load<=0||!Number.isInteger(reps)||reps<1)return null;
  const p=rpe==null?null:chartPercent(s,reps,rpe);
  const max=rpe!=null?(p?load/p:0):reps===1?load:s.fallback==="brzycki"?(reps<37?load*36/(37-reps):0):load*(1+reps/30);
  const target=chartPercent(s,targetReps,targetRpe);
  return max>0&&target?{max:Math.round(max*10)/10,target:Math.round(max*target*10)/10}:null;
}
export type LabMetric = { dimension:string; key:string; label:string; user_id?:string|null; exercise_key?:string|null; engine_version?:string|null; opportunities:number; offered:number; off:number; unavailable:number; logged:number; applied:number; exact:number; in_range:number; heavier:number; lighter:number; effort_samples:number; effort_hits:number; rated_heavier_hits:number; rated_lighter_hits:number; mean_deviation:number|null };
export function diagnose(m:LabMetric):{priority:number;message:string} {
  if(m.opportunities<10)return {priority:0,message:"Not enough observed opportunities (need at least 10)."};
  if(m.off/m.opportunities>=.5)return {priority:2,message:"Suggestions often disabled. Investigate discoverability or preference, not formula accuracy."};
  if(m.unavailable/m.opportunities>=.4)return {priority:2,message:"Often no recommendation. Investigate history coverage and exercise matching."};
  if(m.logged<10)return {priority:0,message:"Not enough paired outcomes to assess load accuracy."};
  if(m.rated_heavier_hits>=5&&m.rated_heavier_hits/m.logged>=.3)return {priority:4,message:"Potential underprediction: repeatedly went heavier while hitting target effort. Test a more responsive model."};
  if(m.rated_lighter_hits>=5&&m.rated_lighter_hits/m.logged>=.3)return {priority:4,message:"Potential overprediction: repeatedly went lighter while hitting target effort. Review fatigue and load calibration."};
  if(m.effort_samples>=10&&m.effort_hits/m.effort_samples<.6)return {priority:3,message:"Low logged RPE agreement. Review effort calibration, rating quality and prescription context."};
  if((m.exact+m.in_range)/m.logged<.5)return {priority:2,message:"Many loads outside the range. Check rounding, equipment, exercise context and RPE before changing formulas."};
  return {priority:0,message:"No strong recurring issue detected."};
}
