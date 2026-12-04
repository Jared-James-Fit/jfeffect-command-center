import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { onNativeAudioIdle } from "@/lib/audio-session";
import { appSoundsEnabled, subscribeAppSounds } from "@/lib/app-sounds";
import { createRecapMusic, workoutGroove, type RecapMusic, type WorkoutSoundtrack } from "@/lib/recap-music";
import type { CommunityPost } from "@/lib/community";
import { workoutSoundtrack } from "@/lib/workouts/finish-story";
import { readVideoSilence } from "@/lib/video-silent";

export type CrewSoundtrack = WorkoutSoundtrack & { postId: string };

export function crewWorkoutSoundtrack(post: CommunityPost): CrewSoundtrack | null {
  if (post.kind === "note" || !(post.completion_id || post.stats || post.film?.length)) return null;
  const stats = post.stats;
  return {
    ...workoutSoundtrack({
      title: [stats?.workout_name, stats?.workout_title, stats?.phase, post.session_title].filter(Boolean).join(" "),
      pr: !!(stats?.pr_count || stats?.prs?.length),
      repsPerSet: stats?.working_sets && stats.total_reps != null
        ? stats.total_reps / stats.working_sets : stats?.top_lift?.reps,
      intense: stats?.exercises?.some((exercise) => exercise.set_list?.some((set) => (set.rpe ?? 0) >= 9)),
    }),
    postId: post.id,
    groove: workoutGroove(post.id),
  };
}

type SlideAudio = "silent-video" | "quiet" | "continue";
export type ReportSlideAudio = (path: string, status: SlideAudio) => void;
type CrewPlayback = {
  postId: string;
  owner: symbol | null;
  music: RecapMusic | null;
  started: boolean;
};
let crewPlayback: CrewPlayback | null = null;

/**
 * The post owns the music; its active slide only controls whether it can be heard.
 * A same-commit swipe hands off before the previous slide's cleanup stops it.
 */
export function usePostMusic(profile: CrewSoundtrack | null, visible: boolean, sound: boolean, selectedPath: string | null) {
  const { postId, style, bpm, volume, groove } = profile ?? {};
  const selected = useRef({ postId, path: selectedPath });
  selected.current = { postId, path: selectedPath };
  const slide = useRef<{ postId: string | undefined; path: string; status: SlideAudio } | null>(null);
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const syncPreference = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    if (!visible || !postId || !style || !bpm || !volume) return;
    if (crewPlayback?.postId !== postId) {
      crewPlayback?.music?.stop(true);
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
      if (!playback.started || status === "quiet" || !soundRef.current || !appSoundsEnabled() || document.hidden) {
        playback.music?.setMuted(true);
        return;
      }
      playback.music ??= createRecapMusic(volume, bpm, style, 1, groove);
      playback.music?.setMuted(false);
      void playback.music?.start();
    };
    syncPreference.current = sync;
    const unsubscribe = subscribeAppSounds(sync);
    const onIdle = onNativeAudioIdle(sync);
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("pageshow", sync);
    sync();
    return () => {
      syncPreference.current = () => {};
      unsubscribe();
      onIdle();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("pageshow", sync);
      if (playback.owner !== owner) return;
      playback.owner = null;
      queueMicrotask(() => {
        if (playback.owner || crewPlayback !== playback) return;
        playback.music?.stop(true);
        crewPlayback = null;
      });
    };
  }, [visible, postId, style, bpm, volume, groove]);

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

const stopEvents = ["pause", "waiting", "seeking", "ended", "emptied", "error"] as const;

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
    const sync = () => {
      if (video.getAttribute("src") !== source) return;
      const silent = readVideoSilence(video);
      if (silent === false) report(path, "quiet");
      else if (silent && advancing && !video.paused && !video.seeking) report(path, "silent-video");
    };
    const resume = () => {
      advancing = true;
      if (readVideoSilence(video) !== false) report(path, "continue");
      sync();
    };
    const stop = () => {
      if (!advancing || video.getAttribute("src") !== source) return;
      advancing = false;
      report(path, "quiet");
    };
    const afterSeek = () => {
      if (video.readyState >= 3 && !video.paused) resume();
    };
    for (const event of stopEvents) video.addEventListener(event, stop);
    video.addEventListener("playing", resume);
    video.addEventListener("seeked", afterSeek);
    video.addEventListener("timeupdate", sync);
    video.addEventListener("loadedmetadata", sync);
    sync();
    return () => {
      video.removeEventListener("loadedmetadata", sync);
      video.removeEventListener("timeupdate", sync);
      video.removeEventListener("seeked", afterSeek);
      video.removeEventListener("playing", resume);
      for (const event of stopEvents) video.removeEventListener(event, stop);
    };
  }, [video, source, active, visible, playing, profile?.postId, path, report]);
}
