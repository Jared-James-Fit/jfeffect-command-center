import {
  appAudioContext,
  appSoundBus,
  scheduleAppSound,
  wakeAppAudio,
  type AppSound,
} from "@/lib/app-sounds";
import { backgroundMusicHeld, onBackgroundMusicHold } from "@/lib/music-hold";
import { fileTimeOf, loadRankingsTrack, RANKINGS_TRACK } from "@/lib/rankings-music";
import type { FinishSlide, FinishStoryInput } from "./finish-story";

const beat = 60 / RANKINGS_TRACK.bpm;
const RECOVERY_TITLE = /\b(recovery|deload|mobility|rehab|active rest|rest day)\b/i;

export function finishStoryMood({ record, volumeRecord, title, summary }: FinishStoryInput) {
  if (record?.exceptional || volumeRecord) return "pr";
  if (
    RECOVERY_TITLE.test(title ?? "") ||
    (summary.completedSets > 0 &&
      summary.totalLifted === 0 &&
      summary.avgRpe != null &&
      summary.avgRpe <= 5)
  )
    return "recovery";
  return "training";
}

const trainingBars: Record<FinishSlide["id"], number> = {
  opening: 1,
  plan: 5,
  record: 13,
  trend: 7,
  volume: 9,
  cardio: 3,
  league: 11,
  finish: 1,
};

export function finishStoryTiming(slide: FinishSlide, mood: ReturnType<typeof finishStoryMood>) {
  const recovery = mood === "recovery";
  const playbackRate = recovery ? 0.85 : 1;
  const beatMs = (beat * 1000) / playbackRate;
  const drop = mood === "pr" && (slide.id === "record" || slide.id === "volume");
  // Main Event's arrangement opens on bar 1, thins out on 17–20, and drops on 25.
  let bar = trainingBars[slide.id];
  if (drop) bar = 24;
  else if (recovery) bar = slide.id === "opening" ? 17 : 18;
  else if (mood === "pr" && slide.id === "opening") bar = 21;

  const revealAt = Math.round(beatMs * (drop ? 4 : 1));
  const duration = Math.round(slide.duration / (beatMs * 2)) * beatMs * 2;
  let accent: AppSound | undefined;
  if (drop) accent = "clash";
  else if (recovery && slide.cue) accent = "confirm";
  else if (slide.cue === "rise") accent = "whoosh";
  else if (slide.cue === "chime") accent = "exercise";
  else if (slide.cue || slide.id === "trend" || slide.id === "volume") accent = "clang";
  return {
    duration,
    revealAt,
    drop,
    playbackRate,
    musicTime: (bar - 1) * 4 * beat,
    level: recovery ? 0.24 : drop ? 0.62 : 0.46,
    lowpass: recovery ? 1050 : 20_000,
    accent,
  };
}

type Timing = ReturnType<typeof finishStoryTiming>;

/** One chapter through the app's volume and limiter. Late starts join the
 * current beat. A pause or a competing media hold cancels its pending cues. */
export function playFinishStoryAudio(timing: Timing, elapsed: () => number) {
  const context = appAudioContext();
  if (!context) return () => {};
  let cancelled = false;
  let recording: AudioBuffer | null = null;
  let stopVoice: (() => void) | null = null;

  const update = () => {
    if (cancelled) return;
    if (backgroundMusicHeld(true) || context.state !== "running") {
      stopVoice?.();
      stopVoice = null;
      return;
    }
    if (!recording || stopVoice) return;
    const position = elapsed();
    const remaining = (timing.duration - position) / 1000;
    if (remaining < 0.14) return;

    const source = context.createBufferSource();
    const mix = context.createGain();
    const music = context.createGain();
    const filter = context.createBiquadFilter();
    const now = context.currentTime;
    const start = now + 0.03;
    const end = start + remaining;
    const attack = Math.min(0.12, remaining / 3);
    source.buffer = recording;
    source.playbackRate.value = timing.playbackRate;
    source.loop = true;
    source.loopStart = RANKINGS_TRACK.loopStart;
    source.loopEnd = Math.min(RANKINGS_TRACK.loopEnd, recording.duration);
    filter.frequency.value = timing.lowpass;
    source.connect(filter).connect(music).connect(mix).connect(appSoundBus(context));
    music.gain.value = timing.level;
    mix.gain.setValueAtTime(0, now);
    mix.gain.setValueAtTime(0, start);
    mix.gain.linearRampToValueAtTime(1, start + attack);
    mix.gain.setValueAtTime(1, end - attack);
    mix.gain.linearRampToValueAtTime(0, end);
    const disconnect = () => mix.disconnect();
    source.onended = disconnect;
    stopVoice = () => {
      const at = context.currentTime;
      mix.gain.cancelScheduledValues(at);
      mix.gain.setTargetAtTime(0, at, 0.005);
      try {
        source.stop(at + 0.025);
      } catch {
        disconnect();
      }
    };
    try {
      // Match the UI's elapsed time, including the short audio scheduling lead.
      const offset = fileTimeOf(timing.musicTime + (position / 1000 + 0.03) * timing.playbackRate);
      source.start(start, offset);
      source.stop(end);
      if (timing.accent && timing.revealAt >= position + 35) {
        const at = now + (timing.revealAt - position) / 1000;
        const accent = context.createGain();
        accent.gain.value = timing.drop ? 0.32 : 0.26;
        accent.connect(mix);
        music.gain.setValueAtTime(timing.level * 0.68, at);
        music.gain.setTargetAtTime(timing.level, at + 0.06, 0.1);
        scheduleAppSound(context, accent, at, timing.accent);
      }
    } catch {
      stopVoice();
    }
  };

  const stopListening = onBackgroundMusicHold(update);
  context.addEventListener("statechange", update);
  wakeAppAudio();
  void loadRankingsTrack(context)
    .then((track) => {
      if (cancelled) return;
      recording = track;
      update();
    })
    .catch(() => {
      /* the recap still runs if audio is unavailable */
    });
  return () => {
    if (cancelled) return;
    cancelled = true;
    stopListening();
    context.removeEventListener("statechange", update);
    stopVoice?.();
  };
}
