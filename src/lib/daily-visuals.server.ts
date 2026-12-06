import { loadReadingBrief } from "./post-reading-feedback.server";
/**
 * Athlete Insights' background maker (series `daily_visual`, once "daily
 * pictures"; the daily-visuals-tick hook, woken by
 * pg_cron or by the coach when a day is queued: `regen` = full / caption /
 * picture; see 20270125090000_daily_pictures_rebuild.sql).
 *
 * A post is made concept first, in steps, each in its own run so none
 * outlives the hook (a run does a second step only while it's young, and
 * wakes the next run itself when there's more):
 *
 *   1. concept: what's worked (community_daily_visual_stats →
 *      learnDailyVisuals → pickChoices: styles, caption forms and topics not
 *      used in the last few days, best first), the days around it and the
 *      captions the coach threw out → the concept and caption, held to
 *      captionProblems (plain words, his voice, no slogans, nothing close to a
 *      recent post) with up to 3 tries; kept on the side in `candidate`.
 *   2. picture: the image model (picturePrompt: a bright 2D frame in JF
 *      Effect's house style, planned from the post's read, of the lesson, the
 *      treatment, shot, light, palette, place and people, the equipment,
 *      anatomy and technique right, no readable words) and then the review
 *      that looks at the picture with the caption (reviewVerdict: the house
 *      style, mature, bright with a neutral white balance, realistic bodies,
 *      clean linework, readable on a phone, no defects, every score at its
 *      bar, `teaches` and `technique` included). A caption the reviewer marks down gets one rewrite against
 *      the same picture. A picture that fails is made again with the fix (2 a
 *      concept), then a new concept (3 at most).
 *   3. it passes → community_daily_visual_apply puts it live in one step
 *      (the version before kept; a posted day's post updated in place). It
 *      can't be made → the original stays and the reason goes on the day (a
 *      new day with nothing yet takes its best try when nothing's wrong with
 *      the picture itself, and that one is held for the coach's OK:
 *      community_daily_visual_post never posts a day that didn't fully pass
 *      until he approves it).
 *
 * The models are OpenAI's (text, vision and images).
 */
import {
  CAPTION_FIX_PROMPT,
  CONCEPT_PROMPT,
  DAILY_ART_KEYS,
  DAILY_CAST_KEYS,
  DAILY_FORMAT_KEYS,
  DAILY_PILLAR_KEYS,
  DAILY_STYLE_KEYS,
  DAILY_THEME_KEYS,
  DAILY_TOPICS,
  DAILY_TOPIC_KEYS,
  EDITOR_FLAGS,
  EDITOR_PROMPT,
  EDITOR_SCORES,
  FILM_LOOK_VERSION,
  houseRendering,
  REVIEW_BARS,
  REVIEW_PROMPT,
  captionFixPrompt,
  captionProblems,
  conceptPrompt,
  crowdForDay,
  editorPrompt,
  editorScore,
  editorVerdict,
  endsWithQuestion,
  learnDailyVisuals,
  learningsText,
  parseCaption,
  parseConcept,
  parseEditor,
  parseReview,
  pickChoices,
  picturePrompt,
  pillarOf,
  reviewPrompt,
  reviewScore,
  relevanceOf,
  reviewVerdict,
  tidyCaption,
  typographyProblems,
  visualRepeat,
  propRepeat,
  type DailyAudience,
  type DailyConcept,
  type DailyArt,
  type DailyCast,
  type DailyCrowd,
  type DailyFormat,
  type DailyLearnings,
  type DailyPillar,
  type DailyStyle,
  type DailySetting,
  type DailyTheme,
  type DailyTopic,
  type EditorReview,
  type Recent,
  type Review,
  type VisualStat,
} from "@/lib/daily-visuals";
import { bodybuildingBrief, bodybuildingCaptionIssue, saturdayExercise } from "@/lib/bodybuilding-insight";
import { generatePictureWithRefs, storePicture, type Made, type RefImage } from "@/lib/post-pictures.server";

type Admin = any;
type Entry = { path: string; type: string; width: number; height: number };

export type Candidate = {
  /** Which concept this is (1…MAX_ROUNDS). */
  round: number;
  /** Pictures tried for this concept. */
  pictures: number;
  concept?: DailyConcept;
  caption?: string;
  bodybuildingExercise?: string;
  /** A picture-only remake: the caption is the day's own. */
  keepCaption?: boolean;
  /** A words-only remake: the picture is the day's own. */
  keepPicture?: boolean;
  /** The last review's fix for the picture. */
  fix?: string | null;
  model?: string;
  learned?: Record<string, unknown>;
  /** What failed last, for the coach. */
  issues?: string[];
  /** The editor's read of the caption (its scores, why, and whether it cleared every bar). */
  editor?: { passed: boolean; score: number; scores: Record<string, number>; why: string; drafts: number } | null;
  /** A new day's best try so far (a picture with nothing wrong in it), used if nothing passes. */
  best?: { entry: Entry; provider: string; caption: string; concept: DailyConcept; review: Review; score: number } | null;
};

export type DailyRow = {
  id: string;
  day: string;
  theme: DailyTheme;
  audience: DailyAudience;
  faith: boolean;
  style: string | null;
  format: string | null;
  topic: string | null;
  ai_line: string | null;
  coach_line: string | null;
  shot: string | null;
  concept: (Partial<DailyConcept> & Record<string, unknown>) | null;
  verse_ref: string | null;
  verse_text: string | null;
  picture: (Entry & Record<string, unknown>) | null;
  picture_provider: string | null;
  status: "planned" | "ready" | "posted" | "skipped" | "failed";
  attempts: number;
  updated_at: string;
  regen: "full" | "caption" | "picture" | null;
  approved_at?: string | null;
  regen_style: DailyStyle | null;
  regen_reason: string | null;
  candidate: Candidate | null;
  post_id: string | null;
};

const COLS =
  "id, day, theme, audience, faith, style, format, topic, ai_line, coach_line, shot, concept, verse_ref, verse_text, picture, picture_provider, status, attempts, updated_at, regen, regen_style, regen_reason, candidate, post_id, approved_at";
