import { describe, expect, it } from "vitest";
import { readingBrief } from "@/lib/post-reading-feedback";
import type { ReadingPost } from "@/lib/post-reading";
import { buildSchedule } from "@/lib/posts-schedule";

const now = Date.parse("2026-12-07T00:00:00Z");
const post: ReadingPost = {
  post_id: "1", format: "bodybuilding", title: "The next pin can wait", created_at: "2026-12-01",
  insight_day: null, slide_count: 5, viewers: 20, second_slide: 17, finished: 10,
  caption_offered: 0, caption_opens: 0, slide_reach: [20, 17, 14, 12, 10],
};

describe("the Crew's next writing brief", () => {
  it("waits for comparable posts with established audiences", () => {
    const young = { ...post, created_at: "2026-12-06" };
    expect(readingBrief([post, post, young, { ...post, viewers: 9 }], "bodybuilding", now)).toBeNull();
  });

  it("distinguishes the next swipe from reaching the takeaway", () => {
    const rows = [post, { ...post, second_slide: 10 }, { ...post, second_slide: 11 }];
    const brief = readingBrief(rows, "bodybuilding", now);
    expect(brief).toContain("38 of 60 reader-post pairs reached slide two");
    expect(brief).toContain("30 of 60 reached the last slide");
    expect(brief).toContain("The next pin can wait");
  });

  it("compares caption opens only where readers were offered the full caption", () => {
    const anime: ReadingPost = { ...post, format: "anime", caption_offered: 12, caption_opens: 6 };
    const brief = readingBrief([anime, { ...anime, caption_opens: 7 }, anime, post], "anime", now);
    expect(brief).toContain("19 of 36 reader-post pairs opened the full caption when offered");
    expect(brief).not.toContain("slide");
    expect(brief).not.toContain("opener to study");
  });

  it("shows the actual carousel cover for the post that occupies a lesson slot", () => {
    const lesson = { id: "one", day: "2026-12-07", post_at: "2026-12-07T20:00:00Z", status: "approved", post_id: null,
      item: { title: "Training frequency", track: "hypertrophy", deck: { caption: "Training log", slides: [
        { type: "cover", title: "Read your *log*" }, { type: "takeaway", title: "Check your reps" },
      ] } } };
    const rows = buildSchedule({ today: lesson.day, days: 1, lessons: [lesson] });
    expect(rows[0].items).toHaveLength(1);
    expect(rows[0].items[0]).toMatchObject({ label: "Bodybuilding Nerd", title: "Read your log", time: "3 pm" });
  });
});
