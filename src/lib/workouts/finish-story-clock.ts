/** The progress bar and sound cues share elapsed, unpaused playback time. */
export function resumeSlideClock(
  elapsed: number,
  duration: number,
  cueAt: number | null,
  onCue: () => void,
  onEnd: () => void,
) {
  const started = performance.now();
  const cue =
    cueAt !== null && cueAt >= elapsed ? window.setTimeout(onCue, cueAt - elapsed) : undefined;
  const end = window.setTimeout(onEnd, Math.max(0, duration - elapsed));
  return () => {
    window.clearTimeout(cue);
    window.clearTimeout(end);
    return Math.min(duration, elapsed + performance.now() - started);
  };
}

export function isRecapPull(dx: number, dy: number) {
  return dy > 12 && dy > Math.abs(dx) * 1.2;
}

export function shouldDismissRecap(distance: number, velocity: number) {
  return distance > 120 || (distance > 40 && velocity > 0.5);
}