/** Errors in a row (no answer, a crash) before a day gives up and keeps what it has. */
const MAX_ERRORS = 4;
const RETRY_AFTER_MS = 20 * 60 * 1000;
/** Concepts tried before a remake gives up. */
const MAX_ROUNDS = 3;
const PICTURES_PER_CONCEPT = 2;
/** Below this the picture is too soft for a phone's 4:5 feed. */
const MIN_SIDE = 900;
/** Posts are made a week ahead, so the coach can read and edit each one any time before it goes out (Nov 8 2026). */
export const AHEAD_DAYS = 7;
const BACK_DAYS = 45;
/** Days planned ahead: two weeks of placeholders on the coach's card, each made once it's within AHEAD_DAYS. */
export const PLAN_DAYS = 14;
/** A run starts another step only this young (the hook allows 5 minutes). */
const SECOND_STEP_BEFORE_MS = 60_000;
const LEARNED_KEY = "daily_visuals_learned";
const STATUS_KEY = "daily_visuals_status";
const BUCKET = "community-media";

const tz = "America/Winnipeg";
export function localDay(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysApart = (a: string, b: string) => Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000;
const lineOf = (r: { coach_line: string | null; ai_line: string | null }) => (r.coach_line?.trim() || r.ai_line?.trim() || "").trim();
const hasLive = (r: DailyRow) => !!r.picture?.path && !!lineOf(r);

/** Days not out yet first (soonest first: they post first), then the ones already out (latest first). */
export function workOrder<T extends { day: string; status?: string }>(rows: T[], today: string): T[] {
  const ahead = rows.filter((r) => r.status !== "posted" && r.day >= today).sort((a, b) => a.day.localeCompare(b.day));
  const rest = rows.filter((r) => !ahead.includes(r)).sort((a, b) => b.day.localeCompare(a.day));
  return [...ahead, ...rest];
}

export const isDue = (r: Pick<DailyRow, "regen" | "status" | "attempts" | "updated_at">, now: number) =>
  !!r.regen && r.status !== "skipped" && (r.attempts === 0 || now - Date.parse(r.updated_at) > RETRY_AFTER_MS);

/* ------------------------------------------------------------------ */
/*  The models                                                         */
/* ------------------------------------------------------------------ */

const OPENAI_TEXT_MODELS = ["gpt-5.1", "gpt-5", "gpt-4.1", "gpt-4o"];
let openAiTextModel: string | null = null;

type Maker = {
  provider: "openai";
  /** A JSON answer, optionally looking at a picture (a data URL). */
  json: (system: string, prompt: string, o?: { images?: string[]; effort?: "low" | "medium" }) => Promise<{ text: string; model: string }>;
  /** A picture from the prompt, matching the style references when there are any (OpenAI only). */
  picture: (prompt: string, refs: RefImage[], referencePrompt: string) => Promise<Made>;
};

async function errorText(res: Response, who: string): Promise<string> {
  try {
    const j = await res.json();
    const m = j?.error?.message ?? j?.message;
    return m ? `${who}: ${String(m).slice(0, 200)}` : `${who} said no (${res.status})`;
  } catch {
    return `${who} said no (${res.status})`;
  }
}

function userContent(prompt: string, images?: string[]) {
  return images?.length ? [{ type: "text", text: prompt }, ...images.map((url) => ({ type: "image_url", image_url: { url, detail: "high" } }))] : prompt;
}

async function openAiJson(key: string, system: string, prompt: string, o: { images?: string[]; effort?: "low" | "medium" } = {}) {
  const models = process.env.OPENAI_TEXT_MODEL ? [process.env.OPENAI_TEXT_MODEL] : openAiTextModel ? [openAiTextModel] : OPENAI_TEXT_MODELS;
  const { assertProviderUp, recordAiCall, usageOf } = await import("@/lib/ai/ai-health.server");
  // while OpenAI is down nothing is sent (the day waits, ai-errors' provider failure)
  await assertProviderUp("openai");
  let last = "OpenAI didn't answer";
  for (const model of models) {
    const reasoning = /^(gpt-5|o\d)/.test(model);
    const t0 = Date.now();
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: userContent(prompt, o.images) },
        ],
        response_format: { type: "json_object" },
        ...(reasoning ? { reasoning_effort: o.effort ?? "medium" } : { temperature: 0.9 }),
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      last = await errorText(res, `OpenAI ${model}`);
      await recordAiCall({ model: `openai:${model}`, task: "daily_visual", ok: false, error: `${res.status} ${last}`, ms: Date.now() - t0 });
      // a model this key doesn't have (or doesn't take these options) is worth trying the next
      if (res.status === 404 || (res.status === 400 && /model|reasoning|temperature|does not exist|unsupported/i.test(last))) continue;
      throw new Error(last);
    }
    const j = await res.json();
    await recordAiCall({ model: `openai:${model}`, task: "daily_visual", ok: true, usage: usageOf(j), ms: Date.now() - t0 });
    const text = j?.choices?.[0]?.message?.content;
    if (typeof text === "string" && text.trim()) {
      openAiTextModel = model;
      return { text, model: `openai:${model}` };
    }
    last = `OpenAI ${model} answered with nothing`;
  }
  throw new Error(last);
}

export function makerFor(env: Record<string, string | undefined> = process.env): Maker | { blocked: string } {
  const openai = env.OPENAI_API_KEY;
  if (!openai) return { blocked: "No OpenAI key (OPENAI_API_KEY) is set up for Athlete Insights." };
  return {
    provider: "openai",
    json: (s, p, o) => openAiJson(openai, s, p, o),
    picture: (prompt, refs, referencePrompt) => generatePictureWithRefs(prompt, refs, referencePrompt),
  };
}

/* ------------------------------------------------------------------ */
/*  Reading and writing                                                */
/* ------------------------------------------------------------------ */

async function saveSetting(admin: Admin, key: string, value: unknown) {
  const text = JSON.stringify(value);
  const { data } = await admin.from("app_settings").update({ value: text, updated_at: new Date().toISOString() }).eq("key", key).select("id");
  if (!data?.length) await admin.from("app_settings").insert({ key, value: text });
}

/** Takes a row for this step (nobody touched it since it was read), counting the try. */
async function claim(admin: Admin, r: DailyRow): Promise<DailyRow | null> {
  const { data } = await admin
    .from("community_daily_visuals")
    .update({ attempts: r.attempts + 1, updated_at: new Date().toISOString() })
    .eq("id", r.id)
    .eq("updated_at", r.updated_at)
    .not("regen", "is", null)
    .select(COLS)
    .maybeSingle();
  return (data as DailyRow) ?? null;
}

/** The step's work saved on the side; a step that worked starts the error count again. */
async function saveCandidate(admin: Admin, r: DailyRow, c: Candidate) {
  const { error } = await admin
    .from("community_daily_visuals")
    .update({ candidate: c, attempts: 0, error: null, updated_at: new Date().toISOString() })
    .eq("id", r.id)
    .eq("updated_at", r.updated_at);
  if (error) throw new Error(error.message);
}

