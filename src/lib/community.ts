/**
 * Community sharing — pure types and helpers (no network, no DOM).
 *
 * A community post only stores social data (caption, media, visibility). Every
 * workout number arrives as `WorkoutShareStats`, derived server-side from the
 * same records the recap uses (see migration 20261006090000_community_sharing).
 */
import { filmCaption, type FilmSlide } from "@/lib/workout-film";
import { SOURCE_MAX_BYTES } from "@/lib/video-edit/limits";
import { CREW_UNIT, dualLoad, dualTotal, labelSecondary, otherUnit, recordedLoad, recordedUnit, type WeightUnit } from "@/lib/dual-weight";
import type { ShareCardData, ShareTemplate } from "@/lib/workout-share-card";
import { dayScheduledDate, type WorkoutItem } from "@/lib/workout-today";
import type { LessonExtra, PostSticker } from "@/lib/lessons";
import type { MediaFocus } from "@/lib/photo-frame";

/** Longest workout caption (Instagram's limit). Matches community_posts_caption_check. */
export const CAPTION_MAX = 2200;
export const COMMENT_MAX = 300;
export const FEED_PAGE_SIZE = 10;
/** The first page is smaller: the top of the feed shows sooner, the rest loads as you scroll. */
export const FIRST_FEED_PAGE = 5;
/** A profile grid's pages are whole rows of three: 4 rows to fill the first screen, then 5 at a time. */
export const GRID_FIRST_PAGE = 12;
export const GRID_PAGE_SIZE = 15;

/**
 * Reactions: ❤️ is the one-tap default (tap the heart, or double-tap the
 * post); hold the heart for the other four. One per person per post, and a
 * post shows one number with faces, not split counts.
 */
export const REACTION = { key: "heart", emoji: "❤️", label: "Love it" } as const;
export const REACTIONS = [
  { key: "heart", emoji: "❤️", label: "Love it" },
  { key: "thumbs", emoji: "👍", label: "Like" },
  { key: "bang", emoji: "‼️", label: "Big" },
  { key: "fire", emoji: "🔥", label: "Fire" },
  { key: "laugh", emoji: "😂", label: "Haha" },
] as const;
export type ReactionKey = (typeof REACTIONS)[number]["key"];

export function reactionEmoji(key: string | null | undefined): string | null {
  return REACTIONS.find((r) => r.key === key)?.emoji ?? null;
}

/**
 * Who sees a post. 'followers' is how a private account's crew post is stored
 * (the server picks it; the app always sends 'community' for "everyone I'd
 * normally reach"), and reads as the crew choice in every picker.
 */
export type CommunityVisibility = "community" | "followers" | "close_friends" | "coach" | "private";

/** The picker's choice for a stored audience ('followers' is the crew choice on a private account). */
export function pickerAudience(v: CommunityVisibility | null | undefined): CommunityVisibility {
  return !v || v === "followers" ? "community" : v;
}

/** Reaches everyone the author normally posts to: the whole crew, or a private account's followers. */
export function isCrewAudience(v: CommunityVisibility | null | undefined): boolean {
  return v === "community" || v === "followers";
}

/** Shown when a coach taps a post button while viewing as a client. */
export const PREVIEW_ONLY_MESSAGE = "Preview only. This is what they see, but you can't post as them.";

/** Who a post is for. "JF crew" = every active JF Effect client + coaches, never the public. */
export const AUDIENCES: { key: CommunityVisibility; label: string; hint: string }[] = [
  { key: "community", label: "JF crew", hint: "Only JF Effect clients and coaches see it" },
  { key: "close_friends", label: "Close friends", hint: "Only the people on your Close Friends list" },
  { key: "coach", label: "My coach", hint: "Just you and your coach" },
  { key: "private", label: "Only me", hint: "Saved to your profile, nobody else sees it" },
];

export type RecordScope = "atpr" | "program_pr" | "block_pr";

export type WorkoutShareStats = {
  /** The public session label: "Block 1 · Week 2", else "Friday session". */
  workout_title: string;
  /** The day's own name, prefix off ("Primary Deadlift"); only when it's plain training language. */
  workout_name?: string | null;
  /** The block's focus as a short label ("Hypertrophy", "Volume 5s/7s"). */
  phase?: string | null;
  completed_at: string;
  duration_min: number | null;
  working_sets: number;
  tonnage_kg: number;
  /** load_kg is null when the athlete hid their weights; `unit` is the unit its set was typed in. */
  top_lift: { exercise_name: string; reps: number; load_kg: number | null; unit?: WeightUnit | null } | null;
  pr_count: number;
  prs: { exercise_name: string; reps: number; load_kg: number | null; unit?: WeightUnit | null; scope: RecordScope }[];
  /** The unit most of the workout's weights were typed in: its volume reads in it (dual-weight.ts). */
  unit?: WeightUnit | null;
  /** Completed sessions in the same local month / week, up to and including this one. */
  month_sessions?: number;
  week_sessions?: number;
  /** Present on the composer preview and the post detail (not in the feed). */
  exercises?: CommunityExercise[];
  /* Composer preview only (community_completion_extras): the athlete's own workout. */
  /** The workout's local date, YYYY-MM-DD, in the athlete's time zone. */
  local_date?: string;
  total_reps?: number;
  /** "Workout #71" — every finished session up to this one. */
  lifetime_sessions?: number;
  /** Weeks in a row with at least one workout, this one included. */
  streak_weeks?: number;
  /** Local days trained in the 4 Mon–Sun weeks ending this week. */
  days_trained?: string[];
  /** The same workout (same day name) the last time they did it. */
  prev?: { completed_at: string; tonnage_kg: number; working_sets: number; unit?: WeightUnit | null; top_lift: { exercise_name: string; reps: number; load_kg: number | null; unit?: WeightUnit | null } | null } | null;
};

/** One line of the workout breakdown (rows of the same lift merged). */
export type CommunityExercise = {
  name: string;
  sets: number;
  best_load_kg: number | null;
  best_reps: number | null;
  /** The unit the best set was typed in. */
  best_unit?: WeightUnit | null;
  max_reps: number | null;
  max_seconds: number | null;
  pr: RecordScope | null;
  /**
   * Its working sets in the order they were done (community_workout_exercises,
   * Nov 21 2026): the weight as typed and its unit (`v`, `u`), the kg mirror,
   * reps, RPE, a timed set's seconds and how the load counts (`lt`). A post
   * that hides its weights has no `v` / `kg`. Missing on an older read.
   */
  set_list?: WorkoutSetEntry[] | null;
};

export type WorkoutSetEntry = {
  v?: number | null;
  u?: WeightUnit | null;
  kg?: number | null;
  reps?: number | null;
  rpe?: number | null;
  secs?: number | null;
  lt?: "external" | "bodyweight" | "assisted" | string | null;
};

export type CommunityAuthor = {
  user_id: string;
  name: string;
  avatar_url: string | null;
  is_coach: boolean;
  /** Coaches: "Coach · JF Effect". */
  title?: string | null;
  /** Their @username, without the @ (community_author). */
  username?: string | null;
  /** Their membership badge, from what they actually have (null: staff, or hidden). */
  badge?: "coaching" | "premium" | "member" | "free" | null;
  /** A disclosed virtual Crew account run by JF Effect. */
  virtual?: boolean | null;
};

export type CommunitySeries =
  | "monday_motivation"
  | "tuesday_tips"
  | "wednesday_wins"
  | "try_it_thursday"
  | "finish_strong_friday"
  | "saturday_spirit"
  | "sunday_recap"
  /** A coach lesson (lessons.ts): the five lesson days, planned and reviewed ahead. */
  | "lesson";

/** The daily coach posts, Monday first: name + the one-line idea behind each. */
export const SERIES_LABEL: Record<CommunitySeries, { name: string; tagline: string; short: string }> = {
  monday_motivation: { name: "Monday Motivation", tagline: "Set the standard", short: "Mon" },
  tuesday_tips: { name: "Tuesday Tips & Tricks", tagline: "Worth testing", short: "Tue" },
  wednesday_wins: { name: "Wednesday Wins", tagline: "Last week's work", short: "Wed" },
  try_it_thursday: { name: "Try it Thursday", tagline: "Try a feature", short: "Thu" },
  finish_strong_friday: { name: "Finish Strong Friday", tagline: "Finish what you started", short: "Fri" },
  saturday_spirit: { name: "Saturday Spirit", tagline: "Trust the process", short: "Sat" },
  sunday_recap: { name: "Sunday Recap", tagline: "How the week went", short: "Sun" },
  lesson: { name: "Coach's lesson", tagline: "One thing worth knowing", short: "Learn" },
};

/** Tuesday's kinds of tip, as the little tag on the post. */
export const TIP_KIND_LABEL: Record<string, string> = {
  cue: "Cue to test",
  habit: "Workout habit",
  mindset: "Mindset",
  externals: "Control what you can",
};

export type CommunityPost = {
  id: string;
  created_at: string;
  visibility: CommunityVisibility;
  caption: string | null;
  media_path: string | null;
  media_thumb_path: string | null;
  media_type: "image" | "video" | null;
  media_width: number | null;
  media_height: number | null;
  /** Slides 2..10 of a carousel, in order (the cover is media_*). Missing / null = one. */
  extra_media?: PostSlide[] | null;
  /** A workout film's clip captions, keyed by path (workout-film.ts). */
  film?: FilmSlide[] | null;
  /** Which part of the cover shows when the feed or the grid crops it (a clip's framing); centred when unset. */
  media_focus?: MediaFocus | null;
  /** A story (STORY on the camera): 24h in the story rail, never in the feed or on the profile grid. */
  story?: boolean;
  /** null for coach notes (no workout behind them). */
  completion_id: string | null;
  /** "workout" (a session) or "note" (a coach's text post). Missing = workout. */
  kind?: "workout" | "note";
  /** A daily post, "holiday" (a coach post on a big holiday, with its picture in series_extra) or "daily_visual" (a daily picture, daily-visuals.ts). */
  series?: CommunitySeries | "holiday" | "daily_visual" | null;
  /** A featured quote on a note: always from the verified library. */
  quote?: string | null;
  quote_author?: string | null;
  quote_source?: string | null;
  /** Wednesday Wins / Sunday Recap: the crew's numbers for the week, shown as a card. A birthday post: whose birthday (extraBirthday). */
  series_data?: WinsStats | RecapStats | BirthdayMark | null;
  /** Tuesday / Thursday / Saturday: what the post shows besides its words. */
  series_extra?: SeriesExtra | null;
  /** An automated post's slides and its own caption (post-decks.ts `deckOf` reads it, wherever it rides). */
  deck?: unknown;
  /** A note that is someone's comment, shared to the feed. */
  shared_comment?: SharedComment | null;
  edited_at?: string | null;
  /** Set when the post was made while the session was still open ("Locked in"). */
  locked_in_at?: string | null;
  /** The session hasn't been finished yet (a lock-in waiting on its numbers). */
  live?: boolean;
  /** The day's title, available before any stats exist. */
  session_title?: string | null;
  /** The author hid their weights (loads are already removed for everyone else). */
  hide_loads?: boolean;
  is_mine: boolean;
  author: CommunityAuthor;
  /** null when the workout was reopened — the post then shows photo + caption only. */
  stats: WorkoutShareStats | null;
  reactions: Partial<Record<ReactionKey, number>>;
  my_reaction: ReactionKey | null;
  /** Set while the author has it archived (only they can see it, in Archived). */
  archived_at?: string | null;
  /** Who an archived post goes back to when restored. */
  archived_from?: CommunityVisibility | null;
  /** Everyone who reacted (any key). Missing on older cached posts. */
  reaction_count?: number;
  /** The first few people who gave it 🔥: coaches first, then newest. */
  reactors?: Reactor[];
  coach_reactions: { name: string; emoji: ReactionKey }[];
  /** Everyone the caption names (tappable), in caption order. */
  mentions?: CommunityMention[];
  /** A community post about 1-3 people: shown with the author ("Jared and Dwayne"), on their profiles too. */
  collaborators?: CommunityAuthor[];
  comment_count: number;
  coach_commented: boolean;
  /** The comment the post's author pinned (shown first, in the feed and the sheet). */
  pinned_comment_id?: string | null;
  /** Up to 2 comments for the feed: the pinned one first, then the newest. */
  comment_preview?: CommentPreview[];
  /** A poll on a coach's text post (null / missing = none). */
  poll?: CommunityPoll | null;
  /** A story sticker (poll, slider, question box), answered from the story. */
  sticker?: PostSticker | null;
  /** A GIF from the library on the post (its public link). */
  gif_url?: string | null;
  /** A voice memo on the post. */
  audio?: { path: string; duration: number | null } | null;
  /** Pulse: posted by itself when the workout was finished (until the author adds to it). */
  auto?: boolean;
  /** Your own posts only: how many have seen it, and the three latest (named) faces. */
  views?: { count: number; faces: CommunityAuthor[] } | null;
  /** You've seen it (on any device): what rings people in the story rail. */
  seen?: boolean;
  /** You saved it (Saved is private: only you ever see it). */
  saved?: boolean;
  /** Your repost of it, with the note that floats on it. */
  my_repost?: { note: string | null; at: string } | null;
  /** How many people reposted it. */
  repost_count?: number;
  /** A crew-wide post that isn't yours (and isn't an automatic story): you can repost it. */
  can_repost?: boolean;
  /** Where it sits in a list: its latest repost you may see (the feed), when you saved it (Saved), else when it was posted. */
  feed_at?: string;
  /** The Crew feed: new to you this visit (it leads the feed, above "You're all caught up"). */
  fresh?: boolean;
  /** The feed: who reposted it, people you follow first (up to 3, each with their note). */
  reposted_by?: Reposter[] | null;
  /** The feed: how many reposts of it you may see. */
  reposters_count?: number;
  /** A story made with Add to your story: the post it shares (null when it's gone or you can't see it). */
  shared_post?: SharedPostRef | null;
};

