import { feedback } from "@/lib/feedback";
import { usePortalTabPosition } from "@/lib/portal-tab-scroll";
import { Fragment, Suspense, memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CrewPromoScreen, useCrewPromos } from "@/components/community/crew-promo";
import { feedPostMounted } from "@/lib/feed-window";
import { useOpenedOnce } from "@/hooks/use-opened-once";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { ArrowLeft, ChartNoAxesColumn, Dumbbell, Settings, Search, SquarePlus, Trophy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/auth";
import { usePortalUserId } from "@/lib/client-impersonation";
import { attentionExit } from "@/lib/post-attention";
import { PostCard } from "@/components/community/post-card";
import { doubleTapTipKeys } from "@/components/community/reaction-button";
import { CommentsSheet } from "@/components/community/comments-sheet";
import { PostSheet, type PostSheetAt } from "@/components/community/post-sheet";
import type { ReelStart } from "@/components/community/reels-viewer";
import { OPEN_POST_EVENT } from "@/components/community/shared-comment";
import { OPEN_PERSON_EVENT } from "@/lib/community-notifications";
import { MyTabPhoto, ProfileView } from "@/components/community/profile-view";
import { ShareWorkoutButton } from "@/components/community/share-workout-picker";
import { useSwipeToCreate } from "@/components/community/swipe-to-create";
import { StoryHostProvider, StoryRail } from "@/components/community/crew-stories";
import { StoryReplyHost } from "@/components/community/story-reply-host";
import { CrewWarningNotice } from "@/components/community/crew-rules-sheet";
import { ShareNudge } from "@/components/community/share-nudge";
import { DiscoverPage } from "@/components/community/discover";
import { OPEN_DISCOVER_EVENT } from "@/lib/community-discover";
import { ActivityHeart } from "@/components/community/activity-heart";
import { OPEN_ACTIVITY_EVENT } from "@/lib/crew-activity";
import { BarBack, BarButton, BarTitle, CrewBar, CrewFeedTabs, useBarHidden, type CrewFeedTab, type CrewTab } from "@/components/community/crew-header";
import { DualAccountSwitcher } from "@/components/dual-account-switcher";
import { CrewPrivatePage, isCrewPrivateSection, type CrewPrivateSection } from "@/components/community/crew-settings";
import { bubbleFold, ease, FIRST_POST_RADIUS, FIRST_UNDER_MIN, setFeedPaging, storiesProgress, watchFeedViewport } from "@/lib/feed-paging";
import { rankingsFromHash } from "@/lib/rankings-hash";
import { useLeagueRecapReminder } from "@/lib/use-league-recap-reminder";
import { manageTabFromHash, type ManageTab } from "@/lib/crew-manage";
import { cachedListPost, markCommunitySeen, useMyCommunityId, useCommunityFeed, useRankedFeed, useCommunityProfile, useHintsSeen, useMarkHintSeen, usePostDetail, usePostMediaUrls, useReact, useViewerUnit } from "@/lib/community.queries";
import { postOpenFromHash, slideForExercise, toPostOpen, withoutPostHash, type PostOpen } from "@/lib/post-open";
import { rememberCarouselPlace } from "@/lib/carousel-places";
import { caughtUpAt, inFeed, inFollowingFeed, isAutoPost, postSlides, storiesNeedMore, uniquePosts, type CommunityAuthor, type CommunityPost, type ReactionKey } from "@/lib/community";
import { SuggestedAthletes } from "@/components/community/suggested-athletes";
import { useFollowState } from "@/lib/community-social";
import { useUserReposts } from "@/lib/community-saves";
import { gridPostIds, nextGridPostId, type ProfilePostGrid, type GridDirection } from "@/lib/profile-post-navigation";
import { useProfilePostSwipe } from "@/hooks/use-profile-post-swipe";
import { useSwipeSnapSound } from "@/hooks/use-swipe-snap-sound";
import { cn } from "@/lib/utils";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { preloadWhenIdle } from "@/lib/idle";
import { SwipeBack, SwipeBackTip } from "@/components/swipe-back";
import { CaughtUp, CaughtUpLine, FeedItem, NewPostsPill, useNewPosts } from "@/components/community/feed-motion";
import { ActivitySpinner } from "@/components/activity-spinner";
import { onNewVisit } from "@/lib/feed-anchor";
import { useMediaPinchZoom } from "@/hooks/use-media-pinch-zoom";
import { LeagueWeekScreen } from "@/components/community/league-week-card";
import { useLeagueWeek, useLeagueWeekSeen } from "@/lib/league-week.queries";
import { spotlightReady } from "@/lib/league-week";
import { CrewPhotoReminderScreen, crewPhotoShownThisSession, useCrewPhotoReminder } from "@/components/community/crew-photo-reminder";
import { ownAudience } from "@/lib/rankings-audience";
import { useRankingsAudience } from "@/lib/use-rankings-audience";
import { useServiceTier } from "@/lib/service-tier";
import { CrewSetupPrompt } from "@/components/community/crew-setup-prompt";

/**
 * Crew opens on the feed, under one slim bar (TikTok's / Instagram's): + to
 * post and Find people on the left, Crew · Following · Rankings in the middle
 * (three tabs, the same bar on each), Activity (the heart, with its bubble)
 * and your photo (your profile) on the right. Activity and your
 * profile open as pages with ‹ back, and back lands where you were in the feed.
 */
type Tab = "feed" | "rankings" | "you" | "members" | "activity" | "manage" | CrewPrivateSection;
/** A tab, or someone else's profile opened from one. */
type PageScope = { kind: Tab } | { kind: "author"; author: CommunityAuthor; from: Tab };
/**
 * One post on its own screen, exactly as the feed shows it (Nov 26 2026): from
 * Activity, a push, the bell, a link, a story's View post, a profile's grid or
 * the coach's Manage. The page it was opened from stays mounted under it
 * (hidden), and ‹ back lands on it where it was (`y`).
 */
type Scope = PageScope | { kind: "post"; open: PostOpen; back: PageScope; y: number; grid?: ProfilePostGrid };
const TAB_LABEL: Record<Tab, string> = { feed: "Feed", rankings: "Rankings", you: "You", members: "Find athletes", activity: "Activity", manage: "Manage", "crew-settings": "Crew settings", "crew-privacy": "Account privacy", saved: "Saved", archived: "Archive" };
/** Pages opened from another one, and where their back arrow goes. */
/** (Find athletes goes back to wherever it was opened from: the feed, Activity, a tab.) */
const PARENT: Partial<Record<Tab, Tab>> = { activity: "feed", members: "feed", manage: "feed", "crew-settings": "you", "crew-privacy": "crew-settings", saved: "crew-settings", archived: "crew-settings" };

/** `#post=<id>`: the finance login's card feed opens a post's page straight away (everyone else: postOpenFromHash). */
function postFromHash(): string | null {
  if (typeof window === "undefined") return null;
  const m = window.location.hash.match(/post=([0-9a-f-]{36})/i);
  return m ? m[1] : null;
}

/** `#at=<post id>`: open the feed scrolled to that post (Home's community card). */
function atFromHash(): string | null {
  if (typeof window === "undefined") return null;
  const m = window.location.hash.match(/(?:^#|&)at=([0-9a-f-]{36})/i);
  return m ? m[1] : null;
}

/** `#you`: your own profile (the You tab). */
export function youFromHash(hash = typeof window === "undefined" ? "" : window.location.hash): boolean {
  return /^#?you(?:$|&)/.test(hash);
}

/** `#person=<user id>` opens someone's profile (used from Home). */
function personFromHash(): string | null {
  if (typeof window === "undefined") return null;
  const m = window.location.hash.match(/person=([0-9a-f-]{36})/i);
  return m ? m[1] : null;
}

/**
 * The JF Effect community: workouts people chose to share, newest first, a
 * profile per person, and a full workout page per post. Shared by the client
 * portal and the coach view. No follower counts, no rankings.
 */
/** The double-tap tip plays once per visit (app load), not on every feed render. */
let tipShownThisVisit = false;
/**
 * How far ahead of the end the paged feed asks for its next page: four screens,
 * i.e. four posts (a page of ten takes the database ~0.2 s, so it's in long
 * before a quick run of swipes gets there).
 */
export const FEED_READ_AHEAD = "400% 0px";
/** "Swipe right to go back": asks on up to 5 visits, until it's been used once. */
const SWIPE_TIP_VISITS = 5;
export const swipeTipKeys = Array.from({ length: SWIPE_TIP_VISITS }, (_, i) => `swipe_back_shown_${i + 1}`);
let swipeTipShownThisVisit = false;

/**
 * The coach's own Crew page (/admin/community): the clients' Crew, bar, stories
 * and full-screen feed, with the coach's tools in it (crew-manage.ts). + writes
 * a post to the crew (the coach's composer, not the studio), and Manage takes
 * the trophy's place: a page of its own with what's waiting on them, Posts and
 * Insights (the League is the trophy on Manage's bar).
 */
export type CoachCrew = {
  /** + : the coach's composer. */
  onWrite: () => void;
  /** Something is waiting on the coach: a dot on Manage. */
  waiting: boolean;
  /** The tab Manage opens on. */
  startTab: ManageTab;
  /** Manage's page, under Crew's bar with ‹ back to the feed. */
  manage: ReactNode;
};

/*
 * Reached by a tap, never on a launch: loaded on their own and fetched in idle
 * time once the feed is up (idle.ts), so Crew opens on less code and the first
 * tap still finds them ready (lazyWithRetry renders a fetched chunk at once).
 */
const RankingsHub = lazyWithRetry(() => import("@/components/community/league-hub").then((m) => ({ default: m.RankingsHub })));
const CrewActivity = lazyWithRetry(() => import("@/components/community/crew-activity").then((m) => ({ default: m.CrewActivity })));
const ReelsViewer = lazyWithRetry(() => import("@/components/community/reels-viewer").then((m) => ({ default: m.ReelsViewer })));
const PostDetailDialog = lazyWithRetry(() => import("@/components/community/post-detail").then((m) => ({ default: m.PostDetailDialog })));
function preloadCrewViews() {
  preloadWhenIdle("crew-views", () =>
    Promise.all([
      // Rankings' music file too (fetched, not decoded), once Rankings' own code is in
      RankingsHub.preload().then(() => import("@/components/community/rankings-music").then((m) => m.prefetchRankingsMusicIfOn())),
      CrewActivity.preload(),
      PostDetailDialog.preload(),
      ReelsViewer.preload(),
    ]),
  );
}


export function CommunityScreen({
  canShare = false, previewOnly = false, backTo, hideTabs = false, coach,
}: {
  canShare?: boolean;
  previewOnly?: boolean;
  /** A small back arrow at the start of the top row (instead of a page header). */
  backTo?: string;
  /** Just the feed of cards, no bar of its own (the finance login's look at the crew). */
  hideTabs?: boolean;
  coach?: CoachCrew;
}) {
  const { role } = useAuth();
  const portalUserId = usePortalUserId();
  const qc = useQueryClient();
  // viewing as a client: the client's screen, without the coach's extras (remove anyone's post, …)
  const viewerIsStaff = (role === "admin" || role === "coach") && !previewOnly;
  const pendingRecap = useLeagueRecapReminder(!previewOnly && !viewerIsStaff ? portalUserId : undefined);
  // "Your story" leads the story row for anyone who can post to the crew, the coach on his own Crew page too:
  // without it his row was there only on a day someone else had a story up, and gone the rest (Nov 22 2026)
  const canStory = canShare || !!coach;
  // leaving Crew ends the visit on whatever post is on screen (an exit); a layout
  // cleanup, so it runs before the cards' own cleanups take them off screen
  useLayoutEffect(() => () => { if (!previewOnly) attentionExit(); }, [previewOnly]);
  const [scope, setScope] = usePortalTabPosition<Scope>("crew.page", () => {
    const base = initialPageScope();
    // a push, the bell or a link (#post=…): straight onto the post's own screen, the feed under it for ‹ back
    const open = !hideTabs && typeof window !== "undefined" ? postOpenFromHash(window.location.hash) : null;
    return open ? { kind: "post", open, back: base, y: 0 } : base;
  });
  function initialPageScope(): PageScope {
    const person = personFromHash();
    if (person) return { kind: "author", author: { user_id: person, name: "", avatar_url: null, is_coach: false }, from: "feed" };
    // the finance login's look at the crew is just the feed
    if (hideTabs) return { kind: "feed" };
    // the coach's Manage (#tab=needs / posts / insights): straight there
    if (coach && manageTabFromHash(window.location.hash)) return { kind: "manage" };
    // Home's ranking tiles (and old #league links) land on Rankings; #you on your profile; everything else on the Feed
    if (rankingsFromHash()) return { kind: "rankings" };
    if (youFromHash()) return { kind: "you" };
    return { kind: "feed" };
  }
  // what's under a post's screen (or on screen, with none): the page ‹ back from the post lands on
  const view: PageScope = scope.kind === "post" ? scope.back : scope;
  const postOpen = scope.kind === "post" ? scope.open : null;
  const postGrid = scope.kind === "post" ? scope.grid : undefined;
  // Same authorized queries and exact ordering as the profile's grid, including subsequent pages.
  const profileFeed = useCommunityFeed(postGrid?.kind === "posts" ? postGrid.userId : null, postGrid?.kind === "posts");
  const profileReposts = useUserReposts(postGrid?.kind === "reposts" ? postGrid.userId : null, postGrid?.kind === "reposts");
  const profileTagged = useCommunityFeed(postGrid?.kind === "tagged" ? postGrid.userId : null, postGrid?.kind === "tagged", "tagged");
  const gridPager = postGrid?.kind === "posts" ? profileFeed : postGrid?.kind === "tagged" ? profileTagged : postGrid?.kind === "reposts" ? profileReposts : null;
  const tab: Tab = view.kind === "author" ? view.from : view.kind;
  // Find athletes: where its back arrow goes, and whether the search box takes the keyboard straight away
  const [discoverBack, setDiscoverBack] = useState<Tab>("feed");
  const [discoverFocus, setDiscoverFocus] = useState(false);
  const openDiscover = (from: Tab, focus = false) => {
    rememberFeedPlace();
    setDiscoverBack(from === "members" ? "feed" : from);
    setDiscoverFocus(focus);
    setScope({ kind: "members" });
    window.scrollTo({ top: 0 });
  };
  // someone else's profile is a page with a back arrow; yours is a tab
  const inProfile = scope.kind === "author";
  const [commentsFor, setCommentsFor] = useState<CommunityPost | null>(null);
  // a clip tapped in the feed: the feed's clips full screen, from that one
  const [reel, setReel] = useState<ReelStart | null>(null);
  const reelUsed = useOpenedOnce(reel !== null);
  const openReel = useCallback((post: CommunityPost, path: string) => setReel({ postId: post.id, path }), []);
  // the old workout page: only the finance login's feed of cards (no bar of its own) still opens it
  const [detailId, setDetailId] = useState<string | null>(() => (hideTabs ? postFromHash() : null));
  const detailUsed = useOpenedOnce(detailId !== null);
  useEffect(() => preloadCrewViews(), []);
  // where the post's page opens: on the workout itself from the feed's View workout, else at its top
  // (kept with the post it was for, and dropped whenever the page closes, however it closes)
  const [detailAt, setDetailAt] = useState<{ id: string; at: "workout" } | null>(null);
  useEffect(() => {
    if (!detailId) setDetailAt(null);
  }, [detailId]);
  const [jumpTo, setJumpTo] = useState<string | null>(() => atFromHash());
  const [flash, setFlash] = useState<string | null>(null);

  // The crew's last day in time order: the story rail (and the read-ahead that fills it).
  const feed = useCommunityFeed(null);
  const posts = useMemo(() => feed.data?.pages.flatMap((p) => p.posts) ?? [], [feed.data]);
  // The posts you scroll: what's new to you this visit first, ranked, then "You're all
  // caught up" and everything else, newest first (useRankedFeed). A finished session that
  // posted itself (a Pulse) is in that athlete's story instead (and on their profile), and
  // a story someone posted (STORY on the camera) is only in the story rail.
  const ranked = useRankedFeed();
  const rankedPosts = useMemo(() => uniquePosts(ranked.data?.pages.flatMap((p) => p.posts) ?? []), [ranked.data]);
  const ownPosts = useMemo(() => rankedPosts.filter(inFeed), [rankedPosts]);
  // Crew (the whole crew, like a Strava club) or Following (people's own posts from the ones you
  // follow, what they repost, and yours; the automated posts stay Crew's), the tabs at the top
  // (TikTok's). It always opens on Crew: a fresh screen, a new visit (back after 30 minutes, a tap
  // on Crew, the New posts pill) puts it back there.
  const { data: follows } = useFollowState(!hideTabs);
  const followingIds = useMemo(() => new Set(follows?.following ?? []), [follows]);
  const [feedTab, setFeedTab] = useState<CrewFeedTab>("crew");
  useEffect(() => onNewVisit(() => setFeedTab("crew")), []);
  const following = feedTab === "following";
  // following nobody: nothing to show but the way to people to follow (never your own posts alone)
  const followsNobody = following && followingIds.size === 0;
  // Following is narrowed on the server (community_feed_ranked `_following`), so it pages through
  // their posts only, never the whole crew's; read again when who you follow changes
  const followKey = useMemo(() => [...followingIds].sort().join(","), [followingIds]);
  const followingFeed = useRankedFeed(following && !followsNobody, { follows: followKey });
  const followingPosts = useMemo(
    () => uniquePosts(followingFeed.data?.pages.flatMap((p) => p.posts) ?? []).filter(inFeed),
    [followingFeed.data],
  );
  // the one being scrolled: its pages, its "more", its loading
  const activeFeed = following ? followingFeed : ranked;
  const feedPosts = useMemo(() => (!following ? ownPosts : followsNobody ? [] : followingPosts), [following, ownPosts, followsNobody, followingPosts]);
  // JF Effect's own promos on the Crew tab (crew-ads/placement.ts): never for staff, a preview or a coach's page
  const promos = useCrewPromos(feedPosts.length, !viewerIsStaff && !previewOnly && !coach && !following && !hideTabs);
  // the stories on the Following tab: the people you follow and yours, like its posts
  const railPosts = useMemo(() => (following ? posts.filter((p) => inFollowingFeed(p, followingIds)) : posts), [following, posts, followingIds]);
  // "You're all caught up" goes before the first post you'd already seen, when new ones came first
  const caughtUp = useMemo(() => caughtUpAt(feedPosts), [feedPosts]);
  // "Double-tap to like": a few seconds on the first post (a workout before a
  // note), once a visit, until the first double-tap, and only for the first
  // few visits either way. Remembered on the account, not the device.
  const hints = useHintsSeen();
  const persistHint = useMarkHintSeen();
  const markHint = useCallback((key: string) => { if (!previewOnly) persistHint(key); }, [persistHint, previewOnly]);
  const onDoubleTap = useCallback(() => markHint("double_tap"), [markHint]);
  const [tipDone, setTipDone] = useState(tipShownThisVisit);
  const tipVisit = hints.data && !hints.data.includes("double_tap") ? doubleTapTipKeys.find((k) => !hints.data!.includes(k)) : undefined;
  const hintId = scope.kind === "feed" && !tipDone && tipVisit && feedPosts.length ? ((feedPosts.find((p) => p.kind !== "note") ?? feedPosts[0])?.id ?? null) : null;
  useEffect(() => {
    if (previewOnly || !hintId || !tipVisit || tipShownThisVisit) return;
    tipShownThisVisit = true;
    markHint(tipVisit);
  }, [hintId, tipVisit, markHint, previewOnly]);
  const onTipDone = useCallback(() => setTipDone(true), []);
  // "Swipe for workout": on the first workout in the feed until they reach a recap (or open a workout), on the
  // account, so it never comes back on another phone. Waits for the like tip. A new key from Nov 20 2026, when the
  // recap became the post's last swipe: everyone who learned "tap to see the whole workout" learns the swipe once
  const OPEN_HINT = "workout_recap";
  const openHintId =
    scope.kind === "feed" && hints.data && !hints.data.includes(OPEN_HINT) && (tipDone || !tipVisit)
      ? (feedPosts.find((p) => p.kind !== "note" && !!p.stats)?.id ?? null)
      : null;
  const onRecapSeen = useCallback(() => markHint(OPEN_HINT), [markHint]);
  // the finance login's feed of cards: a post's View workout opens its page on the workout itself
  const openWorkout = useCallback((post: CommunityPost) => {
    if (post.kind !== "note") markHint(OPEN_HINT);
    setDetailId(post.id);
    setDetailAt({ id: post.id, at: "workout" });
  }, [markHint]);
  // (the feed's own thumbnails, kept while a post's screen is over it so going back paints at once)
  const { data: urls } = usePostMediaUrls(view.kind === "feed" ? feedPosts : []);

  // Seeing the feed clears the "new posts" badge (server-side, every device). Only the
  // feed: opening on Rankings mustn't clear a count you haven't looked at.
  const markedRef = useRef(false);
  useEffect(() => {
    if (previewOnly || markedRef.current || !ranked.isSuccess || scope.kind !== "feed") return;
    markedRef.current = true;
    void markCommunitySeen(qc);
  }, [ranked.isSuccess, qc, scope.kind, previewOnly]);

  const { data: unit = "lb" } = useViewerUnit(portalUserId);

  // New posts from the crew while you're down the feed: a pill to jump up to them.
  const myId = useMyCommunityId();
  const newPosts = useNewPosts(scope.kind === "feed" && !previewOnly, myId);
  // Tapping the Community tab while you're on it: back to the feed's top, fresh.
  const showNew = useRef(newPosts.show);
  showNew.current = newPosts.show;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  // Where you were in the feed: a page opened from it (a profile, Rankings, Activity) goes back to that spot.
  // Taken the moment you tap your way out (rememberFeedPlace), and otherwise only once the page has
  // settled on the feed, so a jump the router makes while switching views (the trophy) never counts.
  const feedY = useRef(0);
  const restoreY = useRef<number | null>(null);
  const rememberFeedPlace = () => {
    if (scopeRef.current.kind === "feed") feedY.current = window.scrollY;
  };
  useEffect(() => {
    const onRetap = (e: Event) => {
      if ((e as CustomEvent).detail !== window.location.pathname) return;
      // out of someone's profile first, out of yours to the feed; on the feed, back to the top and fresh
      setScope((sc) => (sc.kind === "author" ? { kind: sc.from } : sc.kind === "you" || sc.kind === "members" || sc.kind === "activity" || sc.kind === "manage" || sc.kind === "post" || isCrewPrivateSection(sc.kind) ? { kind: "feed" } : sc));
      if (scopeRef.current.kind === "feed") showNew.current();
    };
    window.addEventListener("nav-retap", onRetap);
    return () => window.removeEventListener("nav-retap", onRetap);
  }, []);

  // The page never zooms (pinch or double-tap); photos and videos pinch-zoom on their own.
  useMediaPinchZoom(true);

  // Swipe right from anywhere to go back: out of a profile to the list, else out of the community.
  const navigate = useNavigate();
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement | null>(null);

  // The URL hash drives Feed / Rankings while you're here, so the bar's
  // Rankings shortcut (#rankings) and Crew's own button (no hash) switch the
  // view without reloading the page, and the tabs below keep the hash in step
  // so the bar lights the right one.
  const routeHash = useRouterState({ select: (s) => s.location.hash });
  // null: also apply the hash once on arrival (the router's, not window's).
  const seenHash = useRef<string | null>(null);
  const coachPage = !!coach;
  // (showPost is defined further down: the hash reads it through here)
  const showPostRef = useRef<(target: string | PostOpen) => void>(() => {});
  useEffect(() => {
    if (hideTabs || routeHash === seenHash.current) return;
    seenHash.current = routeHash;
    const open = postOpenFromHash(`#${routeHash}`);
    // a push or the bell while Crew is up (#post=…): the post's own screen, over what's here
    if (open) showPostRef.current(open);
    else if (rankingsFromHash(`#${routeHash}`)) setScope({ kind: "rankings" });
    // the coach's Manage, any tab (a push, an old link, the Posts tab's own pages)
    else if (coachPage && manageTabFromHash(`#${routeHash}`)) setScope({ kind: "manage" });
    else if (youFromHash(`#${routeHash}`)) setScope({ kind: "you" });
    // no hash (Crew's own button) or #feed (after posting): back on the feed
    else if (!routeHash || routeHash === "feed") setScope((sc) => (sc.kind === "rankings" || sc.kind === "you" || sc.kind === "manage" || isCrewPrivateSection(sc.kind) ? { kind: "feed" } : sc));
  }, [routeHash, hideTabs, previewOnly, coachPage]);
  const parent = scope.kind === "members" ? discoverBack : PARENT[scope.kind as Tab];
  // Crew draws its own bar (the shell's steps aside), the clients' and the coach's alike; only the finance login's look at the crew (hideTabs) doesn't.
  const ownBar = !hideTabs;
  // a coach viewing as a client: the shell's bar and the preview banner stay, so Crew's bar sits in the page
  // Crew's own feed is one post per screen, swiped one at a time (TikTok's): the window snaps
  // to each post (html.feed-paging, styles.css), every post the whole screen with Crew's bar
  // floating over its top (it stays put) and the tab bar over its bottom; screens are the
  // window's measured height (--feed-vh). The coach's Crew page is the same feed (Nov 14 2026).
  const paging = ownBar && scope.kind === "feed";
  // a post on its own screen is one of those screens (the same window, snapping, dark, Crew's bar over it)
  const pagedLook = paging || (ownBar && scope.kind === "post");
  // the feed as screens, also while a post's screen covers it (kept as it is, so ‹ back lands on the same post)
  const feedPaged = ownBar && view.kind === "feed";

  // Last week in the League (Nov 19 2026): once a week, a screen of the feed right after the first post
  // (Instagram's spot), from Monday 6 AM on the person's own clock until they've seen it. Decided once a
  // visit, while they're still on the first screen, so nothing ever slides in under someone mid-feed.
  // Never on the coach's own page (their login isn't in the League); a coach viewing as a client sees the
  // client's card and records nothing.
  const weekOn = ownBar && !coach;
  // whose week: the board they last chose in Rankings, else the one they're on (a member's is Community's, since they aren't on JF Effect Athletes)
  const { stored: storedAudience } = useRankingsAudience();
  const { tier: weekTier } = useServiceTier();
  const weekQ = useLeagueWeek(weekOn, ownAudience(storedAudience, weekTier));
  const week = weekQ.data ?? null;
  const weekSeen = useLeagueWeekSeen(week && !previewOnly ? week.week_start : null);
  const [weekSlot, setWeekSlot] = useState<"wait" | "show" | "skip">("wait");
  useEffect(() => onNewVisit(() => setWeekSlot("wait")), []);
  useEffect(() => {
    if (weekSlot !== "wait" || !weekOn || scope.kind !== "feed") return;
    if (weekQ.isPending && !weekQ.isError) return;
    if (!week || !spotlightReady(week.week_end)) return setWeekSlot("skip");
    if (!previewOnly && weekSeen.isPending) return;
    const unseen = previewOnly || weekSeen.data === false;
    setWeekSlot(unseen && window.scrollY < window.innerHeight * 0.5 ? "show" : "skip");
  }, [weekSlot, weekOn, scope.kind, weekQ.isPending, weekQ.isError, week, previewOnly, weekSeen.isPending, weekSeen.data]);
  // "Make your Crew profile yours!" (crew-photo-reminder.tsx): someone with no Crew picture, at the admin's
  // moments, once a session at most, decided while still on the first screen and never on a League week
  const photoOn = ownBar && !coach && !previewOnly && scope.kind === "feed";
  const photoQ = useCrewPhotoReminder(photoOn);
  const [photoSlot, setPhotoSlot] = useState<"wait" | "show" | "skip">("wait");
  useEffect(() => {
    if (photoSlot !== "wait" || !photoOn || weekSlot === "wait") return;
    if (weekSlot === "show" || crewPhotoShownThisSession()) return setPhotoSlot("skip");
    if (photoQ.isPending && !photoQ.isError) return;
    setPhotoSlot(photoQ.data?.show && window.scrollY < window.innerHeight * 0.5 ? "show" : "skip");
  }, [photoSlot, photoOn, weekSlot, photoQ.isPending, photoQ.isError, photoQ.data]);
  useLayoutEffect(() => {
    if (!pagedLook) return;
    setFeedPaging(true);
    const unwatch = watchFeedViewport();
    return () => {
      unwatch();
      setFeedPaging(false);
    };
  }, [pagedLook]);
  const barHidden = useBarHidden(ownBar && scope.kind === "feed" && !paging);
  // on the paged feed a post's words and comments open in one sheet (Reels'): "… more" at the caption, 💬 at the comments
  const [sheet, setSheet] = useState<{ post: CommunityPost; at: PostSheetAt } | null>(null);
  const openCaptionSheet = useCallback((p: CommunityPost) => setSheet({ post: p, at: "caption" }), []);
  const openCommentsSheet = useCallback((p: CommunityPost) => setSheet({ post: p, at: "comments" }), []);
  // a workout's every set, from its recap: the same sheet on its Workout tab, over the post (it stays on the slide it was on)
  const openWorkoutSheet = useCallback((p: CommunityPost) => setSheet({ post: p, at: "workout" }), []);
  // a post's screen asking for more of the post (a lock in's "Locked in", a Pulse's View workout): the same sheet, never another page
  const openMore = useCallback((p: CommunityPost) => setSheet({ post: p, at: p.stats ? "workout" : "caption" }), []);
  useEffect(() => {
    if (!pagedLook) setSheet(null);
  }, [pagedLook]);
  // a post on its own screen, as its screen has it now (read on its own: community_post)
  const [screenPost, setScreenPost] = useState<CommunityPost | null>(null);
  // the post as the feed has it now (a like or a comment count moves with it)
  const sheetPost = sheet ? feedPosts.find((p) => p.id === sheet.post.id) ?? (screenPost?.id === sheet.post.id ? screenPost : sheet.post) : null;

  /**
   * Open a post on its own screen, exactly as the feed shows it (post-open.ts):
   * on the slide it's about, its comments up when asked. Over whatever page is
   * up, which ‹ back returns to where it was; another post opened from it takes
   * its place (‹ back still goes to that page). The finance login's feed of
   * cards has no screens: its post's page.
   */
  const showPost = useCallback(
    (target: string | PostOpen, grid?: ProfilePostGrid) => {
      const open = toPostOpen(target);
      if (!open) return;
      if (hideTabs) return setDetailId(open.id);
      const sc = scopeRef.current;
      // already on screen, opened the same way (a link's hash read again on arrival): leave it as it is
      if (sc.kind === "post" && sc.open.id === open.id && sc.open.exercise === open.exercise && sc.open.sheet === open.sheet) return;
      if (sc.kind === "feed") feedY.current = window.scrollY;
      setSheet(null);
      setCommentsFor(null);
      setReel(null);
      setScope((cur) => (cur.kind === "post" ? { ...cur, open, grid } : { kind: "post", open, back: cur, y: window.scrollY, grid }));
    },
    [hideTabs],
  );
  showPostRef.current = showPost;
  // a profile's grid: the post on its own screen (the profile under it)
  const openPost = useCallback(
    (post: CommunityPost, grid?: ProfilePostGrid) => {
      if (post.kind !== "note") markHint(OPEN_HINT);
      showPost(post.id, grid);
    },
    [markHint, showPost],
  );
  // Move by ID (not by a possibly shifted index), keep the original back page and its scroll position.
  const gridMoving = useRef(false);
  const moveGridPost = async (direction: GridDirection, source?: "swipe") => {
    const sc = scopeRef.current;
    if (sc.kind !== "post" || !sc.grid || gridMoving.current || sheet || commentsFor || reel) return;
    gridMoving.current = true;
    try {
      const grid = sc.grid;
      const idsFrom = (pages: readonly { posts: CommunityPost[] }[] | undefined) => {
        const live = pages ? gridPostIds(pages.flatMap((page) => page.posts), grid.kind, grid.kind === "posts" ? grid.userId : undefined) : [];
        return live.includes(sc.open.id) ? live : grid.ids;
      };
      let ids = idsFrom(gridPager?.data?.pages);
      let next = nextGridPostId(ids, sc.open.id, direction);
      let more = !!gridPager?.hasNextPage;
      let pageCount = gridPager?.data?.pages.length ?? 0;
      // If the last loaded tile was reached, continue reading the same profile, never the Crew feed.
      // A page can contain only story/workout-card entries, so keep going until there is a visible tile.
      while (!next && direction === 1 && gridPager && more && scopeRef.current === sc) {
        const result = await gridPager.fetchNextPage({ cancelRefetch: false });
        if (scopeRef.current !== sc) return;
        if (result.isError) {
          toast.error("Couldn't load more posts. Swipe again to retry.");
          return;
        }
        ids = idsFrom(result.data?.pages);
        next = nextGridPostId(ids, sc.open.id, direction);
        const count = result.data?.pages.length ?? 0;
        more = !!result.hasNextPage && count > pageCount;
        pageCount = count;
      }
      if (!next || scopeRef.current !== sc) return;
      if (source === "swipe") feedback("swipe");
      setScreenPost(null);
      setScope((cur) => cur === sc ? { ...cur, open: { id: next }, grid: { ...grid, ids } } : cur);
    } catch {
      if (scopeRef.current === sc) toast.error("Couldn't load more posts. Swipe again to retry.");
    } finally {
      gridMoving.current = false;
    }
  };
  useProfilePostSwipe(rootRef, !!postGrid && !sheet && !commentsFor && !reel, moveGridPost);
  /** ‹ back from a post's screen: the page it was opened from, where it was. */
  const leavePost = () => {
    const sc = scopeRef.current;
    if (sc.kind !== "post") return;
    restoreY.current = sc.y;
    setSheet(null);
    setScope(sc.back);
    // the coach's Needs you: a comment answered from the post is off its list when it comes back
    if (sc.back.kind === "manage") void qc.invalidateQueries({ queryKey: ["community-pulse"] });
    // a push or a link's #post=… is spent: a reload lands on the page, not the post again
    if (/(?:^#|&)post=/.test(window.location.hash)) history.replaceState(null, "", window.location.pathname + window.location.search + withoutPostHash(window.location.hash));
  };
  // your profile is a page with a way back to the feed (on the coach's page, and now on Crew's bar too)
  const youAsPage = scope.kind === "you";

  useEffect(() => {
    let settle = 0;
    const onScroll = () => {
      window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        if (scopeRef.current.kind === "feed") feedY.current = window.scrollY;
      }, 120);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.clearTimeout(settle);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  useEffect(() => {
    if (scope.kind === "post" || restoreY.current == null) return;
    const y = restoreY.current;
    restoreY.current = null;
    // after the page is back (the feed from the cache; a page a post's screen covered was only hidden)
    requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, y)));
  }, [scope.kind]);
  /** Open a page from the feed (or anywhere): at its top. */
  const go = (next: Scope) => {
    rememberFeedPlace();
    setDetailId(null);
    setScope(next);
    window.scrollTo({ top: 0 });
  };
  /** ‹ back: the feed comes back where you left it; Rankings / your profile drop their #hash so the bar lights Crew again. */
  const goBack = (k: Tab) => {
    if (k === "feed") restoreY.current = feedY.current;
    setScope({ kind: k });
    if (k !== "feed") window.scrollTo({ top: 0 });
    // (back to Rankings or your profile from someone's page keeps its hash, or the hash effect would bounce it to the feed)
    if (k === "feed" && /^#(rankings|league|you|tab=)/.test(window.location.hash)) void navigate({ to: ".", hash: "", replace: true, resetScroll: false });
  };
  const openCrewSettings = () => go({ kind: "crew-settings" });
  const openMe = () => {
    go({ kind: "you" });
    void navigate({ to: ".", hash: "you", replace: true, resetScroll: false });
  };
  /** Rankings: the third tab in Crew's bar, one tap from any post (never a bubble among the stories, which fold away). */
  const openRankings = () => {
    go({ kind: "rankings" });
    void navigate({ to: ".", hash: "rankings", replace: true, resetScroll: false });
  };
  /** The finance login's feed has no bar: the League is the trophy bubble at the start of its stories. */
  const rankings = hideTabs ? { label: "League", onOpen: () => void navigate({ to: "/admin/league" }) } : undefined;
  /** The coach's Manage: the bar's chart, in the trophy's place (its tab lives in the hash, so Back and links agree). */
  const openManage = () => {
    if (!coach) return;
    go({ kind: "manage" });
    void navigate({ to: ".", hash: `tab=${coach.startTab}`, replace: true, resetScroll: false });
  };

  // (Rankings keeps its own sideways swipe between boards, so no swipe-back there.)
  const canSwipeBack = scope.kind === "post" || inProfile || youAsPage || !!parent || !!backTo;
  const leaveAuthor = () => {
    if (youAsPage) return goBack("feed");
    if (scope.kind !== "author") return;
    goBack(scope.from);
    if (window.location.hash.includes("person=")) history.replaceState(null, "", window.location.pathname + window.location.search);
  };
  const swipeBack = () => {
    if (scopeRef.current.kind === "post") return leavePost();
    if (inProfile || youAsPage) return leaveAuthor();
    if (parent) return goBack(parent);
    if (!backTo) return;
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: backTo });
  };
  const [swipeTip, setSwipeTip] = useState(false);
  const swipeVisit = hints.data && !hints.data.includes("swipe_back") ? swipeTipKeys.find((k) => !hints.data!.includes(k)) : undefined;
  const feedReady = ranked.isSuccess || feedPosts.length > 0;
  useEffect(() => {
    // after the double-tap tip (never both at once), once the feed is up
    // (never over a post's own screen: nothing covers a post's words)
    if (!canSwipeBack || scope.kind === "post" || !swipeVisit || swipeTipShownThisVisit || !feedReady || hintId) return;
    const t = window.setTimeout(() => {
      swipeTipShownThisVisit = true;
      markHint(swipeVisit);
      setSwipeTip(true);
    }, 900);
    return () => window.clearTimeout(t);
  }, [canSwipeBack, scope.kind, swipeVisit, feedReady, hintId, markHint]);
  useEffect(() => {
    if (!swipeTip) return;
    const t = window.setTimeout(() => setSwipeTip(false), 12_000);
    return () => window.clearTimeout(t);
  }, [swipeTip]);
  const onSwipeUsed = useCallback(() => {
    setSwipeTip(false);
    markHint("swipe_back");
  }, [markHint]);

  // Opened from Home on a post: scroll to it in the feed and flash it, so the rest of the
  // feed is right there. If it's older than what's loaded, open it on its own instead.
  useEffect(() => {
    if (!jumpTo || (!ranked.isSuccess && feedPosts.length === 0)) return;
    history.replaceState(null, "", window.location.pathname + window.location.search);
    const el = document.querySelector(`[data-post-id="${jumpTo}"]`);
    if (el) {
      requestAnimationFrame(() => el.scrollIntoView({ behavior: "smooth", block: "start" }));
      setFlash(jumpTo);
      window.setTimeout(() => setFlash(null), 1800);
    } else showPost(jumpTo);
    setJumpTo(null);
  }, [jumpTo, ranked.isSuccess, feedPosts.length, showPost]);

  // "See the post" on a shared comment opens the post it came from.
  useEffect(() => {
    // an id, or where to open it (the slide a notice is about, its comments up)
    const open = (e: Event) => {
      showPostRef.current((e as CustomEvent<string | PostOpen>).detail);
    };
    window.addEventListener(OPEN_POST_EVENT, open);
    return () => window.removeEventListener(OPEN_POST_EVENT, open);
  }, []);

  // A follow notice (or anything else that names someone) opens their profile; your own id, yours.
  const meRef = useRef<(string | null | undefined)[]>([]);
  meRef.current = [portalUserId, myId];
  useEffect(() => {
    const open = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (typeof id !== "string" || !id) return;
      rememberFeedPlace();
      setDetailId(null);
      setScope((sc) => {
        const under = sc.kind === "post" ? sc.back : sc;
        const from = under.kind === "author" ? under.from : under.kind;
        return meRef.current.includes(id) ? { kind: "you" } : { kind: "author", author: { user_id: id, name: "", avatar_url: null, is_coach: false }, from };
      });
      window.scrollTo({ top: 0 });
    };
    window.addEventListener(OPEN_PERSON_EVENT, open);
    return () => window.removeEventListener(OPEN_PERSON_EVENT, open);
  }, []);

  // The coach's Crew header opens Activity here (its heart), scrolled to it (it sits under the coach's week panel).
  useEffect(() => {
    const open = () => {
      setDetailId(null);
      setScope({ kind: "activity" });
      requestAnimationFrame(() => rootRef.current?.scrollIntoView({ block: "start" }));
    };
    window.addEventListener(OPEN_ACTIVITY_EVENT, open);
    return () => window.removeEventListener(OPEN_ACTIVITY_EVENT, open);
  }, []);

  // The coach's Crew header opens Find athletes here.
  useEffect(() => {
    const open = () => {
      setDetailId(null);
      setDiscoverBack("feed");
      setDiscoverFocus(true);
      setScope({ kind: "members" });
      window.scrollTo({ top: 0 });
    };
    window.addEventListener(OPEN_DISCOVER_EVENT, open);
    return () => window.removeEventListener(OPEN_DISCOVER_EVENT, open);
  }, []);

  // Infinite scroll on the feed.
  const sentinel = useRef<HTMLDivElement | null>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = activeFeed;
  // The story rail's first page is small: on a busy day, read on until it holds the whole last day
  const readAhead = scope.kind === "feed" && feed.isSuccess && !feed.isError && storiesNeedMore(posts, !!feed.hasNextPage, feed.data?.pages.length ?? 0);
  useEffect(() => {
    if (readAhead && !feed.isFetchingNextPage) void feed.fetchNextPage();
  }, [readAhead, feed.isFetchingNextPage, feed.fetchNextPage]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = sentinel.current;
    // following nobody: no reading the whole crew's history for posts that can't be there
    if (!el || !hasNextPage || scope.kind !== "feed" || followsNobody) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingNextPage) void fetchNextPage();
      },
      // well before the end, so scrolling never waits on the next posts: on the
      // paged feed four screens (four posts) ahead, so a quick run of swipes
      // never reaches the end before the next page is in (FEED_READ_AHEAD)
      { rootMargin: paging ? FEED_READ_AHEAD : "1400px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, feedPosts.length, scope.kind, paging, followsNobody]);

  // The first screen is the story rail and the first post: from where it starts to the bottom of the screen.
  const firstScreen = useRef<HTMLDivElement | null>(null);
  const hasFeedPosts = feedPosts.length > 0;
  useLayoutEffect(() => {
    const el = firstScreen.current;
    if (!paging || !el) return;
    // with posts the stories sit on top of a full-size first post (TikTok's Friends); only an empty feed fills the screen
    if (hasFeedPosts) {
      el.style.height = "";
      return;
    }
    const fit = () => {
      const top = Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY));
      const h = `calc(var(--feed-vh, 100svh) - ${top}px)`;
      if (el.style.height !== h) el.style.height = h;
    };
    fit();
    // anything above it changing size (the account switcher arriving) moves where it starts
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    ro?.observe(document.body);
    window.addEventListener("resize", fit);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [paging, hasFeedPosts]);

  const openAuthorNow = (a: CommunityAuthor) => {
    rememberFeedPlace();
    setDetailId(null);
    if (a.user_id === portalUserId || a.user_id === myId) setScope({ kind: "you" });
    else setScope({ kind: "author", author: a, from: tab });
    window.scrollTo({ top: 0 });
  };
  // one function for the whole visit, so a post's memo holds (PostRow): it reads what's current when it's tapped
  const openAuthorRef = useRef(openAuthorNow);
  openAuthorRef.current = openAuthorNow;
  const openAuthor = useCallback((a: CommunityAuthor) => openAuthorRef.current(a), []);
  const closeDetail = () => {
    setDetailId(null);
    if (window.location.hash.includes("post=")) history.replaceState(null, "", window.location.pathname + window.location.search);
  };

  const notAllowed = ((ranked.error ?? feed.error) as any)?.code === "42501";

  // Swipe to create (Instagram's): on the feed, a finger moving right pulls the story camera in from the
  // left, where the + is; let go past a third of the screen and it opens (swipe-to-create.tsx)
  const cameraRef = useRef<(() => void) | null>(null);
  const swipeToCreate = useSwipeToCreate({ enabled: paging && canShare && !coach && !previewOnly, onOpen: () => cameraRef.current?.() });

  // Crew's one bar, per page. Find athletes keeps its own search field at the top instead.
  const crewBar = !ownBar ? null : scope.kind === "post" ? (
    // a post on its own screen: ‹ back over its top (TikTok's), see-through like the feed's bar; everything else is the post's own
    <CrewBar label="Post" overlay left={<BarBack label={`Back to ${TAB_LABEL[tab]}`} onClick={leavePost} />} />
  ) : scope.kind === "feed" || scope.kind === "rankings" ? (
    <CrewBar
      label="Crew"
      hidden={barHidden}
      overlay={paging}
      allowCenterOverflow={pendingRecap && scope.kind === "feed"}
      discoveryControls={coach ? "staff" : "member"}
      left={
        <>
          {/* the coach's + : a post to the crew from the coach's composer */}
          {coach && (
            <BarButton label="Write a post" onClick={coach.onWrite} data-crew-write>
              <SquarePlus className="h-[25px] w-[25px]" strokeWidth={1.9} />
            </BarButton>
          )}
          {/* + : the camera and everything you can post (post, meal, lock in, workout, write), Instagram's spot */}
          {canShare && !coach && (
            <ShareWorkoutButton
              unit={unit}
              previewOnly={previewOnly}
              cameraRef={cameraRef}
              trigger={(begin) => (
                <BarButton label="Create a post" onClick={begin} data-crew-create>
                  <SquarePlus className="h-[25px] w-[25px]" strokeWidth={1.9} />
                </BarButton>
              )}
            />
          )}
          {/* Find people: one permanent entry point; suggestions stay in Discover, not another feed row. */}
          <BarButton label="Find people" onClick={() => openDiscover(scope.kind === "rankings" ? "rankings" : "feed")} data-discover-open>
            <Search className="h-[23px] w-[23px]" strokeWidth={2} aria-hidden />
          </BarButton>
          {/* Rankings keeps its third tab; the coach's Manage keeps its spot. */}
          {coach && (
            <BarButton label={coach.waiting ? "Manage Crew, something's waiting on you" : "Manage Crew"} onClick={openManage} data-crew-manage>
              <ChartNoAxesColumn className="h-[24px] w-[24px]" strokeWidth={2} />
              {coach.waiting && <span className="absolute right-[7px] top-[7px] h-[9px] w-[9px] rounded-full bg-primary ring-2 ring-background" aria-hidden data-manage-waiting />}
            </BarButton>
          )}
        </>
      }
      center={
        <CrewFeedTabs
          compact={!!coach}
          pendingRecap={pendingRecap}
          tab={scope.kind === "rankings" ? "rankings" : feedTab}
          onPick={(t) => {
            const on: CrewTab = scope.kind === "rankings" ? "rankings" : feedTab;
            // the one you're on: back to its top (TikTok's)
            if (t === on) return window.scrollTo({ top: 0, behavior: "smooth" });
            if (t === "rankings") return openRankings();
            setFeedTab(t);
            if (scope.kind === "rankings") return goBack("feed");
            window.scrollTo({ top: 0 });
          }}
        />
      }
      right={
          <>
            {/* Activity: who liked, commented, followed; what's new rises out of it in a bubble, then a dot until it's read */}
            <ActivityHeart onOpen={() => go({ kind: "activity" })} canPreview={!barHidden && !detailId && !postOpen && !commentsFor && !reel && !sheet} />
            {/* you: your own profile (posts, followers, edit), with your photo */}
            <BarButton label="Your profile" onClick={openMe} data-my-profile>
              <MyTabPhoto size={27} />
            </BarButton>
          </>
      }
    />
  ) : scope.kind === "manage" && coach ? (
    <CrewBar
      label="Manage Crew"
      left={<BarBack label="Back to the feed" onClick={() => goBack("feed")} />}
      center={<BarTitle>Manage</BarTitle>}
      // the League's tools (standings, the crew goal, Hall of Strength)
      right={
        <BarButton label="League" onClick={() => void navigate({ to: "/admin/league" })} data-crew-league>
          <Trophy className="h-[23px] w-[23px]" strokeWidth={2} />
        </BarButton>
      }
    />
  ) : scope.kind === "you" && portalUserId ? (
    <CrewBar
      label="Your profile"
     
      left={<BarBack label="Back to the feed" onClick={leaveAuthor} />}
      center={<ProfileBarTitle userId={portalUserId} />}
      // The gear is Crew-only settings; general app navigation stays on the app shell.
      right={
        <BarButton label="Crew settings" onClick={openCrewSettings} data-crew-more>
          <Settings className="h-[24px] w-[24px]" strokeWidth={1.9} />
          {!previewOnly && !!follows?.requests.length && <span className="absolute right-[6px] top-[6px] h-2 w-2 rounded-full bg-primary ring-2 ring-background" aria-label="Pending follow requests" />}
        </BarButton>
      }
    />
  ) : isCrewPrivateSection(scope.kind) ? (
    <CrewBar label={TAB_LABEL[scope.kind]} left={<BarBack label={`Back to ${TAB_LABEL[parent ?? "you"]}`} onClick={() => goBack(parent ?? "you")} />} center={<BarTitle>{TAB_LABEL[scope.kind]}</BarTitle>} />
  ) : scope.kind === "author" ? (
    <CrewBar
      label="Profile"
     
      left={<BarBack label={`Back to ${TAB_LABEL[scope.from]}`} onClick={leaveAuthor} />}
      center={<ProfileBarTitle userId={scope.author.user_id} fallback={scope.author.name} />}
    />
  ) : scope.kind === "activity" ? (
    <CrewBar
      label="Activity"
     
      left={<BarBack label="Back to the feed" onClick={() => goBack("feed")} />}
      center={<BarTitle>Activity</BarTitle>}
      right={
        <BarButton label="Find people" onClick={() => openDiscover("activity", true)}>
          <Search className="h-[23px] w-[23px]" strokeWidth={2} />
        </BarButton>
      }
    />
  ) : null;

  return (
    // every photo under Crew rings when that person has a story up, and plays it on a tap (story-ring.tsx)
    <StoryHostProvider posts={posts} unit={unit} viewerIsStaff={viewerIsStaff} onOpenPost={showPost} onJumpTo={setJumpTo} onOpenPerson={openAuthor}>
    {crewBar}
    {swipeToCreate}
    {/* Find athletes has no bar: its search field starts right under the status bar */}
    {ownBar && !crewBar && <div aria-hidden className="md:hidden" style={{ height: "var(--app-safe-top)" }} />}
    {/* a staff login that's also a client: its My Workouts / Staff switch, under Crew's bar instead of the shell's */}
    {ownBar && !previewOnly && <DualAccountSwitcher />}
    <div ref={rootRef} className="mx-auto w-full max-w-[560px] [touch-action:pan-x_pan-y]">
      {/* a post on its own screen, exactly as the feed shows it; the page it came from stays mounted under it, hidden */}
      {postOpen && (
        <PostScreen
          key={`${postOpen.id}|${postOpen.exercise ?? ""}|${postOpen.sheet ?? ""}`}
          open={postOpen}
          unit={unit}
          viewerIsStaff={viewerIsStaff}
          sheetOpen={sheet?.post.id === postOpen.id}
          onPost={setScreenPost}
          onOpen={openMore}
          onOpenComments={openCommentsSheet}
          onOpenCaption={openCaptionSheet}
          onOpenWorkout={openWorkoutSheet}
          onOpenAuthor={openAuthor}
        />
      )}
      <div
        hidden={!!postOpen}
        className={cn(feedPaged ? "" : "space-y-3 px-3 pb-12 sm:px-4", feedPaged ? "" : ownBar ? "pt-1.5" : "pt-3")}
        data-crew-page
      >
      {ownBar ? null : inProfile || youAsPage ? (
        <Button
          type="button"
          variant="ghost"
          className="-ml-2 h-10 rounded-full px-3"
          onClick={leaveAuthor}
        >
          <ArrowLeft className="mr-1.5 h-4 w-4" /> {TAB_LABEL[youAsPage ? "feed" : tab]}
        </Button>
      ) : null}

      {view.kind === "manage" && coach ? (
        coach.manage
      ) : view.kind === "rankings" ? (
        // a tab, not a page: it eases in from the side the tab sits on
        <div className="animate-in fade-in-0 slide-in-from-right-3 duration-200 motion-reduce:animate-none" data-crew-tab-body="rankings">
          <Suspense fallback={<RankingsFallback />}>
            <RankingsHub />
          </Suspense>
        </div>
      ) : view.kind === "activity" ? (
        <Suspense fallback={<RankingsFallback />}>
          <CrewActivity
            header={!ownBar}
            onBack={() => goBack("feed")}
            onOpenPost={showPost}
            onOpenPerson={openAuthor}
            onFindPeople={() => openDiscover("activity", true)}
          />
        </Suspense>
      ) : view.kind === "members" ? (
        <DiscoverPage onBack={() => goBack(discoverBack)} onOpen={openAuthor} onOpenMe={previewOnly ? undefined : () => go({ kind: "you" })} autoFocus={discoverFocus} canInvite={!previewOnly} />
      ) : isCrewPrivateSection(view.kind) ? (
        portalUserId ? <CrewPrivatePage key={`${portalUserId}:${view.kind}`} userId={portalUserId} section={view.kind} unit={unit} previewOnly={previewOnly} onNavigate={(section) => go({ kind: section })} onOpenPost={openPost} onOpenPerson={openAuthor} /> : null
      ) : view.kind === "you" && portalUserId ? (
        <ProfileView userId={portalUserId} unit={unit} onOpenPost={openPost} onOpenPerson={openAuthor} />
      ) : view.kind === "author" ? (
        <ProfileView userId={view.author.user_id} unit={unit} onOpenPost={openPost} onOpenPerson={openAuthor} />
      ) : ranked.isLoading ? (
        <div className="space-y-3">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-96 w-full rounded-3xl" />
          ))}
        </div>
      ) : notAllowed ? (
        <EmptyNote title="Community isn't available on this account" body="It's open to active coaching clients." />
      ) : ranked.isError ? (
        <div className="rounded-3xl border border-border/80 bg-card p-6 text-center text-sm">
          <p className="text-muted-foreground">Couldn't load the community.</p>
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => void ranked.refetch()}>
            Try again
          </Button>
        </div>
      ) : rankedPosts.length === 0 && posts.length === 0 ? (
        <EmptyNote
          title="Be the first one in"
          body={canShare ? "Share a session from this month. Your crew sees the work, your coach sees it too." : "When clients share a workout, it shows up here."}
          action={canShare ? <ShareWorkoutButton unit={unit} label="Share your last workout" variant="block" previewOnly={previewOnly} /> : null}
        />
      ) : feedPaged ? (
        <FeedPager
          firstScreen={firstScreen}
          rail={
            <StoryRail
              posts={railPosts}
              unit={unit}
              viewerIsStaff={viewerIsStaff}
              onOpenPost={showPost}
              onOpenPerson={openAuthor}
              onJumpTo={setJumpTo}
              addStory={canStory ? (t) => <ShareWorkoutButton unit={unit} previewOnly={previewOnly} trigger={t} story /> : undefined}
              addYours={canStory ? <ShareWorkoutButton unit={unit} label="Add yours" variant="block" previewOnly={previewOnly} story /> : null}
              rankings={rankings}
            />
          }
          empty={
            following && feedPosts.length === 0 ? (
              <FollowingEmpty nobody={followsNobody} looking={followingFeed.isPending} failed={followingFeed.isError} onRetry={() => void followingFeed.refetch()} onFind={() => openDiscover("feed")} onCrew={() => setFeedTab("crew")} />
            ) : null
          }
          pages={feedPosts.flatMap((p, i) => {
            const out: { key: string; post?: CommunityPost; node: ReactNode }[] = [];
            // what's new to you comes first, what you'd seen carries on after (Instagram's)
            if (i === caughtUp)
              out.push({
                key: "caught-up",
                node: (
                  <CaughtUpLine
                    more={previewOnly ? null : (
                      <button type="button" onClick={() => openDiscover("feed")} className="text-[13px] font-bold text-primary active:opacity-70" data-caught-up-discover>
                        Find people to follow
                      </button>
                    )}
                  />
                ),
              });
            out.push({
              key: p.id,
              post: p,
              node: (
                <PostRow
                  post={p}
                  thumbUrl={urls?.[p.media_thumb_path ?? (p.media_type === "image" ? p.media_path ?? "" : "")] ?? null}
                  unit={unit}
                  viewerIsStaff={viewerIsStaff}
                  onOpen={openMore}
                  onOpenComments={openCommentsSheet}
                  onOpenCaption={openCaptionSheet}
                  onOpenWorkout={openWorkoutSheet}
                  sheetOpen={sheet?.post.id === p.id}
                  onOpenAuthor={openAuthor}
                  doubleTapHint={p.id === hintId}
                  openHint={p.id === openHintId}
                  onRecapSeen={onRecapSeen}
                  onDoubleTap={onDoubleTap}
                  onTipDone={onTipDone}
                  layout="page"
                  pageFirst={i === 0}
                />
              ),
            });
            // last week in the League takes the spot right after the first post, once a week (then people to follow do)
            const weekCard = i === 0 && !following && weekSlot === "show" && week;
            if (weekCard) out.push({ key: "league-week", node: <LeagueWeekScreen week={week} onRankings={openRankings} /> });
            // no Crew picture yet: the occasional, dismissible nudge takes that spot on the visits it shows
            const photoCard = i === 0 && !following && !weekCard && photoSlot === "show";
            if (photoCard) out.push({ key: "crew-photo", node: <CrewPhotoReminderScreen /> });
            // people to follow right after the first post (Instagram's spot), a screen of their own (never the coach's)
            if (!previewOnly && !following && !coach && i === 0 && !weekCard && !photoCard)
              out.push({ key: "suggested", node: <SuggestedAthletes onOpen={openAuthor} strongOnly hideable onSeeAll={() => openDiscover("feed")} /> });
            if (canShare && !following && i === Math.min(1, feedPosts.length - 1))
              out.push({ key: "share-nudge", node: <ShareNudge surface="feed" unit={unit} /> });
            const promo = promos.at(i);
            if (promo)
              out.push({
                key: `promo-${promo.slot}-${promo.promo.id}`,
                node: (
                  <CrewPromoScreen
                    promo={promo.promo}
                    onSeen={() => promos.send(promo.promo.id, "impression")}
                    onTap={() => promos.send(promo.promo.id, "click")}
                    onDismiss={() => promos.dismiss(promo.promo.id)}
                  />
                ),
              });
            return out;
          })}
          flash={flash}
          sentinel={sentinel}
          loadingMore={isFetchingNextPage}
          end={
            !hasNextPage && feedPosts.length > 1 && caughtUp === null ? (
              <CaughtUp
                action={canShare ? <ShareWorkoutButton unit={unit} label="Share your session" previewOnly={previewOnly} /> : null}
                more={previewOnly ? null : (
                  <button type="button" onClick={() => openDiscover("feed")} className="text-[13px] font-bold text-primary active:opacity-70" data-caught-up-discover>
                    Find people to follow
                  </button>
                )}
              />
            ) : null
          }
        />
      ) : (
        <>
          {/* the crew's last day, story-style; your own post bubble first */}
          <StoryRail
            posts={railPosts}
            unit={unit}
            viewerIsStaff={viewerIsStaff}
            onOpenPost={showPost}
            onOpenPerson={openAuthor}
            onJumpTo={setJumpTo}
            addStory={canStory ? (t) => <ShareWorkoutButton unit={unit} previewOnly={previewOnly} trigger={t} story /> : undefined}
            addYours={canStory ? <ShareWorkoutButton unit={unit} label="Add yours" variant="block" previewOnly={previewOnly} story /> : null}
            rankings={rankings}
          />
          {/* Crew / Following are the tabs at the top (TikTok's): no second row of chips here */}
          {following && feedPosts.length === 0 && (
            <FollowingEmpty nobody={followsNobody} looking={followingFeed.isPending} failed={followingFeed.isError} onRetry={() => void followingFeed.refetch()} onFind={() => openDiscover("feed")} onCrew={() => setFeedTab("crew")} />
          )}
          {feedPosts.map((p, i) => (
            <Fragment key={p.id}>
            {/* what's new to you is above, what you'd seen carries on below (Instagram's) */}
            {i === caughtUp && (
              <CaughtUpLine
                more={previewOnly ? null : (
                  <button type="button" onClick={() => openDiscover("feed")} className="text-[13px] font-bold text-primary active:opacity-70" data-caught-up-discover>
                    Find people to follow
                  </button>
                )}
              />
            )}
            <FeedItem index={i} data-post-id={p.id} className={cn("scroll-mt-20 transition-shadow duration-700 sm:rounded-3xl", flash === p.id && "ring-2 ring-primary")}>
            <PostRow
              post={p}
              thumbUrl={urls?.[p.media_thumb_path ?? (p.media_type === "image" ? p.media_path ?? "" : "")] ?? null}
              unit={unit}
              viewerIsStaff={viewerIsStaff}
              onOpen={openWorkout}
              onOpenComments={setCommentsFor}
              onOpenAuthor={openAuthor}
              doubleTapHint={p.id === hintId}
              openHint={p.id === openHintId}
              onDoubleTap={onDoubleTap}
              onTipDone={onTipDone}
              onOpenReel={openReel}
            />
            </FeedItem>
            {/* now and then, until their first post: an invite to lock in or share (after the second post) */}
            {canShare && !following && i === Math.min(1, feedPosts.length - 1) && <ShareNudge surface="feed" unit={unit} />}
            {/* people to follow right after the first post (Instagram's spot): the post they opened the app for first, then the row.
                Crew data: 63% of visits see one new post and under 3 in 10 reach the third, so later spots go unseen.
                Only people with a real reason (your coach, follows you, mutuals, same gym…) */}
            {!hideTabs && !previewOnly && !following && i === 0 && (
              <SuggestedAthletes onOpen={openAuthor} strongOnly hideable onSeeAll={() => openDiscover("feed")} />
            )}
            </Fragment>
          ))}
          <div ref={sentinel} aria-hidden className="h-px" />
          {/* more on the way (it reads well ahead, so this is rarely seen): Instagram's spinner at the end of the feed */}
          {isFetchingNextPage && (
            <div className="grid place-items-center py-6 text-muted-foreground" role="status" aria-label="Loading more posts" data-feed-more>
              <ActivitySpinner size={24} />
            </div>
          )}
          {!hasNextPage && feedPosts.length > 1 && caughtUp === null && (
            <FeedItem index={0}>
              <CaughtUp
                action={canShare ? <ShareWorkoutButton unit={unit} label="Share your session" previewOnly={previewOnly} /> : null}
                more={previewOnly ? null : (
                  <button type="button" onClick={() => openDiscover("feed")} className="text-[13px] font-bold text-primary active:opacity-70" data-caught-up-discover>
                    Find people to follow
                  </button>
                )}
              />
            </FeedItem>
          )}
        </>
      )}
      </div>
      {reelUsed && (
        <Suspense fallback={null}>
          <ReelsViewer start={reel} posts={feedPosts} viewerIsStaff={viewerIsStaff} onClose={() => setReel(null)} onOpenComments={setCommentsFor} onOpenAuthor={openAuthor} />
        </Suspense>
      )}
      <CommentsSheet post={commentsFor} viewerIsStaff={viewerIsStaff} onClose={() => setCommentsFor(null)} onOpenAuthor={openAuthor} />
      {pagedLook && <PostSheet post={sheetPost} at={sheet?.at ?? "caption"} viewerIsStaff={viewerIsStaff} onClose={() => setSheet(null)} onOpenAuthor={openAuthor} unit={unit} />}
      {/* answering a question response on your story (never while viewing as a client) */}
      {!previewOnly && <StoryReplyHost unit={unit} />}
      {/* a warning from the team, shown once (members only) */}
      {!previewOnly && !viewerIsStaff && <CrewWarningNotice />}
      {detailUsed && (
        <Suspense fallback={null}>
          <PostDetailDialog postId={detailId} unit={unit} viewerIsStaff={viewerIsStaff} onClose={closeDetail} onOpenAuthor={openAuthor} at={detailAt?.id === detailId ? detailAt.at : undefined} />
        </Suspense>
      )}
    </div>
    <CrewSetupPrompt userId={portalUserId} eligible={!previewOnly && !hideTabs && scope.kind === "feed" && !following && !sheet && !commentsFor && !postOpen && !reel && !detailId} />
    {/* outside the page that slides, so they stay put */}
    <SwipeBack enabled={canSwipeBack} target={rootRef} onBack={swipeBack} onUsed={onSwipeUsed} />
    {swipeTip && <SwipeBackTip onDismiss={() => setSwipeTip(false)} />}
    {scope.kind === "feed" && <NewPostsPill count={newPosts.count} onShow={newPosts.show} />}
    </StoryHostProvider>
  );
}