async function removeFile(admin: Admin, path: string | undefined | null) {
  if (path && path.includes("/post-pictures/")) await admin.storage.from(BUCKET).remove([path]);
}

/** The remake stops: a new day takes its best try if it has one, else what was there stays (or it's marked failed). */
async function giveUp(admin: Admin, r: DailyRow, reason: string): Promise<string> {
  const best = r.candidate?.best;
  if (best && !hasLive(r) && !bodybuildingCaptionIssue(saturdayExercise(r), best.caption) &&
      !reviewVerdict(best.review, best.concept.typography, best.concept.visual).image.length &&
      ["natural", "none"].includes(best.review.women)) {
    const applied = await applyMade(admin, r, best.concept, best.caption, best.entry, best.provider, best.review, r.candidate!, { passed: false, why: reason });
    return applied ? "used its best try" : "the day changed during review";
  }
  await removeFile(admin, best?.entry.path);
  const kept = hasLive(r);
  await admin
    .from("community_daily_visuals")
    .update({
      regen: null,
      regen_style: null,
      regen_reason: null,
      candidate: null,
      attempts: 0,
      error: (kept ? `Kept what was there: ${reason}` : `Couldn't make it: ${reason}`).slice(0, 500),
      status: kept || r.status === "posted" ? r.status : "failed",
      updated_at: new Date().toISOString(),
    })
    .eq("id", r.id)
    .eq("updated_at", r.updated_at);
  return kept ? "kept the original" : "failed";
}

async function fail(admin: Admin, r: DailyRow, error: string): Promise<string> {
  const { isProviderFailureText } = await import("@/lib/ai/ai-errors");
  if (isProviderFailureText(error)) {
    // OpenAI is down (credits, the key, an outage): the day waits without using a try, and is
    // made once it answers again; never given up on, never its best try for the provider's fault
    await admin
      .from("community_daily_visuals")
      .update({ attempts: Math.max(0, r.attempts - 1), error: `Waiting for AI: ${error}`.slice(0, 500), updated_at: new Date().toISOString() })
      .eq("id", r.id)
      .eq("updated_at", r.updated_at);
    return "waiting for AI";
  }
  if (r.attempts >= MAX_ERRORS) return giveUp(admin, r, error);
  await admin
    .from("community_daily_visuals")
    .update({ error: error.slice(0, 500), updated_at: new Date().toISOString() })
    .eq("id", r.id)
    .eq("updated_at", r.updated_at);
  return "will try again";
}

type Around = {
  day: string;
  ai_line: string | null;
  coach_line: string | null;
  style: string | null;
  format: string | null;
  topic: string | null;
  concept: { light?: string; pillar?: string; mood?: string; typography?: string; visual?: string; setting?: string; cast?: string; palette?: string; rendering?: string } | null;
};

/** The days around it (3 weeks back, a week ahead), nearest last, and the captions the coach threw out. */
/** The crew's first names, once per run: a daily post names nobody (their names show on their own posts). */
let crewNames: string[] | null = null;
async function loadCrewNames(admin: Admin): Promise<string[]> {
  if (crewNames) return crewNames;
  const { data } = await admin.from("clients").select("first_name").not("first_name", "is", null).limit(2000);
  crewNames = [...new Set(((data ?? []) as { first_name: string | null }[]).map((c) => (c.first_name ?? "").trim().split(/\s+/)[0]?.toLowerCase()).filter((n) => n && n.length >= 3))];
  return crewNames;
}

async function context(admin: Admin, r: DailyRow) {
  const names = await loadCrewNames(admin).catch(() => [] as string[]);
  const [{ data: around }, { data: rejected }, { data: own }] = await Promise.all([
    admin
      .from("community_daily_visuals")
      .select("day, ai_line, coach_line, style, format, topic, concept")
      .neq("id", r.id)
      .gte("day", addDays(r.day, -21))
      .lte("day", addDays(r.day, 7)),
    admin.from("community_daily_visual_versions").select("ai_line, coach_line").eq("reason", "rejected").order("created_at", { ascending: false }).limit(8),
    admin.from("community_daily_visual_versions").select("ai_line, coach_line").eq("visual_id", r.id),
  ]);
  const days = ((around ?? []) as Around[]).sort((a, b) => daysApart(b.day, r.day) - daysApart(a.day, r.day));
  const recent: Recent[] = days.map((d) => ({
    day: d.day,
    style: d.style,
    light: d.concept?.light ?? null,
    format: d.format,
    topic: d.topic,
    pillar: pillarOf({ pillar: d.concept?.pillar, topic: d.topic }),
    mood: d.concept?.mood ?? null,
    caption: lineOf(d),
    visual: d.concept?.visual ?? null,
    setting: d.concept?.setting ?? null,
    cast: d.concept?.cast ?? null,
    palette: d.concept?.palette ?? null,
    rendering: d.concept?.rendering ?? null,
  }));
  // the two posts before this one both ended on a question: this one doesn't
  const lastTwo = days.filter((d) => d.day < r.day).sort((a, b) => a.day.localeCompare(b.day)).slice(-2);
  const before = lastTwo.map(lineOf);
  const thrownOut = ((rejected ?? []) as { ai_line: string | null; coach_line: string | null }[]).map(lineOf).filter(Boolean);
  // a remake must not come back as the one it replaces (or any earlier one of this day)
  const mine = [lineOf(r), ...((own ?? []) as { ai_line: string | null; coach_line: string | null }[]).map(lineOf)].filter(Boolean);
  return {
    recent,
    names,
    asked: before.length === 2 && before.every((l) => l && endsWithQuestion(l)),
    // words in a picture at most every third day: they're the joke or the point, never a habit
    noWords: lastTwo.some((d) => !!d.concept?.typography?.trim()),
    near: days.filter((d) => daysApart(d.day, r.day) <= 3).map(lineOf).filter(Boolean),
    compareTo: [...days.map(lineOf).filter(Boolean), ...thrownOut, ...(r.regen === "picture" ? [] : mine)],
    rejected: thrownOut,
  };
}

async function bytesOf(admin: Admin, path: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const { data, error } = await admin.storage.from(BUCKET).download(path);
  if (error || !data) throw new Error(`Couldn't read the picture: ${error?.message ?? "missing"}`);
  const mime = /\.jpe?g$/i.test(path) ? "image/jpeg" : /\.webp$/i.test(path) ? "image/webp" : "image/png";
  return { bytes: new Uint8Array(await data.arrayBuffer()), mime };
}