/** The post a story shares (Instagram's "Add to your story"): View post opens it. */
export type SharedPostRef = { id: string; author: CommunityAuthor; kind: string | null; series: string | null };

/**
 * Instagram's "Add to your story": your own post, or someone's post shared
 * with the whole crew; never a story or an automatic workout story (the
 * database says the same, community_share_refusal).
 */
export function canShareToStory(p: Pick<CommunityPost, "story" | "auto" | "is_mine" | "visibility" | "archived_at">): boolean {
  if (p.story || p.auto || p.archived_at) return false;
  return p.is_mine || p.visibility === "community";
}

/** The post "View post" opens from a story: the one it shares, else itself. */
export function storyTarget(p: Pick<CommunityPost, "id" | "shared_post">): string {
  return p.shared_post?.id ?? p.id;
}

/**
 * The one link a story keeps to a page (Nov 25 2026): "View workout" on a workout's win, "View Marc's post" /
 * "View post" on a story that shares a post. Any other story is the whole thing, with its likes, comments, replies and
 * share right in the viewer, so it has no link (null) and never opens a page of its own.
 */
export function storyLinkLabel(p: Pick<CommunityPost, "series" | "stats" | "auto" | "media_type" | "gif_url" | "author" | "shared_post">): string | null {
  if (storyFrameKind(p) === "win") return "View workout";
  const shared = p.shared_post;
  if (!shared) return null;
  return shared.author.user_id !== p.author.user_id ? `View ${shared.author.name.split(" ")[0]}'s post` : "View post";
}

/** Someone on a post's Activity: what they did with it (only what they did shows). */
export type ActivityPerson = CommunityAuthor & {
  viewed_at?: string;
  reaction?: ReactionKey;
  reacted_at?: string;
  shared_at?: string;
  share_id?: string;
  reposted_at?: string;
  /** It's you: shown only for your own like on your own post. */
  is_me?: boolean;
};
/** A post's (or story's) Activity, for the person who posted it (community_post_activity). */
export type PostActivity = { views: number; likes: number; shares: number; reposts: number; people: ActivityPerson[] };
export type ActivityFilter = "all" | "likes" | "shares" | "reposts";

/** Who to show under a tab: likes = reacted, shares = added it to their story, reposts = reposted it. */
export function activityPeople(people: readonly ActivityPerson[], f: ActivityFilter): ActivityPerson[] {
  if (f === "likes") return people.filter((p) => !!p.reaction);
  if (f === "shares") return people.filter((p) => !!p.shared_at);
  if (f === "reposts") return people.filter((p) => !!p.reposted_at);
  return [...people];
}

/** The line under someone's name, only when it says more than their photo's badge: it's you, they shared it or reposted it. */
export function activityNote(p: ActivityPerson): string | null {
  if (p.is_me) return "You";
  if (p.shared_at) return "Shared to their story";
  if (p.reposted_at) return "Reposted";
  return null;
}

/** Someone who reposted a post, with the note they put on it. */
export type Reposter = CommunityAuthor & { note: string | null; at: string; is_me?: boolean };

/** A repost note: at most this many characters (an emoji is enough; a line break counts as one). */
export const REPOST_NOTE_MAX = 60;
/** …on at most this many lines (Return starts a new one, like Instagram's). */
export const REPOST_NOTE_MAX_LINES = 6;
/** Quick picks for a repost note. */
export const REPOST_NOTE_EMOJI = ["🔥", "💪", "🙌", "👏", "💯", "😂", "❤️", "🐐"] as const;

/**
 * The note as it's kept (the database does the same, `community_repost_note_clean`):
 * its line breaks stay (blank lines too, but none at the ends), spaces inside a
 * line fold to one, at most 6 lines (extra ones join the last) and 60 characters.
 */
export function cleanRepostNote(note: string | null | undefined): string | null {
  let lines = (note ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+/g, " ").trim());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  if (!lines.length) return null;
  if (lines.length > REPOST_NOTE_MAX_LINES) {
    lines = [...lines.slice(0, REPOST_NOTE_MAX_LINES - 1), lines.slice(REPOST_NOTE_MAX_LINES - 1).join(" ").replace(/\s+/g, " ").trim()];
  }
  return [...lines.join("\n")].slice(0, REPOST_NOTE_MAX).join("").replace(/\s+$/, "") || null;
}

/** How many lines a note being written has (Return makes a new one). */
export function noteLineCount(text: string): number {
  return text.replace(/\r\n?/g, "\n").split("\n").length;
}

/**
 * A note being written, kept to what it can hold: Return on the last line
 * allowed does nothing, a pasted 7th line joins the 6th, and typing stops at
 * 60 characters (emoji count once).
 */
export function fitRepostNoteDraft(prev: string, next: string): string {
  let t = next.replace(/\r\n?/g, "\n");
  const lines = t.split("\n");
  if (lines.length > REPOST_NOTE_MAX_LINES) {
    if (noteLineCount(prev) >= REPOST_NOTE_MAX_LINES) return prev;
    t = [...lines.slice(0, REPOST_NOTE_MAX_LINES - 1), lines.slice(REPOST_NOTE_MAX_LINES - 1).join(" ")].join("\n");
  }
  const chars = [...t];
  return chars.length > REPOST_NOTE_MAX ? chars.slice(0, REPOST_NOTE_MAX).join("") : t;
}

/** Only emoji (up to 3): shown big, like Instagram's notes. */
export function isEmojiOnly(note: string | null | undefined): boolean {
  const t = (note ?? "").replace(/\s+/g, "");
  if (!t) return false;
  const glyphs = typeof Intl !== "undefined" && "Segmenter" in Intl
    ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t)].map((g) => g.segment)
    : t.match(/\p{Extended_Pictographic}(\uFE0F|\u200D\p{Extended_Pictographic})*/gu) ?? [t];
  return glyphs.length <= 3 && glyphs.every((g) => /\p{Extended_Pictographic}/u.test(g));
}

/**
 * Someone else's repost whose note floats on the post: the first (in feed
 * order) that has one. Yours isn't one of them: it rides on `my_repost`.
 */
export function floatingNote(post: Pick<CommunityPost, "reposted_by">): Reposter | null {
  return (post.reposted_by ?? []).find((r) => !r.is_me && !!r.note?.trim()) ?? null;
}

/** "Vicky reposted", "Vicky and Dwayne reposted", "Vicky and 3 others reposted", "You reposted". */
export function repostedLine(post: Pick<CommunityPost, "reposted_by" | "reposters_count">): string | null {
  const by = post.reposted_by ?? [];
  if (!by.length) return null;
  const total = Math.max(post.reposters_count ?? by.length, by.length);
  const first = by[0].is_me ? "You" : by[0].name;
  const rest = total - 1;
  if (rest <= 0) return `${first} reposted`;
  if (rest === 1 && by[1]) return `${first} and ${by[1].is_me ? "you" : by[1].name} reposted`;
  return `${first} and ${rest} others reposted`;
}

/**
 * Following: people's own posts (never an automated one: a lesson, the daily
 * series, Wins, a holiday, a birthday; those are Crew's), yours, the people you
 * follow's (or one of them is on it), and what you or they reposted. The
 * server reads the same rule (community_feed_ranked `_following`); the story
 * rail on the Following tab reads this one.
 */
export function inFollowingFeed(
  post: Pick<CommunityPost, "is_mine" | "author" | "collaborators" | "reposted_by" | "my_repost"> & Partial<Pick<CommunityPost, "series" | "series_data">>,
  followingIds: ReadonlySet<string>,
): boolean {
  if (post.series || extraBirthday({ series: post.series ?? null, series_data: post.series_data ?? null })) return false;
  return post.is_mine
    || followingIds.has(post.author.user_id)
    || !!post.collaborators?.some((c) => followingIds.has(c.user_id))
    || !!post.my_repost
    || !!post.reposted_by?.some((r) => followingIds.has(r.user_id));
}

/** Can this person repost it (their own posts included), or take back their repost? The server decides (`can_repost`). */
export function showRepostButton(post: Pick<CommunityPost, "can_repost" | "my_repost">): boolean {
  return !!post.can_repost || !!post.my_repost;
}

/** A comment line under a post in the feed (Instagram style). */
export type CommentPreview = {
  id: string;
  body: string;
  author: CommunityAuthor;
  pinned: boolean;
  /** It has a photo / video (the feed says so instead of showing it). */
  media: boolean;
  created_at: string;
};

export const COMMENT_PREVIEW_MAX = 2;

/**
 * The feed's comment preview from a full thread: visible top-level comments, the pinned
 * one first, then the newest. Mirrors community_comment_preview() so the feed updates the
 * moment you comment or pin, without a refetch.
 */
export function buildCommentPreview(
  comments: Array<Pick<CommunityComment, "id" | "parent_id" | "hidden" | "body" | "author" | "media" | "created_at">>,
  pinnedId: string | null | undefined,
): CommentPreview[] {
  return comments
    .filter((c) => !c.parent_id && !c.hidden)
    .sort((a, b) => Number(b.id === pinnedId) - Number(a.id === pinnedId) || b.created_at.localeCompare(a.created_at))
    .slice(0, COMMENT_PREVIEW_MAX)
    .map((c) => ({ id: c.id, body: (c.body ?? "").slice(0, 160), author: c.author, pinned: c.id === pinnedId, media: !!c.media, created_at: c.created_at }));
}

/** Top-level threads with the pinned one moved to the top (the rest keep their order). */
export function pinnedFirst<T extends { comment: { id: string } }>(threads: T[], pinnedId: string | null | undefined): T[] {
  if (!pinnedId) return threads;
  const i = threads.findIndex((t) => t.comment.id === pinnedId);
  return i <= 0 ? threads : [threads[i], ...threads.slice(0, i), ...threads.slice(i + 1)];
}

export type Reactor = CommunityAuthor & { is_me?: boolean };

/** Someone a caption names: tappable there. `text` is how it names them ("@Dwayne", "Dwayne"). */
export type CommunityMention = CommunityAuthor & { text: string | null };

export type MentionSegment = { text: string; mention?: CommunityMention };

const WORD = /[\p{L}\p{N}_]/u;

/**
 * A caption cut into plain text and the names it mentions (case-insensitive,
 * whole words only, every time they appear; the longer name wins where two
 * start at the same spot).
 */
export function splitMentions(text: string, mentions: CommunityMention[] | null | undefined): MentionSegment[] {
  const list = (mentions ?? []).filter((m) => m.text && m.text.trim());
  if (!text || !list.length) return [{ text }];
  const lower = text.toLowerCase();
  const hits: { start: number; end: number; m: CommunityMention }[] = [];
  for (const m of list) {
    const needle = m.text!.toLowerCase();
    for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, at + 1)) {
      const before = at > 0 ? text[at - 1] : "";
      const after = text[at + needle.length] ?? "";
      if ((needle.startsWith("@") || !before || !WORD.test(before)) && !(before === "@" && !needle.startsWith("@")) && (!after || !WORD.test(after))) {
        hits.push({ start: at, end: at + needle.length, m });
      }
    }
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: MentionSegment[] = [];
  let i = 0;
  for (const h of hits) {
    if (h.start < i) continue; // inside one already taken
    if (h.start > i) out.push({ text: text.slice(i, h.start) });
    out.push({ text: text.slice(h.start, h.end), mention: h.m });
    i = h.end;
  }
  if (i < text.length) out.push({ text: text.slice(i) });
  return out;
}

/**
 * A caption as the crew reads it: everyone it tags shows as their @username,
 * Instagram's way, whatever the caption typed ("Marc", "@Marc"). Someone
 * without a username keeps the words the caption used. Running it again
 * changes nothing, so any screen can call it.
 */
export function withHandles(
  text: string,
  mentions: CommunityMention[] | null | undefined,
): { text: string; mentions: CommunityMention[] } {
  const list = mentions ?? [];
  const parts = splitMentions(text, list);
  if (!parts.some((p) => p.mention?.username)) return { text, mentions: list };
  return {
    text: parts.map((p) => (p.mention?.username ? `@${p.mention.username}` : p.text)).join(""),
    mentions: list.map((m) => (m.username ? { ...m, text: `@${m.username}` } : m)),
  };
}

/**
 * Where a long caption can be cut in the feed without stopping mid-thought:
 * the end of a line or paragraph, a sentence (. ! ? …) or an emoji, when
 * more words follow. Ascending character offsets; the full length is never
 * one (that's "show everything").
 */
