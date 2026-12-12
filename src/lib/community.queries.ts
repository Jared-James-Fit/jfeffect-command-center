/**
 * Community data access — thin wrappers over the RPCs in
 * 20261006090000_community_sharing.sql. Row-level security and the RPCs are
 * the real gate; nothing here is trusted for permissions.
 */
import type { FilmSlide } from "@/lib/workout-film";
import { useCallback, useEffect } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { MyCommunitySettings } from "@/lib/community-discover";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation, usePortalUserId } from "@/lib/client-impersonation";
import { usePovCrewRead } from "@/lib/pov/pov-crew-read";
import {
  FEED_PAGE_SIZE,
  FIRST_FEED_PAGE,
  GRID_FIRST_PAGE,
  GRID_PAGE_SIZE,
  buildCommentPreview,
  feedCursorOf,
  nextFeedCursor,
  votePoll,
  type CommunityComment,
  type CommunityFeedPage,
  type FeedCursor,
  type CommunityActivity,
  type CommunityAuthor,
  type CommunitySeries,
  type CommunityMember,
  type CommunityPoll,
  type CommunityPost,
  type CrewGoal,
  type CommunityPostDetail,
  type CommunityProfile,
  type CommunityVisibility,
  type PostActivity,
  type PostPointsStatus,
  type PostSlide,
  type ReactionKey,
  type WorkoutShareStats,
  type WinsStats,
  type Reactor,
  reactionTotal,
  postFiles,
  slideThumbPath,
  postSlides,
  planDetail,
  pickLockInSession,
} from "@/lib/community";
import { fireAppEvent } from "@/lib/push/app-events.functions";
import { getClientTodayItems } from "@/lib/today-dashboard.functions";
import { computeTodayState, dayDisplayTitle } from "@/lib/workout-today";
import { cachedCommunityUrls, communityAvatarFiles, pickMedia, releasePicked, removeCommunityFiles, signCommunityPaths, uploadCommunityAvatar, uploadPicked, uploadVoiceMemo, type PickedMedia, type UploadedMedia } from "@/lib/community-media";
import { onRealtimeRejoin, useResyncOnResume } from "@/hooks/use-resync-on-resume";
import { feedAnchor } from "@/lib/feed-anchor";
import { feedback } from "@/lib/feedback";
import { isTransientError, withRetry } from "@/lib/retry";

const db = supabase as any;

/**
 * community_create_post with the post's id made here, once: a dropped
 * connection is retried with the same id, and a try whose post already landed
 * comes back as that post (0064_crew_post_once), so a post never goes up twice.
 * Until that database change is in, the call goes without the id, as before.
 */
export async function createPostOnce(args: Record<string, unknown>): Promise<{ data: { id: string; existing?: boolean } | null; error: any }> {
  const id = crypto.randomUUID();
  let withId = true;
  try {
    return await withRetry(async () => {
      let res = await db.rpc("community_create_post", withId ? { ...args, _client_id: id } : args);
      if (withId && res.error?.code === "PGRST202") {
        withId = false;
        res = await db.rpc("community_create_post", args);
      }
      // only a lost connection is tried again (and only safely with the id)
      if (res.error && withId && isTransientError(res.error)) throw res.error;
      return res;
    }, { retries: 2, shouldRetry: (e) => withId && isTransientError(e) });
  } catch (error) {
    return { data: null, error };
  }
}

export const communityKeys = {
  feed: (authorUserId: string | null) => ["community-feed", authorUserId] as const,
  comments: (postId: string) => ["community-comments", postId] as const,
  preview: (completionId: string | null | undefined) => ["community-preview", completionId ?? null] as const,
  myPost: (completionId: string | null | undefined, slot: PostSlot = "finish") => ["community-my-post", completionId ?? null, slot] as const,
  post: (postId: string | null) => ["community-post", postId] as const,
  reactors: (postId: string | null) => ["community-reactors", postId] as const,
  profile: (userId: string | null) => ["community-profile", userId] as const,
  activity: ["community-activity"] as const,
};

/* ---- feed ----------------------------------------------------------- */

/**
 * The target user in an explicit account view, or null for normal sessions.
 * "" means the target has no linked login; never fall back to staff data.
 */
export function usePovViewer(): string | null {
  const { user } = useAuth();
  const { client } = useClientImpersonation();
  if (!client || !user) return null;
  return client.user_id ?? "";
}

export function useCommunityFeed(authorUserId: string | null = null, enabled = true, kind: "posts" | "tagged" = "posts") {
  const pov = usePovCrewRead();
  return useInfiniteQuery({
    queryKey: pov.key(kind === "tagged" ? [...communityKeys.feed(authorUserId), "tagged"] : communityKeys.feed(authorUserId)),
    enabled: enabled && pov.ready && (kind !== "tagged" || !!authorUserId),
    initialPageParam: null as { at: string; id: string } | null,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    queryFn: async ({ pageParam }): Promise<CommunityFeedPage> => {
      // Unused arguments are left out (they default to null), so the call is
      // all plain values and a view-only login can make it as a read.
      // A profile's grid loads whole rows of three; the feed, a few posts at a time.
      const { data, error } = await pov.read(kind === "tagged" ? "tagged" : "feed", kind === "tagged" ? "community_tagged_feed" : "community_feed", {
        _limit: authorUserId ? (pageParam ? GRID_PAGE_SIZE : GRID_FIRST_PAGE) : pageParam ? FEED_PAGE_SIZE : FIRST_FEED_PAGE,
        ...(pageParam ? { _before_at: pageParam.at, _before_id: pageParam.id } : {}),
        ...(authorUserId ? { _author_user_id: authorUserId } : {}),
      });
      if (error) throw error;
      return (data ?? { posts: [], has_more: false }) as CommunityFeedPage;
    },
    getNextPageParam: (last) => nextFeedCursor(last),
  });
}

/**
 * The Crew feed (community_feed_ranked): what's new to you this visit first,
 * ranked (someone's own post over an automated one, people you follow, what
 * the crew liked), then "You're all caught up" and everything else, newest
 * first. The first page is measured against the visit's moment (feedAnchor),
 * and every later page carries it in its cursor. Under ["community-feed", …]
 * so every post update, invalidation and optimistic like reaches it too. The
 * story rail, Home's deck and profiles keep reading community_feed in time
 * order (useCommunityFeed).
 */
export function useRankedFeed(enabled = true, following: { follows: string } | null = null) {
  const pov = usePovCrewRead();
  return useInfiniteQuery({
    // Following (the Crew bar's tab) is the same feed narrowed on the server (`_following`), its own
    // pages under the crew feed's key, read again when who you follow changes (`follows`)
    queryKey: pov.key(following
      ? ([...communityKeys.feed(null), "ranked", "following", following.follows] as const)
      : ([...communityKeys.feed(null), "ranked"] as const)),
    enabled: enabled && pov.ready,
    initialPageParam: null as FeedCursor | null,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    queryFn: async ({ pageParam }): Promise<CommunityFeedPage> => {
      // the crew feed sends no `_following`, so it reads exactly as it always has
      const only = following ? { _following: true } : {};
      const { data, error } = await pov.read(
        "ranked", "community_feed_ranked",
        pageParam ? { _limit: FEED_PAGE_SIZE, _cursor: pageParam, ...only } : { _limit: FIRST_FEED_PAGE, _seen_before: feedAnchor(), ...only },
      );
      if (error) throw error;
      return (data ?? { posts: [], has_more: false }) as CommunityFeedPage;
    },
    getNextPageParam: (last) => feedCursorOf(last),
  });
}

/** Signed URLs for one page of posts, resolved in a single storage call. */
export function usePostMediaUrls(posts: CommunityPost[]) {
  const covers = posts.map((p) => p.media_thumb_path ?? (p.media_type === "image" ? p.media_path : null));
  // in the same round trip: every clip's file and a carousel's other thumbnails, so a
  // clip near the screen (and a swipe to the next slide) never waits on its own request
  const extras = posts.flatMap(postMediaExtras);
  const key = covers.filter(Boolean).join("|");
  const extraKey = extras.join("|");
  return useQuery({
    queryKey: ["community-media-urls", key, extraKey],
    enabled: key.length > 0 || extraKey.length > 0,
    staleTime: 45 * 60 * 1000,
    // links already on the phone paint on the first frame (no round trip, the same addresses as last time)
    initialData: () => cachedCommunityUrls([...covers, ...extras]),
    initialDataUpdatedAt: () => Date.now(),
    queryFn: () => signCommunityPaths([...covers, ...extras]),
  });
}

