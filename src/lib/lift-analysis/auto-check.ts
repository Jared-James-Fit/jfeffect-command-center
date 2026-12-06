/** Check that an automatically tracked path has the timing, continuity and travel of the selected lift. */
import type { LiftAnalysis } from "@/lib/lift-analysis/analyze";
import { MOVEMENT_ROM_MM, type GuideLift } from "@/lib/lift-analysis/exercise";

/** A rep's range (mm) by lift, wide enough for every lifter, every variation. */
export const ROM_BANDS: Record<GuideLift, [number, number]> = {
  bench: [100, 650],
  squat: [250, 950],
  deadlift: [200, 850],
  other: [100, 1000],
};

export type AutoCheck = { ok: boolean; why: string[] };

/** A medium detection needs stronger evidence from the tracked repetitions. */
export function autoReadCheck(
  a: LiftAnalysis,
  lift: GuideLift,
  confidence: "high" | "medium" | "low" = "high",
  edgeShare: number | null = null,
): AutoCheck {
  const why: string[] = [];
  const hasScale = a.units === "mm" && a.calibration.ok;
  if (confidence === "low") why.push("not sure of the plate");
  if (confidence === "medium" && !a.velocity?.accepted) {
    const fullReps = a.reps.filter((r) => r.complete && r.coverage >= 0.9);
    if (
      hasScale ||
      // Repeated body motion can produce a clean pixel track too. The finder must have seen
      // a rim around this candidate before timing alone can support an automatic read.
      (edgeShare ?? 0) < 0.3 ||
      fullReps.length < 2 ||
      fullReps.length !== a.reps.length ||
      a.quality.tracked < 0.92
    )
      why.push("not sure of the plate and the read didn't prove it");
  }
  if (hasScale && a.calibration.relErr > 0.04) why.push("the plate's edge was unclear");
  if (!(a.quality.tracked >= 0.8)) why.push("not followed through the clip");
  const frames = a.series.t.length || 1;
  if ((a.track?.conflicts ?? 0) > 0.05 * frames) why.push("followed two different things");
  if (!a.reps.some((r) => r.complete)) why.push("no complete reps");
  // the movement's own range when the read knows it (an overhead press, a row, a snatch), else the guide lift's
  const [lo, hi] =
    a.movement && a.movement.kind !== "other" ? MOVEMENT_ROM_MM[a.movement.kind] : ROM_BANDS[lift];
  for (const r of a.reps) {
    const rom = r.top - r.bottom;
    if (a.units === "mm" && (rom < lo || rom > hi)) {
      why.push(`a rep of ${Math.round(rom)} mm`);
      break;
    }
    const T = r.con.end - r.con.start;
    if (!(T >= 0.2 && T <= 12)) {
      why.push("a press no lift has");
      break;
    }
    const olympic = a.movement?.kind === "olympic";
    if ((r.mcv.v ?? 0) > (olympic ? 2.6 : 2) || (r.peak.v ?? 0) > (olympic ? 3.4 : 3)) {
      why.push("faster than a loaded bar moves");
      break;
    }
  }
  return { ok: why.length === 0, why };
}