export function captionBreaks(text: string): number[] {
  const out = new Set<number>();
  for (const m of text.matchAll(/[.!?…]+(?=\s)|\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*(?=\s)|(?=\n)/gu)) {
    const end = (m.index ?? 0) + m[0].length;
    if (end > 0 && text.slice(end).trim()) out.add(end);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * The "@…" being typed right before the caret, if any (a name can have one
 * space: "@Alyssa Am"). null when the caret isn't in a mention.
 */
export function mentionQuery(value: string, caret: number): { query: string; start: number } | null {
  const before = value.slice(0, Math.max(0, caret));
  const m = /(^|[\s(])@([^\s@]{0,24}(?: [^\s@]{0,24})?)$/u.exec(before);
  if (!m) return null;
  return { query: m[2], start: before.length - m[2].length - 1 };
}

/** People who fit what's typed after "@", best first (name or @username starts with it, then any word of the name does). */
export function suggestMentions<T extends { name: string; username?: string | null }>(people: T[], query: string, max = 6): T[] {
  const q = query.trim().replace(/^@+/, "").trim().replace(/\s+/g, " ").toLowerCase();
  if (!q) return people.slice(0, max);
  const starts = people.filter((p) => p.name.toLowerCase().startsWith(q) || !!p.username?.toLowerCase().startsWith(q));
  const words = people.filter((p) => !starts.includes(p) && ` ${p.name.toLowerCase()}`.includes(` ${q}`));
  return [...starts, ...words].slice(0, max);
}

/** The kinds a post got, most given first (for the little ❤️🔥😂 beside the names). */
export function reactionKinds(post: Pick<CommunityPost, "reactions">, max = 3): string[] {
  return Object.entries(post.reactions ?? {})
    .filter(([, n]) => (n ?? 0) > 0)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    .map(([k]) => reactionEmoji(k))
    .filter((e): e is string => !!e)
    .slice(0, max);
}

export function reactionTotal(post: Pick<CommunityPost, "reaction_count" | "reactions">): number {
  if (typeof post.reaction_count === "number") return post.reaction_count;
  return Object.values(post.reactions ?? {}).reduce((a, b) => a + (b ?? 0), 0);
}

/**
 * "Nicole" · "You and Nicole" · "Jared, Vicky and Nicole" ·
 * "Jared, Vicky and 3 others". You always come first.
 */
export function reactorsLine(post: Pick<CommunityPost, "reaction_count" | "reactions" | "reactors">): string | null {
  const total = reactionTotal(post);
  if (total <= 0) return null;
  const people = [...(post.reactors ?? [])].sort((a, b) => Number(!!b.is_me) - Number(!!a.is_me));
  const names = people.map((r) => (r.is_me ? "You" : r.name));
  if (names.length === 0) return `${total} ${total === 1 ? "person" : "people"}`;
  if (total === 1) return names[0];
  if (total === 2 && names.length >= 2) return `${names[0]} and ${names[1]}`;
  if (total === 3 && names.length >= 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  const shown = names.slice(0, 2);
  const rest = total - shown.length;
  return `${shown.join(", ")} and ${rest} ${rest === 1 ? "other" : "others"}`;
}

/**
 * Instagram's line under a post: "Liked by Marc and 12 others", "Liked by
 * you and Nicole". Null when nobody has. The names are reactorsLine's.
 */
export function likedByLine(post: Pick<CommunityPost, "reaction_count" | "reactions" | "reactors">): { lead: string; who: string } | null {
  const who = reactorsLine(post);
  if (!who) return null;
  return { lead: "Liked by", who: who.replace(/^You\b/, "you") };
}

/**
 * Who's "you" in a list of people, seen as `viewer` (View as client: the
 * client being previewed, never the coach whose login loaded it). `null`
 * viewer = the list as it came.
 */
export function reactorsSeenAs<T extends { is_me?: boolean }>(people: T[], viewer: string | null, idOf: (p: T) => string): T[] {
  if (viewer === null) return people;
  return people.map((p) => {
    const mine = !!viewer && idOf(p) === viewer;
    return mine === !!p.is_me ? p : { ...p, is_me: mine };
  });
}

/** Someone in the crew (Crew tab). Counts only include posts you can see. */
export type CommunityMember = {
  author: CommunityAuthor;
  bio: string | null;
  /** Their @username (without the @). */
  username?: string | null;
  /** Private account: following them sends a request. */
  is_private?: boolean;
  posts: number;
  last_post_at: string | null;
  live: boolean;
  /** Their latest session, only if it was in the last 7 days (a quiet stretch is never shown). */
  trained_at?: string | null;
  /** Days they trained this week, 1 = Monday … 7 = Sunday (the community's week, Winnipeg time). */
  week_days?: number[];
  /** Their first session (the profile shows it too). */
  training_since?: string | null;
};

/** "Trained today" / "Trained yesterday" / "Trained Tue"; null when it's been more than a week. */
export function trainedLabel(iso: string | null | undefined, now = new Date()): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(+d)) return null;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff <= 0) return "Trained today";
  if (diff === 1) return "Trained yesterday";
  if (diff > 7) return null;
  return `Trained ${d.toLocaleDateString(undefined, { weekday: "short" })}`;
}

/** Today in the community's week (1 = Monday … 7 = Sunday, Winnipeg time). */
export function communityIsoDow(now = new Date()): number {
  const wd = now.toLocaleDateString("en-US", { timeZone: "America/Winnipeg", weekday: "short" });
  return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(wd) + 1 || 1;
}

export type CommunityPostDetail = CommunityPost & { exercises: CommunityExercise[] };

export type CommunityProfile = {
  author: CommunityAuthor;
  bio: string | null;
  is_me: boolean;
  posts: number;
  /** Your own profile only: how many posts you have archived. */
  archived?: number | null;
  training_since: string | null;
  /** Private account: posts and lists only for approved followers. */
  is_private?: boolean;
  /** You can see their posts, lists and counts (public, you follow them, it's you, or you're staff). */
  can_see?: boolean;
  followers?: number;
  following?: number;
  /** @username (without the @). */
  username?: string | null;
  /** What they train (keys from DISCIPLINES, up to 3) and their gym, if they added them. */
  disciplines?: string[];
  home_gym?: string | null;
  /** People you follow who follow them ("Followed by Nicole + 2 more"); not on your own profile. */
  followed_by?: { count: number; names: string[] } | null;
  /** One of you blocked the other: nothing to see either way. */
  blocked?: boolean;
  /** You blocked them (so you can unblock). */
  blocked_by_me?: boolean;
  /** How many posts they reposted (their Reposts tab shows when there are some). */
  reposts?: number;
};

export type CommunityActivity = { enabled: boolean; unseen: number; seen_at: string | null };

export const BIO_MAX = 150;

/**
 * Where the Crew feed carries on (community_feed_ranked): the posts new to you
 * by rank, then everything else by time, all against one moment (`seen_before`,
 * when the visit started), so every page and refetch of a visit agrees.
 */
export type FeedCursor = { phase: "fresh" | "rest"; seen_before: string; score?: number; at?: string; id?: string };

export type CommunityFeedPage = {
  posts: CommunityPost[];
  has_more: boolean;
  /** The Crew feed only: the next page's cursor. */
  cursor?: FeedCursor | null;
  /** The Crew feed only: the moment "new to you" is measured against. */
  seen_before?: string;
  /** The Crew feed's first page: how many posts are new to you. */
  fresh_total?: number | null;
};

/** The Crew feed's next page, or null at the end. */
export function feedCursorOf(page: CommunityFeedPage): FeedCursor | null {
  return page.has_more && page.cursor ? page.cursor : null;
}

/** Each post once, where it first came (the crew can like a post between two pages and move it up a place). */
export function uniquePosts<T extends { id: string }>(posts: T[]): T[] {
  const seen = new Set<string>();
  return posts.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
}

/**
 * Where "You're all caught up" goes in the Crew feed: before the first post
 * you'd already seen, when posts new to you came before it. null = no line
 * (nothing new, or the new posts haven't run out yet).
 */
export function caughtUpAt(posts: { fresh?: boolean }[]): number | null {
  const i = posts.findIndex((p) => p.fresh === false);
  return i > 0 && posts.slice(0, i).some((p) => p.fresh) ? i : null;
}

export type CommentMedia = {
  /** A GIF's / sticker's is its public link (the library or KLIPY). */
  path: string;
  thumb: string | null;
  type: "image" | "video" | "gif" | "sticker" | "audio";
  width: number | null;
  height: number | null;
  /** A voice memo's length in seconds. */
  duration?: number | null;
};

export type CommunityComment = {
  id: string;
  /** The top-level comment this replies to (replies are one level deep). */
  parent_id?: string | null;
  body: string;
  created_at: string;
  author: CommunityAuthor;
  /** Who a reply is to, when it isn't the writer replying to themself. */
  reply_to?: string | null;
  reply_to_username?: string | null;
  media?: CommentMedia | null;
  likes?: number;
  liked?: boolean;
  /** Hidden by the post's owner / a coach. Only they are told. */
  hidden?: boolean;
  is_mine?: boolean;
  /** The writer, the post's owner and coaches. */
  can_delete: boolean;
  /** The post's owner and coaches, on other people's comments. */
  can_hide?: boolean;
  /** Comments on community posts can be shared as their own post. */
  can_share?: boolean;
  /** Still sending (optimistic): shown dimmed, no actions yet. */
  pending?: boolean;
  /** A local preview while the photo / video uploads. */
  local_preview?: string | null;
};

/** A comment someone shared as its own post. `gone` once it's deleted or hidden. */
export type SharedComment =
  | {
      id: string;
      post_id: string;
      body: string;
      created_at: string;
      author: CommunityAuthor;
      /** Whose post it was on. */
      post_author: string | null;
      media: CommentMedia | null;
      gone?: undefined;
    }
  | { gone: true };

/** A top-level comment followed by its replies, oldest first (how the thread reads). */
export function threadComments(list: CommunityComment[]): { comment: CommunityComment; replies: CommunityComment[] }[] {
  const tops: { comment: CommunityComment; replies: CommunityComment[] }[] = [];
  const byId = new Map<string, { comment: CommunityComment; replies: CommunityComment[] }>();
  for (const c of list) {
    if (c.parent_id) continue;
    const t = { comment: c, replies: [] as CommunityComment[] };
    tops.push(t);
    byId.set(c.id, t);
  }
  for (const c of list) {
    if (!c.parent_id) continue;
    const t = byId.get(c.parent_id);
    if (t) t.replies.push(c);
  }
  return tops;
}

/** "1 like" / "12 likes" / null for none. */
export function likesLabel(n: number | null | undefined): string | null {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v) || v <= 0) return null;
  return v === 1 ? "1 like" : `${v} likes`;
}

/* ------------------------------------------------------------------ */
/*  What a card shows                                                  */
/* ------------------------------------------------------------------ */

export type CardStat = {
  value: string;
  label: string;
  /** The same number in the other unit ("8,120 kg"), shown smaller under it. */
  sub?: string | null;
};