/** A post's files the feed signs with its page besides the cover's thumbnail: its clips and its other slides' thumbnails. */
export function postMediaExtras(p: Pick<CommunityPost, "media_path" | "media_thumb_path" | "media_type" | "media_width" | "media_height" | "extra_media">): string[] {
  const out: string[] = [];
  for (const sl of postSlides(p)) {
    if (sl.type === "video") out.push(sl.path);
    if (sl.path !== p.media_path) {
      const t = slideThumbPath(sl);
      if (t) out.push(t);
    }
  }
  return out;
}

/** A carousel's other slides, small: one storage call for all of them, when it scrolls into the feed. */
export function useSlideThumbUrls(slides: PostSlide[]): Record<string, string> {
  const paths = slides.map((s) => slideThumbPath(s)).filter((p): p is string => !!p);
  const key = paths.join("|");
  const { data } = useQuery({
    queryKey: ["community-media-urls", key],
    enabled: key.length > 0,
    staleTime: 45 * 60 * 1000,
    initialData: () => cachedCommunityUrls(paths),
    initialDataUpdatedAt: () => Date.now(),
    queryFn: () => signCommunityPaths(paths),
  });
  return data ?? {};
}

/** Full-size URL for one post, fetched only when the viewer opens it. */
export function useFullMediaUrl(path: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["community-media-full", path ?? null],
    enabled: enabled && !!path,
    staleTime: 45 * 60 * 1000,
    initialData: () => (path ? cachedCommunityUrls([path])?.[path] : undefined),
    initialDataUpdatedAt: () => Date.now(),
    queryFn: async () => (await signCommunityPaths([path]))[path!] ?? null,
  });
}

/** Every list of posts that pages like the feed: the feed, Saved, someone's Reposts. */
export const POST_LIST_KEYS = [["community-feed"], ["community-saved"], ["community-user-reposts"]] as const;

/** A post as a list already on the phone has it (a feed, a profile's grid, Saved, reposts), else null. */
export function cachedListPost(qc: ReturnType<typeof useQueryClient>, postId: string): CommunityPost | null {
  for (const queryKey of POST_LIST_KEYS) {
    for (const [, data] of qc.getQueriesData<InfiniteData<CommunityFeedPage>>({ queryKey: [...queryKey] })) {
      if (!data || !Array.isArray(data.pages)) continue;
      for (const pg of data.pages) {
        const hit = Array.isArray(pg?.posts) ? pg.posts.find((p) => p?.id === postId) : undefined;
        if (hit) return hit;
      }
    }
  }
  return null;
}

export function patchPost(qc: ReturnType<typeof useQueryClient>, postId: string, patch: (p: CommunityPost) => CommunityPost) {
  for (const queryKey of POST_LIST_KEYS) {
    qc.setQueriesData<InfiniteData<CommunityFeedPage>>({ queryKey: [...queryKey] }, (old) =>
      old?.pages ? { ...old, pages: old.pages.map((pg) => ({ ...pg, posts: pg.posts.map((p) => (p.id === postId ? patch(p) : p)) })) } : old,
    );
  }
  qc.setQueryData<CommunityPostDetail | null>(communityKeys.post(postId), (old) => (old ? (patch(old) as CommunityPostDetail) : old));
}

/* ---- crew goal ------------------------------------------------------ */

/** The crew's shared weekly goal. Every finished workout moves it. */
export function useCrewGoal(enabled = true, opts: { fresh?: boolean } = {}) {
  return useQuery({
    queryKey: ["community-crew-goal"],
    enabled,
    staleTime: opts.fresh ? 0 : 60_000,
    refetchOnMount: opts.fresh ? "always" : true,
    queryFn: async (): Promise<CrewGoal | null> => {
      const { data, error } = await db.rpc("community_crew_goal");
      if (error) throw error;
      return (data ?? null) as CrewGoal | null;
    },
  });
}

/* ---- polls ---------------------------------------------------------- */

/** Vote on a post's poll (or switch, or take it back with null): the bars move at once. */
export function useVotePoll(post: CommunityPost) {
  const qc = useQueryClient();
  const { isPov } = usePovCrewRead();
  return useMutation({
    mutationFn: async (optionId: string | null) => {
      if (isPov) throw new Error("Poll voting is read-only in POV.");
      const { data, error } = await db.rpc("community_poll_vote", { _post_id: post.id, _option_id: optionId });
      if (error) throw error;
      return data as CommunityPoll | null;
    },
    onMutate: async (optionId) => {
      if (isPov) return undefined;
      await qc.cancelQueries({ queryKey: ["community-feed"] });
      const snapshot = qc.getQueriesData<InfiniteData<CommunityFeedPage>>({ queryKey: ["community-feed"] });
      const detail = qc.getQueryData(communityKeys.post(post.id));
      patchPost(qc, post.id, (p) => (p.poll ? { ...p, poll: votePoll(p.poll, optionId) } : p));
      return { snapshot, detail };
    },
    onSuccess: (poll) => {
      if (poll) patchPost(qc, post.id, (p) => ({ ...p, poll }));
    },
    onError: (_e, _v, ctx) => {
      ctx?.snapshot.forEach(([key, data]) => qc.setQueryData(key, data));
      if (ctx?.detail !== undefined) qc.setQueryData(communityKeys.post(post.id), ctx.detail);
    },
  });
}

/* ---- reactions ------------------------------------------------------ */

/** Your own person card from a Crew profile already on the phone (your photo for "Liked by you" the moment you like). */
function myCachedAuthor(qc: ReturnType<typeof useQueryClient>): CommunityAuthor | null {
  for (const [, data] of qc.getQueriesData<CommunityProfile | null>({ queryKey: ["community-profile"] })) {
    if (data?.is_me && data.author?.user_id) return data.author;
  }
  return null;
}

export function useReact(post: CommunityPost, viewerIsCoach: boolean) {
  const qc = useQueryClient();
  const { isPov } = usePovCrewRead();
  return useMutation({
    // One post's likes go to the server one at a time, in the order tapped: a quick
    // like · unlike · like can never land out of order and leave the server on the
    // wrong answer (each call sets a state, never a toggle, so a retry is the same answer).
    scope: { id: `community-react:${post.id}` },
    // `next` = the reaction to end up with (null removes it).
    mutationFn: async (next: ReactionKey | null) => {
      if (isPov) throw new Error("Social actions are read-only in POV.");
      const { error } = await db.rpc("community_react", { _post_id: post.id, _emoji: next });
      if (error) throw error;
      // "Your coach saw your training" from the coach; otherwise the author hears about it (grouped, rate limited).
      if (next && viewerIsCoach && !post.is_mine) fireAppEvent("community_coach_recognition", post.id);
      if (next && !post.is_mine) fireAppEvent("community_activity", post.id);
    },
    onMutate: async (next) => {
      if (isPov) return undefined;
      // Stop a refresh that would paint over the like, but never a next page being
      // read while they scroll (cancelling it lost the page under their thumb).
      await qc.cancelQueries({
        queryKey: ["community-feed"],
        predicate: (q) => !(q.state as { fetchMeta?: { fetchMore?: unknown } | null }).fetchMeta?.fetchMore,
      });
      const snapshot = qc.getQueriesData<InfiniteData<CommunityFeedPage>>({ queryKey: ["community-feed"] });
      const me = myCachedAuthor(qc);
      patchPost(qc, post.id, (p) => {
        const reactions = { ...p.reactions };
        if (p.my_reaction) reactions[p.my_reaction] = Math.max(0, (reactions[p.my_reaction] ?? 1) - 1);
        if (next) reactions[next] = (reactions[next] ?? 0) + 1;
        const had = !!p.my_reaction;
        const total = reactionTotal(p) + (next && !had ? 1 : !next && had ? -1 : 0);
        // "You" shows up in the who-reacted line straight away, with your own photo when it's on the phone
        const others = (p.reactors ?? []).filter((r) => !r.is_me);
        const reactors = next ? [{ ...(me ?? { user_id: "me", avatar_url: null, is_coach: false }), name: "You", is_me: true } as Reactor, ...others] : others;
        return { ...p, reactions, my_reaction: next, reaction_count: Math.max(0, total), reactors };
      });
      return { snapshot };
    },
    onError: (_e, _v, ctx) => {
      ctx?.snapshot.forEach(([key, data]) => qc.setQueryData(key, data));
      // only a failed like needs the feeds read again, to put them back as they are
      qc.invalidateQueries({ queryKey: ["community-feed"] });
    },
    onSettled: () => {
      // A like that landed is already on every feed (patchPost above): re-reading every
      // loaded page of every feed after each tap cost a page's worth of posts per like.
      qc.invalidateQueries({ queryKey: communityKeys.post(post.id) });
      qc.invalidateQueries({ queryKey: communityKeys.reactors(post.id) });
      // your own post's Activity lists your own like too
      qc.invalidateQueries({ queryKey: ["community-post-activity", post.id] });
    },
  });
}

