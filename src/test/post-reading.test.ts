import { describe, expect, it } from "vitest";
import { readingEvents, readingSubject } from "@/lib/post-reading";
import type { CommunityPost } from "@/lib/community";

const lesson = {
  series: "lesson",
  caption: "Try this on Tuesday.",
  series_extra: { track: "hypertrophy", key: "frequency" },
  deck: { slides: [{ type: "cover", title: "Your extra day" }, { type: "takeaway", title: "Count the sets" }], caption: "Try this on Tuesday." },
} as unknown as CommunityPost;

describe("Crew reading milestones", () => {
  it("measures existing multi-slide training decks and their stored representation", () => {
    expect(readingSubject(lesson, false)?.slides).toBe(2);
    expect(readingSubject({ ...lesson, deck: undefined, series_extra: undefined,
      series_data: { ...lesson.series_extra, deck: lesson.deck } as any }, false)?.format).toBe("bodybuilding");
    expect(readingSubject({ ...lesson, deck: undefined }, false)).toBeNull();
    expect(readingSubject({ ...lesson, series_extra: { track: "mind" } as any }, false)).toBeNull();
  });
  it("only admits verified anime pictures with a caption", () => {
    const post = { ...lesson, series: "daily_visual" as const };
    expect(readingSubject(post, false)).toBeNull();
    expect(readingSubject({ ...post, caption: "" }, true)).toBeNull();
    expect(readingSubject(post, true)?.format).toBe("anime");
  });
  it("counts exactly the slides reached; repeated marks and out-of-range slides add no readers", () => {
    expect(readingEvents("bodybuilding", 6, ["slide-4", "slide-4", "slide-7", "opened", "garbage"])).toEqual(["slide-4", "view"]);
    expect(readingEvents("bodybuilding", 3, ["slide-0", "slide--1"])).toEqual([]);
  });
  it("a fast caption open counts its own opportunity while a fully visible short caption only counts the view", () => {
    expect(readingEvents("anime", 1, ["opened", "opened", "offered", "slide-2"])).toEqual(["offered", "opened", "view"]);
    expect(readingEvents("anime", 1, ["view"])).toEqual(["view"]);
  });
});
