/**
 * Original workout arrangements and the monthly League Recap loop, played
 * on the app audio context. The lo-fi loop uses warm Rhodes-style chords
 * (Fmaj9 → Em7 → Dm9 → Cmaj7, ~78 bpm), a soft sub bass, a lazy kick +
 * brushed hat groove, a sparse bell melody and light vinyl crackle, all
 * through a low-pass "tape" filter.
 *
 * The shared audio context is unlocked by the app’s gesture handler, including
 * taps that open a lazy-loaded story.
 */

import { claimForegroundSoundtrack } from "@/lib/audio-session";
import { appAudioContext, appAudioForeground, appAudioVisibilityVersion, appSoundBus, appSoundsEnabled, subscribeAppAudioForeground } from "@/lib/app-sounds";

// MIDI note numbers.
const CHORDS: number[][] = [
  [53, 57, 60, 64, 67], // Fmaj9
  [52, 55, 59, 62, 66], // Em7(9)
  [50, 53, 57, 60, 64], // Dm9
  [48, 52, 55, 59, 62], // Cmaj9
];
const BASS = [41, 40, 38, 36];
// Bell melody: [bar, beat, midi]
const MELODY: [number, number, number][] = [
  [0, 1.5, 76], [0, 2.5, 72], [0, 3.5, 74],
  [1, 2, 71], [1, 3, 74],
  [2, 1.5, 72], [2, 2.5, 69], [2, 3.5, 72],
  [3, 2, 67], [3, 3.25, 71],
];

const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export type RecapSfx = "whoosh" | "tick" | "pop" | "chime" | "sparkle" | "thud" | "fanfare" | "roll" | "rise" | "fall" | "swish" | "shutter";

export type RecapMusic = {
  start: () => Promise<boolean>;
  /** One-shot sound effect layered over the music (silent when muted). */
  sfx: (name: RecapSfx, opts?: { pitch?: number; gain?: number; dur?: number }) => void;
  setMuted: (m: boolean) => void;
  /** Next musical beat after the minimum reveal delay. */
  beatDelay?: (minimumMs: number) => number | undefined;
  duck: (on: boolean) => void;
  stop: (immediate?: boolean) => void;
};

// Warm keyboard voicings with close voice leading for the workout loops.
const WORKOUT_CHORDS = {
  am9: { bass: 45, notes: [55, 59, 60, 64] },
  dm9: { bass: 38, notes: [53, 57, 60, 64] },
  em7: { bass: 40, notes: [55, 59, 62, 67] },
  fMaj9: { bass: 41, notes: [52, 55, 57, 60] },
  cMaj9: { bass: 36, notes: [52, 55, 59, 62] },
  gm9: { bass: 43, notes: [53, 57, 58, 62] },
  bbMaj7: { bass: 46, notes: [53, 57, 58, 62] },
  g13: { bass: 43, notes: [53, 57, 59, 64] },
  c9: { bass: 36, notes: [52, 55, 58, 62] },
  bm7: { bass: 47, notes: [54, 57, 59, 62] },
} as const;

const RECAP_GROOVE = ["am9", "fMaj9", "cMaj9", "em7"] as const;

type Voice = {
  attack: number;
  sustain: number;
  partials: readonly (readonly [OscillatorType, number, number, number])[];
};
const RHODES = { attack: 0.07, sustain: 0.47, partials: [["sine", 1, -4, 1], ["triangle", 1, 5, 0.35], ["sine", 2, 0, 0.12]] } as const satisfies Voice;
const CREW_VOICES = {
  electric: RHODES,
  felt: { attack: 0.045, sustain: 0.24, partials: [["triangle", 1, -2, 0.89], ["sine", 2, 3, 0.24], ["sine", 3, 0, 0.045]] },
  guitar: { attack: 0.027, sustain: 0.18, partials: [["sine", 1, 0, 0.92], ["triangle", 2, 0, 0.24], ["sine", 3, 0, 0.12]] },
  pad: { attack: 0.21, sustain: 0.71, partials: [["sine", 1, -6, 0.75], ["sine", 1, 6, 0.56], ["sine", 2, 0, 0.06]] },
  mallet: { attack: 0.045, sustain: 0.20, partials: [["sine", 1, 0, 0.95], ["sine", 2, 0, 0.16], ["sine", 4, -9, 0.04]] },
} as const satisfies Record<string, Voice>;

