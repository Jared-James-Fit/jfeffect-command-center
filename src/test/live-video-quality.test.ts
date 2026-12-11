import { describe, expect, it, vi } from "vitest";
import { createLiveVideoQuality } from "@/lib/camera/live-video-quality";

const hd = { quality: "1080p", fps: 30 } as const;
const fast = { quality: "720p", fps: 60 } as const;
const uhd = { quality: "4k", fps: 30 } as const;
const actual = { width: 1280, height: 720, frameRate: 60 };

function pendingApply() {
  let succeed!: () => void;
  let fail!: (reason: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    succeed = resolve;
    fail = reject;
  });
  return { promise, succeed, fail };
}

function fakeCamera(applyConstraints: MediaStreamTrack["applyConstraints"]) {
  const stop = vi.fn();
  const track = {
    kind: "video",
    readyState: "live",
    stop,
    applyConstraints,
    getConstraints: () => ({}),
    getSettings: () => actual,
  };
  return { track: track as unknown as MediaStreamTrack, stop };
}

describe("changing video quality on the open camera", () => {
  it("serializes rapid taps and reports only the final requested settings", async () => {
    const first = pendingApply();
    const last = pendingApply();
    const apply = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
    const { track, stop } = fakeCamera(apply);
    const settled = vi.fn();
    const live = createLiveVideoQuality(track, "landscape", settled);

    live.request(hd);
    live.request(uhd);
    live.request(fast);
    expect(live.busy).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
    first.succeed();
    await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
    expect(settled).not.toHaveBeenCalled();
    expect(apply.mock.calls[1][0]).toMatchObject({
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 60 },
    });
    last.succeed();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
    expect(settled).toHaveBeenCalledWith({ settings: actual, failed: false }, fast);
    expect(live.busy).toBe(false);
    expect(stop).not.toHaveBeenCalled();
  });

  it("keeps the camera available on rejection and can apply the next choice upright", async () => {
    const apply = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("Unsupported frame rate", "OverconstrainedError"))
      .mockResolvedValue(undefined);
    const { track, stop } = fakeCamera(apply);
    const settled = vi.fn();
    const live = createLiveVideoQuality(track, "portrait", settled);

    live.request(uhd);
    await vi.waitFor(() =>
      expect(settled).toHaveBeenCalledWith({ settings: actual, failed: true }, uhd),
    );
    expect(live.busy).toBe(false);
    live.request(hd);
    await vi.waitFor(() =>
      expect(settled).toHaveBeenCalledWith({ settings: actual, failed: false }, hd),
    );
    expect(apply.mock.calls[1][0]).toMatchObject({
      width: { ideal: 1080 },
      height: { ideal: 1920 },
      frameRate: { ideal: 30 },
    });
    expect(stop).not.toHaveBeenCalled();
  });

  it("restores the active zoom and torch if renegotiating the format resets them", async () => {
    const previous = { width: 1920, height: 1080, frameRate: 30, zoom: 1.2, torch: true };
    const reset = { ...actual, zoom: 1, torch: false };
    const restored = { ...actual, zoom: 1.2, torch: true };
    const apply = vi.fn().mockResolvedValue(undefined);
    const { track } = fakeCamera(apply);
    track.getSettings = vi.fn()
      .mockReturnValueOnce(previous)
      .mockReturnValueOnce(reset)
      .mockReturnValue(restored);
    const settled = vi.fn();
    const live = createLiveVideoQuality(track, "landscape", settled);
    live.request(fast);

    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith({ settings: restored, failed: false }, fast));
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[1][0]).toMatchObject({
      width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 },
      advanced: [{ zoom: 1.2, torch: true }],
    });
  });

  it("discards queued taps and late answers when the camera closes or switches lens", async () => {
    const first = pendingApply();
    const apply = vi.fn().mockReturnValue(first.promise);
    const { track } = fakeCamera(apply);
    const settled = vi.fn();
    const live = createLiveVideoQuality(track, "landscape", settled);
    live.request(hd);
    live.request(uhd);
    live.dispose();
    first.succeed();
    await first.promise;
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
