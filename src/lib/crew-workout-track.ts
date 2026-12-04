import track1 from "@/assets/music/crew/crew-1.m4a?url";
import track2 from "@/assets/music/crew/crew-2.m4a?url";
import track3 from "@/assets/music/crew/crew-3.m4a?url";
import track4 from "@/assets/music/crew/crew-4.m4a?url";
import track5 from "@/assets/music/crew/crew-5.m4a?url";
import track6 from "@/assets/music/crew/crew-6.m4a?url";
import track7 from "@/assets/music/crew/crew-7.m4a?url";
import track8 from "@/assets/music/crew/crew-8.m4a?url";
import track9 from "@/assets/music/crew/crew-9.m4a?url";
import { claimForegroundSoundtrack } from "@/lib/audio-session";
import { appAudioContext, appAudioForeground, appSoundVolume, appSoundsEnabled, subscribeAppAudioForeground, wakeAppAudio } from "@/lib/app-sounds";
import {
  RANKINGS_TRACK, decodeRecording, fileTimeOf, loadRankingsTrack, loopPosition, setRankingsMusic,
  releaseRecordedLoop, startRecordedLoop, type RecordedLoop, type RecordedTrack,
} from "@/lib/rankings-music";

const companions = [
  [track1, 319490], [track2, 109640], [track3, 264776],
  [track4, 134640], [track5, 259490], [track6, 179486],
  [track7, 219552], [track8, 493063], [track9, 98420],
] as const satisfies readonly (readonly [string, number])[];

const tracks: readonly RecordedTrack[] = [
  RANKINGS_TRACK,
  ...companions.map(([url, rotationSamples]) => ({
    url, rotation: rotationSamples / 48_000, bpm: RANKINGS_TRACK.bpm,
    loopStart: RANKINGS_TRACK.loopStart, loopEnd: RANKINGS_TRACK.loopEnd, gain: RANKINGS_TRACK.gain,
  })),
];

const ROTATION_KEY = "jf-crew-workout-track-rotation";
let rotation: boolean | null = null;

export function crewTrackRotation(): boolean {
  if (rotation !== null) return rotation;
  try { return localStorage.getItem(ROTATION_KEY) !== "0"; } catch { return true; }
}

export function setCrewTrackRotation(on: boolean) {
  rotation = on;
  try { localStorage.setItem(ROTATION_KEY, on ? "1" : "0"); } catch { /* private mode */ }
}

export function crewTrackIndex(postId: string, rotate: boolean, previous?: number): number {
  if (!rotate) return 0;
  let hash = 2166136261;
  for (let i = 0; i < postId.length; i++) hash = Math.imul(hash ^ postId.charCodeAt(i), 16777619);
  const index = (hash >>> 0) % tracks.length;
  return index === previous ? (index + 1) % tracks.length : index;
}

// The HTTP cache keeps the files. Hold just the most recent companion decode;
// Main Event shares the single decoded buffer already used by Rankings.
let companion: { track: RecordedTrack; pending: Promise<AudioBuffer | null> } | null = null;
function loadTrack(c: AudioContext, track: RecordedTrack): Promise<AudioBuffer | null> {
  if (track === RANKINGS_TRACK) return loadRankingsTrack(c);
  if (companion?.track === track) return companion.pending;
  const entry = {
    track,
    pending: fetch(track.url, { credentials: "same-origin" })
      .then((res) => res.ok ? res.arrayBuffer() : null)
      .then((bytes) => bytes ? decodeRecording(c, bytes) : null)
      .catch(() => null),
  };
  companion = entry;
  void entry.pending.then((buffer) => {
    if (!buffer && companion === entry) companion = null;
  });
  return entry.pending;
}

export type CrewTrackPlayer = { play: () => void; pause: () => void };

/** A post owns this voice and its position across slides, pauses and fullscreen. */
export function createCrewTrack(index: number): CrewTrackPlayer {
  let track = tracks[index] ?? RANKINGS_TRACK;
  let offset = fileTimeOf(0, track);
  let loop: RecordedLoop | null = null;
  let release: (() => void) | null = null;
  let stopWatchingForeground: (() => void) | null = null;
  let stopWaiting: (() => void) | null = null;
  let pending = false;
  let generation = 0;

  function pause() {
    generation++;
    pending = false;
    stopWatchingForeground?.();
    stopWatchingForeground = null;
    stopWaiting?.();
    stopWaiting = null;
    if (loop) {
      offset = loopPosition(loop.offset, loop.c.currentTime - loop.startedAt, track.loopStart, loop.src.loopEnd);
      releaseRecordedLoop(loop);
      loop = null;
    }
    release?.();
    release = null;
  }

  function play() {
    if (loop || pending || !canPlay()) return;
    const c = appAudioContext();
    if (!c) return;
    pending = true;
    stopWatchingForeground = subscribeAppAudioForeground((active) => {
      if (!active) pause();
    });
    const requested = ++generation;
    void loadTrack(c, track).then(async (buffer) => {
      if (requested !== generation) return;
      if (!buffer && track !== RANKINGS_TRACK && canPlay()) {
        track = RANKINGS_TRACK;
        offset = fileTimeOf(0, track);
        buffer = await loadRankingsTrack(c);
        if (requested !== generation) return;
      }
      if (!buffer || !canPlay()) { pause(); return; }
      const recording = buffer;
      const begin = () => {
        if (requested !== generation || c.state !== "running") return;
        stopWaiting?.();
        stopWaiting = null;
        pending = false;
        if (!canPlay()) { pause(); return; }
        release = claimForegroundSoundtrack(1, pause);
        if (!release) { pause(); return; }
        // Rankings normally fades away. For a soundtrack handoff, release its
        // source before ours starts so the same recording cannot overlap.
        setRankingsMusic(false, 0);
        try {
          loop = startRecordedLoop(c, recording, track, offset, 0.18);
        } catch {
          pause();
        }
      };
      if (c.state === "running") begin();
      else {
        c.addEventListener("statechange", begin);
        stopWaiting = () => c.removeEventListener("statechange", begin);
        wakeAppAudio();
      }
    });
  }

  return { play, pause };
}

function canPlay(): boolean {
  return appAudioForeground() && appSoundsEnabled() && appSoundVolume() > 0;
}
