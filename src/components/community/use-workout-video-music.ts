import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { onNativeAudioIdle } from "@/lib/audio-session";
import { appAudioForeground, appSoundVolume, appSoundsEnabled, subscribeAppAudioForeground, subscribeAppSoundVolume, subscribeAppSounds } from "@/lib/app-sounds";
import { createCrewTrack, crewTrackIndex, crewTrackRotation, type CrewTrackPlayer } from "@/lib/crew-workout-track";
import type { CommunityPost } from "@/lib/community";
import { readVideoSilence } from "@/lib/video-silent";

export type CrewSoundtrack = { postId: string };

export function crewWorkoutSoundtrack(post: CommunityPost): CrewSoundtrack | null {
  if (post.kind === "note" || !(post.completion_id || post.stats || post.film?.length)) return null;
  return { postId: post.id };
}

type SlideAudio = "silent-video" | "quiet" | "continue";
export type ReportSlideAudio = (path: string, status: SlideAudio) => void;
type CrewPlayback = {
  postId: string;
  owner: symbol | null;
  music: CrewTrackPlayer | null;
  started: boolean;
};
let crewPlayback: CrewPlayback | null = null;
let lastTrack: { postId: string; rotate: boolean; index: number } | null = null;

/**
 * The post owns the music; its active slide only controls whether it can be heard.
 * A same-commit swipe hands off before the previous slide's cleanup stops it.
 */
export function usePostMusic(profile: CrewSoundtrack | null, visible: boolean, sound: boolean, selectedPath: string | null) {
  const postId = profile?.postId;
  const selected = useRef({ postId, path: selectedPath });
  selected.current = { postId, path: selectedPath };
  const slide = useRef<{ postId: string | undefined; path: string; status: SlideAudio } | null>(null);
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const syncPreference = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    if (!visible || !postId) return;
    if (crewPlayback?.postId !== postId) {
      crewPlayback?.music?.pause();
      crewPlayback = { postId, owner: null, music: null, started: false };
    }
    const playback = crewPlayback;
    const owner = Symbol(postId);
    playback.owner = owner;
    const sync = () => {
      if (crewPlayback !== playback || playback.owner !== owner) return;
      const reported = slide.current;
      const status = reported && reported.postId === postId && reported.path === selected.current.path ? reported.status : "continue";
      if (status === "silent-video") playback.started = true;
      if (!playback.started || status === "quiet" || !soundRef.current || !appSoundsEnabled() || appSoundVolume() <= 0 || !appAudioForeground()) {
        playback.music?.pause();
        return;
      }
      if (!playback.music) {
        const rotate = crewTrackRotation();
        const index = lastTrack?.postId === postId && lastTrack.rotate === rotate
          ? lastTrack.index : crewTrackIndex(postId, rotate, lastTrack?.index);
        playback.music = createCrewTrack(index);
        lastTrack = { postId, rotate, index };
      }
      playback.music.play();
    };
    syncPreference.current = sync;
    const unsubscribe = subscribeAppSounds(sync);
    const volume = subscribeAppSoundVolume(sync);
    const onIdle = onNativeAudioIdle(sync);
    const visibility = subscribeAppAudioForeground((foreground) => {
      if (foreground) sync();
    });
    sync();
    return () => {
      syncPreference.current = () => {};
      unsubscribe();
      volume();
      onIdle();
      visibility();
      if (playback.owner !== owner) return;
      playback.owner = null;
      queueMicrotask(() => {
        if (playback.owner || crewPlayback !== playback) return;
        playback.music?.pause();
        crewPlayback = null;
      });
    };
  }, [visible, postId]);

  useLayoutEffect(() => syncPreference.current(), [sound, selectedPath]);
  return useCallback<ReportSlideAudio>((path, status) => {
    const current = selected.current;
    if (current.path !== path) return;
    if (slide.current?.postId === current.postId && slide.current?.path === path && slide.current.status === status) return;
    slide.current = { postId: current.postId, path, status };
    syncPreference.current();
  }, []);
}

export function useCarouselMusic(
  root: React.RefObject<HTMLElement | null>,
  profile: CrewSoundtrack | null,
  active: boolean,
  sound: boolean,
  selectedPath: string | null,
) {
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    const element = root.current;
    if (!profile?.postId || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.intersectionRatio >= 0.5), { threshold: [0, 0.5] });
    observer.observe(element);
    return () => observer.disconnect();
  }, [root, profile?.postId]);

  return usePostMusic(profile, active && visible, sound, selectedPath);
}

const stopEvents = ["pause", "ended", "error"] as const;
// A looping video can briefly wait while its first frame is presented again.
const BUFFER_GRACE_MS = 240;

export function useWorkoutVideoMusic(
  video: HTMLVideoElement | null,
  profile: CrewSoundtrack | null,
  visible: boolean,
  active: boolean,
  sound: boolean,
  playing: boolean,
  source: string | null | undefined,
  path: string,
  reportPost?: ReportSlideAudio,
) {
  const reportLocal = usePostMusic(profile, !reportPost && visible, sound, path);
  const report = reportPost ?? reportLocal;
  useLayoutEffect(() => {
    if (!visible || !profile) return;
    if (!active) {
      report(path, "quiet");
      return;
    }
    if (!video || !source) return;
    let advancing = playing && video.readyState >= 3;
    let bufferTimer: number | undefined;
    const sync = () => {
      if (video.getAttribute("src") !== source) return;
      const silent = readVideoSilence(video);
      if (silent === false) report(path, "quiet");
      else if (advancing && !video.paused && !video.seeking) {
        report(path, silent === true ? "silent-video" : "continue");
      }
    };
    const resume = () => {
      window.clearTimeout(bufferTimer);
      advancing = true;
      sync();
    };
    const stop = () => {
      window.clearTimeout(bufferTimer);
      if (video.getAttribute("src") !== source) return;
      advancing = false;
      report(path, "quiet");
    };
    const onEmptied = () => {
      if (advancing) stop();
    };
    const onBuffer = () => {
      window.clearTimeout(bufferTimer);
      bufferTimer = window.setTimeout(() => {
        if (video.readyState < 3) stop();
      }, BUFFER_GRACE_MS);
    };
    const afterSeek = () => {
      if (video.readyState >= 3 && !video.paused) resume();
    };
    for (const event of stopEvents) video.addEventListener(event, stop);
    video.addEventListener("playing", resume);
    video.addEventListener("waiting", onBuffer);
    video.addEventListener("emptied", onEmptied);
    video.addEventListener("seeked", afterSeek);
    video.addEventListener("timeupdate", sync);
    video.addEventListener("loadedmetadata", sync);
    sync();
    return () => {
      window.clearTimeout(bufferTimer);
      video.removeEventListener("loadedmetadata", sync);
      video.removeEventListener("waiting", onBuffer);
      video.removeEventListener("emptied", onEmptied);
      video.removeEventListener("timeupdate", sync);
      video.removeEventListener("seeked", afterSeek);
      video.removeEventListener("playing", resume);
      for (const event of stopEvents) video.removeEventListener(event, stop);
    };
  }, [video, source, active, visible, playing, profile?.postId, path, report]);
}
