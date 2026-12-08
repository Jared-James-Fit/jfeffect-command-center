import { isWorkoutCard, type CommunityPost } from "@/lib/community";

/** A snapshot of the tiles the viewer actually tapped, with a key to read more of that grid. */
export type ProfilePostGrid = { userId: string; kind: "posts" | "reposts" | "tagged" | "archived"; ids: string[] };
export type GridDirection = -1 | 1;

/** Use the profile's own filters and retain the visible left-to-right, top-to-bottom order. */
export function profileGridPosts(posts: readonly CommunityPost[], kind: ProfilePostGrid["kind"], userId?: string): CommunityPost[] {
  const seen = new Set<string>();
  return posts.filter((p) => {
    if ((kind === "posts" || kind === "tagged") && (p.story || isWorkoutCard(p))) return false;
    if (kind === "posts" && userId && p.author?.user_id !== userId) return false;
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });
}

export function gridPostIds(posts: readonly CommunityPost[], kind: ProfilePostGrid["kind"], userId?: string): string[] {
  return profileGridPosts(posts, kind, userId).map((p) => p.id);
}

export function nextGridPostId(ids: readonly string[], current: string, direction: GridDirection): string | null {
  const at = ids.indexOf(current);
  return at < 0 ? null : ids[at + direction] ?? null;
}

/** Axis lock: a diagonal/horizontal swipe must never advance a post. */
export function gridSwipeDirection(dx: number, dy: number, threshold = 56): GridDirection | null {
  return Math.abs(dy) >= threshold && Math.abs(dy) > Math.abs(dx) * 1.25 ? (dy < 0 ? 1 : -1) : null;
}