/** A post's Activity (views, likes, shares, reposts and who), for the person who posted it. */
export function usePostActivity(postId: string | null) {
  const pov = usePovCrewRead();
  return useQuery({
    queryKey: pov.key(["community-post-activity", postId]),
    enabled: !!postId && pov.ready,
    staleTime: 15_000,
    queryFn: async (): Promise<PostActivity> => {
      const { data, error } = await pov.read("post_activity", "community_post_activity", { _post_id: postId });
      if (error) throw error;
      return data as PostActivity;
    },
  });
}

/** Everyone who reacted to a post (and with what), for the "who reacted" sheet. */
export type PostLiker = { author: CommunityAuthor; is_me: boolean; emoji: string | null; created_at: string };

/** Who liked a post (community_post_reactors: you, people you follow, then newest; the same people the post's "Liked by" names). */
function postReactorsQuery(postId: string | null, pov: ReturnType<typeof usePovCrewRead>) {
  return {
    queryKey: pov.key(communityKeys.reactors(postId)),
    staleTime: 15_000,
    queryFn: async (): Promise<PostLiker[]> => {
      const { data, error } = await pov.read("reactors", "community_post_reactors", { _post_id: postId });
      if (error) throw error;
      return (data ?? []) as any;
    },
  };
}

export function usePostReactors(postId: string | null) {
  const pov = usePovCrewRead();
  return useQuery({ ...postReactorsQuery(postId, pov), enabled: !!postId && pov.ready });
}

/** Start loading the Likes as the finger lands, so the sheet opens with its names (a tap's click comes ~100 ms later). */
export function usePrefetchPostReactors() {
  const qc = useQueryClient();
  const pov = usePovCrewRead();
  return useCallback((postId: string) => { if (pov.ready) void qc.prefetchQuery(postReactorsQuery(postId, pov)); }, [qc, pov]);
}

/* ---- birthday posts (coach reviews, then they go out) ------------------ */

export type BirthdayPost = {
  id: string;
  client_id: string;
  birthday: string;
  birthday_year: number;
  status: "ready" | "scheduled" | "posted" | "skipped";
  /** 8am on their birthday, their time. */
  post_at: string;
  body: string;
  dm_body: string;
  post_id: string | null;
  message_id: string | null;
  posted_at: string | null;
  /** Photos / videos that go out with the post (same rules as any post). */
  media?: PostSlide[];
  person: { name: string; full_name: string; avatar_url: string | null; timezone: string | null };
};
export type BirthdayAction = "save" | "reroll" | "approve" | "post_now" | "unschedule" | "skip";

const BIRTHDAYS_KEY = ["community-birthdays"] as const;

/** Birthday posts waiting for review or going out (and ones posted in the last day). */
export function useBirthdayPosts(enabled = true) {
  return useQuery({
    queryKey: BIRTHDAYS_KEY,
    enabled,
    staleTime: 30_000,
    queryFn: async (): Promise<BirthdayPost[]> => {
      const { data, error } = await db.rpc("community_birthdays_upcoming");
      if (error) throw error;
      return (data ?? []) as BirthdayPost[];
    },
  });
}

/** The next birthdays without a draft yet (so the dashboard card is never empty). */
export type BirthdayNext = {
  client_id: string;
  birthday: string;
  days: number;
  /** 5pm Winnipeg the evening before: when the draft (and its push) lands on its own. */
  draft_at: string;
  person: { name: string; full_name: string; avatar_url: string | null };
};

export function useBirthdaysNext(enabled = true) {
  return useQuery({
    queryKey: ["community-birthdays-next"],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<BirthdayNext[]> => {
      const { data, error } = await db.rpc("community_birthdays_next", { _limit: 3 });
      if (error) throw error;
      return (data ?? []) as BirthdayNext[];
    },
  });
}

/** Write someone's draft today instead of the evening before. */
export function useDraftBirthdayNow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (clientId: string): Promise<BirthdayPost> => {
      const { draftBirthdayNow } = await import("@/lib/birthday-posts.functions");
      return (await draftBirthdayNow({ data: { clientId } })) as unknown as BirthdayPost;
    },
    onSuccess: (row) => {
      qc.setQueryData<BirthdayPost[]>(BIRTHDAYS_KEY, (cur) => [...(cur ?? []).filter((b) => b.id !== row.id), row]);
      qc.invalidateQueries({ queryKey: ["community-birthdays-next"] });
    },
  });
}

/** Save / new wording / approve / post now / unschedule / skip. Posting now also pushes the message straight away. */
export function useBirthdayAct() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { id: string; action: BirthdayAction; body?: string; dmBody?: string; media?: PostSlide[] }): Promise<BirthdayPost> => {
      // _media only when the photos changed (left out, the post keeps the ones it has)
      const { data, error } = await db.rpc("community_birthday_act", {
        _id: a.id, _action: a.action, _body: a.body ?? null, _dm_body: a.dmBody ?? null, ...(a.media ? { _media: a.media } : {}),
      });
      if (error) throw error;
      return data as BirthdayPost;
    },
    onSuccess: (row) => {
      qc.setQueryData<BirthdayPost[]>(BIRTHDAYS_KEY, (cur) => (cur ?? []).map((b) => (b.id === row.id ? row : b)));
      if (row.status === "posted") {
        qc.invalidateQueries({ queryKey: ["community-feed"] });
        if (row.message_id) {
          void import("@/lib/push/events.functions")
            .then(({ notifyNewMessage }) => notifyNewMessage({ data: { messageId: row.message_id! } }))
            .catch(() => {});
        }
      }
    },
  });
}

/* ---- one-time tips (e.g. "double-tap to like") ------------------------ */

const HINTS_KEY = ["community-hints"] as const;

/** The tips this account has already got. Kept on the account, so a tip doesn't come back on another device. */
export function useHintsSeen() {
  const pov = usePovCrewRead();
  return useQuery({
    queryKey: pov.key(HINTS_KEY),
    enabled: pov.ready,
    staleTime: Infinity,
    queryFn: async (): Promise<string[]> => {
      if (pov.isPov) {
        const { data, error } = await pov.read("hints", "");
        if (error) throw error;
        return (data ?? []) as string[];
      }
      const { data, error } = await db.from("community_hints_seen").select("hint");
      if (error) throw error;
      return ((data ?? []) as { hint: string }[]).map((r) => r.hint);
    },
  });
}

/** Mark a tip as got (once; it disappears straight away). */
export function useMarkHintSeen() {
  const qc = useQueryClient();
  const { isPov } = usePovCrewRead();
  return useCallback(
    (hint: string) => {
      if (isPov) return;
      const cur = qc.getQueryData<string[]>(HINTS_KEY);
      if (cur?.includes(hint)) return;
      qc.setQueryData<string[]>(HINTS_KEY, [...(cur ?? []), hint]);
      void db
        .from("community_hints_seen")
        .upsert({ hint }, { onConflict: "user_id,hint", ignoreDuplicates: true })
        .then(({ error }: { error: unknown }) => {
          if (error) console.warn("[community] couldn't save tip", error);
        });
    },
    [qc, isPov],
  );
}

/* ---- comments ------------------------------------------------------- */

function setComments(qc: ReturnType<typeof useQueryClient>, postId: string, fn: (list: CommunityComment[]) => CommunityComment[]) {
  qc.setQueryData<CommunityComment[]>(communityKeys.comments(postId), (old) => (old ? fn(old) : old));
}

export function useComments(postId: string, enabled: boolean) {
  const pov = usePovCrewRead();
  return useQuery({
    queryKey: pov.key(communityKeys.comments(postId)),
    enabled: enabled && pov.ready,
    staleTime: 15_000,
    queryFn: async (): Promise<CommunityComment[]> => {
      const { data, error } = await pov.read("comments", "community_comments", { _post_id: postId });
      if (error) throw error;
      return (data ?? []) as CommunityComment[];
    },
  });
}

/**
 * Live comments: new comments, edits (hide / unhide), deletes and likes from
 * anyone stream in while a thread is open. One channel per post however many
 * threads show it. Hiding makes a comment unreadable to most people, which
 * realtime can't tell them, so the hider also pings the post's channel.
 * Returns that ping.
 */
const commentChannels = new Map<string, { ch: ReturnType<typeof supabase.channel>; users: number; refresh: () => void }>();

