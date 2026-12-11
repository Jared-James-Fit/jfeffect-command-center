import type { LiftAnalysis } from "./analyze";

/** These estimators could follow a moving patch without verifying that it was a bar end. */
export function isLegacyAutomaticEstimate(value: unknown): boolean {
  const read = value as Partial<LiftAnalysis> | null;
  const version = /^bar-path\/(\d+)[a-z]+$/.exec(read?.engine ?? "");
  return !!version && Number(version[1]) < 11 && read?.plate?.source === "auto";
}

const unreliablePath = new Set(["rep_count_mismatch", "rep_left_out", "rep_boundary_hidden", "clip_truncated", "plate_hidden", "tracking_gaps"]);

/** A measured rim and complete travel already answer the tracking question, across engine upgrades. */
export function completePathAwaitingDiameter(read: LiftAnalysis | null, expectedReps: number | null): boolean {
  if (!read || !/^bar-path\/\d+$/.test(read.engine) || read.units !== "px" ||
      read.calibration?.why !== "plate_size_unknown" || read.plate?.confirmed ||
      !Number.isInteger(expectedReps) || !(expectedReps! > 0) ||
      !Array.isArray(read.reps) || read.reps.length !== expectedReps) return false;
  const rim = read.track?.reread?.size;
  return !!rim && !rim.faint && rim.frames >= 3 && Math.min(rim.a, rim.b) >= 5 &&
    (read.track?.keys?.length ?? 0) > 0 && read.quality?.tracked >= 0.9 &&
    !read.quality.notes?.some(note => unreliablePath.has(note)) &&
    read.reps.every(rep => rep?.complete === true && rep.coverage >= 0.85);
}

export const diameterOutcome = {
  outcome: "needs_calibration",
  message: "Add the plate diameter to measure bar speed.",
};

export function hasAthleteEdits(read: LiftAnalysis | null): boolean {
  return !!read && (read.plate?.source === "tap" || read.plate?.confirmed === true ||
    !!read.exclude?.length || !!read.track?.keys?.some(key => key.source === "correction" || key.source === "confirmed"));
}

/** A background worker only has the video. It cannot verify a new physical diameter on the athlete's behalf. */
export function workerResultOverride(previous: LiftAnalysis | null, incoming: unknown, expectedReps: number | null) {
  if (hasAthleteEdits(previous)) {
    return { result: previous!, outcome: "kept_existing", message: "Kept your reviewed bar path." };
  }
  if (previous && completePathAwaitingDiameter(previous, expectedReps)) {
    return { result: previous, ...diameterOutcome };
  }
  if (isLegacyAutomaticEstimate(incoming)) {
    return {
      result: { engine: "bar-path/server", status: "needs_tap", why: "needs_confirm", suggestions: [] },
      outcome: "no_reading",
      message: "Tap the centre of the plate to track this set.",
    };
  }
  return null;
}