/** "1h 14m" / "48m" — never "0m". */
export function formatWorkoutDuration(min: number | null | undefined): string | null {
  const m = Math.round(Number(min ?? 0));
  if (!Number.isFinite(m) || m <= 0) return null;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r}m`;
  return r === 0 ? `${h}h` : `${h}h ${r}m`;
}

type LiftedSet = { reps: number; load_kg: number | null; unit?: WeightUnit | null };

/**
 * "220 kg × 3": the weight in the unit it was typed in, as typed (dual-weight.ts).
 * `unit` is only a fallback for a set that doesn't say its unit; a viewer's
 * own unit never changes how someone else's lift reads.
 */
export function formatTopSet(lift: LiftedSet, unit: "kg" | "lb"): string {
  if (lift.load_kg == null || lift.load_kg <= 0) return `${lift.reps} ${lift.reps === 1 ? "rep" : "reps"}`;
  return `${recordedLoad(lift.load_kg, lift.unit, unit).primary} × ${lift.reps}`;
}

/** The same set's weight in the other unit ("99.8 kg"), or null when it has none (reps only, hidden). */
export function topSetOther(lift: LiftedSet, unit: "kg" | "lb"): string | null {
  if (lift.load_kg == null || lift.load_kg <= 0) return null;
  return recordedLoad(lift.load_kg, lift.unit, unit).secondary;
}

/** One line of text with both units, the other right after the weight: "220 lb (99.8 kg) × 3". */
export function formatTopSetDual(lift: LiftedSet, unit: "kg" | "lb"): string {
  const other = topSetOther(lift, unit);
  if (!other) return formatTopSet(lift, unit);
  return `${recordedLoad(lift.load_kg as number, lift.unit, unit).primary} (${other}) × ${lift.reps}`;
}

/** A workout's volume: in the unit most of its weights were typed in, the other unit as `sub`. */
function volumeStat(s: WorkoutShareStats, unit: "kg" | "lb"): CardStat {
  const t = dualTotal(s.tonnage_kg, recordedUnit(s.unit, unit));
  return { value: t.primary, label: "Volume", sub: t.secondary };
}

/**
 * The 2–4 numbers a card is allowed to show, most meaningful first:
 * duration, working sets, PRs. Tonnage is only a fallback when duration is
 * missing, so a card never reads like a spreadsheet.
 */
export function pickCardStats(s: WorkoutShareStats, unit: "kg" | "lb"): CardStat[] {
  const out: CardStat[] = [];
  const dur = formatWorkoutDuration(s.duration_min);
  if (dur) out.push({ value: dur, label: "Time" });
  if (s.working_sets > 0) out.push({ value: String(s.working_sets), label: s.working_sets === 1 ? "Working set" : "Working sets" });
  if (s.pr_count > 0) out.push({ value: String(s.pr_count), label: s.pr_count === 1 ? "PR" : "PRs" });
  if (!dur && s.tonnage_kg > 0 && out.length < 3) out.push(volumeStat(s, unit));
  return out.slice(0, 3);
}

/** A finished workout's headline: what was trained ("Primary Deadlift"), else the session label. */
export function workoutHeadline(s: Pick<WorkoutShareStats, "workout_title" | "workout_name">): string {
  return s.workout_name?.trim() || s.workout_title;
}

/** Under the headline: block / week and the training phase ("Block 1 · Week 2 · Volume 5s/7s"). */
export function workoutSubtitle(s: Pick<WorkoutShareStats, "workout_title" | "workout_name" | "phase">): string | null {
  const parts = [s.workout_name?.trim() && /^Block \d/.test(s.workout_title) ? s.workout_title : null, s.phase?.trim() || null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * A finished workout's numbers, once each: time, working sets, total volume.
 * PRs are told by the featured lift, so they aren't repeated here.
 */
export function workoutStats(s: WorkoutShareStats, unit: "kg" | "lb"): CardStat[] {
  const out: CardStat[] = [];
  const dur = formatWorkoutDuration(s.duration_min);
  if (dur) out.push({ value: dur, label: "Time" });
  if (s.working_sets > 0) out.push({ value: String(s.working_sets), label: "Sets" });
  if (s.tonnage_kg > 0) out.push(volumeStat(s, unit));
  return out;
}

export const SCOPE_WORD: Record<RecordScope, string> = {
  atpr: "All-time PR",
  program_pr: "Program PR",
  block_pr: "Block PR",
};

/** Reps past this are a rep-out, not the kind of PR a workout leads with. */
export const HEADLINE_PR_MAX_REPS = 10;

/** A barbell squat, bench or deadlift (the competition lift or a barbell variation of it), never a dumbbell, machine, cable, belt or split-squat lift of those families. */
export function isBarbellBigThree(name: string | null | undefined): boolean {
  const n = (name ?? "").toLowerCase();
  return /(squat|bench|deadlift)/.test(n) && !/(dumbbell|\bdb\b|machine|smith|belt|hack|split|bulgarian|goblet|leg press|cable|kettlebell|landmine)/.test(n);
}

/**
 * The PR a workout leads with, wherever it's celebrated or shared (Nov 18
 * 2026): an all-time PR at 10 reps or fewer on the session's main lift (the
 * lift the day is named for, else its heaviest: `top_lift`), else on a
 * barbell squat, bench or deadlift. Every other record (an accessory's 15-rep
 * best, a block or program best the plan was always going to bring) still
 * counts and still shows where the sets are; it just never headlines. In the
 * 30 days to Nov 18, 120 of 165 workouts had a PR of some kind and 57 had
 * this one.
 */
export function headlinePr(s: Pick<WorkoutShareStats, "prs" | "top_lift"> | null | undefined): WorkoutShareStats["prs"][number] | null {
  if (!s?.prs?.length) return null;
  const main = s.top_lift?.exercise_name?.trim().toLowerCase() ?? null;
  const counts = (p: WorkoutShareStats["prs"][number]) => p.scope === "atpr" && p.reps >= 1 && p.reps <= HEADLINE_PR_MAX_REPS;
  return (
    s.prs.find((p) => counts(p) && !!main && p.exercise_name.trim().toLowerCase() === main) ??
    s.prs.find((p) => counts(p) && isBarbellBigThree(p.exercise_name)) ??
    null
  );
}

/**
 * The same headline PR read from a workout's full records (the recap's
 * rep and weight records, every one rather than the stats' top three), with
 * the session's main lift named by its stats when they're in.
 */
export function headlineFromRecords(
  records: { records?: RecordRow[] | null; load_records?: RecordRow[] | null } | null | undefined,
  mainLift: string | null | undefined,
): WorkoutShareStats["prs"][number] | null {
  const prs = [...(records?.records ?? []), ...(records?.load_records ?? [])]
    .filter((r) => r.atpr)
    .map((r) => ({ exercise_name: r.exercise_name, reps: r.reps, load_kg: r.load_kg, scope: "atpr" as const }))
    // heaviest first, the stats' own order
    .sort((a, b) => (b.load_kg ?? 0) - (a.load_kg ?? 0));
  return headlinePr({ prs, top_lift: mainLift ? { exercise_name: mainLift, reps: 0, load_kg: null } : null } as Pick<WorkoutShareStats, "prs" | "top_lift">);
}
type RecordRow = { exercise_name: string; reps: number; load_kg: number | null; atpr: boolean };

/**
 * The one lift the card features: the headline PR when there is one (it is
 * the story), otherwise the session's main lift as it was lifted.
 */
export function featuredLift(s: WorkoutShareStats): {
  name: string;
  detail: LiftedSet;
  pr: RecordScope | null;
} | null {
  const pr = headlinePr(s);
  if (pr) return { name: pr.exercise_name, detail: { reps: pr.reps, load_kg: pr.load_kg, unit: pr.unit }, pr: pr.scope };
  if (s.top_lift) return { name: s.top_lift.exercise_name, detail: { reps: s.top_lift.reps, load_kg: s.top_lift.load_kg, unit: s.top_lift.unit }, pr: null };
  return null;
}

/** Share-card variant: a session with a headline PR gets the PR treatment (and the PR look). */
export function isPrMoment(s: WorkoutShareStats | null | undefined): boolean {
  return !!headlinePr(s);
}

/* ------------------------------------------------------------------ */
/*  Media rules                                                        */
/* ------------------------------------------------------------------ */

// Video lengths and sizes (what can be picked vs what gets published, per place)
// live in video-edit/limits.ts; the trimmer and the server enforce them.

export type MediaCheck = { ok: true; kind: "image" | "video" } | { ok: false; reason: string };

/** A video's type without codec details ("video/webm;codecs=vp8" → "video/webm"), lower case. */
export function baseMediaType(type: string): string {
  return (type.split(";")[0] ?? "").trim().toLowerCase();
}

const VIDEO_EXT = /\.(mp4|m4v|mov|qt|webm|3gp)$/i;

/**
 * Cheap pre-flight (type + size). A clip's length is checked once its header
 * is read (a long one opens the trimmer), so size only rules out the absurd.
 */
export function checkMediaFile(file: { type: string; size: number; name?: string }): MediaCheck {
  const type = baseMediaType(file.type);
  if (type.startsWith("image/")) return { ok: true, kind: "image" };
  // some phones hand over a clip with no type: go by its name
  if (type.startsWith("video/") || (!type && !!file.name && VIDEO_EXT.test(file.name))) {
    if (file.size > SOURCE_MAX_BYTES) return { ok: false, reason: "That video is too big to open here. Trim it in Photos first." };
    return { ok: true, kind: "video" };
  }
  return { ok: false, reason: "Choose a photo or a video." };
}

/** A clip's type the storage bucket accepts (no codec details; m4v and type-less clips as what they are). */
export function uploadableVideo(file: File): File {
  const type = baseMediaType(file.type);
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const fixed =
    type === "video/x-m4v" || (!type && (ext === "mp4" || ext === "m4v")) ? "video/mp4"
    : !type && (ext === "mov" || ext === "qt") ? "video/quicktime"
    : !type && ext === "webm" ? "video/webm"
    : type;
  if (fixed === file.type) return file;
  return new File([file], file.name, { type: fixed || "video/mp4", lastModified: file.lastModified });
}

/**
 * Carousels: up to 10 photos / videos on a post, at most 3 of them videos.
 * Photos are ~300 KB once resized, so 10 go up in seconds; three clips of up
 * to three minutes each is already a lot of upload on a phone connection,
 * even trimmed and shrunk.
 */
export const MAX_SLIDES = 10;
export const MAX_SLIDE_VIDEOS = 3;

export type PostSlide = {
  path: string;
  thumb: string | null;
  type: "image" | "video";
  width: number | null;
  height: number | null;
  /** Which part shows when the feed or the profile grid crops it (a clip's, or an older photo's); centred when unset. */
  focus?: MediaFocus | null;
  /**
   * A workout film's clip: its own caption, on the slide (the exercise, then "Set 2 · 145 kg × 5 @ RPE 8"),
   * `other` the set's weight in the other unit ("319.7 lb"), shown right after the weight, smaller.
   */
  caption?: { title: string; detail: string; other?: string | null } | null;
};

/** Every slide of a post, cover first. [] when it has no photo. */
export function postSlides(
  post: Pick<CommunityPost, "media_path" | "media_thumb_path" | "media_type" | "media_width" | "media_height" | "extra_media"> & {
    media_focus?: MediaFocus | null;
    film?: FilmSlide[] | null;
    hide_loads?: boolean;
    is_mine?: boolean;
    visibility?: CommunityVisibility;
  },
): PostSlide[] {
  if (!post.media_path || !post.media_type) return [];
  const slides: PostSlide[] = [
    { path: post.media_path, thumb: post.media_thumb_path, type: post.media_type, width: post.media_width, height: post.media_height, focus: post.media_focus ?? null },
    ...(post.extra_media ?? []).filter((s) => !!s?.path),
  ];
  if (!post.film?.length) return slides;
  // a workout film: each clip carries its own caption (weights left out on a
  // post that hides them, except for the athlete and on one sent to their coach)
  const hideLoads = !!post.hide_loads && !post.is_mine && post.visibility !== "coach";
  const byPath = new Map(post.film.map((f) => [f.path, f]));
  return slides.map((s) => {
    const f = byPath.get(s.path);
    // the slide's own label already says its weight in the unit it was typed in; the other unit comes from its stored kg
    return f ? { ...s, caption: { ...filmCaption(f, hideLoads), other: hideLoads ? null : labelSecondary(f.label, f.kg) } } : s;
  });
}

/** What to show small: the thumbnail, else the photo itself. */
export function slideThumbPath(s: Pick<PostSlide, "path" | "thumb" | "type">): string | null {
  return s.thumb ?? (s.type === "image" ? s.path : null);
}

/** Every file a post points at (for tidying up after a delete or a replace). */
export function postFiles(post: Pick<CommunityPost, "media_path" | "media_thumb_path" | "extra_media">): string[] {
  return [post.media_path, post.media_thumb_path, ...(post.extra_media ?? []).flatMap((s) => [s.path, s.thumb])].filter((p): p is string => !!p);
}

/**
 * Of what was just picked, what still fits after `current`: in order, up to
 * 10 in all and 3 videos. `reason` says why anything was left out.
 */
export function fitSlides<T extends { kind: "image" | "video" }>(
  current: { kind: "image" | "video" }[],
  picked: T[],
  max = MAX_SLIDES,
  maxVideos = MAX_SLIDE_VIDEOS,
): { take: T[]; dropped: number; reason: string | null } {
  let slots = max - current.length;
  let videos = maxVideos - current.filter((c) => c.kind === "video").length;
  const take: T[] = [];
  let full = false;
  let tooManyVideos = false;
  for (const p of picked) {
    if (slots <= 0) {
      full = true;
      continue;
    }
    if (p.kind === "video" && videos <= 0) {
      tooManyVideos = true;
      continue;
    }
    take.push(p);
    slots -= 1;
    if (p.kind === "video") videos -= 1;
  }
  const dropped = picked.length - take.length;
  const reason = !dropped ? null : full ? `Up to ${max} photos and videos on a post` : tooManyVideos ? `Up to ${maxVideos} videos on a post` : null;
  return { take, dropped, reason };
}

/* ------------------------------------------------------------------ */
/*  Time                                                               */
/* ------------------------------------------------------------------ */

/** "now", "12m", "3h", "Yesterday", "Oct 4". Compact, Strava-like. */
export function postTimeLabel(iso: string, now: Date = new Date()): string {
  const t = new Date(iso);
  if (Number.isNaN(+t)) return "";
  const diffMin = Math.floor((+now - +t) / 60_000);
  if (diffMin < 1) return "now";
  if (diffMin < 60) return `${diffMin}m`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `${diffH}h`;
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(t)) / 86_400_000);
  if (days === 1) return "Yesterday";
  return t.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(t.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

/** Cursor for the next feed page (keyset on created_at + id). */
export function nextFeedCursor(page: CommunityFeedPage): { at: string; id: string } | null {
  if (!page.has_more || page.posts.length === 0) return null;
  const last = page.posts[page.posts.length - 1];
  // the feed pages by where a post sits (a repost moves it up), not by when it was posted
  return { at: last.feed_at ?? last.created_at, id: last.id };
}

/* ------------------------------------------------------------------ */
/*  Exercise lines + share-card data                                   */
/* ------------------------------------------------------------------ */

/** "220 kg × 3", "12 reps", "1:00" — whatever best describes the lift. */
export function formatExerciseBest(e: CommunityExercise, unit: "kg" | "lb"): string {
  if (e.best_load_kg != null && e.best_reps != null && e.best_load_kg > 0) return formatTopSet({ load_kg: e.best_load_kg, reps: e.best_reps, unit: e.best_unit }, unit);
  if (e.max_reps != null && e.max_reps > 0) return `${e.max_reps} reps`;
  if (e.max_seconds != null && e.max_seconds > 0) {
    const m = Math.floor(e.max_seconds / 60);
    const sec = e.max_seconds % 60;
    return m > 0 ? `${m}:${String(sec).padStart(2, "0")}` : `${sec}s`;
  }
  return `${e.sets} ${e.sets === 1 ? "set" : "sets"}`;
}

/**
 * An exercise's best set on the workout page: in the unit it was typed in,
 * the other unit under it, smaller ("455 lb × 1" over "206.4 kg"), the same
 * for every viewer. A set with no load (reps, a hold) has no second line.
 * Presentation only: the stored kg is never changed.
 */
export function exerciseBestLines(e: CommunityExercise, unit: "kg" | "lb"): { main: string; other: string | null } {
  const main = formatExerciseBest(e, unit);
  if (e.best_load_kg != null && e.best_reps != null && e.best_load_kg > 0) {
    return { main, other: recordedLoad(e.best_load_kg, e.best_unit, unit).secondary };
  }
  return { main, other: null };
}

/** "9th workout this month": what the old "#9 This month" tile counted, said in words. */
export function monthWorkoutLine(s: Pick<WorkoutShareStats, "month_sessions">): string | null {
  const n = s.month_sessions ?? 0;
  return n >= 1 ? `${ordinal(n)} workout this month` : null;
}

/** "Session 12 this month" — only once it means something (2+). */
export function sessionLine(s: Pick<WorkoutShareStats, "month_sessions">): string | null {
  const n = s.month_sessions ?? 0;
  if (n < 2) return null;
  return `Session ${n} this month`;
}

export type ShareCardInput = {
  stats: WorkoutShareStats;
  unit: "kg" | "lb";
  athleteName: string | null;
  workoutTitle?: string | null;
  dateLabel: string | null;
};

/** Everything a share card prints, derived once from the canonical stats. */
export function buildShareCardFields(i: ShareCardInput) {
  const s = i.stats;
  const lift = featuredLift(s);
  // each load says the other unit too, smaller on the card: the unit it was typed in leads (dual-weight.ts)
  const exercises = (s.exercises ?? [])
    .filter((e) => e.sets > 0)
    .map((e) => ({ name: e.name, detail: formatExerciseBest(e, i.unit), pr: !!e.pr, alt: exerciseBestLines(e, i.unit).other }));
  const volume = s.tonnage_kg > 0 ? dualTotal(s.tonnage_kg, recordedUnit(s.unit, i.unit)) : null;
  return {
    athleteName: i.athleteName,
    // The server's public title ("Block 5 · Week 1"), never the coach's day name.
    workoutTitle: sessionDisplayTitle(s.workout_title || "Workout"),
    dateLabel: i.dateLabel,
    lift: lift ? { name: lift.name, detail: formatTopSet(lift.detail, i.unit), prLabel: lift.pr ? SCOPE_WORD[lift.pr].toUpperCase() : null, alt: topSetOther(lift.detail, i.unit) } : null,
    stats: pickCardStats(s, i.unit),
    isPr: isPrMoment(s),
    exercises,
    volume: volume?.primary ?? null,
    volumeOther: volume?.secondary ?? null,
    sessionLine: sessionLine(s),
    extras: buildCardExtras(s, i.unit),
  };
}

/** "6:42 PM" — when someone locked in. */
export function lockInTimeLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(+d)) return null;
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** A lock-in is "training now" while the session is open and recent. */
export function isTrainingNow(p: Pick<CommunityPost, "live" | "locked_in_at">, now = Date.now()): boolean {
  if (!p.live || !p.locked_in_at) return false;
  const at = new Date(p.locked_in_at).getTime();
  return now - at < 3 * 3600_000 && now >= at - 60_000;
}

/** One-tap captions for a lock-in. Short, no hashtags, no hype words. */
export const LOCK_IN_CAPTIONS = ["Locked in.", "Showed up.", "No days off.", "Who's training today?", "Your move."] as const;

/** "Training since Jun 2026" */
export function trainingSinceLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(+d)) return null;
  return `Training since ${d.toLocaleDateString(undefined, { month: "short", year: "numeric" })}`;
}

/* ---- Wednesday Wins: the crew's week in numbers ----------------------- */

/** Saved on the post when it goes out. Counts only; nobody singled out. */
export type WinsStats = {
  week_of: string;
  roster: number;
  opened: number;
  trained: number;
  sessions: number;
  sessions_prev: number;
  prs: number;
  pr_people: number;
  volume_kg: number;
  reps: number;
  streaks: number;
  bodyweight: number;
  checkins: number;
  busiest_day: string | null;
  /** Added with the history-aware card; missing on the first post. */
  volume_prev_kg?: number;
  /** 1 = the most the crew has lifted in any week on record. */
  volume_rank?: number;
  sessions_rank?: number;
  weeks_tracked?: number;
  history?: { wk: string; sessions: number }[];
};

/* ---- Sunday Recap: the week's report card ------------------------------ */

/** Wednesday's numbers plus the plan, the days, logging, the top 3 and one thing to work on. */
export type RecapStats = WinsStats & {
  kind: "recap";
  /** Sessions a week everyone training committed to, and how many got done (each person up to their own target). */
  planned: number;
  planned_done: number;
  /** People who hit their own target, out of everyone training right now. */
  hit: number;
  active: number;
  /** Workouts finished each day, Monday first. */
  days: number[];
  completed: number;
  fully_logged: number;
  top: { name: string; type: string; text: string }[];
  improve: { kind: "plan" | "logging" | "checkins" | "day"; text: string } | null;
};

export function isRecapStats(s: unknown): s is RecapStats {
  return !!s && typeof s === "object" && (s as { kind?: unknown }).kind === "recap" && Array.isArray((s as { days?: unknown }).days);
}

export function isWinsStats(s: unknown): s is WinsStats {
  return !!s && typeof s === "object" && typeof (s as { sessions?: unknown }).sessions === "number" && typeof (s as { week_of?: unknown }).week_of === "string";
}

const DAY_LETTER = ["M", "T", "W", "T", "F", "S", "S"];

/** The week's report card, said so anyone gets it. */
export function recapSummary(s: RecapStats) {
  const planPct = s.planned > 0 ? Math.round((s.planned_done / s.planned) * 100) : null;
  const logPct = s.completed > 0 ? Math.round((s.fully_logged / s.completed) * 100) : null;
  const maxDay = Math.max(1, ...s.days);
  const best = s.days.indexOf(Math.max(...s.days));
  const days = s.days.map((n, i) => ({ letter: DAY_LETTER[i], n, share: n / maxDay, best: i === best && n > 0 }));
  const more = s.sessions - s.sessions_prev;
  const vsLast =
    s.sessions_prev > 0 ? (more > 0 ? `${more} more than last week` : more === 0 ? "Same as last week" : `${-more} fewer than last week`) : null;
  return { planPct, logPct, days, vsLast };
}

/** 🥇🥈🥉 for the top 3. */
export const MEDALS = ["🥇", "🥈", "🥉"];

/* ---- Tuesday / Thursday / Saturday: what rides along with the words ----- */

/** Habit vs no habit: a outnumbered by b people, x vs y on the outcome. */
export type CrewCompare = { habit: string; outcome: "spw" | "prs" | "rating"; a: number; b: number; x: number; y: number; people?: number };

export type SeriesExtra =
  /** Saturday: one of the illustrated scenes. */
  | { scene: string }
  /** A holiday post: which holiday, and its photo (a path the app serves). */
  | { holiday: string; name: string; image?: string | null }
  /** Tuesday from the library: what kind of tip it is. */
  | { kind: string }
  /** Tuesday from the crew's own data. */
  | (CrewCompare & { observation: "frequency" | "consistency" | "sleep" })
  /** Thursday: the feature, where to find it, and (when it says something) how the people who use it train. */
  | { feature: string; title: string; where: string[]; stat?: CrewCompare | null }
  /** A coach lesson: its track, level, lift, diagram and sources (extraLesson). */
  | LessonExtra;

/** A birthday post (no series): whose birthday it is, stamped by the server when the draft is posted. */
export type BirthdayMark = { birthday: { name: string | null; user_id?: string | null } };

/** Whose birthday a post is for; null for anything else. */
export function extraBirthday(post: Pick<CommunityPost, "series" | "series_data">): { name: string | null; user_id: string | null } | null {
  if (post.series) return null;
  const b = (post.series_data as Partial<BirthdayMark> | null | undefined)?.birthday;
  if (!b || typeof b !== "object") return null;
  return { name: typeof b.name === "string" && b.name.trim() ? b.name.trim() : null, user_id: typeof b.user_id === "string" ? b.user_id : null };
}

/**
 * A post the app made (the daily series, a lesson, a holiday, a birthday):
 * it reads like an Instagram post, a picture with the words under it. A
 * coach's own "+ Post" and anyone's workout or photo keep their own layout.
 */
export function isAutoPost(post: Pick<CommunityPost, "kind" | "series" | "series_data" | "story">): boolean {
  return post.kind === "note" && !post.story && (!!post.series || !!extraBirthday(post));
}

/** An automated post whose picture is its painted card: one with no photo, or a lesson (its diagram leads any photo). */
export function autoPostHasArt(post: Pick<CommunityPost, "kind" | "series" | "series_data" | "story" | "media_type">): boolean {
  return isAutoPost(post) && (!post.media_type || post.series === "lesson");
}

export function extraScene(e: SeriesExtra | null | undefined): string | null {
  return e && "scene" in e && typeof e.scene === "string" ? e.scene : null;
}
/** A holiday post's photo. Only the app's own files (a path starting with "/"), never a URL from elsewhere. */
export function extraHoliday(e: SeriesExtra | null | undefined): { name: string; image: string } | null {
  if (!e || !("holiday" in e) || typeof e.image !== "string" || !/^\/[\w\-./]+$/.test(e.image) || e.image.includes("..")) return null;
  return { name: typeof e.name === "string" ? e.name : "Holiday", image: e.image };
}
export function extraFeature(e: SeriesExtra | null | undefined) {
  return e && "feature" in e && typeof e.feature === "string" && Array.isArray((e as { where?: unknown }).where)
    ? (e as { feature: string; title: string; where: string[]; stat?: CrewCompare | null })
    : null;
}
export function extraObservation(e: SeriesExtra | null | undefined) {
  return e && "observation" in e && typeof e.x === "number" && typeof e.y === "number" ? (e as CrewCompare & { observation: string }) : null;
}
export function extraTipKind(e: SeriesExtra | null | undefined): string | null {
  return e && "kind" in e && typeof e.kind === "string" ? TIP_KIND_LABEL[e.kind] ?? null : null;
}

/**
 * The two bars on a data post, labelled in plain words. Bars are scaled to
 * the bigger number; ratings are out of 5 so the bars are too.
 */
export function compareBars(c: CrewCompare) {
  const fmt = (v: number) => (c.outcome === "prs" ? `${Math.round(v)} PRs` : c.outcome === "rating" ? `${v.toFixed(1)} / 5` : `${v.toFixed(1)}x a week`);
  const top = c.outcome === "rating" ? 5 : Math.max(c.x, c.y, 0.1);
  const label =
    c.habit === "sessions"
      ? { a: "3+ sessions a week", b: "Fewer" }
      : c.habit === "weeks"
        ? { a: "Trained 7–8 of 8 weeks", b: "Missed 2+ weeks" }
        : c.habit === "sleep"
          ? { a: "Under 5h sleep", b: "5h or more" }
          : { a: "Use it", b: "Everyone else" };
  const count = (n: number) => (c.habit === "sleep" ? `${n} sessions` : `${n} ${n === 1 ? "person" : "people"}`);
  return [
    { label: label.a, count: count(c.a), value: fmt(c.x), share: c.x / top, lead: c.x >= c.y },
    { label: label.b, count: count(c.b), value: fmt(c.y), share: c.y / top, lead: c.y > c.x },
  ];
}

/** "Sep 28 – Oct 4" for the Monday the week starts on. */
export function winsWeekLabel(weekOf: string): string {
  const [y, m, d] = weekOf.split("-").map(Number);
  const start = new Date(y, m - 1, d);
  const end = new Date(y, m - 1, d + 6);
  const f = (x: Date) => x.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${f(start)} – ${f(end)}`;
}