export function useCommentsRealtime(postId: string, enabled = true) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const hit = commentChannels.get(postId);
    if (hit) {
      hit.users += 1;
    } else {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // a like burst or a cascade of deletes is one refetch, not ten
      const refresh = () => {
        clearTimeout(timer);
        timer = setTimeout(() => void qc.invalidateQueries({ queryKey: communityKeys.comments(postId) }), 120);
      };
      const has = (id: unknown) => typeof id === "string" && (qc.getQueryData<CommunityComment[]>(communityKeys.comments(postId)) ?? []).some((c) => c.id === id);
      const ch = supabase
        .channel(`community-comments:${postId}`)
        .on("postgres_changes" as any, { event: "INSERT", schema: "public", table: "community_comments", filter: `post_id=eq.${postId}` }, refresh)
        .on("postgres_changes" as any, { event: "UPDATE", schema: "public", table: "community_comments", filter: `post_id=eq.${postId}` }, refresh)
        // DELETE events only carry the id, so they can't be filtered by post
        .on("postgres_changes" as any, { event: "DELETE", schema: "public", table: "community_comments" }, (payload: any) => {
          const id = payload.old?.id;
          if (!has(id)) return;
          setComments(qc, postId, (l) => l.filter((c) => c.id !== id && c.parent_id !== id));
          refresh();
        })
        .on("postgres_changes" as any, { event: "INSERT", schema: "public", table: "community_comment_likes", filter: `post_id=eq.${postId}` }, refresh)
        .on("postgres_changes" as any, { event: "DELETE", schema: "public", table: "community_comment_likes" }, (payload: any) => {
          if (has(payload.old?.comment_id)) refresh();
        })
        .on("broadcast", { event: "sync" }, refresh)
        .subscribe(onRealtimeRejoin(refresh));
      commentChannels.set(postId, { ch, users: 1, refresh });
    }
    return () => {
      const cur = commentChannels.get(postId);
      if (!cur) return;
      cur.users -= 1;
      if (cur.users <= 0) {
        commentChannels.delete(postId);
        void supabase.removeChannel(cur.ch);
      }
    };
  }, [postId, enabled, qc]);
  useResyncOnResume(() => void qc.invalidateQueries({ queryKey: communityKeys.comments(postId) }), enabled);
  return useCallback(() => {
    void commentChannels.get(postId)?.ch.send({ type: "broadcast", event: "sync", payload: {} });
  }, [postId]);
}

export type NewComment = {
  /** Temporary id for the instant (optimistic) row. */
  tempId: string;
  body: string;
  /** The comment being replied to (a reply to a reply is still one level deep). */
  parentId?: string | null;
  /** The top-level comment it lands under, for the instant row. */
  threadId?: string | null;
  replyTo?: Pick<CommunityAuthor, "name" | "username"> | null;
  media?: PickedMedia | null;
  /** A GIF or sticker from the picker instead of a photo (its provider's own link). */
  gif?: { url: string; thumb: string | null; kind?: "gif" | "sticker"; width?: number | null; height?: number | null } | null;
  /** A recorded voice memo instead of a photo. */
  voice?: { blob: Blob; duration: number; url: string } | null;
  userId: string;
  me: CommunityAuthor;
  onProgress?: (pct: number) => void;
};

/** Post a comment or reply (words, a photo / video, or both). Shows instantly, uploads in the background. */
export function useAddComment(postId: string, viewerIsCoach: boolean, postIsMine: boolean) {
  const qc = useQueryClient();
  const { isPov } = usePovCrewRead();
  return useMutation({
    mutationFn: async (c: NewComment): Promise<CommunityComment> => {
      if (isPov) throw new Error("Social actions are read-only in POV.");
      let media: { path: string; thumb: string | null; type: string; width: number | null; height: number | null; duration?: number } | null = null;
      if (c.media) {
        const up = await uploadPicked(c.media, c.userId, c.onProgress);
        media = { path: up.media_path, thumb: up.media_thumb_path, type: up.media_type, width: up.media_width, height: up.media_height };
      } else if (c.gif) {
        media = { path: c.gif.url, thumb: c.gif.thumb, type: c.gif.kind ?? "gif", width: c.gif.width ?? null, height: c.gif.height ?? null };
      } else if (c.voice) {
        const path = await uploadVoiceMemo(c.voice.blob, c.userId, c.onProgress);
        media = { path, thumb: null, type: "audio", width: null, height: null, duration: Math.round(c.voice.duration * 10) / 10 };
      }
      const { data, error } = await db.rpc("community_add_comment", { _post_id: postId, _body: c.body, _parent_id: c.parentId ?? null, _media: media });
      if (error) {
        // only our own uploads are tidied up: a GIF / sticker is a provider's link
        if (media && media.type !== "gif" && media.type !== "sticker") await removeCommunityFiles([media.path, media.thumb]);
        throw error;
      }
      if (viewerIsCoach && !postIsMine) fireAppEvent("community_coach_recognition", postId);
      // the post's author / whoever this replies to
      fireAppEvent("community_activity", postId);
      return data as CommunityComment;
    },
    onMutate: async (c) => {
      if (isPov) return undefined;
      // the comment appears now: its tap lands with it
      feedback("comment");
      await qc.cancelQueries({ queryKey: communityKeys.comments(postId) });
      const temp: CommunityComment = {
        id: c.tempId,
        parent_id: c.threadId ?? null,
        body: c.body,
        created_at: new Date().toISOString(),
        author: c.me,
        reply_to: c.replyTo?.name ?? null,
        reply_to_username: c.replyTo?.username ?? null,
        media: c.media
          ? { path: "", thumb: null, type: c.media.kind, width: c.media.width, height: c.media.height }
          : c.gif
            ? { path: c.gif.url, thumb: c.gif.thumb, type: c.gif.kind ?? "gif", width: c.gif.width ?? null, height: c.gif.height ?? null }
            : c.voice
              ? { path: "", thumb: null, type: "audio", width: null, height: null, duration: c.voice.duration }
              : null,
        local_preview: c.media?.previewUrl ?? c.voice?.url ?? null,
        likes: 0,
        liked: false,
        is_mine: true,
        can_delete: false,
        pending: true,
      };
      qc.setQueryData<CommunityComment[]>(communityKeys.comments(postId), (old) => [...(old ?? []), temp]);
    },
    onSuccess: (row, c) => {
      // keep showing the local photo until the signed one has loaded
      const done = { ...row, local_preview: c.media?.previewUrl ?? c.voice?.url ?? null };
      setComments(qc, postId, (l) => (l.some((x) => x.id === row.id) ? l.filter((x) => x.id !== c.tempId) : l.map((x) => (x.id === c.tempId ? done : x))));
      if (c.media) {
        setTimeout(() => {
          setComments(qc, postId, (l) => l.map((x) => (x.id === row.id ? { ...x, local_preview: null } : x)));
          releasePicked(c.media!);
        }, 30_000);
      }
      if (viewerIsCoach) patchPost(qc, postId, (p) => ({ ...p, coach_commented: true }));
    },
    onError: (_e, c) => {
      setComments(qc, postId, (l) => l.filter((x) => x.id !== c.tempId));
    },
  });
}

/** Like / unlike a comment. Instant; the server catches up. */
export function useLikeComment(postId: string) {
  const qc = useQueryClient();
  return useMutation({
    // in tap order, like useReact
    scope: { id: `community-like-comment:${postId}` },
    mutationFn: async ({ id, liked }: { id: string; liked: boolean }) => {
      const { error } = await db.rpc("community_like_comment", { _comment_id: id, _liked: liked });
      if (error) throw error;
      if (liked) fireAppEvent("community_activity", id);
    },
    onMutate: async ({ id, liked }) => {
      await qc.cancelQueries({ queryKey: communityKeys.comments(postId) });
      const before = qc.getQueryData<CommunityComment[]>(communityKeys.comments(postId));
      setComments(qc, postId, (l) =>
        l.map((c) => (c.id === id && !!c.liked !== liked ? { ...c, liked, likes: Math.max(0, (c.likes ?? 0) + (liked ? 1 : -1)) } : c)),
      );
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(communityKeys.comments(postId), ctx.before);
    },
  });
}

/** Delete a comment (yours, or any on your post; coaches any). Its replies go with it. */
export function useDeleteComment(postId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (c: Pick<CommunityComment, "id" | "is_mine" | "media">) => {
      const { error } = await db.rpc("community_delete_comment", { _comment_id: c.id });
      if (error) throw error;
      if (c.is_mine && c.media) await removeCommunityFiles([c.media.path, c.media.thumb]);
    },
    onMutate: async (c) => {
      await qc.cancelQueries({ queryKey: communityKeys.comments(postId) });
      const before = qc.getQueryData<CommunityComment[]>(communityKeys.comments(postId));
      setComments(qc, postId, (l) => l.filter((x) => x.id !== c.id && x.parent_id !== c.id));
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(communityKeys.comments(postId), ctx.before);
    },
    onSuccess: () => {
      // the share of a deleted comment goes with it
      qc.invalidateQueries({ queryKey: ["community-feed"], refetchType: "none" });
    },
  });
}