function dataUrl(bytes: Uint8Array, mime: string): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(s)}`;
}

/* ------------------------------------------------------------------ */
/*  Step 1: the concept and the caption                                */
/* ------------------------------------------------------------------ */

/** The concept and caption for a day (or a test), checked, not saved. */
type Force = {
  pillar?: DailyPillar | null;
  topic?: DailyTopic | null;
  format?: DailyFormat | null;
  art?: DailyArt | null;
  crowd?: DailyCrowd | null;
  /** A test of one kind of person: who's in it, and whether the person it's about is a woman or a man. */
  cast?: DailyCast | null;
  lead?: "woman" | "man" | null;
};

/** Writer attempts per concept step (each one: a concept with three drafts, the hard checks, then the editor). */
const WRITER_TRIES = 3;
/** A brand-new day with nothing yet may take the editor's best near miss (no flag, nothing under 3) at this average. */
const NEAR_MISS_SCORE = 3.8;

async function planConcept(admin: Admin, r: DailyRow, maker: Maker, learned: DailyLearnings, c: Candidate, force: Force = {}): Promise<Candidate> {
  const keepCaption = r.regen === "picture" && !!lineOf(r);
  const keepPicture = r.regen === "caption" && !!r.picture?.path;
  const [ctx, readingBrief] = await Promise.all([
    context(admin, r),
    keepCaption ? null : loadReadingBrief("anime"),
  ]);
  const keptStyle = keepPicture ? ((DAILY_STYLE_KEYS as string[]).includes(r.style ?? "") ? (r.style as DailyStyle) : "medium_candid") : null;
  // a picture-only remake keeps the day's own pillar (its caption stays)
  const keptPillar = keepCaption ? pillarOf({ pillar: r.concept?.pillar as string | undefined, topic: r.topic }) : null;
  const bodybuilding = saturdayExercise(r);
  const pillar = force.pillar ?? (force.topic ? DAILY_TOPICS[force.topic].pillar : null) ?? keptPillar ?? (bodybuilding ? "hypertrophy" : null);
  // a kept caption from before today's categories is read for its angle (and so its category), never given one by rotation
  const classify = keepCaption && !pillar;
  const picked = pickChoices(learned, { day: r.day, recent: ctx.recent, style: keptStyle ?? r.regen_style, pillar });
  if (bodybuilding) picked.casts = picked.casts?.filter((cast) => ["physique", "newer_lifter", "everyday", "coach_athlete", "masters"].includes(cast));
  const choices = {
    ...picked,
    topics: force.topic ? [force.topic] : bodybuilding ? (["stable_exercises"] as DailyTopic[]) : classify ? DAILY_TOPIC_KEYS : picked.topics,
    settings: bodybuilding ? (["bodybuilding_gym"] as DailySetting[]) : picked.settings,
    formats: force.format ? [force.format] : classify ? DAILY_FORMAT_KEYS : picked.formats,
    casts: force.cast ? [force.cast] : picked.casts,
  };
  const crowd: DailyCrowd = force.crowd ?? crowdForDay(r.day);

  // his never-say lists, not his texting style: the feed reads like a social post, not a text
  const { loadCoachVoice } = await import("@/lib/coach-voice.functions");
  const voice = await loadCoachVoice(admin).catch(() => null);
  const neverSay = [...(voice?.banned ?? []), ...(voice?.edgy ?? [])].filter(Boolean);
  const keep = keepCaption
    ? { caption: lineOf(r) }
    : keepPicture
      ? { picture: (r.concept?.visual as string | undefined) || r.shot || "the picture already on the post", style: keptStyle ?? undefined }
      : null;
  const recentCaptions = [...ctx.recent].sort((a, b) => a.day.localeCompare(b.day)).map((x) => x.caption ?? "").filter(Boolean);

  let made: DailyConcept | null = null;
  let editor: Candidate["editor"] = null;
  let nearMiss: { concept: DailyConcept; editor: NonNullable<Candidate["editor"]> } | null = null;
  let model = "";
  let notes: string[] = [];
  for (let attempt = 0; attempt < WRITER_TRIES && !made; attempt++) {
    const t = await maker.json(
      bodybuilding ? CONCEPT_PROMPT + "\n\n" + bodybuildingBrief(bodybuilding) : CONCEPT_PROMPT,
      conceptPrompt({
        bodybuildingBrief: bodybuilding ? bodybuildingBrief(bodybuilding) : undefined,
        day: r.day,
        theme: r.theme,
        audience: r.audience,
        crowd,
        faith: r.faith,
        choices,
        learnings: [learningsText(learned), readingBrief].filter(Boolean).join(" "),
        best: learned.best.map((x) => x.line).filter(Boolean),
        worst: learned.worst.map((x) => x.line).filter(Boolean),
        recent: ctx.recent,
        rejected: ctx.rejected,
        neverSay,
        art: force.art ?? null,
        keep,
        editorNotes: attempt ? notes : undefined,
        noWords: ctx.noWords && !keepPicture,
        classify,
        lead: force.lead ?? null,
      }),
    );
    model = t.model;
    const parsed = parseConcept(t.text, { ...choices, art: force.art ?? null, crowd, classify, day: r.day });
    if (!parsed) {
      notes = ["the answer wasn't the JSON asked for"];
      continue;
    }
    if (bodybuilding && (!bodybuilding.exercise.test(parsed.visual) || parsed.read?.discipline.toLowerCase() !== "bodybuilding")) {
      notes = [bodybuildingBrief(bodybuilding)];
      continue;
    }
    const typography = keepPicture ? "" : parsed.typography;
    // the same visual concept as a recent post is a rerun, however the words differ
    const seenPicture = keepPicture ? null : visualRepeat(parsed.visual, ctx.recent.map((x) => x.visual));
    // a prop the last few pictures leaned on (a training log, a phone) again, when the post isn't about it
    const tiredProp = keepPicture ? null : propRepeat(parsed.visual, ctx.recent, r.day, keepCaption ? lineOf(r) : `${parsed.message} ${DAILY_TOPICS[parsed.topic]?.idea ?? ""}`);
    const typo = [
      ...typographyProblems(typography),
      ...(ctx.noWords && typography ? ["words in the picture again (a post just before had some): leave them out today"] : []),
      ...(seenPicture ? [seenPicture] : []),
      ...(tiredProp ? [tiredProp] : []),
    ];
    const style = keptStyle ?? parsed.style;
    if (keepCaption) {
      if (!typo.length) made = { ...parsed, style, typography, drafts: [lineOf(r)], caption: lineOf(r) };
      else notes = typo;
      continue;
    }
    // each draft is held to its own form (a one-liner's length, a list's lines)
    const base = { pillar: parsed.pillar, recent: ctx.compareTo, near: ctx.near, asked: ctx.asked, picture: typography, names: ctx.names };
    const checksFor = (form: DailyFormat) => ({ ...base, format: form });
    const drafts = parsed.drafts.map(tidyCaption);
    const forms = drafts.map((_, i) => parsed.draftForms[i] ?? parsed.format);
    const cleanDrafts = drafts.map((d, i) => ({ text: d, form: forms[i] })).filter((d) => !captionProblems(d.text, checksFor(d.form)).length);
    const passing = cleanDrafts.filter((d) => !bodybuildingCaptionIssue(bodybuilding, d.text));
    if (bodybuilding && cleanDrafts.length && !passing.length) {
      notes = [...new Set(cleanDrafts.map((d) => bodybuildingCaptionIssue(bodybuilding, d.text)!))];
      continue;
    }
    const ok = passing.map((d) => d.text);
    if (typo.length || !ok.length) {
      notes = [...typo, ...drafts.map((d, i) => `draft ${i + 1} (${forms[i]}): ${captionProblems(d, checksFor(forms[i])).join(", ")}`)].slice(0, 6);
      continue;
    }
    // the editor: scores the drafts that passed, picks one and polishes it
    const e = await maker.json(EDITOR_PROMPT, editorPrompt({ concept: parsed, audience: r.audience, drafts: ok, forms: passing.map((d) => d.form), recent: recentCaptions }), { effort: "low" });
    const ed: EditorReview | null = parseEditor(e.text, ok.length);
    if (!ed) {
      notes = ["the editor's answer wasn't readable"];
      continue;
    }
    const chosen = ok[ed.best];
    const format = passing[ed.best].form;
    const checks = checksFor(format);
    const polished = ed.polished ? tidyCaption(ed.polished) : "";
    // the polish only stands when it still passes and is still the same caption (an editor never rewrites the idea)
    const stillOnTopic = !bodybuildingCaptionIssue(bodybuilding, polished);
    const caption = stillOnTopic && polished && polished.length >= chosen.length * 0.5 && !captionProblems(polished, checks).length ? polished : chosen;
    const verdict = editorVerdict(ed, parsed.pillar);
    const pick = ed.drafts[ed.best];
    const read = { passed: verdict.pass, score: editorScore(pick), scores: pick.scores, why: ed.why || pick.note, drafts: ok.length };
    const concept = { ...parsed, format, style, typography, drafts, caption };
    if (verdict.pass) {
      made = concept;
      editor = read;
    } else {
      notes = verdict.issues;
      const clean = !EDITOR_FLAGS.some((f) => pick.flags[f]) && EDITOR_SCORES.every((k) => pick.scores[k] >= 3);
      if (clean && (!nearMiss || read.score > nearMiss.editor.score)) nearMiss = { concept, editor: read };
    }
  }
  // a brand-new day with nothing yet takes a clean near miss rather than no post at all
  if (!made && nearMiss && !hasLive(r) && nearMiss.editor.score >= NEAR_MISS_SCORE) {
    made = nearMiss.concept;
    editor = nearMiss.editor;
  }
  if (!made) throw new Error(`The captions didn't pass: ${notes.join("; ")}`);

  return {
    ...c,
    concept: made,
    bodybuildingExercise: bodybuilding?.name,
    caption: made.caption,
    keepCaption,
    keepPicture,
    model,
    fix: null,
    editor,
    learned: {
      posts: learned.posts,
      text: learningsText(learned),
      pillar: made.pillar,
      crowd,
      topics: choices.topics.slice(0, 3),
      formats: choices.formats.slice(0, 3),
      styles: choices.styles.slice(0, 4),
      lights: choices.lights.slice(0, 3),
    },
  };
}

