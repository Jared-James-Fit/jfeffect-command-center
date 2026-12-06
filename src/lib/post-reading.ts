import type { CommunityPost } from "./community";
import { deckHeadline, deckOf } from "./post-decks";

export type ReadingFormat = "bodybuilding" | "anime";
export type ReadingEvent = "view" | "offered" | "opened" | `slide-${number}`;
export type ReadingPost = {
  post_id: string;
  format: ReadingFormat;
  title: string;
  created_at: string;
  insight_day: string | null;
  slide_count: number;
  viewers: number;
  second_slide: number;
  finished: number;
  slide_reach: number[];
  caption_offered: number;
  caption_opens: number;
};

type Subject = Pick<CommunityPost, "series" | "series_extra" | "series_data" | "deck" | "caption">;

export function bodybuildingKey(post: Pick<Subject, "series" | "series_extra" | "series_data">) {
  const data = (post.series_extra ?? post.series_data) as { key?: string; track?: string } | null;
  return post.series === "lesson" && (data?.track === "hypertrophy" || data?.track === "methods" ||
    (typeof data?.key === "string" && data.key.startsWith("bb-")));
}

export function readingSubject(post: Subject, anime: boolean) {
  if (bodybuildingKey(post)) {
    const deck = deckOf(post);
    if (deck && deck.slides.length >= 2)
      return { format: "bodybuilding" as const, slides: deck.slides.length, title: deckHeadline(deck) };
  }
  if (post.series === "daily_visual" && anime && post.caption?.trim())
    return { format: "anime" as const, slides: 1, title: post.caption.trim().split("\n")[0] };
  return null;
}

/** Each stored event represents one reader once for this post and milestone. */
export function readingEvents(format: ReadingFormat, count: number, events: readonly string[]): ReadingEvent[] {
  const marked = new Set<ReadingEvent>();
  for (const event of events) {
    if (format === "bodybuilding" && /^slide-[1-9]\d?$/.test(event) && Number(event.slice(6)) <= count)
      marked.add(event as ReadingEvent);
    else if (format === "anime" && (event === "offered" || event === "opened")) {
      marked.add("offered");
      marked.add(event);
    } else if (event !== "view") continue;
    marked.add("view");
  }
  return [...marked];
}