/** Post owner / coach: hide a comment from everyone else (or put it back). */
export function useHideComment(postId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, hidden }: { id: string; hidden: boolean }) => {
      const { error } = await db.rpc("community_hide_comment", { _comment_id: id, _hidden: hidden });
      if (error) throw error;
    },
    onMutate: async ({ id, hidden }) => {
      await qc.cancelQueries({ queryKey: communityKeys.comments(postId) });
      const before = qc.getQueryData<CommunityComment[]>(communityKeys.comments(postId));
      setComments(qc, postId, (l) => l.map((c) => (c.id === id ? { ...c, hidden, can_share: hidden ? false : c.can_share } : c)));
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(communityKeys.comments(postId), ctx.before);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: communityKeys.comments(postId) });
      qc.invalidateQueries({ queryKey: ["community-feed"], refetchType: "none" });
    },
  });
}

/** Share a comment to the feed as its own post (once each; sharing again returns the same post). */
export function useShareComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ commentId, caption }: { commentId: string; caption: string }): Promise<string> => {
      const { data, error } = await db.rpc("community_share_comment", { _comment_id: commentId, _caption: caption.trim() || null });
      if (error) throw error;
      return data as string;
    },
    onSuccess: () => invalidateCommunity(qc),
  });
}

/**
 * Keep the comment count on the feed card in step with the open thread (new
 * comments from anyone, deletes, hides) without refetching the feed.
 */
export function useSyncCommentCount(postId: string, comments: CommunityComment[] | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!comments || comments.length >= 300) return;
    const n = comments.filter((c) => !c.hidden).length;
    // The count and the feed's comment preview follow the thread you're looking at.
    patchPost(qc, postId, (p) => {
      const preview = buildCommentPreview(comments.filter((c) => !c.pending), p.pinned_comment_id);
      const same = p.comment_count === n && JSON.stringify(p.comment_preview ?? []) === JSON.stringify(preview);
      return same ? p : { ...p, comment_count: n, comment_preview: preview };
    });
  }, [comments, postId, qc]);
}

/** Pin / unpin a comment on your own post (one pin per post). */
export function usePinComment(postId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, pinned }: { id: string; pinned: boolean }) => {
      const { error } = await db.rpc("community_pin_comment", { _comment_id: id, _pinned: pinned });
      if (error) throw error;
    },
    onMutate: ({ id, pinned }) => {
      const comments = qc.getQueryData<CommunityComment[]>(communityKeys.comments(postId)) ?? [];
      let before: string | null | undefined;
      patchPost(qc, postId, (p) => {
        before = p.pinned_comment_id;
        const next = pinned ? id : p.pinned_comment_id === id ? null : p.pinned_comment_id ?? null;
        return { ...p, pinned_comment_id: next, comment_preview: comments.length ? buildCommentPreview(comments, next) : p.comment_preview };
      });
      return { before };
    },
    onError: (_e, _v, ctx) => {
      const comments = qc.getQueryData<CommunityComment[]>(communityKeys.comments(postId)) ?? [];
      patchPost(qc, postId, (p) => ({ ...p, pinned_comment_id: ctx?.before ?? null, comment_preview: comments.length ? buildCommentPreview(comments, ctx?.before) : p.comment_preview }));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["community-feed"], refetchType: "none" }),
  });
}

/** Signed URLs for every photo / video thumbnail in a thread, in one storage call. */
export function useCommentMediaUrls(comments: CommunityComment[]) {
  // a photo's thumb (or itself), a voice memo's file (GIFs / stickers draw from their own link)
  const paths = comments.map((c) => (c.media && c.media.type !== "gif" && c.media.type !== "sticker" ? (c.media.type === "audio" ? c.media.path : c.media.thumb ?? (c.media.type === "image" ? c.media.path : null)) : null)).filter((p): p is string => !!p);
  const key = paths.join("|");
  return useQuery({
    queryKey: ["community-media-urls", key],
    enabled: key.length > 0,
    staleTime: 45 * 60 * 1000,
    placeholderData: (prev) => prev,
    initialData: () => cachedCommunityUrls(paths),
    initialDataUpdatedAt: () => Date.now(),
    queryFn: () => signCommunityPaths(paths),
  });
}

/* ---- composer ------------------------------------------------------- */

/** The athlete's own finished workout, in post shape (also the share-card source). */
export function useCompletionPreview(completionId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: communityKeys.preview(completionId),
    enabled: enabled && !!completionId,
    staleTime: 60_000,
    queryFn: async (): Promise<WorkoutShareStats | null> => {
      const { data, error } = await db.rpc("community_completion_preview", { _completion_id: completionId });
      if (error) throw error;
      return (data ?? null) as WorkoutShareStats | null;
    },
  });
}

export type MyPostRow = {
  id: string;
  caption: string | null;
  visibility: CommunityVisibility;
  media_path: string | null;
  media_thumb_path: string | null;
  media_type: "image" | "video" | null;
  /** The carousel's other slides (in order). */
  extra_media?: PostSlide[] | null;
  locked_in_at: string | null;
  hide_loads: boolean;
  /** Pulse posted it by itself; a caption or photo makes it theirs. */
  auto_shared?: boolean;
  gif_url?: string | null;
  audio_path?: string | null;
  audio_duration?: number | null;
  /** Its workout film's clip captions (workout-film.ts), when the film is on it. */
  film?: FilmSlide[] | null;
};

/**
 * A session can have two posts: the lock-in ("I showed up", made while it's
 * open) and the finished-workout share. They're separate posts, so sharing the
 * finish never overwrites (or deletes the photo of) the lock-in.
 */
export type PostSlot = "lockin" | "finish";

/** The post (if any) already made in this slot — so reopening Share edits it instead of duplicating. */
export function useMyPostForCompletion(completionId: string | null | undefined, enabled = true, slot: PostSlot = "finish") {
  return useQuery({
    queryKey: communityKeys.myPost(completionId, slot),
    enabled: enabled && !!completionId,
    staleTime: 0,
    queryFn: async (): Promise<MyPostRow | null> => {
      let q = db
        .from("community_posts")
        .select("id, caption, visibility, media_path, media_thumb_path, media_type, extra_media, locked_in_at, hide_loads, auto_shared, gif_url, audio_path, audio_duration, film")
        .eq("completion_id", completionId);
      q = slot === "lockin" ? q.not("locked_in_at", "is", null) : q.is("locked_in_at", null);
      const { data, error } = await q.maybeSingle();
      if (error) throw error;
      return (data ?? null) as MyPostRow | null;
    },
  });
}

export type SavePostInput = {
  completionId: string;
  caption: string;
  visibility: CommunityVisibility;
  media: { action: "keep" } | { action: "remove" } | ({ action: "set" } & UploadedMedia);
  /** Hide loads from everyone but you. Omitted = keep the current setting. */
  hideLoads?: boolean;
  /** The carousel's other slides, in order. Omitted = keep what it has. */
  extras?: PostSlide[];
  /** Save to the session's lock-in post (lock-in screens). Omitted = lock-in while open, finish once done. */
  lockIn?: boolean;
};

export async function saveCommunityPost(input: SavePostInput): Promise<string> {
  const m = input.media;
  const { data, error } = await db.rpc("community_save_post", {
    _completion_id: input.completionId,
    _caption: input.caption,
    _visibility: input.visibility,
    _media_action: m.action,
    _media_path: m.action === "set" ? m.media_path : null,
    _media_thumb_path: m.action === "set" ? m.media_thumb_path : null,
    _media_type: m.action === "set" ? m.media_type : null,
    _media_width: m.action === "set" ? m.media_width : null,
    _media_height: m.action === "set" ? m.media_height : null,
    _hide_loads: input.hideLoads ?? null,
    _extra_media: input.extras === undefined ? null : input.extras,
    _lock_in: input.lockIn ?? null,
  });
  if (error) {
    // A "set" photo was uploaded just for this save; if the database refused it, it belongs to
    // nothing. Not on a network failure (no code): the save may have landed with it.
    if (m.action === "set" && error.code) await removeCommunityFiles([m.media_path, m.media_thumb_path]);
    throw error;
  }
  return (data as { id: string }).id;
}

export function useDeletePost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (post: { id: string; media_path: string | null; media_thumb_path: string | null; extra_media?: PostSlide[] | null; audio?: { path: string } | null; is_mine: boolean }) => {
      const { error } = await db.from("community_posts").delete().eq("id", post.id);
      if (error) throw error;
      if (post.is_mine) await removeCommunityFiles([...postFiles(post), post.audio?.path]);
    },
    onSuccess: () => {
      invalidateCommunity(qc);
      qc.invalidateQueries({ queryKey: ["community-archived"] });
    },
  });
}

/**
 * Post (or update) the community post for a session in one go: upload the
 * photo if there's a new one, save, and tidy up the old photo. No photo =
 * keep whatever the post already has.
 */