async function conceptStep(admin: Admin, r: DailyRow, maker: Maker, learned: DailyLearnings, c: Candidate): Promise<string> {
  const next = await planConcept(admin, r, maker, learned, c);
  await saveCandidate(admin, r, next);
  return `concept ${c.round} (${next.concept!.pillar}, ${next.concept!.topic}, ${next.concept!.format}, ${next.concept!.style}, editor ${next.editor?.score ?? "-"})`;
}

/* ------------------------------------------------------------------ */
/*  Step 2: the picture, the review, and live                          */
/* ------------------------------------------------------------------ */

async function review(maker: Maker, r: DailyRow, concept: DailyConcept, caption: string, image: string, refs: string[] = []): Promise<Review> {
  const bodybuilding = saturdayExercise(r);
  const instructions = bodybuilding ? REVIEW_PROMPT + "\n\n" + bodybuildingBrief(bodybuilding) + " Identify the exercise visible in description. If the equipment or working position does not demonstrate the named exercise, score teaches at most 2." : REVIEW_PROMPT;
  const t = await maker.json(instructions, reviewPrompt({ caption, concept, audience: r.audience, references: refs.length }), { images: [...refs, image], effort: "low" });
  const parsed = parseReview(t.text);
  if (!parsed) throw new Error("The review didn't come back as the JSON asked for");
  return parsed;
}

async function applyMade(
  admin: Admin,
  r: DailyRow,
  concept: DailyConcept,
  caption: string,
  entry: Entry,
  provider: string,
  rev: Review,
  c: Candidate,
  verdict: { passed: boolean; why?: string },
) {
  const patch: Record<string, unknown> = {
    expected_updated_at: r.updated_at,
    picture: c.keepPicture ? undefined : entry,
    picture_provider: c.keepPicture ? undefined : provider,
    ai_line: c.keepCaption ? undefined : caption,
    audience: "everyone",
    style: concept.style,
    format: concept.format,
    topic: concept.topic,
    shot: concept.visual.slice(0, 1500),
    concept: {
      situation: concept.situation,
      tension: concept.tension,
      message: concept.message,
      visual: concept.visual,
      typography: concept.typography,
      light: concept.light,
      art: concept.art,
      setting: concept.setting ?? null,
      rendering: houseRendering(concept.rendering),
      cast: concept.cast ?? null,
      woman_build: concept.womanBuild ?? null,
      palette: concept.palette ?? null,
      read: concept.read ?? null,
      look: FILM_LOOK_VERSION,
      ...(c.bodybuildingExercise ? { bodybuilding_exercise: c.bodybuildingExercise } : {}),
      round: c.round,
      pillar: concept.pillar,
      crowd: concept.crowd,
      mood: concept.mood,
      editor: c.editor ?? null,
    },
    review: { ...rev, score: reviewScore(rev), passed: verdict.passed, why: verdict.why ?? null, at: new Date().toISOString() },
    model: c.model,
    learned: c.learned,
    verse_ref: c.keepCaption ? undefined : null,
    verse_text: c.keepCaption ? undefined : null,
  };
  const { data, error } = await admin.rpc("community_daily_visual_apply", { _id: r.id, _patch: JSON.parse(JSON.stringify(patch)) });
  if (error) throw new Error(`Couldn't put it live: ${error.message}`);
  return data?.status !== "superseded";
}

