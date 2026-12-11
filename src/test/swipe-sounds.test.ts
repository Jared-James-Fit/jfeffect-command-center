import { describe, expect, it } from "vitest";
import { snapSwipeDirection } from "@/hooks/use-swipe-snap-sound";
import { FEEDBACK } from "@/lib/feedback";
import { admitSound, SOUND_SECONDS, SOUND_PRIORITY, HOT_SOUNDS } from "@/lib/app-sounds";

describe("swipe feedback", () => {
  it("recognizes deliberate motion on the correct axis only", () => {
    expect(snapSwipeDirection("x", -70, 12)).toBe(1);
    expect(snapSwipeDirection("x", 70, 12)).toBe(-1);
    expect(snapSwipeDirection("y", 12, -70)).toBe(1);
    expect(snapSwipeDirection("y", 12, 70)).toBe(-1);
    expect(snapSwipeDirection("x", 70, 65)).toBe(0);
    expect(snapSwipeDirection("y", 0, 7)).toBe(0);
    expect(snapSwipeDirection("x", 2, 90)).toBe(0);
  });
  it("uses the common audio engine, quiet and short; detents stay silent", () => {
    expect(FEEDBACK.swipe).toEqual({ haptic: null, sound: "swipe" });
    expect(FEEDBACK.detent.sound).toBeNull();
    expect(SOUND_SECONDS.swipe).toBeLessThan(0.16);
    expect(SOUND_PRIORITY.swipe).toBeLessThan(SOUND_PRIORITY.set);
    expect(HOT_SOUNDS).toContain("swipe");
  });
  it("debounces stacked swipes but never swallows a PR", () => {
    const gate = { lastAny: -Infinity, lastAnyPriority: 0, lastBy: {} };
    expect(admitSound("swipe", 1000, gate)).toBe(true);
    expect(admitSound("swipe", 1050, gate)).toBe(false);
    expect(admitSound("swipe", 1220, gate)).toBe(true);
    expect(admitSound("pr", 1230, gate)).toBe(true);
    expect(admitSound("swipe", 1450, gate)).toBe(false);
  });
});