export async function shareToCommunity(
  qc: ReturnType<typeof useQueryClient>,
  i: {
    userId: string;
    completionId: string;
    caption: string;
    visibility: CommunityVisibility;
    hideLoads?: boolean;
    photo: File | null;
    existing: MyPostRow | null | undefined;
    /** The other slides, already uploaded, in order. Omitted = keep what the post has. */
    extras?: PostSlide[];
    /** Lock-in screens: save to the lock-in post, never the finish post. */
    lockIn?: boolean;
    /** The GIF / voice memo, put on the post once it's saved. */
    attach?: (postId: string) => Promise<void>;
  },
): Promise<string> {
  let media: SavePostInput["media"] = { action: "keep" };
  if (i.photo) {
    const res = await pickMedia(i.photo);
    if (!res.ok) throw new Error(res.reason);
    try {
      media = { action: "set", ...(await uploadPicked(res.media, i.userId)) };
    } finally {
      releasePicked(res.media);
    }
  }
  const postId = await saveCommunityPost({ completionId: i.completionId, caption: i.caption, visibility: i.visibility, media, hideLoads: i.hideLoads, extras: i.extras, lockIn: i.lockIn });
  // The post is up from here: a GIF / voice memo that doesn't go must not undo it
  // (the screen keeps its photos and closes as posted, with a heads-up).
  let attachError: PostedButAttachFailed | null = null;
  try {
    await i.attach?.(postId);
  } catch (e) {
    attachError = new PostedButAttachFailed((e as any)?.message);
  }
  // tidy up whatever the post no longer points at
  const old = i.existing;
  if (old) {
    const keep = new Set(media.action === "set" ? [] : [old.media_path, old.media_thumb_path]);
    for (const x of i.extras ?? old.extra_media ?? []) [x.path, x.thumb].forEach((p) => p && keep.add(p));
    const gone = postFiles(old).filter((p) => !keep.has(p));
    if (gone.length) await removeCommunityFiles(gone);
  }
  invalidateCommunity(qc);
  if (attachError) throw attachError;
  return postId;
}

/**
 * A member's own post (not a workout): a photo and/or slides, words, who
 * sees it. Upload the photo, save, then the GIF / voice memo. A photo the
 * database turned down is removed again (not on a network failure: the save
 * may have landed). Earns no League points (those follow shared workouts).
 */
export async function createCommunityPost(
  qc: ReturnType<typeof useQueryClient>,
  i: {
    userId: string;
    caption: string;
    visibility: CommunityVisibility;
    photo: File | null;
    extras?: PostSlide[];
    attach?: (postId: string) => Promise<void>;
    /** STORY on the camera: 24h in the story rail, never in the feed or on the profile grid. */
    story?: boolean;
    /** Add to your story: the post this story shares (View post opens it). */
    sharedPostId?: string | null;
  },
): Promise<string> {
  const media: PostSlide[] = [];
  let up: Awaited<ReturnType<typeof uploadPicked>> | null = null;
  if (i.photo) {
    const res = await pickMedia(i.photo);
    if (!res.ok) throw new Error(res.reason);
    try {
      up = await uploadPicked(res.media, i.userId);
    } finally {
      releasePicked(res.media);
    }
    media.push({ path: up.media_path, thumb: up.media_thumb_path, type: up.media_type, width: up.media_width, height: up.media_height });
  }
  media.push(...(i.extras ?? []));
  // (_story is only sent for a story, so a post never depends on it)
  const { data, error } = await createPostOnce({
    _caption: i.caption,
    _media: media,
    _visibility: i.visibility,
    ...(i.story ? { _story: true } : {}),
    ...(i.story && i.sharedPostId ? { _shared_post_id: i.sharedPostId } : {}),
  });
  if (error) {
    if (up && error.code) await removeCommunityFiles([up.media_path, up.media_thumb_path]);
    throw error;
  }
  const postId = (data as { id: string }).id;
  // it's up (a post or a story, whichever screen made it): the success tap and the "sent" tick
  feedback("post");
  try {
    await i.attach?.(postId);
  } catch (e) {
    // the post is up: the screen keeps its photos and closes as posted
    invalidateCommunity(qc);
    throw new PostedButAttachFailed((e as any)?.message);
  }
  invalidateCommunity(qc);
  return postId;
}

/** A member's words-first post (from Write), with any photos it carries. */
export function useCreateCommunityPost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { caption: string; media?: PostSlide[]; visibility?: CommunityVisibility }) => {
      const { data, error } = await createPostOnce({ _caption: a.caption, _media: a.media ?? [], _visibility: a.visibility ?? "community" });
      if (error) throw error;
      return (data as { id: string }).id;
    },
    onSuccess: () => invalidateCommunity(qc),
  });
}

/** Saved, but the GIF / voice memo didn't attach: the post is up, so the screen treats it as posted. */
export class PostedButAttachFailed extends Error {
  readonly posted = true;
  constructor(reason?: string) {
    super(reason ? `Posted, but the GIF or voice memo didn't attach: ${reason}` : "Posted, but the GIF or voice memo didn't attach. Edit the post to add it.");
  }
}

/** What a Community post earns right now (today banked? weekly cap?). */
export function usePostPointsStatus(enabled = true) {
  return useQuery({
    queryKey: ["community-post-points"],
    enabled,
    staleTime: 30_000,
    queryFn: async (): Promise<PostPointsStatus | null> => {
      const { data, error } = await db.rpc("community_post_points_status");
      if (error) throw error;
      return (data ?? null) as PostPointsStatus | null;
    },
  });
}

export function invalidateCommunity(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["community-feed"] });
  qc.invalidateQueries({ queryKey: ["community-pulse"] });
  qc.invalidateQueries({ queryKey: ["community-post-points"] });
  qc.invalidateQueries({ queryKey: ["athlete-rankings-monthly-view"] });
  qc.invalidateQueries({ queryKey: ["community-my-post"] });
  qc.invalidateQueries({ queryKey: ["community-recent-completions"] });
  qc.invalidateQueries({ queryKey: ["community-profile"] });
  qc.invalidateQueries({ queryKey: ["community-members"] });
  qc.invalidateQueries({ queryKey: ["community-crew-goal"] });
  // a saved / edited post shows in Stories, its own page and the archive straight away
  qc.invalidateQueries({ queryKey: ["community-post"] });
  qc.invalidateQueries({ queryKey: ["community-archived"] });
}

/* ---- post detail / profile ------------------------------------------ */

/** One post + its full exercise breakdown (the Strava-style activity page). */
/**
 * A post on its own (with its exercises). `placeholder`: the post as a list on
 * the phone already has it (cachedListPost), shown while it's read, so a post
 * opened from Activity or a link paints at once.
 */
export function usePostDetail(postId: string | null, opts: { placeholder?: CommunityPost | null } = {}) {
  const pov = usePovCrewRead();
  // Staff feed placeholders must not appear in a client view.
  const placeholder = !pov.isPov && opts.placeholder && opts.placeholder.id === postId ? (opts.placeholder as CommunityPostDetail) : undefined;
  return useQuery({
    queryKey: pov.key(communityKeys.post(postId)),
    enabled: !!postId && pov.ready,
    staleTime: 30_000,
    placeholderData: placeholder,
    queryFn: async (): Promise<CommunityPostDetail | null> => {
      const { data, error } = await pov.read("post", "community_post", { _post_id: postId });
      if (error) throw error;
      return (data ?? null) as CommunityPostDetail | null;
    },
  });
}

export function useCommunityProfile(userId: string | null) {
  const pov = usePovCrewRead();
  return useQuery({
    queryKey: pov.key(communityKeys.profile(userId)),
    enabled: !!userId && pov.ready,
    staleTime: 60_000,
    queryFn: async (): Promise<CommunityProfile | null> => {
      const { data, error } = await pov.read("profile", "community_profile", { _user_id: userId });
      if (error) throw error;
      return (data ?? null) as CommunityProfile | null;
    },
  });
}

/** Your id in the community (a coach's admin login maps to their community account). */
export function useMyCommunityId(): string | null {
  const userId = usePortalUserId();
  const { data } = useCommunityProfile(userId ?? null);
  return data?.author.user_id ?? userId ?? null;
}

/** Take yourself off a post someone named you in (no longer a collaborator, name no longer a link). */
export function useLeavePost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (postId: string) => {
      const { error } = await db.rpc("community_leave_post", { _post_id: postId });
      if (error) throw error;
    },
    onSuccess: () => invalidateCommunity(qc),
  });
}

export function useSetBio(userId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (bio: string) => {
      const { error } = await db.rpc("community_set_bio", { _bio: bio });
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: communityKeys.profile(userId) }),
  });
}

/* ---- coach notes + the weekly series ---------------------------------- */