/** A profile's bar title: their @username (Instagram's), else their name. */
function ProfileBarTitle({ userId, fallback }: { userId: string; fallback?: string }) {
  const { data } = useCommunityProfile(userId);
  const title = data?.username ? `@${data.username}` : data?.author.name || fallback || "";
  return <BarTitle>{title}</BarTitle>;
}

/**
 * Crew's feed as screens, one post each, swiped one at a time (TikTok's).
 * The first screen is the story rail and the first post; every screen after
 * it is one post, or one of the feed's own moments (all caught up, people to
 * follow, an invite to share) when it has something to show (an empty one is
 * left out: `.feed-page:empty`).
 */
function FeedPager({
  firstScreen,
  rail,
  empty,
  pages,
  flash,
  sentinel,
  loadingMore,
  end,
}: {
  firstScreen: React.RefObject<HTMLDivElement | null>;
  rail: ReactNode;
  empty: ReactNode;
  pages: { key: string; post?: CommunityPost; node: ReactNode }[];
  flash: string | null;
  sentinel: React.RefObject<HTMLDivElement | null>;
  loadingMore: boolean;
  end: ReactNode;
}) {
  // Only the posts around the one on screen are on the page (feed-window.ts: the first always, FEED_BEHIND behind
  // and FEED_AHEAD ahead); the rest are a black box of the same height, so the scroll, its snap points and every
  // link to a post stay exactly where they were. The window moves as a post comes half on screen, in a
  // transition React can interrupt, so mounting the post coming up never holds a finger up (Nov 23 2026:
  // with every post loaded so far on the page, each new page of ten mounted at once, a frame of up to half a
  // second on a throttled phone, and every frame re-layered all of them).
  const pager = useRef<HTMLDivElement | null>(null);
  const fold = useRef<HTMLDivElement | null>(null);
  const postIndex = useMemo(() => {
    let n = 0;
    return pages.map((pg) => (pg.post ? n++ : -1));
  }, [pages]);
  const [around, setAround] = useState(0);
  // which screens there are: the observer follows them as pages of posts arrive (or a moment comes and goes)
  const pageKeys = useMemo(() => pages.map((pg) => pg.key).join("|"), [pages]);
  useEffect(() => {
    const root = pager.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting || e.intersectionRatio < 0.5) continue;
          const k = Number((e.target as HTMLElement).dataset.pageIndex);
          if (Number.isFinite(k)) startTransition(() => setAround(k));
        }
      },
      { threshold: [0.5] },
    );
    root.querySelectorAll<HTMLElement>(":scope > .feed-page[data-page-index]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [pageKeys]);
  const screen = (pg: { key: string; post?: CommunityPost; node: ReactNode }, i: number) =>
    pg.post ? (
      // a screen is simply there when you swipe to it (TikTok's, Reels'), never easing in: a screen fading or rising
      // in is a layer of its own, which an iPhone paints a strip at a time, and a swipe that landed while the phone was
      // busy showed the top of the post over black (Nov 15 2026: a lesson's card cut off mid-line, no words or buttons)
      <div
        key={pg.key}
        data-post-id={pg.post.id}
        data-page-index={postIndex[i]}
        data-feed-first-post={i === 0 ? "" : undefined}
        className={cn("feed-page transition-shadow duration-700", flash === pg.post.id && "ring-2 ring-inset ring-primary")}
      >
        {feedPostMounted(postIndex[i], around) ? pg.node : <div className="h-full w-full bg-black" aria-hidden data-feed-placeholder />}
      </div>
    ) : (
      <div key={pg.key} className="feed-page flex flex-col justify-center overflow-y-auto px-3" style={SCREEN_ROOM} data-feed-moment={pg.key}>
        {pg.node}
      </div>
    );
  const firstKey = pages[0]?.post ? pages[0].key : null;
  useSwipeSnapSound(pager, "y", (el) => {
    const screens = Array.from(el.querySelectorAll<HTMLElement>(":scope > [data-feed-first], :scope > .feed-page"));
    let nearest = -1, distance = Infinity;
    screens.forEach((page, i) => {
      const top = page.getBoundingClientRect().top - (parseFloat(getComputedStyle(page).scrollMarginTop) || 0);
      if (Math.abs(top) < distance) { nearest = i; distance = Math.abs(top); }
    });
    return nearest;
  }, true);
  useStoriesSwipe(pager, firstScreen, firstKey);
  useStoriesMotion(pager, firstScreen, fold, firstKey);
  return (
    // always dark, whatever the theme (TikTok's, Reels'): the posts are on black and Crew's bar floats over them
    <div ref={pager} className="dark bg-black text-foreground" data-feed-pager>
      {/* the stories on top of the first post, full size and running off the bottom (TikTok's Friends):
          a swipe or a tap brings the post up whole, and the very top brings the stories back */}
      <div ref={firstScreen} className="feed-first flex flex-col" data-feed-first>
        <div ref={fold} className="shrink-0 px-3 pb-2 pt-1.5 sm:px-4" data-stories-fold>{rail}</div>
        {empty && <div className="px-3 pt-3">{empty}</div>}
      </div>
      {pages.map((pg, i) => screen(pg, i))}
      {loadingMore && (
        <div className="feed-page grid place-items-center text-muted-foreground" role="status" aria-label="Loading more posts" data-feed-more>
          <ActivitySpinner size={28} />
        </div>
      )}
      {end && (
        <div className="feed-page flex flex-col justify-center" style={SCREEN_ROOM} data-feed-end>
          {end}
        </div>
      )}
      <div ref={sentinel} aria-hidden className="h-px" />
    </div>
  );
}