export function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

/** 6,015 · 45.2K · 450K · 1.2M */
export function compactNumber(n: number): string {
  if (n < 10_000) return Math.round(n).toLocaleString("en-US");
  if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}K`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/**
 * Everyday things that weigh about this much (lbs), for "that's about the
 * weight of 90 pickup trucks". Rotates week to week so it stays fresh.
 */
const WEIGHT_OF = [
  { one: "pickup truck", many: "pickup trucks", lb: 5000 },
  { one: "elephant", many: "elephants", lb: 13000 },
  { one: "car", many: "cars", lb: 4000 },
  { one: "school bus", many: "school buses", lb: 25000 },
] as const;

function weekIndex(weekOf: string): number {
  const [y, m, d] = weekOf.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / (7 * 86_400_000));
}

const ORDINAL = ["", "", "2nd", "3rd"];

/**
 * The big number on the card, said so anyone gets it: everything the crew
 * lifted together last week, in the crew's own unit (CREW_UNIT: a total of
 * many athletes' sets has no single recorded unit) with the other under it,
 * the same for every viewer, an everyday comparison, a "biggest week ever"
 * badge when it's earned, and how it beat the week before (only when it did).
 */
export function winsHero(s: WinsStats) {
  const lb = s.volume_kg * 2.20462;
  const fmt = (raw: number) => (raw >= 10_000_000 ? compactNumber(raw) : Math.round(raw).toLocaleString("en-US"));
  const word = (u: WeightUnit) => (u === "kg" ? "kg" : "lbs");
  const raw = CREW_UNIT === "kg" ? s.volume_kg : lb;
  const otherRaw = CREW_UNIT === "kg" ? lb : s.volume_kg;
  const amount = fmt(raw);
  const start = weekIndex(s.week_of) % WEIGHT_OF.length;
  let compare: string | null = null;
  for (let k = 0; k < WEIGHT_OF.length && !compare; k++) {
    const o = WEIGHT_OF[(start + k) % WEIGHT_OF.length];
    const n = Math.round(lb / o.lb);
    if (n >= 3 && n <= 300) compare = `That's about the weight of ${n} ${o.many}`;
  }
  const rank = s.volume_rank ?? null;
  const badge =
    rank != null && rank <= 3 && (s.weeks_tracked ?? 0) >= 6
      ? rank === 1
        ? "Biggest week the crew has ever had"
        : `${ORDINAL[rank]} biggest week the crew has ever had`
      : null;
  const up = s.volume_prev_kg && s.volume_prev_kg > 0 ? Math.round((s.volume_kg / s.volume_prev_kg - 1) * 100) : 0;
  return { amount, unit: word(CREW_UNIT), other: `${fmt(otherRaw)} ${word(otherUnit(CREW_UNIT))}`, compare, badge, change: up >= 3 ? `${up}% more than the week before` : null };
}

/**
 * Four plain numbers under the big one. Nothing a non-lifter has to decode:
 * people, workouts, personal records, and who hasn't missed a week.
 */
