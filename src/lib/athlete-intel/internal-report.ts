import { classifyExercise, unitOf } from "./classify";
import { toKg, type AttemptPlanData, type Lift, type RawFact, type WarmupData } from "./types";

const liftName = /\b(?:squat|bench(?: press)?|deadlift)\b/i;
const GOAL = /\b(?:qualif\w*|record (?:goal|attempt)|primary (?:goal|objective)|secondary (?:goal|objective)|target total|placing goal|goals?\s+(?:provs|provincials?|bench\b))\b/i;
const DIRECTION = /^(?:(?:head|primary|external)\s+)?coach(?:'s)?\s+(?:instructions?|direction|recommendations?|decision criteria)\s*[:–-]/i;
const ATTEMPT = /\b(opener|opening|first|second|third)\b(?:\s+attempt)?\s*[:=–-]?\s*(\d{2,3}(?:[.,]\d+)?)(?:\s*(kg|lbs?))?/gi;
const WARM = /(\d{1,3}(?:[.,]\d+)?)\s*(kg|lbs?)?\s*[×x]\s*(\d{1,2})(?:\s*(?:at|with)\s*(\d{1,3})\s*min(?:utes?)?\s*(?:before)?)?/gi;
const boundedKg = (value: string, unit: "kg" | "lb") => {
  const kg = toKg(Number(value.replace(",", ".")), unit);
  return kg > 0 && kg <= 600 ? kg : null;
};

/** Copy explicit, meet-scoped goals and weights. Historical results and projections keep their own readers. */
export function readInternalMeetReport(text: string): RawFact[] {
  const out: RawFact[] = [];
  const planned = new Map<Lift, { data: AttemptPlanData; quote: string[] }>();
  let lift: Lift | null = null;
  let writtenUnit = unitOf(text.slice(0, 4000));
  let planSection = false;
  for (const raw of text.split(/\r?\n/).slice(0, 2000)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line || line.length > 450) continue;
    const named = liftName.exec(line)?.[0];
    if (named) lift = classifyExercise(named).lift;
    if (/\b(?:historical|past (?:meet|results)|competition history|actual results|training log)\b/i.test(line)) planSection = false;
    if (/\b(?:projected|upcoming|planned|proposed|recommended)\b.*\b(?:attempts?|openers?|strategy)\b|\b(?:gameplan|meet strategy|attempt selection|openers|attempt plan)\b/i.test(line)) planSection = true;
    const localUnit = unitOf(line);
    if (localUnit && /^\s*(?:all\s+)?(?:weights?|loads?|units?)\b/i.test(line)) writtenUnit = localUnit;
    const base = { date: null, quote: line, location: "PDF text", confidence: "high" as const, scope: "meet" as const };
    if (DIRECTION.test(line) || GOAL.test(line) && /\d|primary|secondary/i.test(line)) {
      out.push({ ...base, kind: "instruction", lift, data: { text: line } });
      if (!/\b(?:opener|warm[- ]?ups?)\b/i.test(line)) continue;
    }
    if (!lift || !planSection && !/\bwarm[- ]?ups?\b/i.test(line)) continue;
    if (/\bwarm[- ]?ups?\b/i.test(line)) {
      const rows: WarmupData["rows"] = [];
      for (const match of line.matchAll(WARM)) {
        const unit = unitOf(match[2] ?? "") ?? localUnit ?? writtenUnit;
        if (!unit) continue;
        const kg = boundedKg(match[1], unit);
        const reps = Number(match[3]);
        if (kg && reps > 0 && reps <= 20) rows.push({ kg, pct: null, reps, ...(match[4] ? { minutesBefore: Number(match[4]) } : {}) });
      }
      if (rows.length >= 2) out.push({ ...base, kind: "warmup", lift, data: { rows } });
      continue;
    }
    if (!planSection) continue;
    for (const match of line.matchAll(ATTEMPT)) {
      const unit = unitOf(match[3] ?? "") ?? localUnit ?? writtenUnit;
      const kg = unit ? boundedKg(match[2], unit) : null;
      if (!kg) continue;
      const current = planned.get(lift) ?? { data: { opener: null, second: null, third: null }, quote: [] };
      const label = match[1].toLowerCase();
      const key = label === "second" || label === "third" ? label : "opener";
      if (current.data[key] == null) {
        current.data[key] = kg;
        if (!current.quote.includes(line)) current.quote.push(line);
      }
      planned.set(lift, current);
    }
  }
  for (const [lift, row] of planned) {
    if (row.data.opener != null) out.push({ kind: "attempt_plan", lift, date: null, data: row.data,
      quote: row.quote.join(" · ").slice(0, 600), location: "PDF text", confidence: "high", scope: "meet" });
  }
  return out.slice(0, 30);
}