type CrewGroove = {
  chords: readonly (keyof typeof WORKOUT_CHORDS)[];
  voice: keyof typeof CREW_VOICES;
  tempo: number;
  spread: number;
  kicks: readonly number[];
  brushes: readonly number[];
  /** Beat and chord-tone index for the opening phrase. */
  motif: readonly (readonly [beat: number, note: number])[];
};

const CREW_GROOVES = [
  { chords: ["am9", "fMaj9", "cMaj9", "em7"], voice: "electric", tempo: -2, spread: 0.04, kicks: [0, 2.6], brushes: [1, 3], motif: [[0.65, 3], [2.15, 1]] },
  { chords: ["dm9", "g13", "cMaj9", "am9"], voice: "guitar", tempo: -5, spread: 0.16, kicks: [0, 2], brushes: [1.55, 3], motif: [[1.15, 0], [1.95, 2], [3.2, 3]] },
  { chords: ["em7", "bm7", "cMaj9", "g13"], voice: "felt", tempo: 4, spread: 0.06, kicks: [0, 1.8, 3.1], brushes: [1, 3], motif: [[0.35, 2], [2.65, 0]] },
  { chords: ["gm9", "c9", "fMaj9", "bbMaj7"], voice: "pad", tempo: -8, spread: 0.07, kicks: [0, 2.8], brushes: [2], motif: [[1.25, 1], [3, 3]] },
  { chords: ["fMaj9", "em7", "dm9", "g13"], voice: "mallet", tempo: 1, spread: 0.10, kicks: [0, 1.6], brushes: [1.1, 3.15], motif: [[0.45, 0], [1.5, 3], [2.7, 2]] },
  { chords: ["am9", "em7", "fMaj9", "gm9"], voice: "guitar", tempo: 6, spread: 0.12, kicks: [0, 2.35, 3.6], brushes: [1, 2.85], motif: [[0.15, 2], [1.15, 1], [3, 0]] },
  { chords: ["dm9", "bbMaj7", "gm9", "c9"], voice: "pad", tempo: -4, spread: 0.03, kicks: [0, 2], brushes: [2.56, 3.6], motif: [[0.85, 0], [2.55, 2]] },
  { chords: ["cMaj9", "em7", "fMaj9", "dm9"], voice: "electric", tempo: 3, spread: 0.06, kicks: [0, 2.4], brushes: [0.9, 3], motif: [[0.35, 1], [1.75, 3], [3.25, 2]] },
  { chords: ["em7", "g13", "cMaj9", "bm7"], voice: "mallet", tempo: -6, spread: 0.19, kicks: [0, 1.7, 2.7], brushes: [2, 3.5], motif: [[0.7, 3], [1.45, 1]] },
  { chords: ["gm9", "bbMaj7", "dm9", "c9"], voice: "felt", tempo: 0, spread: 0.08, kicks: [0, 2.7], brushes: [1.25, 3], motif: [[1, 2], [2, 0], [2.8, 1]] },
] as const satisfies readonly CrewGroove[];

export function workoutGroove(postId: string, previous?: number): number {
  let hash = 2166136261;
  for (let i = 0; i < postId.length; i++) hash = Math.imul(hash ^ postId.charCodeAt(i), 16777619);
  const index = (hash >>> 0) % CREW_GROOVES.length;
  // Neighboring presets have different voices, including the wraparound.
  return CREW_GROOVES[index]!.voice === CREW_GROOVES[previous ?? -1]?.voice
    ? (index + 1) % CREW_GROOVES.length : index;
}

export type WorkoutSoundtrack = { style: RecapMusicStyle; bpm: number; volume: number };

export const STORY_SOUNDTRACK_BPM = 78;
export type RecapMusicStyle = "lofi" | "strength" | "celebration" | "recovery";

