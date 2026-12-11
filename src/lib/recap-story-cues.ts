import { appAudioVisibilityVersion } from "@/lib/app-sounds";
import type { RecapMusic, RecapSfx } from "@/lib/recap-music";

type CueOptions = Parameters<RecapMusic["sfx"]>[1];
export type RecapCue = [at: number, sound: RecapSfx, options?: CueOptions];

export function recapIntroCues(letters: number, reveal = 700): RecapCue[] {
  return [
    [0, "whoosh"],
    ...Array.from({ length: letters }, (_, i) => [250 + i * 55, "tick", { pitch: 0.8 + i * 0.05, gain: 0.6 }] as RecapCue),
    [reveal, "chime"],
    [reveal + 400, "sparkle", { gain: 0.6 }],
  ];
}

export function recapCountCues(start: number, count: number, steps = 10): RecapCue[] {
  return Array.from({ length: Math.min(steps, Math.max(1, count)) },
    (_, k): RecapCue => [start + k * 95, "tick", { pitch: 1 + k * 0.06, gain: 0.8 }]);
}

export function recapHighlightCues(reveal = 1100): RecapCue[] {
  return [
    [0, "whoosh"], [Math.max(0, reveal - 950), "roll", { dur: Math.min(0.95, reveal / 1000) }],
    [Math.max(0, reveal - 700), "thud", { pitch: 0.9 }],
    [Math.max(0, reveal - 400), "thud"], [reveal, "fanfare"], [reveal + 50, "sparkle"],
  ];
}

export function recapOutroCues(): RecapCue[] {
  return [[0, "whoosh"], [150, "chime", { pitch: 0.75 }], [500, "sparkle"]];
}

export function scheduleRecapCues(cues: readonly RecapCue[], elapsed: number, play: RecapMusic["sfx"]): () => void {
  const scheduledIn = appAudioVisibilityVersion();
  const ids = cues.filter(([at]) => at >= elapsed)
    .map(([at, sound, options]) => window.setTimeout(() => {
      if (scheduledIn === appAudioVisibilityVersion()) play(sound, options);
    }, at - elapsed));
  return () => ids.forEach((id) => window.clearTimeout(id));
}