export function winsTiles(s: WinsStats) {
  const more = s.sessions - s.sessions_prev;
  const tiles: { value: string; label: string; sub?: string }[] = [
    { value: `${s.trained} of ${s.roster}`, label: "people trained", sub: `${pct(s.trained, s.roster)}% of the crew` },
    {
      value: s.sessions.toLocaleString("en-US"),
      label: s.sessions === 1 ? "workout finished" : "workouts finished",
      sub: s.sessions_prev > 0 && more > 0 ? `${more} more than the week before` : s.sessions_prev > 0 && more === 0 ? "same as the week before" : undefined,
    },
    {
      value: s.prs.toLocaleString("en-US"),
      label: s.prs === 1 ? "new personal record" : "new personal records",
      sub: s.pr_people > 1 ? `set by ${s.pr_people} different people` : undefined,
    },
  ];
  if (s.streaks > 0)
    tiles.push({ value: String(s.streaks), label: s.streaks === 1 ? "person hasn't missed a week" : "people haven't missed a week", sub: "in a month or more" });
  else if (s.reps > 0) tiles.push({ value: s.reps.toLocaleString("en-US"), label: "reps done" });
  return tiles;
}

/** Workouts per week for the last 8 weeks, this week last. Empty on older posts. */
export function winsChart(s: WinsStats) {
  const h = s.history ?? [];
  const max = Math.max(1, ...h.map((x) => x.sessions));
  return h.map((x) => ({ ...x, label: winsWeekLabel(x.wk).split(" – ")[0], share: x.sessions / max, current: x.wk === s.week_of }));
}

/** Something to chase this week. */
export function winsChallenge(s: WinsStats): string {
  if (s.sessions_rank === 1 && (s.weeks_tracked ?? 0) >= 6) return "Most workouts the crew has ever done in a week. Run it back";
  return `This week's goal: beat ${s.sessions} workouts`;
}

/* ---- Lock in: today's plan on the card ---------------------------------- */

export type PlanRow = { sets: number | null; reps_text: string | null; duration_seconds: number | null; name: string };