/**
 * A stored picture as the vision model sees it: a 10-minute signed link, so
 * a review never builds a multi-megabyte base64 copy (two at once ran the
 * worker out of memory); the bytes as a data URL only if signing fails.
 */
async function pictureUrl(admin: Admin, path: string, bytes?: { bytes: Uint8Array; mime: string }): Promise<string> {
  const { data } = await admin.storage.from(BUCKET).createSignedUrl(path, 600);
  if (data?.signedUrl) return data.signedUrl;
  const b = bytes ?? (await bytesOf(admin, path));
  return dataUrl(b.bytes, b.mime);
}

type Drawn = { entry: Entry; provider: string; rev: Review; verdict: ReturnType<typeof reviewVerdict>; caption: string; imageIssues: string[]; captionIssues: string[]; madeHere: boolean };

/** The picture (or the day's own, for a words-only remake) and its review, with one caption rewrite if the words were marked down. */
async function drawAndReview(admin: Admin, r: DailyRow, maker: Maker, c: Candidate, name = `daily-${r.day}`): Promise<Drawn> {
  const concept = c.concept!;
  const bodybuilding = saturdayExercise(r);
  let caption = c.caption!;
  let entry: Entry;
  let provider: string;
  let image: string;
  let madeHere = false;
  if (c.keepPicture && r.picture?.path) {
    entry = r.picture;
    provider = r.picture_provider ?? "";
    image = await pictureUrl(admin, r.picture.path);
  } else {
    const { data: settings, error } = await admin.from("community_series_settings").select("author_user_id,daily_visuals_refs").maybeSingle();
    if (error) throw new Error(error.message);
    if (!settings?.author_user_id) throw new Error("No account to post as yet");
    const refPath = settings.daily_visuals_refs?.anime;
    const ref = typeof refPath === "string" ? await bytesOf(admin, refPath).catch(() => null) : null;
    const options = { faith: r.faith, fix: c.fix };
    const made = await maker.picture(picturePrompt(concept, options), ref ? [ref] : [], picturePrompt(concept, { ...options, reference: true }));
    if (!made.ok) throw new Error(made.reason);
    const { width, height } = made.picture;
    if (Math.min(width, height) < MIN_SIDE) throw new Error(`The picture came back too small (${width}×${height})`);
    if (height <= width) throw new Error(`The picture came back wide, not tall (${width}×${height})`);
    entry = await storePicture(admin, settings.author_user_id, name, made.picture);
    provider = made.picture.provider;
    image = await pictureUrl(admin, entry.path, made.picture);
    madeHere = true;
  }

  let rev = await review(maker, r, concept, caption, image);
  let verdict = reviewVerdict(rev, concept.typography, concept.visual);
  // a caption the reviewer marked down gets one rewrite against this same picture
  if (!verdict.image.length && verdict.caption.length && !c.keepCaption) {
    const fixPrompt = bodybuilding ? CAPTION_FIX_PROMPT + "\n\n" + bodybuildingBrief(bodybuilding) : CAPTION_FIX_PROMPT;
    const t = await maker.json(fixPrompt, captionFixPrompt({ concept, caption, fix: verdict.caption, observedImage: rev.description }));
    const rewritten = parseCaption(t.text);
    const fixed = rewritten ? tidyCaption(rewritten) : null;
    if (fixed && !bodybuildingCaptionIssue(bodybuilding, fixed) && !captionProblems(fixed, { format: concept.format, pillar: concept.pillar, picture: concept.typography, names: crewNames ?? [] }).length) {
      caption = fixed;
      rev = await review(maker, r, concept, caption, image);
      verdict = reviewVerdict(rev, concept.typography, concept.visual);
    }
  }
  // one side of a one-side remake is the day's own, so only the other side is judged
  const imageIssues = c.keepPicture ? (rev.scores.match < REVIEW_BARS.match ? [`match ${rev.scores.match}/5`] : []) : [...verdict.image, ...(!["natural", "none", "overbuilt"].includes(rev.women) ? ["female physique art-direction review was not completed; review every visible woman"] : [])];
  if (bodybuilding && !bodybuilding.exercise.test(rev.description)) imageIssues.push(`The reviewed frame must show the ${bodybuilding.name}.`);
  const captionIssues = c.keepCaption ? [] : verdict.caption;
  return { entry, provider, rev, verdict, caption, imageIssues, captionIssues, madeHere };
}

/** The image model's own safety filter turned the picture down (a scene, not a fault: another scene can pass). */
export const isSafetyRefusal = (e: unknown) => /safety system|moderation|content policy|safety_violations/i.test(String((e as Error)?.message ?? e));

