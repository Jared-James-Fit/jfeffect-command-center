import { describe, expect, it } from "vitest";
import { storyFrameDurationMs } from "@/lib/story-playback";

describe("story frame playback duration", () => {
  it("uses seven seconds for ordinary static media and workout wins", () => {
    expect(storyFrameDurationMs("media")).toBe(7000);
    expect(storyFrameDurationMs("win")).toBe(7000);
  });

  it("gives short text seven seconds and adjusts for longer text", () => {
    expect(storyFrameDurationMs("words", "Short story")).toBe(7000);
    expect(storyFrameDurationMs("words", Array(25).fill("word").join(" "))).toBe(10000);
    expect(storyFrameDurationMs("words", "   ")).toBe(7000);
  });

  it("gives lesson slides at least ten seconds, capped at fifteen", () => {
    expect(storyFrameDurationMs("lesson", "Progress is more than adding weight")).toBe(10000);
    expect(storyFrameDurationMs("lesson", Array(35).fill("word").join(" "))).toBe(13000);
    expect(storyFrameDurationMs("lesson", Array(100).fill("word").join(" "))).toBe(15000);
  });
});
