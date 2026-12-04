import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  appAudioContext, appAudioForeground, appSoundsEnabled, subscribeAppAudioForeground,
  subscribeAppSounds, wakeAppAudio,
} from "@/lib/app-sounds";
import { holdPlaybackSession, onNativeAudioIdle } from "@/lib/audio-session";
import { createRecapMusic, STORY_SOUNDTRACK_BPM, type RecapMusic } from "@/lib/recap-music";

/** One audio player and recovery path for the monthly and workout recap stories. */
export function useRecapStoryAudio(open: boolean, enabled: boolean, replay = 0) {
  const music = useRef<RecapMusic | null>(null);
  const releaseSession = useRef<(() => void) | null>(null);
  const [ready, setReady] = useState(false);

  const pause = useCallback(() => {
    music.current?.setMuted(true);
    releaseSession.current?.();
    releaseSession.current = null;
  }, []);

  const stop = useCallback(() => {
    music.current?.stop(true);
    music.current = null;
    releaseSession.current?.();
    releaseSession.current = null;
    setReady(false);
  }, []);

  const start = useCallback((force = false) => {
    if (!open || (!enabled && !force) || !appSoundsEnabled() || !appAudioForeground()) return;
    const context = appAudioContext();
    if (!context) return;
    // Recaps are foreground media. Acquire playback before waking WebKit so
    // the app's ambient session does not leave the story silent on iOS.
    releaseSession.current ??= holdPlaybackSession();
    if (context.state !== "running") wakeAppAudio();
    const player = music.current ??= createRecapMusic(0.32, STORY_SOUNDTRACK_BPM, "lofi", 3);
    player?.setMuted(false);
    void player?.start().then((started) => {
      if (started && player === music.current) setReady(true);
    });
  }, [open, enabled]);

  useLayoutEffect(() => () => stop(), [open, replay, stop]);
  useLayoutEffect(() => {
    if (!open || !enabled) {
      pause();
      return;
    }
    const context = appAudioContext();
    const sync = () => {
      if (appSoundsEnabled() && appAudioForeground()) start();
      else pause();
    };
    const contextChanged = () => {
      if (context?.state !== "closed") sync();
    };
    const stopNative = onNativeAudioIdle(sync);
    const stopVisibility = subscribeAppAudioForeground(sync);
    const stopPrefs = subscribeAppSounds(sync);
    context?.addEventListener("statechange", contextChanged);
    sync();
    return () => {
      stopNative();
      stopVisibility();
      stopPrefs();
      context?.removeEventListener("statechange", contextChanged);
    };
  }, [open, enabled, replay, pause, start]);

  return { music, ready, retry: start, stop };
}