/**
 * From the top of the feed (the stories over the first post), a swipe up brings
 * the first post up whole, TikTok's Friends: the stories are shorter than a
 * swipe, so the window's own snapping would carry a normal swipe past the
 * first post onto the second. Only that one swipe is taken over (on the
 * stories and the first post, while the stories show); a pull down still
 * refreshes, a sideways swipe still scrolls the stories, a tap still taps.
 */
function useStoriesSwipe(pager: React.RefObject<HTMLDivElement | null>, rail: React.RefObject<HTMLDivElement | null>, firstKey: string | null) {
  useEffect(() => {
    const top = rail.current;
    const first = pager.current?.querySelector<HTMLElement>("[data-feed-first-post]");
    if (!top || !first || !firstKey) return;
    const target = () => firstPostUp(first);
    let x0 = 0;
    let y0 = 0;
    let y = 0;
    let state: "off" | "maybe" | "mine" = "off";
    const start = (e: TouchEvent) => {
      state = "off";
      if (e.touches.length !== 1 || window.scrollY >= target() - 1) return;
      x0 = e.touches[0].clientX;
      y0 = y = e.touches[0].clientY;
      state = "maybe";
    };
    const move = (e: TouchEvent) => {
      if (state === "off") return;
      const dx = e.touches[0].clientX - x0;
      y = e.touches[0].clientY;
      const dy = y - y0;
      if (state === "maybe") {
        if (dx === 0 && dy === 0) return;
        // a pull down refreshes, a sideways swipe scrolls the stories: theirs
        if (dy > 0 || Math.abs(dx) > Math.abs(dy)) {
          state = "off";
          return;
        }
        state = "mine";
      }
      if (e.cancelable) e.preventDefault();
    };
    const end = () => {
      // a tap that moved a hair is still a tap (the post's own tap brings it up too)
      if (state === "mine" && y0 - y >= 10) {
        const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        window.scrollTo({ top: target(), behavior: reduce ? "auto" : "smooth" });
      }
      state = "off";
    };
    const cancel = () => {
      state = "off";
    };
    const els = [top, first];
    for (const el of els) {
      el.addEventListener("touchstart", start, { passive: true });
      el.addEventListener("touchmove", move, { passive: false });
      el.addEventListener("touchend", end);
      el.addEventListener("touchcancel", cancel);
    }
    return () => {
      for (const el of els) {
        el.removeEventListener("touchstart", start);
        el.removeEventListener("touchmove", move);
        el.removeEventListener("touchend", end);
        el.removeEventListener("touchcancel", cancel);
      }
    };
  }, [pager, rail, firstKey]);
}

