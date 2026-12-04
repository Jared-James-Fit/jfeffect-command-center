/** Keep the path and rep metrics even when the clip cannot measure the full set. */
export function forVelocityWriteback<T extends {
  reps?: unknown;
  velocity?: unknown;
  quality?: unknown;
  movement?: unknown;
  plate?: unknown;
  units?: unknown;
}>(result: T, loggedReps: number | null | undefined): T {
  if (!Array.isArray(result.reps) || !result.velocity || typeof result.velocity !== "object") return result;
  const notes = (result.quality as { notes?: string[] } | undefined)?.notes ?? [];
  const metric = (result.movement as { metric?: string } | undefined)?.metric === "peak" ? "peak" : "mcv";
  const incomplete = !result.reps.length || result.reps.some((rep) => {
    const speed = rep?.[metric];
    return rep?.complete !== true || speed?.tier === "unavailable" || !Number.isFinite(speed?.v);
  });
  const mismatch = loggedReps != null && loggedReps !== result.reps.length;
  const uncalibrated = result.units === "mm" && !(result.plate as { confirmed?: boolean } | undefined)?.confirmed;
  if (!mismatch && !incomplete && !uncalibrated &&
      !notes.some((note) => ["rep_count_mismatch", "rep_left_out", "rep_boundary_hidden", "timing_uncertain", "clip_truncated"].includes(note)))
    return result;
  const old = result.velocity as { reasons?: string[] };
  const reason = mismatch ? "reps_differ" : uncalibrated ? "not_calibrated" : incomplete ? "rep_incomplete" : "rep_not_measured";
  return {
    ...result,
    ...(mismatch ? { quality: { ...(result.quality as object), notes: [...new Set([...notes, "rep_count_mismatch"])] } } : {}),
    velocity: { ...old, accepted: false, value: null, reasons: [...new Set([...(old.reasons ?? []), reason])] },
  };
}