async function pictureStep(admin: Admin, r: DailyRow, maker: Maker, c: Candidate): Promise<string> {
  const concept = c.concept!;
  let drawn: Awaited<ReturnType<typeof drawAndReview>>;
  try {
    drawn = await drawAndReview(admin, r, maker, c);
  } catch (e) {
    if (!isSafetyRefusal(e)) throw e;
    // the same scene would be refused again: plan a new one (the caption stays when it's the day's own)
    const next: Candidate = { ...c, round: c.round + 1, pictures: 0, fix: null, concept: undefined, caption: undefined, issues: ["the image model's safety filter turned the scene down"] };
    if (next.round > MAX_ROUNDS) return giveUp(admin, { ...r, candidate: next }, "the image model's safety filter turned down every scene");
    await saveCandidate(admin, r, next);
    return "the image model turned the scene down, planning a new one";
  }
  const { entry, provider, rev, caption, imageIssues, captionIssues, madeHere } = drawn;

  if (!imageIssues.length && !captionIssues.length) {
    const applied = await applyMade(admin, r, concept, caption, entry, provider, rev, c, { passed: true });
    if (!applied) {
      if (madeHere) await removeFile(admin, entry.path);
      return "the day changed during review";
    }
    if (c.best && c.best.entry.path !== entry.path) await removeFile(admin, c.best.entry.path);
    return `made (${concept.style}, score ${reviewScore(rev)})`;
  }

  // A new day's best try can miss a caption score, but must pass every image check.
  let best = c.best ?? null;
  if (madeHere && !hasLive(r) && !imageIssues.length && (!best || reviewScore(rev) > best.score)) {
    if (best) await removeFile(admin, best.entry.path);
    best = { entry, provider, caption, concept, review: rev, score: reviewScore(rev) };
  } else if (madeHere) await removeFile(admin, entry.path);

  const next: Candidate = { ...c, best, issues: [...imageIssues, ...captionIssues].slice(0, 8) };
  if (imageIssues.length && !c.keepPicture) {
    next.pictures = c.pictures + 1;
    next.fix = imageIssues.join("; ").slice(0, 600);
  }
  // the picture's had its tries, or the words are the problem: a new concept
  if (next.pictures >= PICTURES_PER_CONCEPT || captionIssues.length || c.keepPicture) {
    next.round = c.round + 1;
    next.pictures = 0;
    next.fix = null;
    next.concept = undefined;
    next.caption = undefined;
  }
  if (next.round > MAX_ROUNDS) {
    const why = `didn't pass the review after ${MAX_ROUNDS} tries (${next.issues?.join("; ")})`;
    return giveUp(admin, { ...r, candidate: next }, why);
  }
  await saveCandidate(admin, r, next);
  return `didn't pass (${next.issues?.join("; ")}), trying again`;
}

/* ------------------------------------------------------------------ */
/*  A run                                                              */
/* ------------------------------------------------------------------ */

async function step(admin: Admin, r: DailyRow, maker: Maker, learned: DailyLearnings): Promise<string> {
  const bodybuilding = saturdayExercise(r);
  const newSaturday = r.regen_reason === "new" && r.regen === "full" && new Date(r.day + "T12:00:00Z").getUTCDay() === 6;
  if ((newSaturday || r.regen_reason === "bodybuilding_saturday" || r.candidate?.bodybuildingExercise) && !bodybuilding) {
    const { error } = await admin.from("community_daily_visuals").update({
      regen: null, regen_reason: null, candidate: null, attempts: 0, updated_at: new Date().toISOString(),
    }).eq("id", r.id).eq("updated_at", r.updated_at);
    if (error) throw new Error(error.message);
    return "the coach changed the bodybuilding slot";
  }
  const c: Candidate = r.candidate?.concept && bodybuilding && (r.candidate.bodybuildingExercise !== bodybuilding.name || bodybuildingCaptionIssue(bodybuilding, r.candidate.caption ?? ""))
    ? { round: 1, pictures: 0 } : r.candidate ?? { round: 1, pictures: 0 };
  if (!c.caption || !c.concept) return conceptStep(admin, r, maker, learned, c);
  return pictureStep(admin, r, maker, c);
}

async function queued(admin: Admin, today: string, now: number, id?: string): Promise<DailyRow[]> {
  const query = admin
    .from("community_daily_visuals")
    .select(COLS)
    .not("regen", "is", null)
    .neq("status", "skipped")
    .gte("day", addDays(today, -BACK_DAYS))
    .lte("day", addDays(today, AHEAD_DAYS));
  const { data, error } = await (id ? query.eq("id", id) : query);
  if (error) throw new Error(error.message);
  return workOrder((data ?? []) as DailyRow[], today).filter((r) => isDue(r, now));
}

/** One run: plan, learn, then one step (two while the run is young), then wake the next run if there's more. */
export async function runDailyVisualsTick(admin: Admin, now = Date.now(), id?: string): Promise<Record<string, unknown>> {
  const started = Date.now();
  if (!id) await admin.rpc("community_daily_visuals_plan", { _from: null, _days: PLAN_DAYS });
  const today = localDay(new Date(now));
  const maker = makerFor();
  const out: Record<string, unknown> = { today, openai: !!process.env.OPENAI_API_KEY, lovable: false };

  const { data: stats, error: statsError } = await admin.rpc("community_daily_visual_stats", { _days: 120 });
  if (statsError) throw new Error(`Couldn't read how the pictures did: ${statsError.message}`);
  const learned = learnDailyVisuals(Array.isArray(stats) ? (stats as VisualStat[]) : []);
  await saveSetting(admin, LEARNED_KEY, { text: learningsText(learned), posts: learned.posts, at: new Date(now).toISOString() });

  if ("blocked" in maker) {
    await saveSetting(admin, STATUS_KEY, { at: new Date().toISOString(), ok: false, blocked: maker.blocked });
    return { ...out, blocked: maker.blocked };
  }
  out.provider = maker.provider;

  const did: string[] = [];
  for (let i = 0; i < 2 && (i === 0 || Date.now() - started < SECOND_STEP_BEFORE_MS); i++) {
    const row = (await queued(admin, today, now + (Date.now() - started), id))[0];
    if (!row) break;
    const r = await claim(admin, row);
    if (!r) continue;
    try {
      did.push(`${r.day}: ${await step(admin, r, maker, learned)}`);
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      did.push(`${r.day}: ${msg} (${await fail(admin, r, msg)})`);
      break;
    }
  }
  out.did = did;
  if (!did.length) out.skipped = "nothing waiting";
  if (!id) await saveSetting(admin, STATUS_KEY, { at: new Date().toISOString(), ok: true, provider: maker.provider, did });
  // more waiting: the next run starts now (each step is its own run)
  if (did.length && !id) await admin.rpc("community_daily_visuals_kick", { _force: false });
  return out;
}

/* ------------------------------------------------------------------ */
/*  Test pictures: the whole pipeline, never a day or a post           */
/* ------------------------------------------------------------------ */

export type TestSpec = {
  /** Ignored: every post is for every athlete (Nov 7 2026). Older callers still send it. */
  audience?: DailyAudience | null;
  theme: DailyTheme;
  /** The day it's for (its weekday mood, its crowd, the days around it), today if not given. */
  day?: string | null;
  style?: DailyStyle | null;
  pillar?: DailyPillar | null;
  topic?: DailyTopic | null;
  format?: DailyFormat | null;
  art?: DailyArt | null;
  crowd?: DailyCrowd | null;
  /** Just the writer and the editor: no picture, nothing saved (the result is the answer). */
  captionOnly?: boolean;
  /** Who's in it (one cast), and whether the person it's about is a woman or a man: to check how a kind of person is drawn. */
  cast?: DailyCast | null;
  lead?: "woman" | "man" | null;
};
const NO_DAY = "00000000-0000-0000-0000-000000000000";

