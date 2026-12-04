import { useLayoutEffect, useRef } from "react";
import { onNativeAudioIdle } from "@/lib/audio-session";
import { appSoundsEnabled, subscribeAppSounds } from "@/lib/app-sounds";
import { createRecapMusic, type RecapMusic, type WorkoutSoundtrack } from "@/lib/recap-music";
import type { CommunityPost } from "@/lib/community";
import { workoutSoundtrack } from "@/lib/workouts/finish-story";
import { clipIsSilent } from "@/lib/video-silent";

export function crewWorkoutSoundtrack(post: CommunityPost): WorkoutSoundtrack | null {
  if (post.kind === "note" || !(post.completion_id || post.stats || post.film?.length)) return null;
  const stats = post.stats;
  return workoutSoundtrack({
    title: [stats?.workout_name, stats?.workout_title, stats?.phase, post.session_title].filter(Boolean).join(" "),
    pr: !!(stats?.pr_count || stats?.prs?.length),
    repsPerSet: stats?.working_sets && stats.total_reps != null
      ? stats.total_reps / stats.working_sets : stats?.top_lift?.reps,
    intense: stats?.exercises?.some((exercise) => exercise.set_list?.some((set) => (set.rpe ?? 0) >= 9)),
  });
}

const stopEvents = ["pause", "waiting", "seeking", "ended", "emptied", "error"] as const;

export function useWorkoutVideoMusic(
  video: HTMLVideoElement | null,
  profile: WorkoutSoundtrack | null,
  active: boolean,
  sound: boolean,
  playing: boolean,
  source: string | null | undefined,
) {
  const music = useRef<RecapMusic | null>(null);
  const { style, bpm, volume } = profile ?? {};
  useLayoutEffect(() => () => {
    music.current?.stop(true);
    music.current = null;
  }, [video, source, style, bpm, volume]);

  useLayoutEffect(() => {
    if (!video || !source || !active || !sound || !style || !bpm || !volume) return;
    let advancing = playing && video.readyState >= 3;
    const pause = () => music.current?.setMuted(true);
    const eligible = () => advancing && video.getAttribute("src") === source &&
      !video.paused && !video.seeking && !document.hidden && appSoundsEnabled();
    let confirmedSilent = false;
    const sync = () => {
      if (!eligible()) return;
      const probe = clipIsSilent(video);
      if (probe !== null) confirmedSilent = probe;
      if (!confirmedSilent) {
        pause();
        return;
      }
      if (music.current) return;
      music.current = createRecapMusic(volume, bpm, style, 1);
      void music.current?.start();
    };
    const resume = () => {
      advancing = true;
      if (music.current && eligible() && clipIsSilent(video) !== false) {
        music.current.setMuted(false);
        void music.current.start();
      } else sync();
    };
    const stop = () => {
      advancing = false;
      pause();
    };
    for (const event of stopEvents) video.addEventListener(event, stop);
    video.addEventListener("playing", resume);
    video.addEventListener("seeked", afterSeek);
    video.addEventListener("timeupdate", sync);
    document.addEventListener("visibilitychange", resumeIfAdvancing);
    const unsubscribe = subscribeAppSounds(resumeIfAdvancing);
    const onIdle = onNativeAudioIdle(resumeIfAdvancing);
    function afterSeek() {
      if (video.readyState >= 3 && !video.paused) resume();
    }
    function resumeIfAdvancing() {
      if (eligible()) resume();
      else pause();
    }
    resumeIfAdvancing();
    return () => {
      pause();
      unsubscribe();
      onIdle();
      document.removeEventListener("visibilitychange", resumeIfAdvancing);
      video.removeEventListener("playing", resume);
      video.removeEventListener("timeupdate", sync);
      video.removeEventListener("seeked", afterSeek);
      for (const event of stopEvents) video.removeEventListener(event, stop);
    };
  }, [video, source, active, sound, playing, style, bpm, volume]);
}
