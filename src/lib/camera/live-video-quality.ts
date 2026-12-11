import { videoFormatConstraints, type AskShape, type FilmSettings } from "./film-settings";

type VideoQuality = Pick<FilmSettings, "quality" | "fps">;
type QualityResult = { settings: MediaTrackSettings; failed: boolean };
type CameraControls = { zoom?: number; torch?: boolean };

function readTrackSettings(track: MediaStreamTrack): MediaTrackSettings & CameraControls {
  try {
    return track.getSettings?.() ?? {};
  } catch {
    return {};
  }
}

/** One writer per open video track. A new choice replaces any still waiting to apply. */
export function createLiveVideoQuality(
  track: MediaStreamTrack,
  shape: AskShape,
  onSettled: (result: QualityResult, request: VideoQuality) => void,
) {
  let active: VideoQuality | null = null;
  let queued: VideoQuality | null = null;
  let disposed = false;

  async function apply(request: VideoQuality): Promise<QualityResult> {
    const format = videoFormatConstraints(request, shape);
    const before = readTrackSettings(track);
    try {
      await track.applyConstraints(format);
    } catch {
      return { settings: readTrackSettings(track), failed: true };
    }

    const settings = readTrackSettings(track);
    if (disposed) return { settings, failed: false };
    // Some phones reset the physical controls when they renegotiate a format.
    // Keep the new format in the restore request because constraints replace each other.
    const restore: CameraControls = {};
    if (
      typeof before.zoom === "number" &&
      typeof settings.zoom === "number" &&
      before.zoom !== settings.zoom
    )
      restore.zoom = before.zoom;
    if (
      typeof before.torch === "boolean" &&
      typeof settings.torch === "boolean" &&
      before.torch !== settings.torch
    )
      restore.torch = before.torch;
    if (Object.keys(restore).length) {
      try {
        await track.applyConstraints({ ...format, advanced: [restore as MediaTrackConstraintSet] });
      } catch {
        // The negotiated format is still usable if the camera cannot combine these settings.
      }
      return { settings: readTrackSettings(track), failed: false };
    }
    return { settings, failed: false };
  }

  async function drain() {
    while (queued && !disposed) {
      active = queued;
      queued = null;
      const current = active;
      const result = await apply(current);
      active = null;
      if (!disposed && !queued) onSettled(result, current);
    }
  }

  return {
    get busy() {
      return !disposed && active !== null;
    },
    request(next: VideoQuality) {
      if (disposed) return;
      if (active?.quality === next.quality && active.fps === next.fps) {
        queued = null;
        return;
      }
      queued = next;
      if (!active) void drain();
    },
    dispose() {
      disposed = true;
      queued = null;
    },
  };
}
