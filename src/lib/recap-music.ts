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
import { appAudioContext, appSoundBus, appSoundsEnabled } from "@/lib/app-sounds";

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

// Original four-bar progressions and syncopation for the workout arrangements.
const WORKOUT_GROOVES = [
  { roots: [29, 25, 32, 27], hits: [0, 1.5, 2.75], riff: [0, 7, 3] },
  { roots: [30, 26, 28, 25], hits: [0, 0.75, 2.5, 3.5], riff: [0, 3, 10] },
  { roots: [28, 31, 24, 26], hits: [0, 1.75, 3], riff: [7, 0, 3] },
  { roots: [31, 27, 29, 26], hits: [0, 1.25, 2.75, 3.75], riff: [0, 10, 7] },
  { roots: [34, 30, 25, 32], hits: [0, 0.5, 1.75, 3], riff: [3, 7, 0] },
  { roots: [33, 29, 31, 28], hits: [0, 1.5, 2.5, 3.25], riff: [0, 3, 7] },
  { roots: [27, 30, 23, 25], hits: [0, 0.75, 2.75], riff: [10, 7, 0] },
  { roots: [35, 31, 33, 30], hits: [0, 1.25, 2.5, 3.5], riff: [7, 3, 10] },
  { roots: [25, 28, 30, 27], hits: [0, 1.75, 2.75, 3.75], riff: [3, 0, 7] },
  { roots: [32, 28, 30, 27], hits: [0, 0.5, 1.5, 3.25], riff: [10, 3, 0] },
] as const;

export function workoutGroove(postId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < postId.length; i++) hash = Math.imul(hash ^ postId.charCodeAt(i), 16777619);
  return (hash >>> 0) % WORKOUT_GROOVES.length;
}

export type WorkoutSoundtrack = { style: RecapMusicStyle; bpm: number; volume: number; groove?: number };

export type RecapMusicStyle = "lofi" | "strength" | "celebration" | "recovery";