function fmtSeconds(s: number): string {
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m}:${String(r).padStart(2, "0")}` : `${m} min`;
}

/** "4 × 5" · "3 × 8-10" · "3 × 45s" · "AMRAP" — how the plan reads on a card. */
export function planDetail(r: Pick<PlanRow, "sets" | "reps_text" | "duration_seconds">): string {
  const reps = r.reps_text?.trim() || null;
  const sets = r.sets && r.sets > 0 ? r.sets : null;
  if (sets && reps) return `${sets} × ${reps}`;
  if (sets && r.duration_seconds) return `${sets} × ${fmtSeconds(r.duration_seconds)}`;
  if (reps) return reps;
  if (r.duration_seconds) return fmtSeconds(r.duration_seconds);
  return sets ? `${sets} sets` : "";
}

/* ---- Share: picking which session ---------------------------------------- */

const WEEKDAY_PREFIX = /^(mon|tues|wednes|thurs|fri|satur|sun)day\s*[—–-]\s*/i;

/** "Tuesday — Secondary Deadlift" → "Secondary Deadlift": the program's day
 *  name, not the day it was trained, so it only confuses in a list of dates. */
export function sessionDisplayTitle(title: string): string {
  const t = (title ?? "").trim();
  return t.replace(WEEKDAY_PREFIX, "").trim() || t || "Workout";
}

export type SessionGroupKey = "today" | "yesterday" | "week" | "earlier";
export const SESSION_GROUP_LABEL: Record<SessionGroupKey, string> = { today: "Today", yesterday: "Yesterday", week: "This week", earlier: "Earlier" };

/** "Finished 11 min ago" · "Yesterday, 7:12 PM" · "Sat, Oct 3", in the phone's own time zone. */
export function sessionWhen(iso: string, now: Date = new Date()): { group: SessionGroupKey; when: string } {
  const t = new Date(iso);
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(t)) / 86_400_000);
  const clock = t.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (days <= 0) {
    const min = Math.max(0, Math.floor((+now - +t) / 60_000));
    return { group: "today", when: min < 1 ? "Finished just now" : min < 60 ? `Finished ${min} min ago` : `Finished at ${clock}` };
  }
  if (days === 1) return { group: "yesterday", when: `Yesterday, ${clock}` };
  const date = t.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  return { group: days < 7 ? "week" : "earlier", when: date };
}

/** Newest first, bucketed Today / Yesterday / This week / Earlier (empty buckets dropped). */
export function groupSessions<T extends { completed_at: string }>(sessions: T[], now: Date = new Date()) {
  const order: SessionGroupKey[] = ["today", "yesterday", "week", "earlier"];
  const out = new Map<SessionGroupKey, { session: T; when: string }[]>();
  for (const s of [...sessions].sort((a, b) => +new Date(b.completed_at) - +new Date(a.completed_at))) {
    const { group, when } = sessionWhen(s.completed_at, now);
    out.set(group, [...(out.get(group) ?? []), { session: s, when }]);
  }
  return order.filter((k) => out.has(k)).map((k) => ({ key: k, label: SESSION_GROUP_LABEL[k], items: out.get(k)! }));
}

/* ---- Share cards anyone can read (receipt, streak, vs last time) -------- */

/** Everyday things a single workout weighs about as much as (lb). */
const SOLO_WEIGHT_OF = [
  { one: "grand piano", many: "grand pianos", lb: 1000 },
  { one: "car", many: "cars", lb: 4000 },
  { one: "pickup truck", many: "pickup trucks", lb: 5000 },
  { one: "elephant", many: "elephants", lb: 13000 },
  { one: "school bus", many: "school buses", lb: 25000 },
] as const;

/** "≈ the weight of 3 pickup trucks". Rotates with `seed` so it stays fresh. */
export function everydayWeight(kg: number, seed = 0): string | null {
  const lb = kg * 2.20462;
  if (!(lb >= 800)) return null;
  const n = SOLO_WEIGHT_OF.length;
  for (let k = 0; k < n; k++) {
    const o = SOLO_WEIGHT_OF[(Math.abs(seed) + k) % n];
    const count = Math.round(lb / o.lb);
    if (count === 1 && lb / o.lb >= 0.8) return `≈ the weight of a ${o.one}`;
    if (count >= 2 && count <= 25) return `≈ the weight of ${count} ${o.many}`;
  }
  return null;
}

export type StreakCell = { date: string; state: "trained" | "rest" | "future"; today: boolean };

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Four Mon–Sun weeks ending with the workout's week, oldest first (28 cells). */
export function streakGrid(days: string[], localDate: string): { cells: StreakCell[]; trained: number } {
  const [y, m, d] = localDate.split("-").map(Number);
  const today = new Date(Date.UTC(y, m - 1, d));
  const monday = new Date(today);
  monday.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7));
  const start = new Date(monday);
  start.setUTCDate(monday.getUTCDate() - 21);
  const set = new Set(days);
  const cells: StreakCell[] = [];
  let trained = 0;
  for (let i = 0; i < 28; i++) {
    const c = new Date(start);
    c.setUTCDate(start.getUTCDate() + i);
    const key = isoDay(c);
    const state = key > localDate ? "future" : set.has(key) ? "trained" : "rest";
    if (state === "trained") trained++;
    cells.push({ date: key, state, today: key === localDate });
  }
  return { cells, trained };
}

export type ShareCardExtras = {
  /** When it was finished, "9:17 PM". */
  timeLabel: string | null;
  sets: number;
  reps: number;
  duration: string | null;
  workoutNumber: number | null;
  compare: string | null;
  /** `other`: the best set's weight in the other unit ("99.8 kg"). */
  receipt: { name: string; sets: number; detail: string; other: string | null; pr: boolean }[];
  streak: { weeks: number; trained: number; cells: StreakCell[] } | null;
  progress: {
    headline: string;
    sub: string;
    bars: { label: string; value: string; other: string; share: number; today: boolean }[];
    lift: string | null;
  } | null;
};

/**
 * Today vs the last time they did this same workout, said plainly. Only when
 * it went up: more total weight moved, or a heavier (or longer) top lift.
 */
export function progressVsLast(s: WorkoutShareStats, unit: "kg" | "lb"): ShareCardExtras["progress"] {
  const p = s.prev;
  if (!p) return null;
  const when = new Date(p.completed_at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  let lift: string | null = null;
  let liftHead: { headline: string; sub: string } | null = null;
  const a = p.top_lift;
  const b = s.top_lift;
  if (a && b && a.exercise_name === b.exercise_name && a.load_kg != null && b.load_kg != null) {
    // one comparison, one unit: today's set's own, both sides converted from their stored kg
    const known = b.unit === "kg" || b.unit === "lb" || s.unit === "kg" || s.unit === "lb";
    const u = recordedUnit(b.unit, recordedUnit(s.unit, unit));
    const w = (kg: number) => dualLoad(kg, u, known);
    if (b.load_kg > a.load_kg + 0.01) {
      lift = `${b.exercise_name}: ${w(a.load_kg).primary} → ${w(b.load_kg).primary} (${w(b.load_kg).secondary})`;
      const diff = w(b.load_kg - a.load_kg);
      liftHead = { headline: `+${diff.primary}`, sub: `heavier on ${b.exercise_name} (+${diff.secondary})` };
    } else if (Math.abs(b.load_kg - a.load_kg) <= 0.01 && b.reps > a.reps) {
      lift = `${b.exercise_name}: ${a.reps} → ${b.reps} reps at ${w(b.load_kg).primary} (${w(b.load_kg).secondary})`;
      liftHead = { headline: `+${b.reps - a.reps} ${b.reps - a.reps === 1 ? "rep" : "reps"}`, sub: `on ${b.exercise_name}` };
    }
  }
  const pct = p.tonnage_kg > 0 && s.tonnage_kg > 0 ? Math.round((s.tonnage_kg / p.tonnage_kg - 1) * 100) : 0;
  const head = pct >= 1 ? { headline: `+${Math.min(pct, 999)}%`, sub: "more weight moved than last time" } : liftHead;
  if (!head) return null;
  const max = Math.max(p.tonnage_kg, s.tonnage_kg, 1);
  // both bars in today's workout's unit, so they compare at a glance
  const tu = recordedUnit(s.unit, unit);
  const bar = (kg: number) => dualTotal(kg, tu);
  const bars =
    p.tonnage_kg > 0 && s.tonnage_kg > 0
      ? [
          { label: `Last time · ${when}`, value: bar(p.tonnage_kg).primary, other: bar(p.tonnage_kg).secondary, share: p.tonnage_kg / max, today: false },
          { label: "Today", value: bar(s.tonnage_kg).primary, other: bar(s.tonnage_kg).secondary, share: s.tonnage_kg / max, today: true },
        ]
      : [];
  return { ...head, bars, lift: pct >= 1 ? lift : null };
}

/** Everything the receipt / streak / progress / volume cards print. */
export function buildCardExtras(s: WorkoutShareStats, unit: "kg" | "lb"): ShareCardExtras {
  const grid = s.days_trained && s.local_date ? streakGrid(s.days_trained, s.local_date) : null;
  return {
    timeLabel: lockInTimeLabel(s.completed_at),
    sets: s.working_sets,
    reps: s.total_reps ?? 0,
    duration: formatWorkoutDuration(s.duration_min),
    workoutNumber: s.lifetime_sessions && s.lifetime_sessions > 0 ? s.lifetime_sessions : null,
    compare: s.tonnage_kg > 0 ? everydayWeight(s.tonnage_kg, s.lifetime_sessions ?? 0) : null,
    receipt: (s.exercises ?? []).filter((e) => e.sets > 0).map((e) => ({ name: e.name, sets: e.sets, detail: formatExerciseBest(e, unit), other: exerciseBestLines(e, unit).other, pr: !!e.pr })),
    streak: grid && grid.trained >= 2 ? { weeks: s.streak_weeks ?? 0, trained: grid.trained, cells: grid.cells } : null,
    progress: progressVsLast(s, unit),
  };
}

/* ---- The camera's live card ------------------------------------------- */

export type CameraCardBase = Omit<ShareCardData, "media" | "template">;
const first = (full?: string | null) => (full ?? "").trim().split(/\s+/)[0] || null;

/** Lock in on the camera: Locked in · Clock · Today's plan, the clock ticking live. */
export function lockInCameraCard(i: { workoutTitle: string; athleteName: string | null; plan: { name: string; detail: string }[]; now?: Date }): { data: CameraCardBase; looks: ShareTemplate[] } {
  const now = i.now ?? new Date();
  return {
    data: {
      format: "story",
      athleteName: first(i.athleteName),
      // a public title from usePublicSessionTitle, never the coach's day name
      workoutTitle: sessionDisplayTitle(i.workoutTitle || "Workout"),
      dateLabel: now.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }),
      lift: null,
      stats: [],
      isPr: false,
      exercises: i.plan.map((p) => ({ name: p.name, detail: p.detail, pr: false })),
      volume: null,
      sessionLine: null,
      lockedIn: { time: lockInTimeLabel(now.toISOString()) ?? "", live: true },
    },
    // "plain" last: post just the photo, no filter
    looks: i.plan.length ? ["lockin", "lockclock", "lockplan", "plain"] : ["lockin", "lockclock", "plain"],
  };
}

/**
 * Meal on the camera: a food photo with a look people share (Meal prep, On
 * plan, Fuel, High day, Cheat meal). Numbers-free on purpose: nothing private
 * (targets, bodyweight) ever lands on a card. Fuel says pre / post-workout
 * when we know which. A plain post: never League points.
 */
export function mealCameraCard(i: { athleteName: string | null; fuel?: "pre" | "post" | null; now?: Date }): { data: CameraCardBase; looks: ShareTemplate[] } {
  const now = i.now ?? new Date();
  return {
    data: {
      format: "story",
      athleteName: first(i.athleteName),
      workoutTitle: "",
      dateLabel: now.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }),
      lift: null,
      stats: [],
      isPr: false,
      exercises: [],
      volume: null,
      sessionLine: i.fuel === "post" ? "Post-workout" : i.fuel === "pre" ? "Pre-workout" : null,
      lockedIn: null,
    },
    looks: ["mealprep", "onplan", "fuel", "highday", "cheat", "plain"],
  };
}

/** Fuel's label: post-workout within 3 hours of finishing one, pre-workout with one still to do today. */
export function mealFuelMoment(i: { lastFinishedAt?: string | null; sessionToday: boolean; now?: number }): "pre" | "post" | null {
  const now = i.now ?? Date.now();
  if (i.lastFinishedAt && now - new Date(i.lastFinishedAt).getTime() < 3 * 3_600_000) return "post";
  return i.sessionToday ? "pre" : null;
}

/**
 * The session Lock in should attach to: one started in the last 12 hours
 * (really in progress), else the unfinished one scheduled for today. Never an
 * old session someone started weeks ago and didn't finish.
 */
export function pickLockInSession(items: WorkoutItem[], now: Date = new Date()): WorkoutItem | null {
  const open = items.filter((it) => !it.completion?.completed_at && it.day?.id);
  const fresh = open.find((it) => {
    const t = it.completion?.started_at ?? it.completion?.in_progress_at;
    const ms = t ? +now - Date.parse(t) : Infinity;
    return ms >= -60_000 && ms < 12 * 3600_000;
  });
  if (fresh) return fresh;
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  return (
    open.find((it) => {
      const sd = dayScheduledDate(it);
      return !!sd && sd.getFullYear() === y && sd.getMonth() === m && sd.getDate() === d;
    }) ?? null
  );
}

/* ---- league points for posting -------------------------------------- */

/** community_post_points_status(): null when the account isn't an athlete. */
export type PostPointsStatus = { points: number; week_cap: number; today_earned: boolean; week_count: number };

/** Only workouts completed within this many days of the post earn (DB: community_post_xp_sync). */
export const POST_POINTS_RECENT_DAYS = 7;

/**
 * The line under the audience picker that tells an athlete what posting earns.
 * Mirrors the DB rule: +15 for a Community post of a recent workout, 1 a day, 2 a week.
 * A lock-in post earns once the session is finished, so it says so.
 */
export function postPointsHint(
  status: PostPointsStatus | null | undefined,
  visibility: CommunityVisibility,
  alreadyInFeed: boolean,
  opts: { completedAt?: string | null; lockIn?: boolean; now?: Date } = {},
): { tone: "earn" | "muted"; text: string } | null {
  if (!status || alreadyInFeed) return null;
  const now = opts.now ?? new Date();
  const done = opts.completedAt ? new Date(opts.completedAt).getTime() : NaN;
  if (Number.isFinite(done) && now.getTime() - done > POST_POINTS_RECENT_DAYS * 86_400_000)
    return { tone: "muted", text: `Post points are for workouts from the last ${POST_POINTS_RECENT_DAYS} days.` };
  if (!isCrewAudience(visibility)) return { tone: "muted", text: `Post to Community to earn +${status.points} league points.` };
  if (status.today_earned) return { tone: "muted", text: "Today's post points are banked. Post anyway, the crew wants to see it." };
  if (status.week_count >= status.week_cap)
    return { tone: "muted", text: `Post points maxed this week (${status.week_cap}/${status.week_cap}). They reset Monday.` };
  return { tone: "earn", text: opts.lockIn ? `+${status.points} league points when you finish 🔥` : `+${status.points} league points for posting 🔥` };
}

/* ------------------------------------------------------------------ */
/*  Polls                                                              */
/* ------------------------------------------------------------------ */

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 4;
export const POLL_OPTION_MAX = 60;

export type PollOption = { id: string; label: string; votes: number };
export type CommunityPoll = {
  options: PollOption[];
  total: number;
  my_vote: string | null;
  /** Who picked what, by option id: only for the poster and the coach. */
  voters?: Record<string, CommunityAuthor[]> | null;
};

/** The poll after the viewer votes for `optionId` (null takes the vote back): for the instant update. */
export function votePoll(poll: CommunityPoll, optionId: string | null): CommunityPoll {
  if (poll.my_vote === optionId) return poll;
  const options = poll.options.map((o) => ({
    ...o,
    votes: Math.max(0, o.votes + (o.id === optionId ? 1 : 0) - (o.id === poll.my_vote ? 1 : 0)),
  }));
  const total = Math.max(0, poll.total + (optionId && !poll.my_vote ? 1 : !optionId && poll.my_vote ? -1 : 0));
  return { ...poll, options, total, my_vote: optionId };
}

/** Whole-number percentages, 0s when nobody voted. Plain rounding: equal votes always show the same number. */
export function pollPercents(poll: Pick<CommunityPoll, "options" | "total">): number[] {
  if (poll.total <= 0) return poll.options.map(() => 0);
  return poll.options.map((o) => Math.round((o.votes / poll.total) * 100));
}

/** The options a coach typed, ready to post: trimmed, blanks dropped; null when it isn't a valid poll yet. */
export function cleanPollOptions(options: string[]): { ok: true; options: string[] } | { ok: false; reason: string } {
  const opts = options.map((o) => o.trim()).filter(Boolean);
  if (opts.length < POLL_MIN_OPTIONS) return { ok: false, reason: "Add at least 2 options" };
  if (opts.length > POLL_MAX_OPTIONS) return { ok: false, reason: "Up to 4 options" };
  if (opts.some((o) => o.length > POLL_OPTION_MAX)) return { ok: false, reason: `Keep each option to ${POLL_OPTION_MAX} characters` };
  if (new Set(opts.map((o) => o.toLowerCase())).size < opts.length) return { ok: false, reason: "Each option needs to be different" };
  return { ok: true, options: opts };
}

/* ------------------------------------------------------------------ */
/*  Crew goal                                                          */
/* ------------------------------------------------------------------ */

/** The crew's shared weekly session goal (community_crew_goal). */
export type CrewGoal = {
  week_of: string;
  ends_at: string;
  target: number;
  done: number;
  hit_at: string | null;
  hit_by: CommunityAuthor | null;
  people: number;
  /** Who's trained this week, most recent first (no counts: nobody's ranked here). */
  contributors: CommunityAuthor[];
  mine: number;
  last_week: { target: number; done: number; hit: boolean };
};

/** Where the goal stands, in words: "11 to go · 3 days left" / "Goal hit Thursday 🎉 · Vicky closed it out". */
export function crewGoalStatus(g: CrewGoal, opts: { now?: Date; me?: string | null } = {}): { pct: number; left: number; hit: boolean; line: string } {
  const now = opts.now ?? new Date();
  const hit = g.done >= g.target;
  const pct = g.target > 0 ? Math.min(100, Math.round((g.done / g.target) * 100)) : 0;
  const left = Math.max(0, g.target - g.done);
  if (hit) {
    const day = g.hit_at ? new Date(g.hit_at).toLocaleDateString(undefined, { weekday: "long" }) : null;
    const who = g.hit_by ? (g.hit_by.user_id === opts.me ? "you closed it out" : `${g.hit_by.name.split(" ")[0]} closed it out`) : null;
    return { pct, left, hit, line: [`Goal hit${day ? ` ${day}` : ""} 🎉`, who].filter(Boolean).join(" · ") };
  }
  const days = Math.max(1, Math.ceil((new Date(g.ends_at).getTime() - now.getTime()) / 86_400_000));
  return { pct, left, hit, line: `${left} to go · ${days === 1 ? "last day" : `${days} days left`}` };
}

/**
 * Home's Crew feed deck: the newest posts people made themselves (the last
 * two weeks), at most `max`. Pulses (a finished session posting itself)
 * never sit among them: they're in the athlete's story. `more` is how many
 * recent posts people made beyond the ones shown.
 */
export function homeCrewDeck<T extends Pick<CommunityPost, "id" | "created_at"> & { auto?: boolean; story?: boolean; stats?: { pr_count?: number } | null }>(
  posts: T[],
  now = Date.now(),
  max = HOME_DECK_POSTS,
): { shown: T[]; more: number } {
  const t = (p: T) => new Date(p.created_at).getTime();
  const since = now - 14 * 86_400_000;
  const own = [...posts].filter((p) => t(p) > since && inFeed(p)).sort((a, b) => t(b) - t(a) || (a.id < b.id ? 1 : -1));
  const shown = own.slice(0, max);
  return { shown, more: own.length - shown.length };
}

/** Feed pages Home reads at most while looking for posts people made (the first page is often all Pulses). */
export const HOME_DECK_PAGES = 5;

/**
 * Whether Home should read another feed page: it still has fewer than
 * `max` posts people made, the feed has more, it hasn't read too many pages,
 * and what it has read is still inside the deck's two weeks.
 */
export function homeDeckNeedsMore<T extends Pick<CommunityPost, "id" | "created_at"> & { auto?: boolean; story?: boolean; stats?: unknown }>(
  posts: T[],
  hasMore: boolean,
  pages: number,
  now = Date.now(),
  max = HOME_DECK_POSTS,
): boolean {
  if (!hasMore || pages >= HOME_DECK_PAGES) return false;
  if (posts.filter((p) => inFeed(p)).length >= max) return false;
  const oldest = Math.min(...posts.map((p) => new Date(p.created_at).getTime()));
  return !posts.length || oldest > now - 14 * 86_400_000;
}

/** Regular posts Home's Crew feed swipes through after the Crew Pulse. */
export const HOME_DECK_POSTS = 3;

/**
 * A Pulse: posted by itself when a session finished, nobody's words or photo
 * on it. It lives in the athlete's story (24h) and on their profile, never in
 * the feed; a caption or photo makes it their own post (in the feed).
 */
export function isPulsePost(p: { auto?: boolean; stats?: unknown }): boolean {
  return !!p.auto && !!p.stats;
}

/**
 * A workout post that is only its generated card: a session that posted
 * itself (a Pulse) or one shared with no photo, clip or words of its own.
 * Crew is what people post, never an activity log, so none shows in Crew,
 * Following or on a profile (Nov 20 2026): the server archived the old ones
 * (community_is_workout_card, the same rule) and refuses a new one
 * (community_save_post); this keeps a copy a phone saved, or one an older
 * app made, off the screen too. A lock in and a story aren't workout cards.
 */
export function isWorkoutCard(
  p: Partial<Pick<CommunityPost, "kind" | "locked_in_at" | "media_path" | "extra_media" | "caption" | "gif_url" | "audio" | "auto" | "story">>,
): boolean {
  if (p.kind !== "workout" || p.locked_in_at || p.story) return false;
  if (p.auto) return true;
  return !p.media_path && !(p.extra_media?.length) && !(p.caption ?? "").trim() && !p.gif_url && !p.audio;
}

/**
 * Whether a post belongs in the feed: not a Pulse (that's the athlete's
 * story), not a workout's bare card (isWorkoutCard) and not a story someone
 * posted (STORY on the camera: the rail only, for 24 hours, like Instagram's).
 */
export function inFeed(p: Parameters<typeof isWorkoutCard>[0] & { stats?: unknown }): boolean {
  return !isPulsePost(p) && !p.story && !isWorkoutCard(p);
}

/** A moment worth celebrating, not a routine session: a PR, a monthly milestone, a 3rd+ session of the week. */
export function isRealWin(kind: WorkoutWin["kind"]): boolean {
  return kind === "pr" || kind === "month" || kind === "week";
}

/**
 * People are paying attention to it: three or more reactions and comments
 * between them (about 2 in 7 of the crew's posts), so the pop stays special.
 */
export const ENGAGED_AT = 3;
export function isEngaged(post: Pick<CommunityPost, "reaction_count" | "reactions" | "comment_count">): boolean {
  return reactionTotal(post) + (post.comment_count ?? 0) >= ENGAGED_AT;
}

/** The engagement pop's words: "Nicole & Marc", "Nicole +3", "You +1", with "💬 2" when there are comments. */
export function engagementLine(post: Pick<CommunityPost, "reaction_count" | "reactions" | "reactors" | "comment_count">): string {
  const total = reactionTotal(post);
  const names = [...(post.reactors ?? [])].sort((a, b) => Number(!!b.is_me) - Number(!!a.is_me)).map((r) => (r.is_me ? "You" : r.name.split(" ")[0]));
  let who = "";
  if (total > 0) {
    if (names.length === 0) who = `${total} ${total === 1 ? "reaction" : "reactions"}`;
    else if (total === 1) who = names[0];
    else if (total === 2 && names.length >= 2) who = `${names[0]} & ${names[1]}`;
    else who = `${names[0]} +${total - 1}`;
  }
  const c = post.comment_count ?? 0;
  const comments = c > 0 ? `💬 ${c}` : "";
  return [who, comments].filter(Boolean).join(" · ");
}

/** How many days apart the share nudge comes back (until the first post, then never). */
export const SHARE_NUDGE_EVERY_DAYS = 3;
/** Remembered on the account once they've posted: the nudge never comes back. */
export const SHARE_NUDGE_DONE = "share_nudge_done";

/** The account hint for the nudge's current window ("share_nudge:6852"); local days, so it turns over at midnight. */
export function shareNudgeKey(now = new Date()): string {
  const day = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
  return `share_nudge:${Math.floor(day / SHARE_NUDGE_EVERY_DAYS)}`;
}

/* ---- Pulse: a finished workout, posted by itself ----------------------- */

export type WorkoutWin = {
  kind: "pr" | "month" | "week" | "top" | "done";
  /** Small caps over the headline ("All-time PR", "Consistency"). */
  label: string;
  headline: string;
  detail: string | null;
  /** The detail's weight in the other unit ("142.9 kg"), shown smaller. */
  other?: string | null;
};

/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th, 21st. */
function ordinal(n: number): string {
  const v = n % 100;
  return `${n}${v >= 11 && v <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}
