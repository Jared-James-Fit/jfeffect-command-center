import { describe, expect, it } from "vitest";
import { gridPostIds, gridSwipeDirection, nextGridPostId } from "@/lib/profile-post-navigation";
import type { CommunityPost } from "@/lib/community";

describe("profile post paging", () => {
  it("moves in the grid's order from the tapped tile, stops at both ends, and never wraps", () => {
    const ids = ["a", "b", "c", "d"];
    expect(nextGridPostId(ids, "b", 1)).toBe("c");
    expect(nextGridPostId(ids, "b", -1)).toBe("a");
    expect(nextGridPostId(ids, "a", -1)).toBeNull();
    expect(nextGridPostId(ids, "d", 1)).toBeNull();
    expect(nextGridPostId([...ids, "e"], "d", 1)).toBe("e");
    expect(nextGridPostId(ids, "not in grid", 1)).toBeNull();
  });

  it("preserves visible tile order, ignores story-only entries in Posts and deduplicates pages", () => {
    const post = (id: string, story = false) => ({ id, story, kind: "note" }) as CommunityPost;
    const entries = [post("c"), post("story", true), post("b"), post("b"), post("a")];
    expect(gridPostIds(entries, "posts")).toEqual(["c", "b", "a"]);
    expect(gridPostIds(entries, "reposts")).toEqual(["c", "story", "b", "a"]);
  });

  it("keeps other authors off Posts and navigates Tagged independently", () => {
    const post = (id: string, user_id: string, story = false) => ({ id, story, kind: "note", author: { user_id } }) as CommunityPost;
    const own = post("own", "person");
    const tagged = post("tagged", "other");
    expect(gridPostIds([tagged, own, post("story", "person", true)], "posts", "person")).toEqual(["own"]);
    expect(gridPostIds([tagged, tagged, post("story", "other", true)], "tagged")).toEqual(["tagged"]);
  });

  it("separates vertical swipes from carousel swipes, diagonal drags, and taps", () => {
    expect(gridSwipeDirection(9, -100)).toBe(1);
    expect(gridSwipeDirection(-9, 100)).toBe(-1);
    expect(gridSwipeDirection(100, -20)).toBeNull();
    expect(gridSwipeDirection(70, 75)).toBeNull();
    expect(gridSwipeDirection(0, -12)).toBeNull();
    expect(gridSwipeDirection(0, -56)).toBe(1);
  });
});