export function createRecapMusic(volume = 0.32, bpm = 78, style: RecapMusicStyle = "lofi", priority = 2, grooveIndex = 0): RecapMusic | null {
  const workout = style !== "lofi";
  const athletic = style === "strength" || style === "celebration";
  const epic = style === "celebration";
  const groove = WORKOUT_GROOVES[grooveIndex] ?? WORKOUT_GROOVES[0];
  const BEAT = 60 / bpm;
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
  let startVersion = 0;
  const routing: AudioNode[] = [];
  const fxLevel = workout ? Math.min(0.55, volume * 1.8) : 0.55;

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
    lp.frequency.value = epic ? 7200 : athletic ? 5900 : workout ? 4400 : 2600;
    lp.Q.value = 0.5;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.ratio.value = 3;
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

  function keys(t: number, midi: number, dur: number, vel: number) {
    const c = ctx!;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel, t + 0.03);
    g.gain.exponentialRampToValueAtTime(vel * 0.45, t + 0.6);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const f = hz(midi);
    for (const [type, mult, detune, amp] of [["sine", 1, -4, 1], ["triangle", 1, 5, 0.35], ["sine", 2, 0, 0.12]] as const) {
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
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(bus!);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  function kick(t: number) {
    const c = ctx!;
    const o = c.createOscillator();
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    const g = c.createGain();
    g.gain.setValueAtTime(0.55, t);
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
    g.gain.setValueAtTime(vel, t);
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

  // Original workout arrangements, using the same local audio graph and
  // effects as the League recap. Start the groove immediately: these stories
  // can finish in just a few seconds, before a long musical intro would land.
  function athleticNote(t: number, midi: number, dur: number, vel: number) {
    const c = ctx!;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel, t + 0.025);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const o = c.createOscillator();
    o.type = "sawtooth";
    o.frequency.value = hz(midi);
    const f = c.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = epic ? 1350 : 820;
    o.connect(f).connect(g).connect(bus!);
    o.start(t);
    o.stop(t + dur + 0.04);
  }

  function scheduleAthleticBar(t: number, bar: number) {
    const root = groove.roots[bar % groove.roots.length]!;
    const turnaround = bar % 4 === 3;
    groove.hits.forEach((beat, index) => {
      kick(t + beat * BEAT);
      const until = groove.hits[index + 1] ?? 4;
      bass(t + beat * BEAT, root, BEAT * (until - beat) * 0.94, epic ? 0.46 : 0.38);
    });
    // Half-time backbeat, restrained hats and a short roll on the turnaround.
    noiseHit(t + 2 * BEAT, 0.17, 0.24, 1830);
    for (const beat of turnaround ? [0.5, 1, 1.5, 2.5, 3, 3.5, 3.75] : [0.5, 1, 1.5, 2.5, 3.5]) {
      noiseHit(t + beat * BEAT, 0.035, beat % 1 ? 0.042 : 0.027, 7400);
    }
    athleticNote(t, root + 24, BAR * 0.89, 0.056);
    athleticNote(t, root + 31, BAR * 0.82, 0.042);
    if (epic) athleticNote(t, root + 27, BAR * 0.74, 0.045);
    const beats = epic ? [0, 1.5, 3.25] : [0.75, 1.75, 3.5];
    beats.forEach((beat, index) => {
      const note = groove.riff[(index + bar) % groove.riff.length]!;
      athleticNote(t + beat * BEAT, root + 24 + note, BEAT * (epic ? 0.75 : 0.39), 0.055);
    });
  }

  function scheduleBar(t: number, bar: number) {
    if (athletic) { scheduleAthleticBar(t, bar); return; }
    const ci = bar % 4;
    if (style === "recovery") {
      const chordIndex = (ci + grooveIndex) % CHORDS.length;
      CHORDS[chordIndex].slice(0, 4).forEach((m, k) => keys(t + k * 0.06, m, BAR * 0.88, 0.055));
      bass(t, BASS[chordIndex], BEAT * 2.5);
      bell(t + BEAT * 1.5, CHORDS[chordIndex][2]! + 12);
      return;
    }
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
    if (!ctx || stopped || muted || document.hidden || !appSoundsEnabled()) return;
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
    if (!ctx || !fx || ctx.state !== "running" || muted || stopped || document.hidden || !appSoundsEnabled()) return;
    const t = ctx.currentTime + 0.01;
    const v = o.gain ?? 1;
    const p = o.pitch ?? 1;
    if (workout && (name === "fanfare" || name === "chime" || name === "thud")) {
      const impact = name === "fanfare" ? 1 : name === "thud" ? 0.65 : 0.5;
      if (athletic) {
        tone(t, 145, 0.3, 0.42 * v * impact, "sine", 48);
        noise(t, 0.14, 0.13 * v * impact, "lowpass", 1600);
      }
      // Keep the impact in the current arrangement’s key.
      const root = athletic ? hz(groove.roots[Math.max(0, barIndex - 1) % groove.roots.length]! + 24) : 261.63;
      tone(t, root, 0.3, 0.12 * v * impact, "triangle");
      tone(t + 0.025, root * 1.5, 0.4, 0.08 * v * impact, "sine");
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
        const notes = athletic ? [0, 3, 7, 12] : [0, 4, 7, 12];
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
    window.removeEventListener("pagehide", pause);
    document.removeEventListener("visibilitychange", onVisibility);
    releaseHold?.();
    releaseHold = null;
  }

  function onVisibility() {
    if (document.hidden) pause();
  }

  return {
    sfx: playSfx,
    beatDelay(minimumMs) {
      if (!workout || !ctx || muted || beatZero === null || stopped) return undefined;
      const minTime = ctx.currentTime + minimumMs / 1000;
      const beat = Math.ceil((minTime - beatZero) / BEAT);
      return Math.max(minimumMs, Math.round((beatZero + beat * BEAT - ctx.currentTime) * 1000));
    },
    async start() {
      if (stopped || muted || document.hidden || !appSoundsEnabled()) return false;
      if (timer !== null) return true;
      const version = ++startVersion;
      try {
        if (!ctx) setup();
        if (!ctx) return false;
        if (ctx.state !== "running") await ctx.resume();
        if (version !== startVersion || stopped || muted || document.hidden || ctx.state !== "running") return false;
        releaseHold ??= claimForegroundSoundtrack(priority, pause);
        if (!releaseHold) return false;
        window.addEventListener("pagehide", pause);
        document.addEventListener("visibilitychange", onVisibility);
        if (!fx) {
          fx = ctx.createGain();
          fx.gain.value = fxLevel;
          fx.connect(output());
        }
        if (timer === null) {
          if (beatZero === null) nextBar = beatZero = ctx.currentTime + 0.035;
          pump();
          timer = window.setInterval(pump, 250);
          ramp(target(), workout ? 0.12 : 2.5);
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