export type SeriesItem = {
  id: string;
  /** Mon/Fri: who the quote is from. Tue: the kind of tip. Thu: the feature. Sat: the scene. */
  mentor: string;
  body: string;
  quote: string | null;
  quote_source: string | null;
  data?: Record<string, any> | null;
  /** Photos that go out with this one's next run (then it's text-only again). */
  media?: PostSlide[];
};
export type SeriesOverview = {
  paused: boolean;
  author: CommunityAuthor | null;
  next: Partial<Record<CommunitySeries, SeriesItem>>;
  library: Record<CommunitySeries, number>;
  history: { id: string; series: CommunitySeries; created_at: string; mentor: string | null; caption: string | null }[];
  this_week: Record<CommunitySeries, boolean>;
  /** Wednesday Wins is written from last week's training: what it would say right now. */
  wins_preview: { body: string; featured: number; trainers: number; week_of: string; next_week: boolean; stats?: WinsStats | null } | null;
  /** The series the coach turned on: any of the five library ones and the Recap. Wins is always on. */
  series_on?: SwitchedSeries[];
  /** Holiday posts coming up in the next ~4 months (9 am on the day), soonest first. */
  holidays?: { key: string; name: string; date: string; body: string; posted: boolean }[];
};

/** The five series written from a library (the other two come from the crew's logs). */
export type LibrarySeries = Extract<CommunitySeries, "monday_motivation" | "tuesday_tips" | "try_it_thursday" | "finish_strong_friday" | "saturday_spirit">;
/** The series with an on / off switch: the five library ones and the Sunday Recap (20270205090000_one_weekly_crew_post.sql). */
export type SwitchedSeries = LibrarySeries | Extract<CommunitySeries, "sunday_recap">;

export function useSeriesOverview(enabled: boolean) {
  return useQuery({
    queryKey: ["community-series"],
    enabled,
    staleTime: 30_000,
    queryFn: async (): Promise<SeriesOverview> => {
      const { data, error } = await db.rpc("community_series_overview");
      if (error) throw error;
      return data as SeriesOverview;
    },
  });
}

/**
 * What a data day would say right now: Sunday's report card so far,
 * Tuesday's observation (null = a tip from the library goes out), Thursday's
 * stat for the next feature (null = it posts without a number).
 */
export function useSeriesPreview(series: "sunday_recap" | "tuesday_tips" | "try_it_thursday", enabled: boolean) {
  return useQuery({
    queryKey: ["community-series", "preview", series],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Record<string, any> | null> => {
      const { data, error } = await db.rpc("community_series_preview", { _series: series });
      if (error) throw error;
      return (data ?? null) as Record<string, any> | null;
    },
  });
}

/** The coach's week in the community (dashboard card + top of the Community page). */
export type CommunityPulse = {
  roster: number;
  /** Clients who opened the community in the last 7 days. */
  opened: number;
  /** Everyone who hasn't looked this week, never-opened first. */
  not_opened: { user_id: string; client_id: string; name: string; avatar_url: string | null; seen_at: string | null }[];
  client_posts: number;
  reactions: number;
  comments: number;
  /** Shared workouts (last 7 days) with no coach reaction or comment. */
  waiting_props: number;
  /** Client comments (last 2 weeks) with no coach comment after them on that post. */
  to_reply: { post_id: string; comment_id: string; created_at: string; body: string; name: string; avatar_url: string | null }[];
  top_post: { post_id: string; series: CommunitySeries | null; name: string; line: string; reactions: number; comments: number } | null;
  paused: boolean;
  /** The next coach post on its own (`community_next_post`): a lesson, a series that's on, or the daily picture. */
  next: { series: CommunitySeries | "daily_visual"; at: string; title?: string | null; needs_ok?: boolean } | null;
  /** Lessons in the next week still waiting on the coach's OK (review mode). */
  lessons_review?: number;
  birthday_review: number;
  birthday_next: { id: string; status: "ready" | "scheduled"; post_at: string; birthday: string; name: string } | null;
};

export function useCommunityPulse(enabled = true) {
  return useQuery({
    queryKey: ["community-pulse"],
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<CommunityPulse> => {
      const { data, error } = await db.rpc("community_admin_pulse");
      if (error) throw error;
      return data as CommunityPulse;
    },
  });
}

/** Every coach-side write here refreshes the overview and the feed. */
export function useSeriesAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (
      a:
        | { kind: "pause"; paused: boolean }
        | { kind: "series_on"; series: SwitchedSeries; on: boolean }
        | { kind: "publish"; series: CommunitySeries }
        | { kind: "item"; id: string; body: string; active?: boolean; media?: PostSlide[] }
        | { kind: "note"; body: string; poll?: string[] | null; media?: PostSlide[] },
    ) => {
      const call =
        a.kind === "pause"
          ? db.rpc("community_series_set_paused", { _paused: a.paused })
          : a.kind === "series_on"
            ? db.rpc("community_series_set_on", { _series: a.series, _on: a.on })
          : a.kind === "publish"
            ? db.rpc("community_publish_series", { _series: a.series, _force: true })
            : a.kind === "item"
              ? db.rpc("community_series_update_item", { _id: a.id, _body: a.body, _active: a.active ?? true, ...(a.media ? { _media: a.media } : {}) })
              : db.rpc("community_create_note", {
                  _body: a.body,
                  ...(a.poll?.length ? { _poll: a.poll } : {}),
                  ...(a.media?.length ? { _media: a.media } : {}),
                });
      const { data, error } = await call;
      if (error) throw error;
      return data as { status?: string; id?: string } | null;
    },
    // a series switch flips at once (and flips back if the save fails)
    onMutate: async (a) => {
      if (a.kind !== "series_on") return undefined;
      await qc.cancelQueries({ queryKey: ["community-series"], exact: true });
      const before = qc.getQueryData<SeriesOverview>(["community-series"]);
      if (before) {
        const rest = (before.series_on ?? []).filter((s) => s !== a.series);
        qc.setQueryData<SeriesOverview>(["community-series"], { ...before, series_on: a.on ? [...rest, a.series] : rest });
      }
      return { before };
    },
    onError: (_e, _a, ctx) => {
      if (ctx?.before) qc.setQueryData(["community-series"], ctx.before);
    },
    onSuccess: (_d, a) => {
      qc.invalidateQueries({ queryKey: ["community-series"] });
      // Tuesday Tips on/off decides whether Tuesday's lesson posts the crew's numbers
      if (a.kind === "series_on") qc.invalidateQueries({ queryKey: ["community-lessons"] });
      else invalidateCommunity(qc);
    },
  });
}

/** Edit a published note's text (author or staff). */
export function useUpdateNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { postId: string; body: string }) => {
      const { error } = await db.rpc("community_update_note", { _post_id: a.postId, _body: a.body });
      if (error) throw error;
    },
    onSuccess: (_d, a) => {
      invalidateCommunity(qc);
      qc.invalidateQueries({ queryKey: communityKeys.post(a.postId) });
    },
  });
}

/**
 * Swap the photos / videos on a post (its author, any time; staff on a coach
 * note): cover first, up to 10, at most 3 videos. Caption, audience and
 * points stay as they are.
 */
export function useSetPostMedia() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { postId: string; media: PostSlide[] }) => {
      const { error } = await db.rpc("community_set_post_media", { _post_id: a.postId, _media: a.media });
      if (error) throw error;
    },
    onSuccess: (_d, a) => {
      invalidateCommunity(qc);
      qc.invalidateQueries({ queryKey: communityKeys.post(a.postId) });
    },
  });
}

/** Take Saturday's drawn scene off a note (the words alone, or a photo of your own as the cover). */
export function useRemoveNoteScene() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (postId: string) => {
      const { error } = await db.rpc("community_remove_note_scene", { _post_id: postId });
      if (error) throw error;
    },
    onSuccess: (_d, postId) => {
      invalidateCommunity(qc);
      qc.invalidateQueries({ queryKey: communityKeys.post(postId) });
    },
  });
}

/** The author edits a workout post: caption, who it's for, hide weights. */
export function useEditPost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { postId: string; caption: string; visibility: CommunityVisibility; hideLoads: boolean }) => {
      const { error } = await db.rpc("community_edit_post", { _post_id: a.postId, _caption: a.caption, _visibility: a.visibility, _hide_loads: a.hideLoads });
      if (error) throw error;
    },
    onSuccess: (_d, a) => {
      invalidateCommunity(qc);
      qc.invalidateQueries({ queryKey: communityKeys.post(a.postId) });
    },
  });
}

/** Archive (only you can see it, in Archived) or restore it to who it was for. */
export function useArchivePost() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { postId: string; archive: boolean }) => {
      const { error } = await db.rpc("community_archive_post", { _post_id: a.postId, _archive: a.archive });
      if (error) throw error;
    },
    onSuccess: (_d, a) => {
      invalidateCommunity(qc);
      qc.invalidateQueries({ queryKey: communityKeys.post(a.postId) });
      qc.invalidateQueries({ queryKey: ["community-archived"] });
      qc.invalidateQueries({ queryKey: ["community-activity"] });
    },
  });
}

