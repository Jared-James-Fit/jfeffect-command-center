import { describe, expect, it } from "vitest";
import { clipStart, musicVolume, recommendMusic, searchMusic, type MusicTrack } from "../lib/community-music";
const make = (id: string, extras: Partial<MusicTrack> = {}): MusicTrack => ({
  id, title: id, artist: "JF Effect", asset_key: id, duration: 60, preview_start: 0,
  genres: [], moods: [], categories: [], intensity: 3, ...extras,
});
describe("community music rules", () => {
  it("clamps invalid clip and volume values", () => {
    expect(clipStart({duration:60}, 99)).toBe(59);
    expect(clipStart({duration:60}, -3)).toBe(0);
    expect(clipStart({duration:60}, NaN)).toBe(0);
    expect(musicVolume(2)).toBe(1);
    expect(musicVolume(NaN)).toBe(0.5);
  });
  it("ranks compatible intense PR music ahead of unrelated recovery music", () => {
    const pr = make("pr", {categories:["pr_attempt"], moods:["hype"], intensity:5});
    const rest = make("rest", {categories:["recovery"], intensity:1});
    expect(recommendMusic([rest,pr], {categories:["pr_attempt"], intensity:5})[0]).toEqual(pr);
  });
  it("avoids repetition without mutating the input", () => {
    const a=make("a"), b=make("b");
    const original=[a,b];
    expect(recommendMusic(original, {recentIds:["a"]})).toEqual([b,a]);
    expect(original).toEqual([a,b]);
  });
  it("searches artist, title and training category", () => {
    const t=make("Opener", {categories:["heavy_day"]});
    expect(searchMusic([t], "JF heavy day")).toEqual([t]);
    expect(searchMusic([t], "unknown")).toEqual([]);
  });
});