/**
 * A test post (the hook's `{ test: { theme, style? } }`): a concept,
 * a caption, a picture (a second with the review's fix if the first fails)
 * and its review, saved in community_daily_visual_tests for the coach's card.
 * Nothing goes on a day or in the feed.
 */
export async function runDailyVisualTest(admin: Admin, spec: TestSpec): Promise<Record<string, unknown>> {
  // a wrong key answers with what's allowed, never a crash halfway through the writer
  const audience: DailyAudience = "everyone";
  if (!(DAILY_THEME_KEYS as string[]).includes(spec.theme))
    return { error: `unknown theme "${spec.theme}": use one of ${DAILY_THEME_KEYS.join(", ")}` };
  const maker = makerFor();
  if ("blocked" in maker) return { blocked: maker.blocked };
  const { data: stats } = await admin.rpc("community_daily_visual_stats", { _days: 120 });
  const learned = learnDailyVisuals(Array.isArray(stats) ? (stats as VisualStat[]) : []);
  const r: DailyRow = {
    id: NO_DAY,
    day: spec.day && /^\d{4}-\d{2}-\d{2}$/.test(spec.day) ? spec.day : localDay(),
    theme: spec.theme,
    audience,
    faith: false,
    style: null,
    format: null,
    topic: null,
    ai_line: null,
    coach_line: null,
    shot: null,
    concept: null,
    verse_ref: null,
    verse_text: null,
    picture: null,
    picture_provider: null,
    status: "planned",
    attempts: 0,
    updated_at: new Date().toISOString(),
    regen: "full",
    regen_style: spec.style && (DAILY_STYLE_KEYS as string[]).includes(spec.style) ? spec.style : null,
    regen_reason: "test",
    candidate: null,
    post_id: null,
  };
  const pick = <K extends string>(keys: readonly K[], v: unknown) => ((keys as readonly string[]).includes(v as string) ? (v as K) : null);
  let c = await planConcept(admin, r, maker, learned, { round: 1, pictures: 0 }, {
    pillar: pick(DAILY_PILLAR_KEYS, spec.pillar),
    topic: pick(DAILY_TOPIC_KEYS, spec.topic),
    format: pick(DAILY_FORMAT_KEYS, spec.format),
    art: pick(DAILY_ART_KEYS, spec.art),
    crowd: pick(["everyone", "beginners", "lifestyle", "lifters"] as const, spec.crowd),
    cast: pick(DAILY_CAST_KEYS, spec.cast),
    lead: pick(["woman", "man"] as const, spec.lead),
  });
  if (spec.captionOnly) {
    const k = c.concept!;
    return {
      day: r.day,
      relevance: relevanceOf(k),
      pillar: k.pillar,
      topic: k.topic,
      crowd: k.crowd,
      mood: k.mood,
      format: k.format,
      situation: k.situation,
      idea: k.message,
      visual: k.visual,
      typography: k.typography,
      drafts: k.drafts,
      caption: c.caption,
      editor: c.editor,
      model: c.model,
    };
  }
  const tries: Record<string, unknown>[] = [];
  let d: Drawn | null = null;
  for (let i = 0; i < 2; i++) {
    d = await drawAndReview(admin, r, maker, c, "daily-test");
    tries.push({ medium: d.rev.medium, description: d.rev.description, score: reviewScore(d.rev), issues: [...d.imageIssues, ...d.captionIssues] });
    if (!d.imageIssues.length || i === 1) break;
    await removeFile(admin, d.entry.path);
    c = { ...c, fix: d.imageIssues.join("; ").slice(0, 600) };
  }
  const concept = c.concept!;
  const test = {
    audience,
    relevance: relevanceOf(concept),
    theme: spec.theme,
    style: concept.style,
    light: concept.light,
    art: concept.art,
    setting: concept.setting ?? null,
    rendering: houseRendering(concept.rendering),
    cast: concept.cast ?? null,
    palette: concept.palette ?? null,
    read: concept.read ?? null,
    look: FILM_LOOK_VERSION,
    format: concept.format,
    topic: concept.topic,
    pillar: concept.pillar,
    crowd: concept.crowd,
    mood: concept.mood,
    editor: c.editor ?? null,
    message: concept.message,
    visual: concept.visual,
    typography: concept.typography,
    caption: d!.caption,
    picture: d!.entry.path,
    provider: d!.provider,
    passed: !d!.imageIssues.length && !d!.captionIssues.length,
    score: reviewScore(d!.rev),
    medium: d!.rev.medium,
    colour: d!.rev.colour,
    physique: d!.rev.physique,
    women: d!.rev.women,
    woman_build: concept.womanBuild ?? null,
    clarity: d!.rev.clarity,
    reference: d!.provider.endsWith("+ref"),
    description: d!.rev.description,
    text_seen: d!.rev.text_seen,
    issues: [...d!.imageIssues, ...d!.captionIssues],
    tries,
  };
  const { error } = await admin.from("community_daily_visual_tests").insert({ data: test });
  if (error) throw new Error(`Couldn't save the test: ${error.message}`);
  // the answer (never the saved row) carries a short-lived link to the picture, so a test can be looked at right away
  const { data: link } = await admin.storage.from(BUCKET).createSignedUrl(d!.entry.path, 3600);
  return { ...test, url: link?.signedUrl ?? null };
}

/** The post's ⋯ New picture on a daily picture: the day's picture is remade in the background, the words kept. */
export async function repictureDailyPost(
  admin: Admin,
  postId: string,
): Promise<{ ok: true; path: string; provider: string; queued: true } | { ok: false; reason: string }> {
  const { data: row } = await admin.from("community_daily_visuals").select("id, picture, status").eq("post_id", postId).maybeSingle();
  if (!row) return { ok: false, reason: "This day isn't in the daily pictures any more." };
  const { error } = await admin
    .from("community_daily_visuals")
    .update({ regen: "picture", regen_style: null, regen_reason: "coach", candidate: null, attempts: 0, error: null, updated_at: new Date().toISOString() })
    .eq("id", row.id);
  if (error) return { ok: false, reason: error.message };
  await admin.rpc("community_daily_visuals_kick", { _force: true });
  return { ok: true, path: row.picture?.path ?? "", provider: "queued", queued: true };
}

export type { DailyFormat, DailyTopic };