export function createRecapMusic(volume = 0.32, bpm = STORY_SOUNDTRACK_BPM, style: RecapMusicStyle = "lofi", priority = 2, crewTrack?: number): RecapMusic | null {
  const workout = style !== "lofi";
  const celebration = style === "celebration";
  const recovery = style === "recovery";
  const crew: CrewGroove | undefined = crewTrack === undefined ? undefined : CREW_GROOVES[crewTrack];
  const groove = crew?.chords ?? RECAP_GROOVE;
  const voice = crew ? CREW_VOICES[crew.voice] : RHODES;
  const BEAT = 60 / (bpm + (crew?.tempo ?? 0));
  const BAR = BEAT * 4;
  if (typeof window === "undefined") return null;
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let fx: GainNode | null = null;
  let bus: GainNode | null = null;
  let timer: number | null = null;
  let nextBar = 0;
  let beatZero: number | null = null;
  let barIndex = 0;
  let muted = false;
  let ducked = false;
  let stopped = false;
  let modulation: OscillatorNode | null = null;
  let crackle: AudioBufferSourceNode | null = null;
  let drumNoise: AudioBuffer | null = null;
  let releaseHold: (() => void) | null = null;
  let releaseVisibility: (() => void) | null = null;
  let startVersion = 0;
  const routing: AudioNode[] = [];
  const fxLevel = workout ? Math.min(0.36, volume * 1.5) : 0.55;

  const output = () => appSoundBus(ctx!);

  const target = () => (muted ? 0 : ducked ? volume * 0.45 : volume);

  function setup() {
    ctx = appAudioContext();
    if (!ctx) return;
    master = ctx.createGain();
    master.gain.value = 0;
    // Tape-ish tone: gentle low-pass + soft compression.
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = celebration ? 4100 : workout ? 3300 : 2600;
    lp.Q.value = 0.5;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = workout ? -16 : -20;
    comp.ratio.value = workout ? 2 : 3;
    bus = ctx.createGain();
    bus.gain.value = 1;
    bus.connect(lp).connect(comp).connect(master).connect(output());
    routing.push(bus, lp, comp, master);

    if (style !== "lofi") return;

    // Wow/flutter on the filter for that warm, slightly wobbly feel.
    const lfo = ctx.createOscillator();
    modulation = lfo;
    const lfoGain = ctx.createGain();
    lfo.frequency.value = 0.18;
    lfoGain.gain.value = 260;
    lfo.connect(lfoGain).connect(lp.frequency);
    lfo.start();

    // Vinyl crackle loop.
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() < 0.0009 ? (Math.random() * 2 - 1) * 0.6 : (Math.random() * 2 - 1) * 0.012;
    crackle = ctx.createBufferSource();
    crackle.buffer = buf;
    crackle.loop = true;
    const cg = ctx.createGain();
    cg.gain.value = 0.35;
    crackle.connect(cg).connect(bus);
    crackle.start();
  }

  function keys(t: number, midi: number, dur: number, vel: number, instrument: Voice = RHODES) {
    const c = ctx!;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    if (workout) {
      // Legato keys with enough release to overlap the next chord.
      g.gain.linearRampToValueAtTime(vel, t + instrument.attack);
      g.gain.linearRampToValueAtTime(vel * instrument.sustain, t + dur * 0.76);
      g.gain.linearRampToValueAtTime(0, t + dur);
    } else {
      g.gain.linearRampToValueAtTime(vel, t + 0.03);
      g.gain.exponentialRampToValueAtTime(vel * 0.45, t + 0.6);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    }
    const f = hz(midi);
    for (const [type, mult, detune, amp] of instrument.partials) {
      const o = c.createOscillator();
      o.type = type;
      o.frequency.value = f * mult;
      o.detune.value = detune;
      const og = c.createGain();
      og.gain.value = amp;
      o.connect(og).connect(g);
      o.start(t);
      o.stop(t + dur + 0.05);
    }
    g.connect(bus!);
  }

  function bass(t: number, midi: number, dur: number, level = 0.32) {
    const c = ctx!;
    const o = c.createOscillator();
    o.type = "sine";
    o.frequency.value = hz(midi);
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.04);
    if (workout) {
      g.gain.linearRampToValueAtTime(level * 0.72, t + dur * 0.76);
      g.gain.linearRampToValueAtTime(0, t + dur);
    } else {
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    }
    o.connect(g).connect(bus!);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  function kick(t: number) {
    const c = ctx!;
    const o = c.createOscillator();
    o.frequency.setValueAtTime(workout ? 76 : 120, t);
    o.frequency.exponentialRampToValueAtTime(workout ? 48 : 42, t + 0.18);
    const g = c.createGain();
    g.gain.setValueAtTime(workout ? 0 : 0.55, t);
    if (workout) g.gain.linearRampToValueAtTime(celebration ? 0.25 : 0.21, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    o.connect(g).connect(bus!);
    o.start(t);
    o.stop(t + 0.35);
  }

  function noiseHit(t: number, dur: number, vel: number, freq: number) {
    const c = ctx!;
    if (!drumNoise) {
      drumNoise = c.createBuffer(1, Math.ceil(c.sampleRate * 0.25), c.sampleRate);
      const samples = drumNoise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    const s = c.createBufferSource();
    s.buffer = drumNoise;
    const hp = c.createBiquadFilter();
    hp.type = "bandpass";
    hp.frequency.value = freq;
    hp.Q.value = 0.8;
    const g = c.createGain();
    g.gain.setValueAtTime(workout ? 0 : vel, t);
    if (workout) g.gain.linearRampToValueAtTime(vel, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(hp).connect(g).connect(bus!);
    s.start(t, Math.random() * Math.max(0, drumNoise.duration - dur), dur);
  }

  function bell(t: number, midi: number) {
    const c = ctx!;
    const o = c.createOscillator();
    o.type = "sine";
    o.frequency.value = hz(midi);
    const o2 = c.createOscillator();
    o2.type = "sine";
    o2.frequency.value = hz(midi) * 3.01;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.09, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
    const g2 = c.createGain();
    g2.gain.value = 0.25;
    o.connect(g);
    o2.connect(g2).connect(g);
    g.connect(bus!);
    o.start(t); o2.start(t);
    o.stop(t + 1.5); o2.stop(t + 1.5);
  }

  function scheduleWorkoutBar(t: number, bar: number) {
    const chord = WORKOUT_CHORDS[groove[bar % groove.length]!];
    chord.notes.forEach((note, k) =>
      keys(t + k * (crew?.spread ?? 0.014), note, BAR + 0.24, recovery ? 0.050 : 0.062, voice));
    bass(t, chord.bass, BAR + 0.08, recovery ? 0.13 : 0.18);
    if (crew) {
      // Distinct first bars rather than variations that only emerge mid-loop.
      for (const [beat, note] of crew.motif) {
        keys(t + beat * BEAT, chord.notes[note]! + 12, BEAT * 1.25, recovery ? 0.024 : 0.033, voice);
      }
      if (recovery) return;
      for (const beat of crew.kicks) kick(t + beat * BEAT);
      for (const beat of crew.brushes) noiseHit(t + beat * BEAT, 0.14, 0.077, 1250);
      for (const beat of [0.56, 2.56]) noiseHit(t + beat * BEAT, 0.065, 0.021, 4600);
      return;
    }
    if (recovery) return;

    // A low kick and a soft backbeat leave space for the sustained keys.
    kick(t);
    if (celebration || bar % 2 === 1) kick(t + BEAT * 2.5);
    noiseHit(t + BEAT, 0.12, 0.072, 1250);
    noiseHit(t + BEAT * 3, 0.14, 0.082, 1250);
    for (const beat of [0.56, 1.56, 2.56, 3.56]) {
      noiseHit(t + BEAT * beat, 0.065, 0.023, 4600);
    }
    // A brief Rhodes reply at the end of alternating bars.
    if (celebration || bar % 2 === 1) {
      keys(t + BEAT * 2.55, chord.notes[0] + 12, BEAT * 1.6, 0.034);
    }
  }

  function scheduleBar(t: number, bar: number) {
    if (workout) { scheduleWorkoutBar(t, bar); return; }
    const ci = bar % 4;
    const swing = BEAT * 0.08;
    // Chords: strum on 1, re-hit softly on the "and" of 3.
    CHORDS[ci].forEach((m, k) => keys(t + k * 0.018, m, BAR * 0.9, 0.07));
    CHORDS[ci].slice(1, 4).forEach((m, k) => keys(t + BEAT * 2.5 + swing + k * 0.015, m, BEAT * 1.4, 0.04));
    bass(t, BASS[ci], BEAT * 1.8);
    bass(t + BEAT * 2.5 + swing, BASS[ci] + 7, BEAT * 1.2);
    // Groove fades in after the first two bars.
    if (bar >= 2) {
      kick(t);
      kick(t + BEAT * 2.5 + swing);
      noiseHit(t + BEAT, 0.18, 0.12, 1800); // soft snare/rim
      noiseHit(t + BEAT * 3, 0.18, 0.12, 1800);
      for (let h = 0; h < 8; h++) noiseHit(t + h * (BEAT / 2) + (h % 2 ? swing : 0), 0.05, h % 2 ? 0.025 : 0.04, 7000);
    }
    if (bar >= 4) for (const [b, beat, m] of MELODY) if (b === ci) bell(t + beat * BEAT, m);
  }

  function pump() {
    if (!ctx || stopped || muted || !appAudioForeground() || !appSoundsEnabled()) return;
    if (nextBar < ctx.currentTime) {
      const firstBeat = Math.ceil((ctx.currentTime + 0.035 - beatZero!) / BEAT);
      nextBar = beatZero! + firstBeat * BEAT;
    }
    while (nextBar < ctx.currentTime + 1.2) {
      scheduleBar(nextBar, barIndex++);
      nextBar += BAR;
    }
  }

  function ramp(to: number, secs: number) {
    if (!ctx || !master) return;
    const now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    master.gain.linearRampToValueAtTime(to, now + secs);
  }


  function tone(t: number, freq: number, dur: number, vel: number, type: OscillatorType = "sine", glideTo?: number) {
    const c = ctx!;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(fx!);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  function noise(t: number, dur: number, vel: number, type: BiquadFilterType, from: number, to?: number, q = 1) {
    const c = ctx!;
    const len = Math.ceil(c.sampleRate * dur);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const s = c.createBufferSource();
    s.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(from, t);
    if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel, t + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(fx!);
    s.start(t);
  }

  function playSfx(name: RecapSfx, o: { pitch?: number; gain?: number; dur?: number } = {}) {
    if (!ctx || !fx || ctx.state !== "running" || muted || stopped || !appAudioForeground() || !appSoundsEnabled()) return;
    const t = ctx.currentTime + 0.01;
    const v = o.gain ?? 1;
    const p = o.pitch ?? 1;
    if (workout && (name === "fanfare" || name === "chime" || name === "thud")) {
      const impact = name === "fanfare" ? 1 : name === "thud" ? 0.65 : 0.5;
      const currentBar = Math.max(0, barIndex - (nextBar - t >= BAR ? 2 : 1));
      const chordBass = WORKOUT_CHORDS[groove[currentBar % groove.length]!].bass;
      const root = hz(chordBass + 12);
      tone(t, root, 0.30, 0.16 * v * impact, "sine");
      if (name !== "thud") tone(t + 0.025, root * 1.5, 0.44, 0.11 * v * impact, "sine");
      if (name === "fanfare") tone(t + 0.055, root * 2, 0.60, 0.10 * v, "sine");
      return;
    }
    switch (name) {
      case "whoosh": noise(t, 0.45, 0.35 * v, "bandpass", 400, 3200, 0.9); break;
      case "swish": noise(t, 0.28, 0.22 * v, "bandpass", 2400, 900, 1.2); break;
      case "tick": tone(t, 1800 * p, 0.05, 0.08 * v, "triangle"); break;
      case "pop": tone(t, 520 * p, 0.16, 0.35 * v, "sine", 980 * p); tone(t, 1300 * p, 0.08, 0.08 * v, "triangle"); break;
      case "chime": [0, 4, 7].forEach((st, i) => tone(t + i * 0.06, 880 * p * Math.pow(2, st / 12), 0.9, 0.12 * v, "sine")); break;
      case "sparkle": for (let i = 0; i < 6; i++) tone(t + i * 0.045, 2000 * p * Math.pow(2, (i * 3) / 12), 0.35, 0.05 * v, "sine"); break;
      case "thud": tone(t, 140 * p, 0.35, 0.5 * v, "sine", 50); noise(t, 0.12, 0.12 * v, "lowpass", 900); break;
      case "rise": tone(t, 440 * p, 0.35, 0.14 * v, "triangle", 880 * p); tone(t + 0.18, 1320 * p, 0.5, 0.08 * v, "sine"); break;
      case "fall": tone(t, 520 * p, 0.45, 0.12 * v, "triangle", 300 * p); break;
      case "roll": {
        const dur = o.dur ?? 0.9;
        for (let k = 0, tt = 0; tt < dur; k++, tt += 0.055) noise(t + tt, 0.07, (0.05 + 0.12 * (tt / dur)) * v, "bandpass", 1600, undefined, 0.7);
        break;
      }
      case "fanfare": {
        const notes = [0, 4, 7, 12];
        notes.forEach((st, i) => {
          const f = 523.25 * p * Math.pow(2, st / 12);
          tone(t + i * 0.09, f, i === 3 ? 1.4 : 0.3, 0.13 * v, "sawtooth");
          tone(t + i * 0.09, f, i === 3 ? 1.4 : 0.3, 0.1 * v, "triangle");
        });
        noise(t + 0.27, 1.2, 0.08 * v, "highpass", 6000); // cymbal shimmer
        break;
      }
      case "shutter": noise(t, 0.05, 0.4 * v, "highpass", 2500); noise(t + 0.07, 0.06, 0.3 * v, "highpass", 2000); break;
    }
  }

  function pause() {
    muted = true;
    startVersion++;
    if (ctx && master) {
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setValueAtTime(0, ctx.currentTime);
    }
    // Disconnect the old cue bus so a tail cannot become audible on resume.
    fx?.disconnect();
    fx = null;
    if (timer !== null) window.clearInterval(timer);
    timer = null;
    releaseVisibility?.();
    releaseVisibility = null;
    releaseHold?.();
    releaseHold = null;
  }

  return {
    sfx: playSfx,
    beatDelay(minimumMs) {
      if (!ctx || muted || beatZero === null || stopped) return undefined;
      const minTime = ctx.currentTime + minimumMs / 1000;
      const beat = Math.ceil((minTime - beatZero) / BEAT);
      return Math.max(minimumMs, Math.round((beatZero + beat * BEAT - ctx.currentTime) * 1000));
    },
    async start() {
      if (stopped || muted || !appAudioForeground() || !appSoundsEnabled()) return false;
      if (timer !== null) return true;
      const version = ++startVersion;
      const requestedIn = appAudioVisibilityVersion();
      try {
        if (!ctx) setup();
        if (!ctx) return false;
        if (ctx.state !== "running") await ctx.resume();
        if (version !== startVersion || requestedIn !== appAudioVisibilityVersion() || stopped || muted || !appAudioForeground() || ctx.state !== "running") return false;
        releaseHold ??= claimForegroundSoundtrack(priority, pause);
        if (!releaseHold) return false;
        releaseVisibility = subscribeAppAudioForeground((active) => {
          if (!active) pause();
        });
        if (!fx) {
          fx = ctx.createGain();
          fx.gain.value = fxLevel;
          fx.connect(output());
        }
        if (timer === null) {
          if (beatZero === null) nextBar = beatZero = ctx.currentTime + 0.035;
          pump();
          timer = window.setInterval(pump, 250);
          ramp(target(), workout ? 0.12 : 0.42);
        }
        return true;
      } catch {
        return false;
      }
    },
    setMuted(m) {
      if (m) pause();
      else muted = false;
    },
    duck(on) { ducked = on; if (!muted && releaseHold) ramp(target(), 0.5); },
    stop() {
      if (stopped) return;
      stopped = true;
      pause();
      modulation?.stop();
      crackle?.stop();
      for (const node of routing) node.disconnect();
    },
  };
}

const MUTE_KEY = "jf-recap-music-muted";
export function readRecapMuted(): boolean {
  try { return window.localStorage.getItem(MUTE_KEY) === "1"; } catch { return false; }
}
export function writeRecapMuted(m: boolean) {
  try { window.localStorage.setItem(MUTE_KEY, m ? "1" : "0"); } catch {}
}