/** The session counts that read as a milestone this month. */
export const MONTH_MILESTONES = [5, 10, 15, 20, 25, 30];

/**
 * The one real win a Pulse card leads with, from the session's own stats
 * (nothing made up): a PR first (the best of them, and how many), then a
 * monthly milestone (5th, 10th… session), three or more sessions this week,
 * the top set, else the work done.
 */
export function pickWorkoutWin(s: Pick<WorkoutShareStats, "prs" | "pr_count" | "month_sessions" | "week_sessions" | "top_lift" | "working_sets" | "duration_min">, unit: "kg" | "lb"): WorkoutWin {
  const pr = s.prs?.[0];
  if (pr) {
    const n = Math.max(s.pr_count ?? 1, 1);
    return { kind: "pr", label: n > 1 ? `${SCOPE_WORD[pr.scope]} · ${n} PRs` : SCOPE_WORD[pr.scope], headline: pr.exercise_name, detail: formatTopSet(pr, unit), other: topSetOther(pr, unit) };
  }
  const month = s.month_sessions ?? 0;
  if (MONTH_MILESTONES.includes(month)) return { kind: "month", label: "Consistency", headline: `${ordinal(month)} session this month`, detail: null };
  const week = s.week_sessions ?? 0;
  if (week >= 3) return { kind: "week", label: "Consistency", headline: `${ordinal(week)} session this week`, detail: null };
  if (s.top_lift) return { kind: "top", label: "Top set", headline: s.top_lift.exercise_name, detail: formatTopSet(s.top_lift, unit), other: topSetOther(s.top_lift, unit) };
  // the line under it carries the time
  return { kind: "done", label: "Session done", headline: `${s.working_sets} working ${s.working_sets === 1 ? "set" : "sets"}`, detail: null };
}


/* ---- Crew Stories ---------------------------------------------------- */

/** How long a moment stays in the story rail. */
export const STORY_WINDOW_MS = 24 * 3_600_000;

/**
 * Worth a story (Nov 18 2026): what someone posted as a story (the camera's
 * STORY, the recap's Share to Story, Add to your story), the coach's lessons
 * (made as stories, with their Questions / Poll stickers), and a finished
 * session that posted itself before automatic stories were taken out (until
 * its 24 hours run out). A post in the feed is never a story too: the rail
 * used to replay every crew post of the last day, so each workout showed up
 * twice and the row filled with sessions nobody chose to put there.
 * Who-sees-it still decides (coach-only or private never; Close Friends with
 * a green ring).
 */
export function storyWorthy(p: Pick<CommunityPost, "visibility"> & { story?: boolean; series?: string | null; auto?: boolean; stats?: unknown }): boolean {
  if (!(isCrewAudience(p.visibility) || p.visibility === "close_friends")) return false;
  return !!p.story || p.series === "lesson" || isPulsePost(p);
}

export type StoryGroup<T> = {
  author: CommunityAuthor;
  items: T[];
  unseen: boolean;
  latest: number;
  /** PRs in these moments: the bubble wears a small "PR" tag (the win, where it happened). */
  prs: number;
  /** Your own story (you see who saw it; nothing to reply to). */
  mine?: boolean;
  /** Something new in it is Close Friends only: the bubble's ring is green. */
  closeFriends?: boolean;
};

/**
 * What a story shows full screen for a post (tested). Only stories reach the
 * rail now (storyWorthy), but a shared post's card, an older session and a
 * lesson can each be one, so every kind keeps a frame and none plays blank:
 *  - "lesson": a coach lesson, as its lesson;
 *  - "win": a workout with nothing to look at (posted by itself, or shared
 *    without a photo or GIF) leads with its win, as in the feed;
 *  - "media": a photo, a clip's first frame or a GIF;
 *  - "words": everything else, in words (storyWords).
 */
export type StoryFrameKind = "lesson" | "win" | "media" | "words";
export function storyFrameKind(p: Pick<CommunityPost, "series" | "stats" | "auto" | "media_type" | "gif_url">): StoryFrameKind {
  if (p.series === "lesson") return "lesson";
  if (p.stats && (isPulsePost(p) || (!p.media_type && !p.gif_url))) return "win";
  if (p.media_type || p.gif_url) return "media";
  return "words";
}

/** A words-only story's words: the caption, else what the post is (a quote, a shared comment, the session…), never nothing. */
export function storyWords(
  p: Pick<CommunityPost, "caption" | "quote" | "quote_author" | "shared_comment" | "session_title" | "locked_in_at" | "audio" | "poll">,
): { text: string; by: string | null } {
  const caption = p.caption?.trim();
  if (caption) return { text: caption, by: null };
  const quote = p.quote?.trim();
  if (quote) return { text: `\u201c${quote}\u201d`, by: p.quote_author?.trim() || null };
  const shared = p.shared_comment && !p.shared_comment.gone ? p.shared_comment.body?.trim() : "";
  if (shared && p.shared_comment && !p.shared_comment.gone) return { text: shared, by: p.shared_comment.author.name };
  const session = p.session_title?.trim();
  if (session) return { text: session, by: null };
  if (p.locked_in_at) return { text: "Locked in", by: null };
  if (p.audio) return { text: "A voice memo", by: null };
  if (p.poll) return { text: "A poll", by: null };
  return { text: "A new post", by: null };
}

/** PRs set in a set of moments (a workout post carries its session's count). */
export function storyPrs(items: { stats?: unknown }[]): number {
  let n = 0;
  for (const p of items) n += Math.max(0, Number((p.stats as { pr_count?: number } | null | undefined)?.pr_count ?? 0));
  return n;
}

/**
 * A post the way `viewer` sees it, for a coach's "View as client": the crew
 * loads as the coach, so whose post it is, and what only its poster sees, is
 * worked out again for the client being previewed. Their own sticker answers
 * aren't loaded, so a sticker shows unanswered; the poster-only list of who
 * answered never reaches anyone else (tested). The coach's own posts always
 * show the crew's way, previewing their own client account included.
 */
export function seenAs<T extends Pick<CommunityPost, "is_mine" | "author" | "sticker">>(p: T, viewer: string | null | undefined): T {
  // What the coach posted (loaded as theirs) is never "yours" in the preview, even when the
  // client being previewed is the coach's own client account: a coach's login is linked to it
  // (same person), so their stories are authored by it, and the preview is for seeing what the
  // crew sees: the box to type in, not Your story with its replies.
  const mine = !!viewer && p.author.user_id === viewer && !p.is_mine;
  const s = p.sticker;
  if (!s) return mine === p.is_mine ? p : { ...p, is_mine: mine };
  return { ...p, is_mine: mine, sticker: { ...s, is_mine: mine, mine: null, answers: mine ? s.answers : undefined } };
}

/** Your own last day of stories (you see them first, with who saw each). */
export function myStory<T extends Pick<CommunityPost, "id" | "created_at" | "visibility" | "is_mine" | "seen" | "author" | "stats"> & { story?: boolean; series?: string | null; auto?: boolean }>(posts: T[], now = Date.now()): StoryGroup<T> | null {
  const items = posts
    .filter((p) => p.is_mine && storyWorthy(p) && now - new Date(p.created_at).getTime() <= STORY_WINDOW_MS)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  if (!items.length) return null;
  return { author: items[0].author, items, unseen: false, latest: new Date(items[items.length - 1].created_at).getTime(), prs: storyPrs(items), mine: true };
}

/**
 * The story rail from the feed already loaded: everyone else's last day of
 * story-worthy posts, one bubble each, their moments oldest first (they play
 * in order). People with something unseen first; then people you follow;
 * then a PR; then the most recent.
 */
export function crewStories<T extends Pick<CommunityPost, "id" | "created_at" | "auto" | "stats" | "visibility" | "is_mine" | "seen" | "author"> & { story?: boolean; series?: string | null }>(posts: T[], now = Date.now(), followed?: ReadonlySet<string>): StoryGroup<T>[] {
  const by = new Map<string, StoryGroup<T>>();
  for (const p of posts) {
    const t = new Date(p.created_at).getTime();
    if (p.is_mine || now - t > STORY_WINDOW_MS || !storyWorthy(p)) continue;
    const g = by.get(p.author.user_id) ?? { author: p.author, items: [], unseen: false, latest: 0, prs: 0 };
    g.items.push(p);
    g.unseen ||= !p.seen;
    g.latest = Math.max(g.latest, t);
    by.set(p.author.user_id, g);
  }
  const groups = [...by.values()];
  for (const g of groups) {
    g.items.sort((a, b) => a.created_at.localeCompare(b.created_at));
    g.prs = storyPrs(g.items);
    g.closeFriends = g.items.some((p) => !p.seen && p.visibility === "close_friends");
  }
  // new first; among those, people you follow, then a PR; then the most recent
  const f = (g: StoryGroup<T>) => Number(!!followed?.has(g.author.user_id));
  return groups.sort((a, b) => Number(b.unseen) - Number(a.unseen) || f(b) - f(a) || Number(b.prs > 0) - Number(a.prs > 0) || b.latest - a.latest);
}

/** Feed pages the Crew reads at most to fill the story rail. */
export const STORY_READ_PAGES = 5;

/**
 * Whether the Crew should read another feed page for the story rail: the
 * first page is only a handful of posts, so on a busy day it reads on (a few
 * pages at most) until it holds the whole last day, or the feed ends.
 */
export function storiesNeedMore(posts: { created_at: string }[], hasMore: boolean, pages: number, now = Date.now()): boolean {
  if (!hasMore || pages >= STORY_READ_PAGES) return false;
  if (!posts.length) return true;
  const oldest = Math.min(...posts.map((p) => new Date(p.created_at).getTime()));
  return oldest > now - STORY_WINDOW_MS;
}

/** What the end of the stories offers (only what's there; every part can be empty). */
export type StoryEnd<T> = {
  /** Whose moments you just watched, in the order you saw them. */
  people: CommunityAuthor[];
  moments: number;
  /** Rail bubbles still ringed that you didn't get to this time (their index in the rail). */
  stillNew: number[];
  /** Moments you watched but didn't celebrate: real wins first, at most 3. */
  celebrate: string[];
  /** Posts in the feed you haven't seen yet (this week, not in the stories). */
  feedNew: T[];
  /** Your own latest story moment, so you can see how it's doing. */
  mine: T | null;
};

const STORY_END_FEED_MS = 7 * 86_400_000;

/**
 * The card after the last story: instead of dropping you back on the feed,
 * it points at the next good thing. More stories you didn't watch, a heart
 * for the ones you skipped past, the feed posts you haven't seen, and your
 * own story (or a nudge to add one). `posts` is the live feed, so reactions
 * given here show straight away.
 */
export function storyEnd<T extends Pick<CommunityPost, "id" | "created_at" | "auto" | "stats" | "visibility" | "is_mine" | "seen" | "author" | "my_reaction"> & { story?: boolean; series?: string | null }>(
  groups: StoryGroup<T>[],
  posts: T[],
  watched: ReadonlySet<string>,
  now = Date.now(),
): StoryEnd<T> {
  const live = new Map(posts.map((p) => [p.id, p]));
  const inStories = new Set(groups.flatMap((g) => g.items.map((p) => p.id)));
  const people: CommunityAuthor[] = [];
  const seenOrder: T[] = [];
  const stillNew: number[] = [];
  const named = new Set<string>();
  groups.forEach((g, i) => {
    if (g.mine) return;
    const w = g.items.filter((p) => !p.is_mine && watched.has(p.id) && !seenOrder.some((q) => q.id === p.id));
    if (w.length) {
      // whose moments they were
      for (const p of w) {
        if (named.has(p.author.user_id)) continue;
        named.add(p.author.user_id);
        people.push(p.author);
      }
      seenOrder.push(...w);
    } else if (g.unseen && !g.items.some((p) => watched.has(p.id))) stillNew.push(i);
  });
  const isWin = (p: T) => isPulsePost(p) && isRealWin(pickWorkoutWin(p.stats!, "kg").kind);
  const celebrate = seenOrder
    .map((p) => live.get(p.id) ?? p)
    .filter((p) => !p.is_mine && !p.my_reaction)
    .sort((a, b) => Number(isWin(b)) - Number(isWin(a)))
    .slice(0, 3)
    .map((p) => p.id);
  const feedNew = posts.filter((p) => !p.is_mine && !p.seen && inFeed(p) && !inStories.has(p.id) && now - new Date(p.created_at).getTime() < STORY_END_FEED_MS);
  const mine = posts
    .filter((p) => p.is_mine && storyWorthy(p) && now - new Date(p.created_at).getTime() <= STORY_WINDOW_MS)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
  return { people, moments: seenOrder.length, stillNew, celebrate, feedNew, mine };
}

/** "Vicky", "Vicky and Marc", "Vicky, Marc and 2 others". */
export function namesLine(people: Pick<CommunityAuthor, "name">[]): string {
  const first = people.map((p) => p.name.split(" ")[0]);
  if (first.length <= 2) return first.join(" and ");
  const rest = first.length - 2;
  return `${first[0]}, ${first[1]} and ${rest} ${rest === 1 ? "other" : "others"}`;
}

/** The recipient of a reply, keyed on the server by the original comment author's ID. */
export function commentReplyLabel(comment: Pick<CommunityComment, "reply_to" | "reply_to_username">): string | null {
  return comment.reply_to_username ? `@${comment.reply_to_username}` : comment.reply_to ?? null;
}
