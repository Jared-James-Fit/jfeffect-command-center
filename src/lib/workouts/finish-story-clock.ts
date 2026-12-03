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
