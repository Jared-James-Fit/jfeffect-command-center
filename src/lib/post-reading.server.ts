import { createHash, createHmac } from "node:crypto";
import { supabaseAdmin as admin } from "@/integrations/supabase/client.server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import type { CommunityPost } from "./community";
import { readingEvents, readingSubject, type ReadingFormat, type ReadingPost } from "./post-reading";

import { deckOf } from "./post-decks";
import { linkSigningKey } from "@/lib/link-signing-key.server";

const SUBJECT = "crew_post_reading";

function isAnime(visual?: { concept: unknown; review: unknown; picture: unknown } | null) {
  const review = visual?.review as { medium?: string } | null;
  const look = (visual?.concept as { look?: string } | null)?.look;
  const path = (visual?.picture as { path?: string } | null)?.path;
  return typeof path === "string" && path.includes("/post-pictures/") &&
    (review?.medium === "anime" || (!review?.medium && typeof look === "string" && /^anime_v\d+$/.test(look)));
}

type PublishedImage = { id: string; media_path: string | null; series_data: unknown };
type ReadingImage = { day: string | null; picture: unknown };

function insightTestId(post: PublishedImage) {
  const id = (post.series_data as { insight_test_id?: unknown } | null)?.insight_test_id;
  return typeof id === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

/** An Insight published directly from a reviewed test has no scheduled-day row. */
async function testedImages(posts: PublishedImage[]): Promise<Map<string, ReadingImage>> {
  const images = new Map<string, ReadingImage>();
  const ids = [...new Set(posts.map(insightTestId).filter((id): id is string => !!id))];
  if (!ids.length) return images;
  const tests = await admin.from("community_daily_visual_tests").select("id,data").in("id", ids);
  if (tests.error) throw new Error("Post format unavailable");
  const byId = new Map(tests.data.map((row) => [row.id, row.data as { picture?: string; passed?: boolean; medium?: string }]));
  for (const post of posts) {
    const test = byId.get(insightTestId(post) ?? "");
    if (test?.passed === true && test.medium === "anime" && post.media_path && test.picture === post.media_path)
      images.set(post.id, { day: null, picture: { path: post.media_path } });
  }
  return images;
}

/** Editing the lesson, caption or artwork starts a fresh comparison for that post. */
function readingRevision(post: CommunityPost, picture?: unknown) {
  const content = post.series === "lesson" ? deckOf(post)?.slides : (picture as { path?: string } | null)?.path;
  return createHash("sha256").update(JSON.stringify([content, post.caption])).digest("hex").slice(0, 24);
}

export async function savePostReading(userDb: SupabaseClient<Database>, userId: string, postId: string, events: string[]) {
  // Use the caller's normal post read. It checks community access, audience and blocks.
  const [visible, canonical] = await Promise.all([
    userDb.rpc("community_post", { _post_id: postId }),
    userDb.rpc("community_main_account", { _user_id: userId }),
  ]);
  if (visible.error || canonical.error) throw new Error("Reading could not be recorded");
  const post = visible.data as unknown as CommunityPost | null;
  if (!post || post.is_mine || post.archived_at || !canonical.data ||
      (post.series !== "lesson" && post.series !== "daily_visual")) return;

  // Linked staff/personal logins are the same reader, including a coach testing as a client.
  const linked = await admin.from("community_profiles").select("user_id").eq("same_person_as", canonical.data);
  if (linked.error) throw new Error("Reader account unavailable");
  const people = [userId, canonical.data, ...linked.data.map((p) => p.user_id)];
  const staff = await admin.from("user_roles").select("user_id").in("user_id", people).in("role", ["admin", "coach", "finance", "media_manager"]).limit(1);
  if (staff.error) throw new Error("Reader account unavailable");
  if (staff.data.length) return;

  const visual = post.series === "daily_visual"
    ? await admin.from("community_daily_visuals").select("concept, review, picture").eq("post_id", postId).maybeSingle()
    : null;
  if (visual?.error) throw new Error("Post format unavailable");
  let image: { picture: unknown } | null = isAnime(visual?.data) && visual?.data ? { picture: visual.data.picture } : null;
  if (post.series === "daily_visual" && !visual?.data) {
    // community_post intentionally returns only public-facing fields. Read the saved source
    // marker only after confirming this account can open this exact post.
    const stored = await admin.from("community_posts").select("id,media_path,series_data").eq("id", postId).maybeSingle();
    if (stored.error) throw new Error("Post format unavailable");
    const tested = stored.data ? (await testedImages([stored.data])).get(postId) : null;
    if (tested) image = tested;
  }
  const subject = readingSubject(post, !!image);
  if (!subject) return;
  const marks = readingEvents(subject.format, subject.slides, events);
  if (!marks.length) return;

  // The id is scoped to one post AND milestone. Nothing identifies a person across rows.
  // The unique key makes duplicate devices, replays and concurrent retries harmless.
  const secret = linkSigningKey();
  if (!secret) throw new Error("Reading metrics unavailable");
  const revision = readingRevision(post, image?.picture);
  const rows = marks.map((kind) => {
    const h = createHmac("sha256", secret).update([SUBJECT, postId, revision, kind, canonical.data].join("|")).digest("hex");
    const id = [h.slice(0,8), h.slice(8,12), h.slice(12,16), h.slice(16,20), h.slice(20,32)].join("-");
    return { id, kind, subject_type: SUBJECT, subject_id: postId, summary: "Crew post reading", metadata: { revision } };
  });
  const write = await admin.from("media_activity_events").upsert(rows, { onConflict: "id", ignoreDuplicates: true });
  if (write.error) throw new Error("Reading could not be recorded");
}

/** Recent measured posts only. No actor, account identifiers or raw event IDs leave the server. */
export async function loadPostReadingCohort(format?: ReadingFormat): Promise<ReadingPost[]> {
  const since = new Date(Date.now() - 56 * 86_400_000).toISOString();
  const [posts, visuals] = await Promise.all([
    admin.from("community_posts").select("id,series,series_data,caption,created_at,media_path")
      .in("series", ["lesson", "daily_visual"]).is("archived_at", null).gte("created_at", since).order("created_at", { ascending: false }),
    admin.from("community_daily_visuals").select("post_id,day,concept,review,picture")
      .gte("day", since.slice(0, 10)).not("post_id", "is", null),
  ]);
  if (posts.error || visuals.error) throw new Error("Could not load reading results");
  const images = new Map<string, ReadingImage>();
  const scheduled = new Set(visuals.data.map((v) => v.post_id));
  for (const v of visuals.data) if (v.post_id && isAnime(v)) images.set(v.post_id, v);
  const pilots = posts.data.filter((p) => p.series === "daily_visual" && !scheduled.has(p.id));
  for (const [id, image] of await testedImages(pilots)) images.set(id, image);
  const cohort = new Map<string, ReadingPost>();
  const revisions = new Map<string, string>();
  for (const post of posts.data) {
    const subject = readingSubject(post as unknown as CommunityPost, images.has(post.id));
    if (!subject || (format && subject.format !== format)) continue;
    const visual = images.get(post.id);
    revisions.set(post.id, readingRevision(post as unknown as CommunityPost, visual?.picture));
    cohort.set(post.id, {
      post_id: post.id, format: subject.format, created_at: post.created_at, title: subject.title,
      insight_day: visual?.day ?? null, slide_count: subject.slides, viewers: 0, second_slide: 0,
      finished: 0, slide_reach: Array(subject.slides).fill(0), caption_offered: 0, caption_opens: 0,
    });
  }
  if (!cohort.size) return [];
  // Stable paging covers cohorts larger than PostgREST's row limit.
  const ids = [...cohort.keys()];
  let after: string | null = null;
  for (;;) {
    let query = admin.from("media_activity_events").select("id,subject_id,kind,metadata")
      .eq("subject_type", SUBJECT).gte("created_at", since).in("subject_id", ids).order("id").limit(500);
    if (after) query = query.gt("id", after);
    const page = await query;
    if (page.error) throw new Error("Could not load reading results");
    for (const mark of page.data) {
      const p = cohort.get(mark.subject_id ?? "");
      if (!p || (mark.metadata as { revision?: string } | null)?.revision !== revisions.get(p.post_id)) continue;
      if (mark.kind === "view") p.viewers++;
      else if (mark.kind === "opened") p.caption_opens++;
      else if (mark.kind === "offered") p.caption_offered++;
      else if (mark.kind.startsWith("slide-")) {
        const i = Number(mark.kind.slice(6)) - 1;
        if (Number.isInteger(i) && i >= 0 && i < p.slide_count) p.slide_reach[i]++;
      }
    }
    if (page.data.length < 500) break;
    after = page.data[page.data.length - 1].id;
  }
  const measured = [...cohort.values()].filter((p) => p.viewers);
  for (const p of measured) {
    p.second_slide = p.slide_reach[1] ?? 0;
    p.finished = p.format === "bodybuilding" ? p.slide_reach[p.slide_count - 1] : 0;
  }
  return measured;
}
