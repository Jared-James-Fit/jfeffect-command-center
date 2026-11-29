import { describe, expect, it } from "vitest";
import { workoutPosterTime } from "@/lib/video-poster";
import { keepFilmCover, filmCoverBase } from "@/lib/workout-film";

describe("workout cover selection", () => {
  it("uses a frame well inside the clip when no lift is detected", () => {
    expect(workoutPosterTime(20)).toBe(8);
    expect(workoutPosterTime(30, { start: 10, end: 20 })).toBe(14);
  });
  it("prefers the part of the detected lift inside the selection", () => {
    expect(workoutPosterTime(30, null, [12, 22])).toBe(16);
    expect(workoutPosterTime(30, { start: 15, end: 25 }, [10, 20])).toBe(17);
    expect(workoutPosterTime(30, { start: 15, end: 25 }, [1, 10])).toBe(19);
  });
  it("never picks outside a short selection or invalid duration", () => {
    expect(workoutPosterTime(2, { start: 1.98, end: 2 })).toBe(1.98);
    expect(workoutPosterTime(0)).toBe(0);
    expect(workoutPosterTime(Infinity)).toBe(0);
  });
  it("keeps a manually chosen cover when the same set gets its feed copy", () => {
    const base = "user/film/session/set";
    const cover = base + "-cover-unique.jpg";
    expect(filmCoverBase(base + "-feed.mp4")).toBe(base);
    expect(keepFilmCover(base + ".mov", cover, base + "-feed.mp4")).toBe(cover);
    expect(keepFilmCover(base + ".mov", cover, "user/film/session/other.mp4")).toBeNull();
    expect(keepFilmCover(base + ".mov", base + "-poster.jpg", base + "-feed.mp4")).toBeNull();
  });
});