/**
 * Where the window is when the first post is up whole: its top under the
 * status bar, Crew's bar over it (its own snap point). Read from where it's
 * laid out, not where it's drawn: a post easing in is still nudged down.
 */
function firstPostUp(first: HTMLElement): number {
  const css = getComputedStyle(first);
  const nudge = css.transform && css.transform !== "none" ? new DOMMatrixReadOnly(css.transform).m42 : 0;
  return Math.round(first.getBoundingClientRect().top - nudge + window.scrollY - (parseFloat(css.scrollMarginTop) || 0));
}

/**
 * The stories fold away as the first post comes up, and back in on the way
 * down, tied to the scroll so they move exactly with the finger (TikTok's
 * Friends): the row sinks a little slower than the page so the post slides up
 * over it, each bubble shrinks up toward the bar and fades, right to left (so
 * they come back left to right, the way you read them), and the first post's
 * rounded top squares off as it fills the screen. Only styles, written once a
 * frame while the top of the feed is moving; reduced motion keeps the fade.
 */
function useStoriesMotion(
  pager: React.RefObject<HTMLDivElement | null>,
  rail: React.RefObject<HTMLDivElement | null>,
  fold: React.RefObject<HTMLDivElement | null>,
  firstKey: string | null,
) {
  useEffect(() => {
    const top = rail.current;
    const row = fold.current;
    const first = pager.current?.querySelector<HTMLElement>("[data-feed-first-post]");
    const card = first?.querySelector<HTMLElement>("[data-feed-post]") ?? null;
    if (!top || !row || !first || !firstKey) return;
    const reduce = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let end = 1;
    let bubbles: { el: HTMLElement; across: number }[] = [];
    let dirty = true;
    let last = -1;
    let frame = 0;
    const clear = (els: HTMLElement[]) => {
      for (const el of els) {
        el.style.opacity = "";
        el.style.transform = "";
        el.style.transformOrigin = "";
      }
    };
    // where the post comes up, and where each bubble sits across the row (read only when something moved)
    const measure = () => {
      end = Math.max(1, firstPostUp(first));
      const strip = row.querySelector<HTMLElement>("[data-story-rail]");
      const box = strip?.getBoundingClientRect();
      const els = strip ? Array.from(strip.children as HTMLCollectionOf<HTMLElement>) : [];
      clear(bubbles.map((b) => b.el).filter((el) => !els.includes(el)));
      bubbles = els.map((el) => {
        const r = el.getBoundingClientRect();
        return { el, across: box && box.width > 0 ? (r.left + r.width / 2 - box.left) / box.width : 0 };
      });
    };
    const apply = () => {
      frame = 0;
      if (dirty) {
        dirty = false;
        measure();
        last = -1;
      }
      const p = storiesProgress(window.scrollY, end);
      if (p === last) return;
      last = p;
      // the row sinks at 40% of the page's speed, so the post rises over it
      row.style.transform = p <= 0 || reduce ? "" : `translate3d(0, ${(p * end * 0.4).toFixed(1)}px, 0)`;
      for (const b of bubbles) {
        const q = ease(bubbleFold(p, b.across));
        b.el.style.opacity = q > 0 ? (1 - q).toFixed(3) : "";
        b.el.style.transform = q > 0 && !reduce ? `translate3d(0, ${(-10 * q).toFixed(1)}px, 0) scale(${(1 - 0.22 * q).toFixed(3)})` : "";
        b.el.style.transformOrigin = q > 0 ? "50% 0%" : "";
      }
      if (card) {
        const r = `${(FIRST_POST_RADIUS * (1 - ease(p))).toFixed(1)}px`;
        card.style.borderTopLeftRadius = r;
        card.style.borderTopRightRadius = r;
      }
      // under the stories its picture sits right under them, not a bar's height lower (that room is the
      // bar's once it's up), so a picture shown whole shows whole above the tab bar; it eases down to its
      // place as the post comes up (styles.css, --first-under: 1 under the stories, 0 up). Up to within a
      // hair (a snapped scroll lands a fraction of a pixel short), it's up: the moving layer goes, never
      // left behind on a post at rest
      const u = reduce ? 0 : 1 - ease(p);
      if (u >= FIRST_UNDER_MIN) {
        first.style.setProperty("--first-under", u.toFixed(3));
        first.setAttribute("data-first-under", "");
      } else {
        first.style.removeProperty("--first-under");
        first.removeAttribute("data-first-under");
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const onScroll = () => {
      // further down the feed with the stories already folded: nothing to do
      if (last === 1 && window.scrollY >= end) return;
      schedule();
    };
    const remeasure = () => {
      dirty = true;
      schedule();
    };
    apply();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", remeasure);
    // the stories arriving (or one more) change the row and where the post comes up; a sideways scroll moves the wave
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(remeasure) : null;
    ro?.observe(top);
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(remeasure) : null;
    mo?.observe(row, { childList: true, subtree: true });
    row.addEventListener("scroll", remeasure, { passive: true, capture: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", remeasure);
      row.removeEventListener("scroll", remeasure, { capture: true });
      ro?.disconnect();
      mo?.disconnect();
      row.style.transform = "";
      clear(bubbles.map((b) => b.el));
      if (card) {
        card.style.borderTopLeftRadius = "";
        card.style.borderTopRightRadius = "";
      }
      first.style.removeProperty("--first-under");
      first.removeAttribute("data-first-under");
    };
  }, [pager, rail, fold, firstKey]);
}

/** A feed moment's screen (all caught up, people to follow…): clear of Crew's bar above and the tab bar below. */
const SCREEN_ROOM = { paddingTop: "var(--feed-bar-room)", paddingBottom: "var(--bottom-nav-clearance)" } as const;

/**
 * One post on its own screen, exactly as the feed shows it (Nov 26 2026: Activity's "liked your Belt Squat PR"
 * opened the old workout page, a different layout of the same post). The feed's own screen (PostRow
 * layout="page": the post filling it, its slides, ❤️ 💬 🔁 ✈️ 🔖 down the right, its sheet for the words,
 * comments and every set), on the slide it was opened for (post-open.ts: that set's clip) with its comments up
 * when asked. It paints at once from a list already on the phone while the post itself is read.
 */
function PostScreen({
  open,
  unit,
  viewerIsStaff,
  sheetOpen,
  onPost,
  onOpen,
  onOpenComments,
  onOpenCaption,
  onOpenWorkout,
  onOpenAuthor,
}: {
  open: PostOpen;
  unit: "kg" | "lb";
  viewerIsStaff: boolean;
  sheetOpen: boolean;
  /** The post as its screen has it now (the sheet reads the same one). */
  onPost: (p: CommunityPost | null) => void;
  onOpen: (p: CommunityPost) => void;
  onOpenComments: (p: CommunityPost) => void;
  onOpenCaption: (p: CommunityPost) => void;
  onOpenWorkout: (p: CommunityPost) => void;
  onOpenAuthor: (a: CommunityAuthor) => void;
}) {
  const qc = useQueryClient();
  const [placeholder] = useState(() => cachedListPost(qc, open.id));
  const { data, isPending, isError, refetch } = usePostDetail(open.id, { placeholder });
  const post = (data ?? null) as CommunityPost | null;
  const { data: urls } = usePostMediaUrls(post ? [post] : []);
  const thumb = post ? urls?.[post.media_thumb_path ?? (post.media_type === "image" ? post.media_path ?? "" : "")] ?? null : null;
  // the slide it opens on, set where its carousel looks before the carousel mounts (carousel-places.ts):
  // a notice about one set ("Belt Squat PR") on that set's clip, anything else on its first
  const placed = useRef(false);
  if (post && !placed.current) {
    placed.current = true;
    rememberCarouselPlace(`page:${post.id}`, isAutoPost(post) ? 0 : slideForExercise(postSlides(post), post.film, open.exercise));
  }
  useEffect(() => {
    onPost(post);
  }, [post, onPost]);
  useEffect(() => () => onPost(null), [onPost]);
  // a comment or a reply: the comments up over it, once it's there
  const askedComments = useRef(false);
  useEffect(() => {
    if (!post || open.sheet !== "comments" || askedComments.current) return;
    askedComments.current = true;
    onOpenComments(post);
  }, [post, open.sheet, onOpenComments]);
  // its screen right under the status bar, where the feed snaps one (the bar's room above it is the page's own)
  const pageRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const put = () => pageRef.current?.scrollIntoView({ block: "start" });
    put();
    // again once the window snaps and the screen's measured height is in (the feed's paging comes on with it)
    const raf = requestAnimationFrame(put);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="dark bg-black text-foreground" data-post-screen>
      <div ref={pageRef} data-post-id={open.id} className="feed-page">
        {post ? (
          <PostRow
            post={post}
            thumbUrl={thumb}
            unit={unit}
            viewerIsStaff={viewerIsStaff}
            onOpen={onOpen}
            onOpenComments={onOpenComments}
            onOpenCaption={onOpenCaption}
            onOpenWorkout={onOpenWorkout}
            sheetOpen={sheetOpen}
            onOpenAuthor={onOpenAuthor}
            layout="page"
          />
        ) : isPending ? (
          <div className="grid h-full place-items-center text-muted-foreground" role="status" aria-label="Opening the post" data-post-screen-loading>
            <ActivitySpinner size={28} />
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-8 text-center" style={SCREEN_ROOM} data-post-unavailable>
            <p className="text-[15px] text-muted-foreground">{isError ? "Couldn't open this post." : "This post isn't available any more."}</p>
            {isError && (
              <Button type="button" variant="outline" onClick={() => void refetch()}>
                Try again
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * One row owns its mutation so an optimistic reaction only re-renders that card.
 * Memoized with a stable onReact: the feed re-rendering (a page of posts
 * arriving, a sheet opening) never re-renders every post on it, only the ones
 * whose props changed (Nov 23 2026: an unmemoized row handed PostCard a new
 * function each render, so 45 mounted posts re-rendered together, up to 550 ms
 * on a throttled phone, while a finger was on the screen).
 */
const PostRow = memo(function PostRow(props: {
  post: CommunityPost;
  thumbUrl: string | null;
  unit: "kg" | "lb";
  viewerIsStaff: boolean;
  onOpen: (p: CommunityPost) => void;
  onOpenComments: (p: CommunityPost) => void;
  onOpenAuthor: (a: CommunityAuthor) => void;
  doubleTapHint?: boolean;
  onDoubleTap?: () => void;
  onTipDone?: () => void;
  openHint?: boolean;
  onRecapSeen?: () => void;
  onOpenReel?: (p: CommunityPost, path: string) => void;
  layout?: "card" | "page";
  onOpenCaption?: (p: CommunityPost) => void;
  sheetOpen?: boolean;
  pageFirst?: boolean;
  onOpenWorkout?: (p: CommunityPost) => void;
}) {
  const { mutate } = useReact(props.post, props.viewerIsStaff);
  const onReact = useCallback(
    (_p: CommunityPost, next: ReactionKey | null) => mutate(next, { onError: () => toast.error("Couldn't save that reaction") }),
    [mutate],
  );
  return <PostCard {...props} onReact={onReact} />;
});

/**
 * Following with nothing to show: following nobody, the way to people to follow;
 * else, while it loads, a spinner; a load that failed, Try again; else nothing
 * from them yet, and the way back to Crew.
 */
function FollowingEmpty({ nobody, looking, failed, onRetry, onFind, onCrew }: {
  nobody: boolean;
  looking: boolean;
  failed: boolean;
  onRetry: () => void;
  onFind: () => void;
  onCrew: () => void;
}) {
  if (nobody)
    return (
      <EmptyNote
        title="Follow people to fill this feed"
        body="Their posts, and what they repost, show up here. Crew is everyone."
        action={<Button type="button" className="w-full" onClick={onFind} data-following-find>Find people to follow</Button>}
      />
    );
  if (failed)
    return (
      <EmptyNote
        title="Couldn't load Following"
        body="Check your connection and try again. Everyone's posts are on Crew."
        action={<Button type="button" variant="outline" className="w-full" onClick={onRetry} data-following-retry>Try again</Button>}
      />
    );
  if (looking)
    return (
      <div className="grid place-items-center py-16 text-muted-foreground" role="status" aria-label="Looking for posts from people you follow" data-following-looking>
        <ActivitySpinner size={28} />
      </div>
    );
  return (
    <EmptyNote
      title="Nothing yet from people you follow"
      body="Their posts land here as they share. Everyone's on Crew."
      action={<Button type="button" variant="outline" className="w-full" onClick={onCrew} data-following-crew>Back to Crew</Button>}
    />
  );
}

function EmptyNote({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="rounded-3xl border border-dashed border-border bg-card/50 px-6 py-12 text-center">
      <Dumbbell className="mx-auto h-8 w-8 text-muted-foreground/60" />
      <div className="mt-3 text-sm font-bold">{title}</div>
      <p className="mx-auto mt-1 max-w-[32ch] text-[13px] leading-snug text-muted-foreground">{body}</p>
      {action ? <div className="mx-auto mt-5 max-w-[300px]">{action}</div> : null}
    </div>
  );
}

/** While a tab's body (Rankings, Activity) is still on its way: its first rows' shape. */
function RankingsFallback() {
  return (
    <div className="space-y-3 px-4 pt-4" aria-hidden>
      <Skeleton className="h-10 w-full rounded-xl" />
      <Skeleton className="h-28 w-full rounded-2xl" />
      <Skeleton className="h-16 w-full rounded-2xl" />
      <Skeleton className="h-16 w-full rounded-2xl" />
    </div>
  );
}
