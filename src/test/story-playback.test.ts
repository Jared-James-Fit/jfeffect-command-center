import { describe, expect, it } from "vitest";
import { STORY_STATIC_DURATION_MS } from "@/lib/story-playback";
import viewerSource from "@/components/community/crew-stories.tsx?raw";

describe("story frame playback duration", () => {
  it("uses one 15-second duration for every non-video frame", () => {
    expect(STORY_STATIC_DURATION_MS).toBe(15000);
    expect(viewerSource).toContain("dt / STORY_STATIC_DURATION_MS");
    expect(viewerSource).not.toContain("storyFrameDurationMs");
    expect(viewerSource).not.toContain("readingText");
  });

  it("keeps video playback controlled by the clip instead of the static clock", () => {
    expect(viewerSource).toContain("if (!frameKey || paused || end || waiting || clipDrives) return;");
    expect(viewerSource).toContain("onEnd: () => setProgress(1)");
  });
});