/** Your archived posts, newest archived first. */
export function useMyArchived(enabled: boolean) {
  const pov = usePovCrewRead();
  return useQuery({
    queryKey: pov.key(["community-archived"]),
    enabled: enabled && pov.ready,
    staleTime: 15_000,
    queryFn: async (): Promise<CommunityPost[]> => {
      const { data, error } = await pov.read("archived", "community_my_archived");
      if (error) throw error;
      return (data ?? []) as CommunityPost[];
    },
  });
}

/** A day's exercises in order, for the "Today's plan" lock-in card. */
export function useDayPlan(dayId: string | null | undefined) {
  return useQuery({
    queryKey: ["community-day-plan", dayId ?? null],
    enabled: !!dayId,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<{ name: string; detail: string }[]> => {
      const { data, error } = await supabase
        .from("pl_exercise_rows")
        .select("sort_order, sets, reps_text, duration_seconds, exercise_name_override, exercises(name)")
        .eq("day_id", dayId!)
        .order("sort_order");
      if (error) throw error;
      return ((data ?? []) as any[])
        .map((r) => ({ name: (r.exercise_name_override || r.exercises?.name || "").trim(), detail: planDetail(r) }))
        .filter((r) => r.name);
    },
  });
}

export type TodaySession = {
  dayId: string;
  scheduledWorkoutId: string | null;
  title: string;
  /** The session's row, if one exists. It can be a placeholder that was never started. */
  completionId: string | null;
  /** Really started (started_at / in_progress_at), so posting to it is allowed. */
  started: boolean;
  athleteName: string | null;
};

/**
 * Today's workout for the signed-in client, so Lock In works from the
 * Community tab too: one really in progress (started in the last 12h) or
 * the one scheduled today. Null on a rest day, with no program, or once
 * today's session is finished — never an old unfinished session.
 */
export function useTodaySession(enabled: boolean) {
  return useQuery({
    queryKey: ["community-today-session"],
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<TodaySession | null> => {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) return null;
      const { data: client } = await supabase.from("clients").select("id, full_name, preferred_training_days, preferred_rest_days").eq("user_id", auth.user.id).maybeSingle();
      if (!client) return null;
      const items = await getClientTodayItems(client.id);
      // A rest day means nothing to lock into (same rule as the Home card).
      if (computeTodayState(items, client as any).kind === "rest_day") return null;
      const it = pickLockInSession(items);
      if (!it) return null;
      return { dayId: it.day.id, scheduledWorkoutId: it.scheduledWorkoutId ?? null, title: dayDisplayTitle(it), completionId: it.completion?.id ?? null, started: !!(it.completion?.started_at || it.completion?.in_progress_at), athleteName: (client as any).full_name ?? null };
    },
  });
}

/**
 * What a shared session is called in public ("Block 5 · Week 1", else
 * "Friday session"), never the coach's day or block names: for the cards
 * the phone draws itself (lock-in camera, recap story). By day or by
 * finished session; your own only.
 */
export function usePublicSessionTitle(by: { dayId?: string | null; completionId?: string | null }, enabled = true) {
  const { dayId = null, completionId = null } = by;
  return useQuery({
    queryKey: ["community-public-session-title", dayId, completionId],
    enabled: enabled && !!(dayId || completionId),
    staleTime: 10 * 60_000,
    queryFn: async (): Promise<string | null> => {
      const { data, error } = completionId
        ? await db.rpc("community_my_completion_title", { _completion_id: completionId })
        : await db.rpc("community_my_session_title", { _day_id: dayId });
      if (error) throw error;
      return (data as string | null) ?? null;
    },
  });
}

/** Your community switches and public details: Pulse, view privately, suggest my account, @username, training, gym. */
export function useMyCommunitySettings(enabled = true) {
  const pov = usePovCrewRead();
  return useQuery({
    queryKey: pov.key(["community-my-settings"]),
    enabled: enabled && pov.ready,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<MyCommunitySettings> => {
      const { data, error } = await pov.read("my_settings", "community_my_settings");
      if (error) throw error;
      // automatic stories are off unless they switched them on (20270407090000)
      return (data ?? { auto_share_workouts: false, private_views: false }) as MyCommunitySettings;
    },
  });
}

/** Everyone in the community but you (Crew tab). */
export function useCommunityMembers(enabled: boolean) {
  return useQuery({
    queryKey: ["community-members"],
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<CommunityMember[]> => {
      const { data, error } = await db.rpc("community_members");
      if (error) throw error;
      return (data ?? []) as CommunityMember[];
    },
  });
}

/** Set or clear the shared Crew picture, never the private account headshot. */
export function useSetCommunityAvatar(userId: string | null) {
  const qc = useQueryClient();
  const { user, coachPov, preview } = useAuth();
  const { isImpersonating } = useClientImpersonation();
  return useMutation({
    scope: { id: "crew-avatar:" + (user?.id ?? "") },
    mutationFn: async (file: File | null) => {
      if (!userId || !user?.id || coachPov || preview || isImpersonating) {
        throw new Error("Open your own account to change your Crew picture.");
      }
      // A linked profile may have the primary account's ID; storage is owned
      // by the authenticated login, while the server resolves the shared identity.
      const actor = user.id;
      const path = file ? await uploadCommunityAvatar(file, actor) : null;
      const { data, error } = await db.rpc("community_set_avatar", { _path: path });
      // Do not delete the upload on an ambiguous network error: the server
      // may have committed the new photo before the response was lost.
      if (error) throw error;
      const saved = data as { previous?: string | null; canonical_user_id?: string; avatar_url?: string | null } | null;
      const previous = saved?.previous;
      if (previous && previous !== path && previous.startsWith(actor + "/community-")) {
        await db.storage.from("avatars").remove(communityAvatarFiles(previous)).catch(() => {});
      }
      return saved;
    },
    onSuccess: async (saved) => {
      if (saved?.canonical_user_id && "avatar_url" in saved) {
        qc.setQueriesData<CommunityProfile | null>({ queryKey: ["community-profile"] }, (old) =>
          old && old.author.user_id === saved.canonical_user_id
            ? { ...old, author: { ...old.author, avatar_url: saved.avatar_url ?? null } }
            : old);
      }
      invalidateCommunity(qc);
      await Promise.all(["community-profile", "direct-threads", "group-memberships", "group-messages", "crew-photo-reminder"].map((key) =>
        qc.invalidateQueries({ queryKey: [key] }, { cancelRefetch: false })));
    },
  });
}

/* ---- "new posts" badge (server-side seen state) --------------------- */

export function useCommunityActivity(enabled = true) {
  const pov = usePovCrewRead();
  return useQuery({
    queryKey: pov.key(communityKeys.activity),
    enabled: enabled && pov.ready,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    queryFn: async (): Promise<CommunityActivity> => {
      const { data, error } = await pov.read("activity", "community_activity");
      if (error) throw error;
      return (data ?? { enabled: false, unseen: 0, seen_at: null }) as CommunityActivity;
    },
  });
}

/** Opening the community clears the badge on every device. */
export async function markCommunitySeen(qc: ReturnType<typeof useQueryClient>) {
  try {
    await db.rpc("community_mark_seen");
  } finally {
    qc.setQueryData<CommunityActivity>(communityKeys.activity, (old) => (old ? { ...old, unseen: 0, seen_at: new Date().toISOString() } : old));
  }
}

/* ---- "Share a workout" picker --------------------------------------- */

export type RecentCompletion = {
  completion_id: string;
  completed_at: string;
  title: string;
  duration_min: number | null;
  post_id: string | null;
  visibility: CommunityVisibility | null;
  athlete_name: string | null;
};

/** The athlete's own finished sessions (last 30 days), with any post already made. */
export function useRecentCompletions(enabled: boolean) {
  return useQuery({
    queryKey: ["community-recent-completions"],
    enabled,
    staleTime: 30_000,
    queryFn: async (): Promise<RecentCompletion[]> => {
      const { data, error } = await db.rpc("community_recent_completions", { _limit: 8 });
      if (error) throw error;
      return (data ?? []) as RecentCompletion[];
    },
  });
}

/** The viewer's own unit for loads (athletes: their setting; coaches: app default lb). */
export function useViewerUnit(userId: string | null | undefined) {
  return useQuery({
    queryKey: ["community-unit", userId ?? null],
    enabled: !!userId,
    staleTime: 10 * 60 * 1000,
    queryFn: async (): Promise<"kg" | "lb"> => {
      const { data } = await supabase.from("clients").select("preferred_weight_unit").eq("user_id", userId!).maybeSingle();
      return (data as { preferred_weight_unit?: string } | null)?.preferred_weight_unit === "kg" ? "kg" : "lb";
    },
  });
}
