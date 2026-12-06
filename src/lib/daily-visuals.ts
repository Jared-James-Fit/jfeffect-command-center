/**
 * Athlete Insights (series `daily_visual`, once "daily pictures"): on the
 * weekdays the coach picks (3 a week by default) and no other coach post goes
 * out, one post that's worth opening the app for. A bright 2D frame in
 * JF Effect's illustrated house style and a caption made together, written as Jared, a powerlifting coach explaining something
 * between sets: direct, confident, analytical, occasionally dry, always about
 * getting stronger. Never a fitness motivation page, and never aimed at men or
 * women: a post is for every athlete, labelled by what it's relevant to
 * (`RELEVANCE`).
 *
 * What a day is about (`pickPillars`): seven content categories with a target
 * mix (DAILY_PILLARS: Powerlifting IQ 20%, Coach's notes 20%, Training
 * mistakes 15%, Athlete mindset 15%, Recovery and performance 10%,
 * Hypertrophy for strength 10%, Competition prep 10%), kept by how far each
 * is behind its share over the last few weeks, nudged by how the crew
 * actually responds (`pillarShares`), never the same category two days
 * running. Each category has its angles (DAILY_TOPICS, stored as `topic`).
 * Who it's for turns over by experience only: newer lifters, strength for
 * life, powerlifters, everyone (`crowdForDay`). The weekday only sets a mood (DAILY_THEMES), and Sunday's
 * (rest & reset) may lean on a principle the Bible teaches that good training
 * shares (rest, gratitude, patience), said in plain lifting terms: never a
 * verse, a scripture quote or reference, or preaching (Nov 8 2026).
 *
 * How one is made (daily-visuals.server.ts):
 *   1. the writer plans the point and the picture first, then drafts three
 *      captions for it (CONCEPT_PROMPT: the way he'd type it himself, casual
 *      and a bit imperfect, no fixed shape, about 25 to 100 words); `tidyCaption` and
 *      `captionProblems` throw out any that break the hard rules (length, a
 *      slogan or one of his banned lines, AI phrases, research or statistics,
 *      a story he didn't live, a body put down, the picture's words repeated,
 *      too close to a recent post);
 *   2. an editor scores the drafts (EDITOR_PROMPT: natural, substance,
 *      accuracy, clarity, match, fresh, worth it, with flags for scripted,
 *      hype, AI phrasing, preachy, invented, shaming, generic and polished), picks the
 *      best and only fixes what's actually wrong (never into sentence case); `editorVerdict` passes it only at every bar with
 *      no flag, else the writer tries again with the editor's notes;
 *   3. the picture: the post is read first (concept.read: what kind of post,
 *      about what, for whom, the best way to show it, whether people are
 *      needed), then a bright 2D frame in JF Effect's house style (FILM_LOOK,
 *      anime key art most days, DAILY_RENDERINGS) of the lesson itself (each
 *      angle's `picture` brief), its place, palette and people changing post
 *      to post (DAILY_SETTINGS, DAILY_PALETTES, DAILY_CASTS, PICTURE_PROPS),
 *      then a review that looks at the picture with the caption
 *      (REVIEW_PROMPT / `reviewVerdict`: the house style, mature, bright with
 *      a neutral white balance, realistic bodies, clean linework, readable on
 *      a phone, the equipment, anatomy and technique right, `teaches` and
 *      `on_topic` included). `qualityChecks` reads the questions the coach
 *      asks of every post off the editor's and the review's scores.
 * It learns from every posted day (likes, comments (more for real ones),
 * saves, shares and reposts, and whether people stopped on it), by category,
 * angle, form and shot.
 */
import { JARGON, readingGrade, longestSentence, voiceProblems, words as wordsOf } from "@/lib/plain-words";

export type DailyTheme = "courage" | "patience" | "your_circle" | "self_reflection" | "encouragement" | "self_love" | "emotional";
export type DailyAudience = "women" | "men" | "everyone";
/** The shot: every picture is the same house style, framed one of these ways (stored as `style`; the keys are the database's). */
export type DailyStyle =
  | "wide_moment"
  | "medium_candid"
  | "two_people"
  | "group"
  | "in_action"
  | "close_detail"
  | "over_shoulder"
  | "low_angle"
  | "framed_view"
  | "overhead"
  | "two_frames"
  | "side_profile"
  | "still_life";
/** The light: bright, balanced light for a gym, a meet or wherever training happens, a different one post to post (stored as `concept.light`). */
export type DailyLight =
  | "big_windows"
  | "clean_gym_light"
  | "fresh_morning"
  | "open_door"
  | "soft_daylight"
  | "skylight_noon"
  | "open_air"
  | "bright_hall";
/** The four directions (concept.art): the lift as a key frame, a character moment around training, the insert close-up that teaches it, or a clear explainer frame. */
export type DailyArt = "key_frame" | "drama" | "insert" | "explainer";
/** Where it happens (stored as `concept.setting`): a different place to train post to post, so the backgrounds never repeat. */
export type DailySetting =
  | "powerlifting_club"
  | "commercial_strength"
  | "garage_gym"
  | "university_weight_room"
  | "performance_gym"
  | "community_gym"
  | "home_training"
  | "open_air_yard"
  | "bodybuilding_gym"
  | "recovery_corner"
  | "meal_prep"
  | "coach_corner"
  | "meet_platform"
  | "meet_warm_up";
/** How it's drawn (concept.rendering): the house look in one of four 2D treatments, anime key art most days. */
export type DailyRendering = "photo" | "technical" | "graphic" | "anime" | "soft_anime" | "manga_colour";
/** Who's in it (concept.cast): real, varied people (or nobody), never the same kind of person post after post. */
export type DailyCast = "newer_lifter" | "everyday" | "powerlifter" | "physique" | "masters" | "coach_athlete" | "crew" | "hands" | "no_people";
/** The colours (concept.palette): a different palette post to post, every one bright and true. */
export type DailyPalette = "crisp_white" | "cool_blue" | "sage_cream" | "plate_colours" | "navy_sky" | "teal_slate" | "soft_pastel" | "light_wood";
/** What kind of post it is (concept.read.kind), read before the picture is planned. */
export type DailyKind = "educational" | "technical" | "motivational" | "conversational" | "humorous";

/* ------------------------------------------------------------------ */
/*  What a day is about                                                */
/* ------------------------------------------------------------------ */

export type DailyPillar = "powerlifting_iq" | "coaches_notes" | "mistakes" | "mindset" | "recovery" | "hypertrophy" | "comp_prep";
export type DailyCrowd = "everyone" | "beginners" | "lifestyle" | "lifters";
export type DailyMood = "direct" | "analytical" | "dry_humour" | "matter_of_fact" | "focused" | "calm" | "curious";
export type DailyFormat = "coach_note" | "breakdown" | "mistake" | "take" | "observation" | "question";

/**
 * The seven content categories (stored as concept.pillar) and the mix they
 * start at: a guide the learning nudges, never quotas. Every one is about
 * getting stronger: the lifts, the log, the work around them and the head
 * that does it.
 */
export const DAILY_PILLARS: Record<DailyPillar, { name: string; share: number; goal: string; guide: string; moods: DailyMood[]; formats: DailyFormat[] }> = {
  powerlifting_iq: {
    name: "Powerlifting IQ",
    share: 0.2,
    goal: "one idea that makes a lifter understand the squat, bench or deadlift, or their own training, better than they did",
    guide: "Explain the mechanism plainly: what happens, why it happens, and how to check it in your own lifting. Principles strength coaches agree on, said precisely, never a study or a number presented as research.",
    moods: ["analytical", "curious", "direct"],
    formats: ["breakdown", "coach_note", "question"],
  },
  coaches_notes: {
    name: "Coach's notes",
    share: 0.2,
    goal: "what an experienced coach pays attention to and why: how he reads a set, a log or a block, and what he'd change",
    guide: "A note between sets: what to look at, what it tells you, the one adjustment. Coaching principles and his opinion, never a story or a client.",
    moods: ["direct", "matter_of_fact", "dry_humour"],
    formats: ["coach_note", "observation", "take", "question"],
  },
  mistakes: {
    name: "Training mistakes",
    share: 0.15,
    goal: "a common mistake or belief that costs lifters progress, why it costs them, and what to do instead",
    guide: "Direct, never mocking: name the mistake, explain the cost, give the fix. Slightly blunt is fine, a dry joke now and then.",
    moods: ["direct", "dry_humour", "matter_of_fact"],
    formats: ["mistake", "coach_note", "take"],
  },
  mindset: {
    name: "Athlete mindset",
    share: 0.15,
    goal: "how a serious athlete thinks about training: execution, patience, accountability, confidence that comes from reps already done",
    guide: "Grounded in training, never a motivational quote or hype: what to focus on, what to ignore, what to do after a bad day.",
    moods: ["direct", "focused", "calm"],
    formats: ["take", "observation", "coach_note", "question"],
  },
  recovery: {
    name: "Recovery and performance",
    share: 0.1,
    goal: "how sleep, food, fatigue and lighter weeks show up in bar speed and RPE, and what to adjust",
    guide: "Recovery as part of the program, measured by performance, never self-care talk. Well-known basics, no studies or numbers.",
    moods: ["analytical", "matter_of_fact", "calm"],
    formats: ["coach_note", "breakdown", "take"],
  },
  hypertrophy: {
    name: "Hypertrophy for strength",
    share: 0.1,
    goal: "building the muscle that moves the big lifts: which muscles, why, and how to train them without stealing from the main work",
    guide: "Muscle as the engine for the squat, bench and deadlift, never about looks. Exercise choice, effort and fatigue, explained plainly.",
    moods: ["analytical", "direct", "curious"],
    formats: ["breakdown", "coach_note", "mistake"],
  },
  comp_prep: {
    name: "Competition prep",
    share: 0.1,
    goal: "getting ready to compete or test a max: attempts, commands, peaking, weight class, meet day",
    guide: "Practical and specific, for a first meet or a tenth: what to practise, what to plan, what not to change late.",
    moods: ["focused", "analytical", "direct"],
    formats: ["breakdown", "coach_note", "observation", "question"],
  },
};
export const DAILY_PILLAR_KEYS = Object.keys(DAILY_PILLARS) as DailyPillar[];

/** Each category's angles (stored as `topic`). */
export const DAILY_TOPICS = {
  bar_path: { pillar: "powerlifting_iq", name: "Bar path and leverages", idea: "why the bar moves where it does in the squat, bench or deadlift, what pulls it off line and how to see it on video", picture: "a side-on view of a squat or bench press mid-rep, the bar over the midfoot or the touch point, a phone on a tripod filming from the side" },
  rpe_honesty: { pillar: "powerlifting_iq", name: "RPE that means something", idea: "rating effort honestly: what a rep left in the tank looks like, why RPE drifts, how video and bar speed calibrate it", picture: "a lifter just after racking a heavy top set, holding up two fingers to a training partner for the reps they had left" },
  top_sets: { pillar: "powerlifting_iq", name: "Top sets and back-offs", idea: "what a top set and back-off sets are each for, and what they tell you when you read them in your log", picture: "a lifter between the top set and the back-off sets, sliding a plate off each side to the back-off weight while a partner chalks up" },
  sticking_points: { pillar: "powerlifting_iq", name: "Sticking points", idea: "where a lift slows down, the usual reasons, and how to find out which one it is before adding a variation", picture: "a squat or bench press caught at the slowest point of a grinding rep, side-on, the effort real" },
  specificity: { pillar: "powerlifting_iq", name: "Specificity", idea: "why the competition lifts need their own practice, and when a variation actually helps", picture: "a powerlifter squatting competition style in training: belt, knee sleeves, competition depth, a monolift or rack" },
  reading_the_log: { pillar: "powerlifting_iq", name: "Reading your log", idea: "trends over weeks instead of one session: load at the same RPE, bar speed, reps at a given weight", picture: "a lifter on a bench between sets reading back weeks of entries in a training log, a loaded bar behind" },
  set_video: { pillar: "coaches_notes", name: "What I look for in a set video", idea: "what a coach watches in a set: the setup, the first inch, where the bar slows, what changes from the first rep to the last", picture: "a coach and a lifter watching a set video on a phone beside the rack, the loaded bar behind them" },
  one_variable: { pillar: "coaches_notes", name: "One change at a time", idea: "why a coach changes one variable when something stalls, so you know what fixed it", picture: "a coach changing one thing on a lifter's setup, moving the safety pins one notch or nudging a foot out, the lifter watching" },
  execution_first: { pillar: "coaches_notes", name: "Execution over program", idea: "most sensible programs work when the sets are done as written; how they're executed matters more than which one you pick", picture: "a lifter doing a clean, controlled working set while a coach watches the technique closely from the side" },
  useful_notes: { pillar: "coaches_notes", name: "Notes that help your coach", idea: "what to write after a session so the next one can be adjusted: how it moved, what felt off, sleep, pain", picture: "a lifter typing a short note into their phone after the session, sitting on a bench by the racked bar" },
  small_jumps: { pillar: "coaches_notes", name: "Small jumps", idea: "why progressing in small steps adds up over a block, and why big jumps tend to stall early", picture: "a close-up of a lifter sliding small change plates onto an already loaded barbell, collars in hand" },
  sloppy_warmups: { pillar: "mistakes", name: "Sloppy warm-ups", idea: "warm-ups done differently from the top set: practising a different lift than the one you're testing", picture: "a lifter setting up an empty-bar warm-up squat with the same careful grip, brace and stance as a heavy set" },
  every_set_a_max: { pillar: "mistakes", name: "Every set a max", idea: "grinding every set: fatigue that costs the next sessions more than it builds", picture: "a lifter grinding a set that looks like a max effort, red-faced, the bar slow, on what should be a working set" },
  program_hopping: { pillar: "mistakes", name: "Changing everything", idea: "changing the program, the cues or the technique every week, so nothing gets enough time to work", picture: "a lifter on a bench scrolling between programs on a phone while a half-loaded bar waits in the rack" },
  not_logging: { pillar: "mistakes", name: "Not logging", idea: "skipping the log, so there's no evidence of progress or of a stall", picture: "a lifter writing the set they just did into a training log at the rack, pencil and chalk" },
  junk_volume: { pillar: "mistakes", name: "Junk volume", idea: "extra sets that add fatigue without helping the main lifts", picture: "a tired lifter late in a long session, facing yet another accessory machine, main lifts long finished" },
  chasing_soreness: { pillar: "mistakes", name: "Chasing soreness", idea: "using soreness, sweat or exhaustion as the measure of a good session", picture: "a lifter walking stiffly past the squat racks the day after heavy legs, a foam roller under the arm" },
  bad_day_data: { pillar: "mindset", name: "A bad day is data", idea: "one bad session is one data point: what to do with it and what not to read into it", picture: "a lifter calmly resetting after a missed rep, the spotters lowering the bar, the coach giving an easy nod from the side" },
  boring_consistency: { pillar: "mindset", name: "Boring consistency", idea: "the same work done well for months is what moves a total", picture: "the same lifter at the same rack on three ordinary days (a split panel: different clothes, different light through the window), the same clean set each time" },
  earned_confidence: { pillar: "mindset", name: "Earned confidence", idea: "confidence under a heavy bar comes from reps you've already done, not from hype", picture: "a powerlifter calmly chalking up before a heavy single, focused and quiet, not hyped" },
  execution_focus: { pillar: "mindset", name: "Focus on the rep", idea: "during a set, think about one cue for the rep, not the number on the bar or the people watching", picture: "a lifter's hands set on the bar and eyes fixed just before the unrack, the moment of focus" },
  long_game: { pillar: "mindset", name: "The long game", idea: "strength builds over blocks and years, so judge a week by whether it was done well", picture: "well-used gear laid out: worn lifting shoes, a belt soft with use and a bar with chalk worn into the knurl" },
  own_the_basics: { pillar: "mindset", name: "Owning the basics", idea: "accountability for the things only the athlete controls: sleep, food, showing up, doing the sets as written", picture: "meal-prepped containers, a water bottle and a training log packed beside a gym bag and lifting shoes" },
  sleep_performance: { pillar: "recovery", name: "Sleep and the bar", idea: "how a short night shows up in bar speed and RPE, and what to adjust on that day", picture: "a lifter warming up slowly in the morning, coffee beside the platform, the bar moving a little heavy" },
  eating_to_train: { pillar: "recovery", name: "Eating to train", idea: "eating enough to train well: protein through the day, food around training, not under-eating in a strength block", picture: "a simple pre-training meal (rice and chicken) beside a gym bag and lifting shoes" },
  lighter_weeks: { pillar: "recovery", name: "Lighter weeks", idea: "what a deload or lighter week is for, and how to tell when one would help", picture: "a lifter moving a lighter bar fast and clean in a quiet gym, fewer plates loaded than usual" },
  fatigue_masks_fitness: { pillar: "recovery", name: "Fatigue hides fitness", idea: "why you can feel weak at the end of a hard block and strong once the fatigue clears", picture: "a lifter resting between heavy squat sets on a bench, belt loosened, breathing, the loaded bar waiting" },
  readiness: { pillar: "recovery", name: "Reading readiness", idea: "warm-up speed and the first working set's RPE as signals for how to run the day", picture: "a lifter doing warm-up singles while a coach watches the bar speed from the side" },
  rest_periods: { pillar: "recovery", name: "Rest between sets", idea: "why heavy sets need longer rest, and what short rest does to the quality of the next set", picture: "a lifter resting between heavy sets, sitting with a water bottle, a stopwatch counting on the bench" },
  muscle_for_lifts: { pillar: "hypertrophy", name: "Muscle that moves the lifts", idea: "quads for the squat, pecs and triceps for the bench, back and hips for the deadlift: muscle as the engine", picture: "a lifter doing an accessory that builds a main lift (a heavy leg press, close-grip bench or chest-supported row) in a strength gym" },
  accessories_with_a_job: { pillar: "hypertrophy", name: "Accessories with a job", idea: "picking each accessory for the muscle that's limiting a lift, not to fill time", picture: "a lifter doing a targeted accessory for a weak point, such as paused squats or close-grip bench" },
  close_to_failure: { pillar: "hypertrophy", name: "Close enough to failure", idea: "taking growth sets close enough to failure to work, without wrecking the main lifts", picture: "a lifter grinding the last reps of a machine accessory set, a training partner counting beside them" },
  size_then_strength: { pillar: "hypertrophy", name: "Build, then express", idea: "a block focused on muscle before a strength block, and why bigger muscles give strength room to grow", picture: "a lifter doing a high-rep hack squat or leg press set in an off-season block" },
  stable_exercises: { pillar: "hypertrophy", name: "Stable exercises for growth", idea: "machines, cables and supported variations for growth work, so the muscle is the limit, not balance", picture: "a lifter on a stable machine (hack squat, chest press or cable row) doing slow, controlled reps" },
  attempt_selection: { pillar: "comp_prep", name: "Attempt selection", idea: "an opener you'd make on a bad day, a second that builds the total, a third that's earned in training", picture: "a powerlifter and coach talking through attempts beside the warm-up platform at a meet" },
  commands: { pillar: "comp_prep", name: "Train with commands", idea: "practising squat, press and rack commands and the pause so meet day feels normal", picture: "a side view of a lifter holding a barbell motionless in contact with the lower chest, feet flat, thumbs wrapped and wrists above elbows, as the head referee calls Press; the lifter keeps the head, shoulders and glutes on the pad and the spotters keep their hands off the bar" },
  peaking: { pillar: "comp_prep", name: "Peaking", idea: "less fatigue, more specificity, heavy singles; the strength is built before the last weeks, the peak lets it show", picture: "a lifter taking a heavy single in competition gear in the last weeks before a meet, a coach watching" },
  weight_class: { pillar: "comp_prep", name: "Weight class", idea: "choosing a class you can make without a big cut, since a hard cut usually costs more than it gives", picture: "a powerlifter eating a planned meal after the meet weigh-in, kit bag and attempt notes beside them" },
  meet_day: { pillar: "comp_prep", name: "Meet day", idea: "warm-up timing, food and staying calm between attempts", picture: "a meet warm-up room: lifters warming up, a coach timing attempts on a clipboard" },
  first_meet: { pillar: "comp_prep", name: "Your first meet", idea: "why a first meet is for making all your lifts and learning the day, not for a max", picture: "a first-time competitor walking toward the competition platform, the judges and lights ahead" },
} as const satisfies Record<string, { pillar: DailyPillar; name: string; idea: string; picture: string }>;
export type DailyTopic = keyof typeof DAILY_TOPICS;
export const DAILY_TOPIC_KEYS = Object.keys(DAILY_TOPICS) as DailyTopic[];
export const topicsOf = (p: DailyPillar): DailyTopic[] => DAILY_TOPIC_KEYS.filter((k) => DAILY_TOPICS[k].pillar === p);

/**
 * Earlier versions' angles, for the names of days made before. Their posts
 * were feel-good lifestyle posts, so none of them counts toward a category
 * or the learning (`pillarOf` gives null).
 */
export const LEGACY_TOPICS: Record<string, { name: string; pillar: null }> = {
  // the first version (Oct 2026)
  confidence: { name: "Confidence and self-worth", pillar: null },
  discipline: { name: "Discipline and consistency", pillar: null },
  body_image: { name: "Body image", pillar: null },
  ambition: { name: "Ambition and growth", pillar: null },
  relationships: { name: "Relationships", pillar: null },
  resilience: { name: "Resilience", pillar: null },
  burnout: { name: "Stress and burnout", pillar: null },
  overwhelm: { name: "Feeling overwhelmed", pillar: null },
  identity: { name: "Who you're becoming", pillar: null },
  small_wins: { name: "Small wins", pillar: null },
  hard_truths: { name: "Hard truths", pillar: null },
  humor_shared: { name: "Shared humour", pillar: null },
  // the feel-good version (Nov 5 to 7 2026)
  progress_noticed: { name: "Progress you stopped noticing", pillar: null },
  confidence_grown: { name: "Confidence", pillar: null },
  more_than_looks: { name: "More than looks", pillar: null },
  actually_enjoy_it: { name: "Actually enjoying it", pillar: null },
  new_identity: { name: "Who you're becoming", pillar: null },
  small_milestones: { name: "Small milestones", pillar: null },
  whats_possible: { name: "What's possible", pillar: null },
  kinder_to_yourself: { name: "Kinder to yourself", pillar: null },
  gym_floor_comedy: { name: "Gym floor comedy", pillar: null },
  expectation_reality: { name: "Plans vs what happens", pillar: null },
  food_life: { name: "Food life", pillar: null },
  lifter_habits: { name: "Lifter habits", pillar: null },
  strong_in_real_life: { name: "Strong in real life", pillar: null },
  training_partners: { name: "Training partners", pillar: null },
  cheering_others: { name: "Cheering for others", pillar: null },
  first_days: { name: "Day one", pillar: null },
  gym_friendships: { name: "Gym friendships", pillar: null },
  crew_rituals: { name: "Crew rituals", pillar: null },
  ask_the_crew: { name: "Ask the crew", pillar: null },
  training_clicks: { name: "Training, explained", pillar: null },
  eating_made_simple: { name: "Eating, made simple", pillar: null },
  recovery_wins: { name: "Recovery", pillar: null },
  one_good_cue: { name: "One good cue", pillar: null },
  myth_busted: { name: "Myth, busted", pillar: null },
  friendly_nudge: { name: "A friendly nudge", pillar: null },
  try_something_new: { name: "Try something new", pillar: null },
  honest_and_kind: { name: "Honest, and kind", pillar: null },
  mini_challenge: { name: "Mini challenge", pillar: null },
};
/** Earlier versions' caption forms, for the names of days made before. */
export const LEGACY_FORMAT_NAMES: Record<string, string> = {
  observation: "Observation",
  humor: "Humour",
  scenario: "Relatable moment",
  encouragement: "Encouragement",
  // retired Nov 5 2026: they read as scripted ("signs you're…" lists, "me: / my legs:" bits, scenes narrated to "you")
  short_story: "Short story",
  dialogue: "Dialogue",
  list: "List",
  // the feel-good version's (Nov 5 to 7 2026)
  one_liner: "One-liner",
  quick_take: "Thought",
  tip: "Advice",
  funny: "Funny",
};

export const topicName = (t: string | null | undefined): string | null =>
  !t ? null : t in DAILY_TOPICS ? DAILY_TOPICS[t as DailyTopic].name : (LEGACY_TOPICS[t]?.name ?? null);
export const formatName = (f: string | null | undefined): string | null =>
  !f ? null : f in DAILY_FORMATS ? DAILY_FORMATS[f as DailyFormat].name : (LEGACY_FORMAT_NAMES[f] ?? null);
/** A day's category: the concept's own, else its angle's; an earlier version's day has none. */
export function pillarOf(o: { pillar?: string | null; topic?: string | null } | null | undefined): DailyPillar | null {
  if (!o) return null;
  if (o.pillar && o.pillar in DAILY_PILLARS) return o.pillar as DailyPillar;
  if (o.topic && o.topic in DAILY_TOPICS) return DAILY_TOPICS[o.topic as DailyTopic].pillar;
  return null;
}

/**
 * How a caption is told, and how long it may run (characters). About 25 to
 * 100 words (DAILY_MIN_WORDS is the floor), in no fixed shape: a quick
 * thought in one paragraph or a few short ones; a breakdown and a coach's
 * note get the database's whole 600 characters for a technical idea that
 * needs the room.
 */
export const DAILY_FORMATS: Record<DailyFormat, { name: string; guide: string; max: number }> = {
  coach_note: { name: "Coach's note", guide: "what he'd tell an athlete about it and why, the way he'd type it, one paragraph or a few short ones", max: 600 },
  breakdown: { name: "Breakdown", guide: "one technical idea explained in his own words: what's going on and how to check it in your own lifting", max: 600 },
  mistake: { name: "Mistake", guide: "a common mistake or belief he sees and what he'd do instead, said plainly", max: 560 },
  take: { name: "Short take", guide: "a quick opinion or a challenging perspective and his reason, often just one paragraph", max: 480 },
  observation: { name: "Observation", guide: "something he notices in lifters, training logs or at meets, said as a pattern he sees (never a single story, person or result), sometimes just a couple of sentences", max: 560 },
  question: { name: "Question", guide: "a real training question for the crew and how he'd think about it, so the answers are worth reading", max: 480 },
};
export const DAILY_FORMAT_KEYS = Object.keys(DAILY_FORMATS) as DailyFormat[];
/** Under this a post is a slogan, not a coaching point (the target is about 25 to 100 words: a quick observation is short). */
export const DAILY_MIN_WORDS = 25;

/** Who it's for, besides women / men / everyone: where they are with training (the keys are the database's). */
export const DAILY_CROWDS: Record<DailyCrowd, { name: string; guide: string }> = {
  everyone: { name: "Everyone", guide: "anyone who trains seriously, from their first program to their tenth meet" },
  beginners: { name: "Newer lifters", guide: "lifters in their first year or two: learning the lifts, running their first programs, setting their first PRs" },
  lifestyle: { name: "Strength for life", guide: "people who train for strength and health around work and family, not to compete, and still want to do it right" },
  lifters: { name: "Powerlifters", guide: "competitive and serious lifters who run programs, use RPE, plan top sets and enter meets" },
};
const CROWD_ORDER: DailyCrowd[] = ["everyone", "beginners", "lifestyle", "lifters"];

const dayIndex = (day: string) => Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse("2026-01-05T12:00:00Z")) / 86_400_000);

/**
 * Who a day's post is for: everyone (Nov 7 2026). Posts used to take turns
 * for women, men and everyone; the coach wanted content relevant by training,
 * not gender, so a post is for every athlete and its relevance comes from
 * what it's about (`relevanceOf`). The type keeps the old values for the days
 * made before.
 */
export function audienceForDay(_day: string): DailyAudience {
  return "everyone";
}

/** Where they are with training, on its own 4-day turn (so with the 3-day one above, 12 different pairs). */
export function crowdForDay(day: string): DailyCrowd {
  const days = dayIndex(day);
  return CROWD_ORDER[((days % 4) + 4) % 4];
}

/* ------------------------------------------------------------------ */
/*  The week                                                           */
/* ------------------------------------------------------------------ */

type ThemeSpec = {
  /** ISO weekday: Monday = 1 … Sunday = 7. */
  dow: number;
  name: string;
  /** The day's mood, a light touch on top of the pillar. */
  idea: string;
  /** Pillars that suit the day a little better (a small nudge in `pickPillars`). */
  lean: Partial<Record<DailyPillar, number>>;
};

/** A mood a day (Monday first; the keys are the database's, kept from the first version). Sunday's is rest & reset (SUNDAY_PRINCIPLE). */
export const DAILY_THEMES: Record<DailyTheme, ThemeSpec> = {
  courage: { dow: 1, name: "New week", idea: "Monday: a new training week, setting up the week's work", lean: { coaches_notes: 0.3, mistakes: 0.2 } },
  patience: { dow: 2, name: "The long game", idea: "Tuesday: progress over blocks, not sessions", lean: { powerlifting_iq: 0.3, mindset: 0.1 } },
  your_circle: { dow: 3, name: "Midweek", idea: "Wednesday: the middle of the training week, how the work is going", lean: { hypertrophy: 0.2, recovery: 0.2 } },
  self_reflection: { dow: 4, name: "Read your log", idea: "Thursday: what the log says about the last few weeks", lean: { powerlifting_iq: 0.3, mistakes: 0.1 } },
  encouragement: { dow: 5, name: "Week in review", idea: "Friday: how the training week went, and what to take into the next one", lean: { coaches_notes: 0.3, mistakes: 0.2 } },
  self_love: { dow: 6, name: "Heavy day", idea: "Saturday: the long or heavy session of the week, doing the work well when it's hard", lean: { powerlifting_iq: 0.2, comp_prep: 0.2, hypertrophy: 0.1 } },
  emotional: { dow: 7, name: "Rest & reset", idea: "Sunday: recovery, reviewing the week and setting up the next one", lean: { recovery: 0.4, mindset: 0.3 } },
};

export const DAILY_THEME_KEYS = Object.keys(DAILY_THEMES) as DailyTheme[];

export function themeForDow(dow: number): DailyTheme {
  return DAILY_THEME_KEYS.find((k) => DAILY_THEMES[k].dow === dow) ?? "encouragement";
}

/** Every post is for every athlete now; the old values read the same, so an older day's remake isn't gendered either. */
const EVERY_ATHLETE = "Every athlete in the crew, women and men, from newer lifters to competitive powerlifters: an idea any serious lifter can use.";
export const DAILY_AUDIENCE_GUIDE: Record<DailyAudience, string> = { women: EVERY_ATHLETE, men: EVERY_ATHLETE, everyone: EVERY_ATHLETE };

/**
 * What a post is relevant to (the coach's card): one track per category, so
 * content is organised by training, never by gender.
 */
export const RELEVANCE: Record<DailyPillar, string> = {
  powerlifting_iq: "Powerlifting",
  coaches_notes: "Strength Training",
  mistakes: "All Athletes",
  mindset: "Athlete Mindset",
  recovery: "Recovery",
  hypertrophy: "Hypertrophy",
  comp_prep: "Competition",
};
export const relevanceOf = (o: { pillar?: string | null; topic?: string | null } | null | undefined): string | null => {
  const p = pillarOf(o);
  return p ? RELEVANCE[p] : null;
};

/* ------------------------------------------------------------------ */
/*  The look                                                           */
/* ------------------------------------------------------------------ */

/**
 * The look (Nov 20 2026, Athlete Insights): JF Effect's illustrated house
 * style, a clean, bright 2D frame in the tradition of modern Japanese sports
 * anime. The first anime look (`anime_v1`, Nov 8) got the subject right but
 * every frame came out dark and orange (a strong key light, rim light, bloom
 * and deep shadows, with late sun, night sessions and spotlights to pick
 * from), the people were thick-armed men in black t-shirts, and the place was
 * the same industrial gym under hanging lamps: the seven pictures from Nov 6
 * to 27 averaged 0.32 lightness, 34% of the frame near black and 52% amber.
 * This look keeps the identity (clean line art, cel colour, no words, one
 * small JF red accent) and changes the light (bright, even, a neutral white
 * balance, open shadows), the people (who they are decides how they're built:
 * DAILY_CASTS), the colours (DAILY_PALETTES, a different one post to post),
 * the places (DAILY_SETTINGS, light and varied, and not always a gym) and
 * how it's drawn (DAILY_RENDERINGS: anime key art most days, a softer anime,
 * a graphic illustration or manga colour when the post calls for it), all
 * after the post is read for what it is (concept.read). FILM_LOOK_VERSION
 * marks which days are in this look (concept.look); `anime_v1` was the
 * look before it, `photo_v1` the one before that.
 */
export const FILM_LOOK_VERSION = "anime_v3";

/** The treatments Athlete Insights may be drawn in (Dec 4 2026: anime only; the photo and drawn-diagram looks are retired). */
export const HOUSE_RENDERINGS: DailyRendering[] = ["anime", "soft_anime", "manga_colour"];

/** A stored concept's treatment as it's drawn now: anything outside the anime house style (an old photo, technical or graphic concept) becomes anime key art. */
export function houseRendering(r: string | null | undefined): DailyRendering {
  return (HOUSE_RENDERINGS as string[]).includes(r ?? "") ? (r as DailyRendering) : "anime";
}

/** The same drawn sports-anime identity across every Athlete Insight. */
export const FILM_LOOK =
  "JF Effect's house style: a cinematic 2D sports anime frame, like a still from a beautifully animated powerlifting series. Crisp, clean line art, clean cel shading with soft shading, always drawn and never photorealistic. Bright, neutral daylight or clean even gym light, a neutral white balance, open shadows, no colour grade. One small touch of JF Effect red somewhere in the frame. People are adults (20s to 60s) with natural adult lifter proportions and their own faces, never childlike; equipment and technique drawn accurately (one straight bar, the same calibrated plates on both sides with collars, the lift's real grip, stance and bar position). Made for a phone screen: one clear subject that reads at a glance, an uncluttered background, generous clean space.";
export const DAILY_RENDERINGS: Record<DailyRendering, { name: string; look: string; use: string }> = {
  photo: {
    name: "Athletic photography",
    look: "Shot as premium athletic campaign photography: a real strength gym or platform, a real lifter mid-session, natural or clean daylight, true colour, crisp detail in the chalk, knurling and steel, a shallow depth of field that keeps the subject sharp. Editorial and honest, caught mid-moment: never stock, never glossy fitness-model posing, never oiled skin or a showroom gym.",
    use: "most posts: the lifts, coaching moments, training habits, the platform, recovery",
  },
  technical: {
    name: "Technical illustration",
    look: "Drawn as a precise technical illustration from a premium coaching manual: clean black linework on an off-white ground, graphite tones for form, and JF Effect red only for the one thing that matters (a bar path, a joint angle, a force line, the position that changes). Side-on or three-quarter so the position reads, nothing decorative, no words or numbers.",
    use: "a technical breakdown: bar path, positions, a cue, a comparison, how something works",
  },
  anime: {
    name: "Anime key art",
    look: "Drawn as crisp anime key art: clean cel shading, expressive but grounded faces, a well-animated sports series on a bright day.",
    use: "competition, training, technical breakdowns and character moments",
  },
  soft_anime: {
    name: "Soft anime",
    look: "Drawn in the airy, softly painted daylight look of a slice-of-life anime: light, fresh colour, gentle painted gradients in the background, the people still in clean line art.",
    use: "recovery, sleep, food, patience, a calm or reflective post",
  },
  graphic: {
    name: "Graphic illustration",
    look: "Drawn as a flat, graphic 2D illustration: bold clean shapes, a limited palette, minimal shading and a simplified background, like a modern editorial illustration that explains one idea without any words.",
    use: "a technical breakdown: bar path, positions, a comparison, how something works",
  },
  manga_colour: {
    name: "Manga colour",
    look: "Drawn as bold manga ink line art with light screen-tone texture and a restrained palette of two or three colours over clean white.",
    use: "a light, humorous or conversational take, a common mistake",
  },
};
export const DAILY_RENDERING_KEYS = Object.keys(DAILY_RENDERINGS) as DailyRendering[];

export const ART_STYLES: Record<DailyArt, { name: string; look: string; use: string }> = {
  key_frame: {
    name: "Key frame",
    look: "The lift as the episode's key frame: a clear camera angle on the squat, bench press or deadlift, the bar and the body's position drawn exactly right, quiet focus in the face, the moment the episode builds to.",
    use: "the lifts, technique, a heavy single, the platform, effort and bar speed",
  },
  drama: {
    name: "Character moment",
    look: "A character moment around training, like the scene before or after the big lift: a coach and athlete, the warm-up room, training partners between sets, expressive faces and body language, the place behind them telling the rest of the story.",
    use: "coaching, programs, recovery between sets, mindset, meet prep, attempts",
  },
  insert: {
    name: "Insert close-up",
    look: "An insert cut: a tight, beautifully drawn close-up of the one detail that teaches the point (hands setting a grip, a belt being braced, small plates sliding on, a foot planted for the pull), clean depth of field, part of the athlete in frame.",
    use: "a cue, a setup detail, small plates, a single change",
  },
  explainer: {
    name: "Explainer",
    look: "A clear explainer frame, like the moment a sports anime stops to show how something works: the idea shown simply and large on a clean background, a side-on position or a few objects arranged to make the point, people only if the point needs them.",
    use: "how a lift works, a comparison, an idea best shown with objects",
  },
};
export const DAILY_ART_KEYS = Object.keys(ART_STYLES) as DailyArt[];
/** Earlier looks' directions, for the names of days made before. */
export const LEGACY_ART_NAMES: Record<string, string> = {
  graphic: "Graphic 2D (old look)",
  anime: "Anime 2D (old look)",
  documentary: "Documentary photo (old look)",
  detail: "Detail photo (old look)",
};

/** Who's in it: real people of every kind, built like who they are (the picture prompt's people line), or nobody. */
export const DAILY_CASTS: Record<DailyCast, { name: string; look: string }> = {
  newer_lifter: { name: "Newer lifter", look: "an adult newer lifter (20s to 40s) in their first year or two of lifting: an ordinary, healthy everyday build with little visible muscle definition, still learning the movement" },
  everyday: { name: "Everyday member", look: "a recreational lifter who trains around a job and a life: a normal, fit-looking build, the kind of person at any gym" },
  powerlifter: { name: "Powerlifter", look: "a competitive powerlifter, natural and un-shredded: a man sturdy and strong with a solid midsection and a broad back (thick and strong, never a bodybuilder); a woman strong through her hips, glutes and legs with a natural feminine frame and only light tone in her shoulders and arms, never broad or bulky up top" },
  physique: { name: "Physique athlete", look: "a natural bodybuilder or physique athlete: lean and athletic with realistic natural muscle in balanced proportions, a woman lean and toned with a feminine shape, never stage-ready, bulky or oversized" },
  masters: { name: "Masters lifter", look: "a masters lifter in their 40s to 60s: strong for their age with an ordinary middle-aged body, maybe some grey hair" },
  coach_athlete: { name: "Coach and athlete", look: "a coach (an ordinary build, a team polo or a plain top) with one athlete built like who they are" },
  crew: { name: "Training group", look: "a small training group of different ages, sizes and genders, each built like who they are, the women each a different build (slim, curvy, athletic, soft)" },
  hands: { name: "Hands and detail", look: "only hands or part of a body in frame: the detail is the subject" },
  no_people: { name: "No people", look: "nobody in the frame: the equipment, the setup or the objects tell it" },
};
export const DAILY_CAST_KEYS = Object.keys(DAILY_CASTS) as DailyCast[];

/**
 * How a woman in the picture is built (Nov 20 2026): picked for who she is
 * (her cast) and turned over day to day, so the women across the feed are
 * slim, curvy, athletic, soft and strong like real women who train, and
 * only a physique athlete is visibly muscular. Left alone, an image model
 * draws a "strong" woman with a man's or a bodybuilder's upper body.
 */
export type WomanBuild = "slim" | "curvy" | "athletic" | "soft" | "strong" | "toned";
export const WOMAN_BUILDS: Record<WomanBuild, string> = {
  slim: "slim and lightly toned, a slender natural frame",
  curvy: "curvy, a fuller figure with natural hips and thighs and softly toned arms",
  athletic: "athletic and fit, light natural tone in her arms and shoulders and strong legs",
  soft: "an ordinary, soft everyday body that hasn't been training long, no visible muscle definition",
  strong: "a naturally athletic, feminine frame, with strength suggested by her posture and balanced hips and legs; softly contoured shoulders and arms, no prominent muscle separations",
  toned: "lean and visibly toned with a feminine shape, defined but natural muscle in balanced proportions, never bulky",
};
export const WOMAN_BUILD_KEYS = Object.keys(WOMAN_BUILDS) as WomanBuild[];
/** The builds that fit each cast, the most fitting first. */
export const CAST_WOMAN_BUILDS: Record<DailyCast, WomanBuild[]> = {
  newer_lifter: ["soft", "slim", "curvy"],
  everyday: ["slim", "curvy", "athletic", "soft"],
  powerlifter: ["strong", "curvy", "athletic"],
  physique: ["toned", "athletic"],
  masters: ["soft", "curvy", "slim", "athletic"],
  coach_athlete: ["athletic", "strong", "curvy", "slim"],
  crew: ["slim", "curvy", "athletic", "soft"],
  hands: ["slim", "athletic"],
  no_people: [],
};

/** A woman's build for a cast on a day: the cast's builds in turn, so two posts in a row rarely share one. */
export function womanBuildFor(cast: DailyCast | string | null | undefined, day: string | null | undefined): WomanBuild | null {
  const builds = cast && cast in CAST_WOMAN_BUILDS ? CAST_WOMAN_BUILDS[cast as DailyCast] : CAST_WOMAN_BUILDS.everyday;
  if (!builds.length) return null;
  const n = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000) : 0;
  return builds[((n % builds.length) + builds.length) % builds.length];
}

/** How women and men are drawn in every picture with people in it (the picture prompt and the concept's casting). */
export const WOMEN_LOOK =
  "Default art direction for adult women: a naturally feminine, fit or everyday athletic silhouette, softly contoured shoulders and upper arms, a natural waist, proportionate thighs and calves, and minimal visible muscle separation. Show athletic ability through posture, technique and expression rather than muscular size. Keep a variety of slim, curvy, soft and athletic builds; never make every woman slender or identical. Avoid pronounced deltoid caps, traps, biceps, forearm veins, sharply separated quadriceps, oversized thighs or bodybuilder-style shading. Even when lifting heavy, keep the same natural proportions and soft contours. Only when the subject is explicitly a physique athlete may more visible muscle definition be appropriate; keep it balanced and realistic. Natural expressive facial features, adult proportions, practical training clothes, no sexualized posing. This casting instruction takes priority over generic descriptions of strength or muscular shading in the scene or style reference.";
export const MEN_LOOK =
  "Men are athletic and as muscular as who they are calls for (an everyday lifter fit, a powerlifter thick and strong, a physique athlete lean and defined), in natural proportions, never oversized arms or shoulders.";

/** The colours: a different palette post to post, every one bright and true, never a single colour cast. */
export const DAILY_PALETTES: Record<DailyPalette, { name: string; look: string }> = {
  crisp_white: { name: "Crisp white", look: "white walls and pale grey floors, black and steel equipment, clean and airy" },
  cool_blue: { name: "Cool blue", look: "fresh blues and slate greys with plenty of white" },
  sage_cream: { name: "Sage and cream", look: "soft sage green, cream and light wood, natural and calm" },
  plate_colours: { name: "Plate colours", look: "the bright primary colours of calibrated plates (red, blue, yellow, green) against a light grey gym" },
  navy_sky: { name: "Navy and sky", look: "navy kit and equipment against sky blue and white" },
  teal_slate: { name: "Teal and slate", look: "teal and slate grey with off-white, crisp and modern" },
  soft_pastel: { name: "Soft pastel", look: "light mint, lavender and sky tones in the background, the subject in clear true colour" },
  light_wood: { name: "Light wood", look: "pale natural wood platforms and benches with olive and off-white, warm only in the wood itself" },
};
export const DAILY_PALETTE_KEYS = Object.keys(DAILY_PALETTES) as DailyPalette[];

/** The kinds of post, and how each should feel in the frame. */
export const DAILY_KINDS: Record<DailyKind, string> = {
  educational: "clear and instructive: the thing being taught is large and easy to read, the background simple",
  technical: "precise: the position, the bar and the joints drawn so a coach could teach from it, side-on or straight-on, nothing in the way",
  motivational: "bright and forward-looking, energy without hype, never grim",
  conversational: "relaxed and relatable, an everyday gym moment anyone recognizes",
  humorous: "light and playful in the faces and body language, still grounded and adult",
};
export const DAILY_KIND_KEYS = Object.keys(DAILY_KINDS) as DailyKind[];

/** What it must never look like: a photo, a render, a dark or orange frame, exaggerated bodies, a childish look, a lifestyle scene. */
export const FILM_AVOID =
  "Avoid: an orange, amber, golden, sepia or yellow colour cast over the frame; dark or moody lighting, large black areas, heavy shadows, a spotlight in darkness, hanging lamps over a dim room, bloom, haze, smoke or a dramatic cinematic grade; photorealism or anything that reads as a photograph; 3D render, CGI, Pixar-like or video-game looks; a generic AI-art sheen (over-smoothed skin, everything glowing, random particles, melted details); exaggerated muscles, oversized arms or shoulders, visible vein maps, bodybuilder size on an everyday lifter, or every person in a black t-shirt; a woman drawn with a man's frame or a bodybuilder's upper body (broad or bulky shoulders, big traps, defined delts, biceps or back, visible abs) or a hard, masculine face; muscle mapped out muscle by muscle; chibi, cutesy, moe, kids' cartoon or western-cartoon proportions, giant eyes or exaggerated comedic faces; anyone who looks under 20, school uniforms, fanservice or sexualized poses; a muddy brown or grey palette or washed-out colour; a busy frame where the subject gets lost at phone size; a motivational-poster composition or a character posing for the viewer; lifestyle scenes with no training in them (beaches, brunch, parties, a stroll in the park); equipment where it couldn't be (a rack or barbell in a kitchen or a living room that isn't set up for training); stock-photo staging; brand names, logos, readable text, subtitles, speech bubbles or watermarks.";

/** The avoid list for a treatment: a photograph must not look drawn or rendered, everything else must not look like a photograph. */
export function filmAvoid(_rendering?: string | null): string {
  return FILM_AVOID;
}

export const DAILY_STYLES: Record<DailyStyle, { name: string; look: string }> = {
  wide_moment: { name: "Establishing shot", look: "a wide establishing shot of the place, the athlete part of the whole scene, the background doing some of the storytelling but never crowding the subject." },
  medium_candid: { name: "Mid-shot", look: "a mid-shot mid-set or just after it, posture, face and hands showing the work and what they're thinking." },
  two_people: { name: "Two-shot", look: "a two-shot of a coach and an athlete (or two training partners) in a real coaching moment: a cue, a spot, watching a set video together, one face in sharp focus." },
  group: { name: "Ensemble", look: "an ensemble shot of a training group or a meet team around a rack or the platform, loading plates, watching a lift, each person distinct." },
  in_action: { name: "The lift", look: "the lift mid-rep, side-on or three-quarter so the technique reads, the bar loaded the same on both sides and the position correct." },
  close_detail: { name: "Insert close-up", look: "a tight close-up on the detail that teaches it: hands on the knurl, a belt being braced, a foot set for the pull, small plates and collars." },
  over_shoulder: { name: "Over the shoulder", look: "over the athlete's shoulder: the loaded bar waiting in the rack or on the platform ahead, a coach or judges in the distance, the moment before." },
  low_angle: { name: "Low angle", look: "a low angle looking up at the athlete under or behind the bar, the bright ceiling above, side-on enough that the position reads." },
  framed_view: { name: "Framed", look: "framed through the rack uprights, a doorway or between other lifters, as if watching the set from the side of the room." },
  overhead: { name: "From above", look: "a high or top-down angle: an athlete's stance on the platform, the plates laid out, a bar and its collars, what's on the bench." },
  two_frames: { name: "Split panel", look: "two panels side by side of the same athlete and place (the setup and the lockout, the warm-up and the top set, the first rep and the last), the point living between them." },
  side_profile: { name: "Side-on", look: "a clean side-on view of the person or the lift at eye level, the position large and easy to read, a simple background behind." },
  still_life: { name: "Still life", look: "an arranged still life of the few objects that make the point (plates, a bar, shoes, a belt, food containers, a stopwatch), no people, composed with space around them." },
};
export const DAILY_STYLE_KEYS = Object.keys(DAILY_STYLES) as DailyStyle[];

/** The light: bright and balanced, a different one post to post, never dark or orange. */
export const DAILY_LIGHTS: Record<DailyLight, { name: string; look: string }> = {
  big_windows: { name: "Big windows", look: "bright, even daylight from big windows, neutral whites and soft open shadows" },
  clean_gym_light: { name: "Clean gym light", look: "the clean, even white light of a modern gym's ceiling panels, no hot spots, every corner readable" },
  fresh_morning: { name: "Fresh morning", look: "crisp early-morning daylight, cool fresh tones, pale blue in the shadows" },
  open_door: { name: "Open door", look: "daylight pouring in through a big open door or roll-up door, the room bright and airy" },
  soft_daylight: { name: "Soft daylight", look: "soft, even daylight from a bright cloudy sky, gentle shadows and clear, true colour" },
  skylight_noon: { name: "Skylight noon", look: "bright, clean midday light from skylights, crisp shadows, everything vivid and clear" },
  open_air: { name: "Outdoors", look: "open-air daylight under a clear blue sky, crisp and fresh" },
  bright_hall: { name: "Bright hall", look: "a bright, evenly lit hall, the platform lit clean and white and the people around it lit too, nothing falling into darkness" },
};
export const DAILY_LIGHT_KEYS = Object.keys(DAILY_LIGHTS) as DailyLight[];
/** Earlier looks' light (the anime_v1 frames', the photos' and the 2D film's), for the names of days made before. */
export const LEGACY_LIGHT_NAMES: Record<string, string> = {
  dawn_shafts: "Dawn shafts",
  late_sun: "Late sun",
  night_session: "Night session",
  meet_spotlights: "Meet spotlights",
  warm_up_buzz: "Warm-up room",
  rainy_night: "Rainy night",
  rim_backlight: "Rim light",
  window_daylight: "Window daylight",
  overhead_gym: "Gym lights",
  garage_daylight: "Garage daylight",
  side_window: "Side window",
  skylight: "Skylights",
  evening_gym: "Evening gym",
  meet_platform: "Meet platform",
  warm_up_room: "Warm-up room",
  golden_teal: "Golden and teal",
  coral_turquoise: "Coral and turquoise",
  sunset_violet: "Sunset pink and violet",
  blue_amber: "Blue and amber",
  green_peach: "Green and peach",
  morning_sun: "Morning sun",
  clear_noon: "Clear noon",
  gym_glow: "Gym glow",
  neon_night: "Neon night",
};

/** Where it happens: a different place post to post, every one somewhere training (or getting ready for it) happens, never a lifestyle scene. */
export const DAILY_SETTINGS: Record<DailySetting, { name: string; look: string }> = {
  powerlifting_club: { name: "Powerlifting club", look: "a bright, tidy powerlifting club: light walls, wooden platforms, a monolift, calibrated plates in red, blue, yellow and green on trees, big windows" },
  commercial_strength: { name: "Commercial gym", look: "the strength area of a big commercial gym: a row of power racks and benches, mirrors, dumbbells beyond, other members training" },
  garage_gym: { name: "Garage gym", look: "a tidy home garage gym with the door open to daylight: one power rack, a plywood-and-rubber platform, iron plates, tools on a pegboard" },
  university_weight_room: { name: "University weight room", look: "a university strength room: long rows of platforms and racks, team colours on the walls, high ceilings, bright and clean" },
  performance_gym: { name: "Performance gym", look: "a modern performance gym: white walls, big windows, a turf lane, racks and dumbbells, a few plants, light and airy" },
  community_gym: { name: "Community gym", look: "a community rec-centre weight room: a few racks and benches, people of every age and ability training, a window onto a gymnasium" },
  home_training: { name: "Home training", look: "a bright spare room or corner of a home set up for training: an adjustable bench, dumbbells, bands or a small rack, a window" },
  open_air_yard: { name: "Open-air yard", look: "an open-air training yard: racks and a platform on rubber flooring outside, a fence and trees beyond" },
  bodybuilding_gym: { name: "Bodybuilding gym", look: "a serious bodybuilding gym: rows of machines and cable stations, dumbbell racks, mirrors, a hack squat and leg press" },
  recovery_corner: { name: "Recovery corner", look: "a bright recovery corner of a gym: stretching mats, foam rollers, a massage table, water bottles, a window" },
  meal_prep: { name: "Meal prep", look: "a bright home kitchen counter during meal prep: containers of rice, chicken and vegetables, a water bottle, a gym bag by the door; no rack, barbell or plates in a kitchen (only for a post about food)" },
  coach_corner: { name: "Coach's corner", look: "a coach's corner beside the gym floor: a small desk, a laptop and a phone on a tripod (screens turned away or blank), the racks behind" },
  meet_platform: { name: "Meet platform", look: "a powerlifting meet in a bright hall: the competition platform, three judges' chairs, the scorer's table, spotters and loaders, an audience in the stands" },
  meet_warm_up: { name: "Meet warm-up room", look: "a meet's warm-up room: several racks and benches shared by lifters and coaches, kit bags, attempt cards, handlers loading plates" },
};
export const DAILY_SETTING_KEYS = Object.keys(DAILY_SETTINGS) as DailySetting[];

/** Shots and lights from earlier looks, for the names of days made before. */
export const LEGACY_SHOT_NAMES: Record<string, string> = {
  backlit: "Silhouette and rim light",
  phone_story: "Phone story",
  golden_hour: "Golden hour",
  blue_hour: "Blue hour",
  morning_window: "Morning window",
  warm_lamp: "Warm lamp",
  overcast: "Overcast",
  gym_morning: "Gym morning",
  rainy_evening: "Rainy evening",
  night_city: "Night city",
  sunrise: "Sunrise",
};

/** The first version's media, for the names of days made before the 2D film look. */
export const LEGACY_STYLE_NAMES: Record<string, string> = {
  photo: "Photo",
  illustration: "Illustration",
  cinematic_photo: "Cinematic photo",
  minimal_illustration: "Minimal illustration",
  pencil_sketch: "Pencil sketch",
  ink_drawing: "Ink drawing",
  watercolor: "Watercolour",
  vintage_fitness: "Vintage fitness art",
  editorial_illustration: "Editorial illustration",
  conceptual: "Conceptual art",
  comic: "Comic",
  typography: "Typography",
  mixed_media: "Mixed media",
  graphic_design: "Graphic design",
};

/* ------------------------------------------------------------------ */
/*  Sunday                                                             */
/* ------------------------------------------------------------------ */

/**
 * Sunday's post (the day's `faith` flag) can lean on a principle the Bible
 * teaches that good training shares, in his own plain words. No verse goes
 * under it any more (Nov 8 2026: "I don't want full on bible verses in post
 * remove the verses. It can use some biblical principals but not that
 * extreme"), and a caption that quotes or names one is refused
 * (`captionProblems`).
 */
export const SUNDAY_PRINCIPLE =
  "SUNDAY: rest and reset. Today the post can lean on a principle the Bible teaches that good training shares too (rest, gratitude, patience, humility, consistency, looking after the body you've got), said in plain lifting terms the way he'd say it about training. Never a Bible verse, a scripture quote or a reference, never God or Jesus by name, never preaching: someone who doesn't share his faith reads it as good training advice.";

/** The post's words: the caption alone, Sunday's too (the same as the SQL `community_daily_visual_caption`). */
export function dailyCaption(line: string): string {
  return line.trim();
}


/* ------------------------------------------------------------------ */
/*  Learning                                                           */
/* ------------------------------------------------------------------ */

/** One posted daily picture and how the crew took it (community_daily_visual_stats). */
export type VisualStat = {
  day: string;
  theme: DailyTheme;
  audience: DailyAudience;
  style: DailyStyle | string;
  format?: DailyFormat | string | null;
  topic?: DailyTopic | string | null;
  pillar?: DailyPillar | string | null;
  crowd?: DailyCrowd | string | null;
  mood?: DailyMood | string | null;
  line: string;
  shot?: string | null;
  viewers: number;
  likers: number;
  commenters: number;
  /** Commenters who wrote something real (more than a few words or a reply), not just an emoji. */
  meaningful?: number;
  savers: number;
  /** Shared to a story or reposted. */
  sharers?: number;
  reached: number;
  stopped: number;
  median_ms: number | null;
};

/** Below this many posts a pillar, angle, style or form is still a guess. */
export const LEARN_MIN_POSTS = 3;
/** How often the next post is offered something that hasn't proven itself yet, so it keeps finding out. */
export const EXPLORE_SHARE = 0.25;
/** A caption past this is "long" for the learning (about 70 words and up). */
export const LONG_CAPTION = 420;

/**
 * How well one did: what people did with it per person who saw it (a real
 * comment, a save and a share count far more than a like: they're the
 * satisfying interactions, not just a scroll-by), plus how many stopped on it.
 */
export function visualScore(s: VisualStat): number {
  const seen = Math.max(s.viewers, s.likers, 1);
  const points = s.likers + 3 * s.commenters + 2 * (s.meaningful ?? 0) + 4 * s.savers + 5 * (s.sharers ?? 0);
  const hold = s.reached >= 3 ? s.stopped / s.reached : 0.5;
  // smoothed toward one reaction in three views, so a single like on two views isn't a landslide
  return (points + 0.33 * 3) / (seen + 3) + 0.5 * hold;
}

export type Arm = { n: number; mean: number };
const arm = (xs: VisualStat[]): Arm => ({ n: xs.length, mean: xs.length ? xs.reduce((t, s) => t + visualScore(s), 0) / xs.length : 0 });
function arms<K extends string>(stats: VisualStat[], key: (s: VisualStat) => string | null | undefined, keys: readonly K[]): Record<K, Arm> {
  return Object.fromEntries(keys.map((k) => [k, arm(stats.filter((s) => key(s) === k))])) as Record<K, Arm>;
}

export type DailyLearnings = {
  posts: number;
  pillar: Record<DailyPillar, Arm>;
  style: Record<DailyStyle, Arm>;
  format: Record<DailyFormat, Arm>;
  topic: Record<DailyTopic, Arm>;
  audience: Record<DailyAudience, Arm>;
  crowd: Record<DailyCrowd, Arm>;
  length: { short: Arm; long: Arm };
  best: VisualStat[];
  worst: VisualStat[];
};

export function learnDailyVisuals(stats: VisualStat[]): DailyLearnings {
  const ranked = [...stats].sort((a, b) => visualScore(b) - visualScore(a));
  return {
    posts: stats.length,
    pillar: arms(stats, (s) => pillarOf(s), DAILY_PILLAR_KEYS),
    style: arms(stats, (s) => s.style, DAILY_STYLE_KEYS),
    format: arms(stats, (s) => s.format, DAILY_FORMAT_KEYS),
    topic: arms(stats, (s) => s.topic, DAILY_TOPIC_KEYS),
    audience: arms(stats, (s) => s.audience, ["women", "men", "everyone"] as const),
    crowd: arms(stats, (s) => s.crowd, CROWD_ORDER),
    length: { short: arm(stats.filter((s) => s.line.length <= LONG_CAPTION)), long: arm(stats.filter((s) => s.line.length > LONG_CAPTION)) },
    best: ranked.slice(0, 3),
    worst: ranked.length > 5 ? ranked.slice(-2) : [],
  };
}

/** Proven ones first (best mean), then the untried, then the proven-weak; `rand` < EXPLORE_SHARE puts an untried one first. */
function rank<K extends string>(keys: K[], a: Record<K, Arm>, rand: number): K[] {
  const proven = keys.filter((k) => a[k].n >= LEARN_MIN_POSTS).sort((x, y) => a[y].mean - a[x].mean);
  const avg = proven.length ? proven.reduce((t, k) => t + a[k].mean, 0) / proven.length : 0;
  const strong = proven.filter((k) => a[k].mean >= avg);
  const weak = proven.filter((k) => a[k].mean < avg);
  const untried = keys.filter((k) => a[k].n < LEARN_MIN_POSTS);
  // a stable spin of the untried, so the same one isn't always offered first
  const spun = untried.map((k, i) => ({ k, o: (i * 7 + Math.floor(rand * 997)) % untried.length })).sort((x, y) => x.o - y.o).map((x) => x.k);
  return rand < EXPLORE_SHARE ? [...spun, ...strong, ...weak] : [...strong, ...spun, ...weak];
}

/** How far the learning may move a category from its starting share, either way. */
export const PILLAR_NUDGE = { min: 0.75, max: 1.3 } as const;

/**
 * The mix to aim for: the starting shares, each nudged (within PILLAR_NUDGE)
 * by how its posts do against the others once it has LEARN_MIN_POSTS of them.
 */
export function pillarShares(l: Pick<DailyLearnings, "pillar">): Record<DailyPillar, number> {
  const proven = DAILY_PILLAR_KEYS.filter((k) => l.pillar[k].n >= LEARN_MIN_POSTS);
  const avg = proven.length ? proven.reduce((t, k) => t + l.pillar[k].mean, 0) / proven.length : 0;
  const raw = Object.fromEntries(
    DAILY_PILLAR_KEYS.map((k) => {
      const base = DAILY_PILLARS[k].share;
      const m = proven.includes(k) && avg > 0 ? Math.min(PILLAR_NUDGE.max, Math.max(PILLAR_NUDGE.min, l.pillar[k].mean / avg)) : 1;
      return [k, base * m];
    }),
  ) as Record<DailyPillar, number>;
  const total = DAILY_PILLAR_KEYS.reduce((t, k) => t + raw[k], 0);
  return Object.fromEntries(DAILY_PILLAR_KEYS.map((k) => [k, raw[k] / total])) as Record<DailyPillar, number>;
}

/** The days a category's share is counted over. */
export const PILLAR_WINDOW = 20;

const dowOf = (day: string) => ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
const gap = (a: string, b: string) => Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000;

/**
 * Today's category, best first: the one furthest behind its share over the
 * days around it (PILLAR_WINDOW), plus the weekday's small lean. Never the
 * same as the day before or after.
 */
export function pickPillars(l: Pick<DailyLearnings, "pillar">, day: string, around: { day: string; pillar?: DailyPillar | string | null }[], rand: () => number = Math.random): DailyPillar[] {
  const shares = pillarShares(l);
  const others = around.filter((a) => a.day !== day && a.pillar && a.pillar in DAILY_PILLARS);
  const window = others.filter((a) => gap(a.day, day) <= PILLAR_WINDOW);
  const n = window.length + 1;
  const count = (p: DailyPillar) => window.filter((a) => a.pillar === p).length;
  const neighbours = new Set(others.filter((a) => gap(a.day, day) === 1).map((a) => a.pillar));
  const lean = DAILY_THEMES[themeForDow(dowOf(day))].lean;
  const allowed = DAILY_PILLAR_KEYS.filter((p) => !neighbours.has(p));
  const pool = allowed.length ? allowed : DAILY_PILLAR_KEYS;
  const score = (p: DailyPillar) => shares[p] * n - count(p) + (lean[p] ?? 0) + rand() * 0.05;
  return pool.map((p) => ({ p, s: score(p) })).sort((a, b) => b.s - a.s).map((x) => x.p);
}

export type Recent = {
  day: string;
  style?: string | null;
  light?: string | null;
  format?: string | null;
  topic?: string | null;
  pillar?: string | null;
  mood?: string | null;
  caption?: string | null;
  /** The picture it had (concept.visual), so the next one doesn't repeat it. */
  visual?: string | null;
  /** Where it happened (concept.setting), so the next one is somewhere else. */
  setting?: string | null;
  /** Who was in it (concept.cast), its colours (concept.palette) and how it was drawn (concept.rendering). */
  cast?: string | null;
  palette?: string | null;
  rendering?: string | null;
};

/** An angle isn't used again for this many days (about 12 posts at 3 a week). */
export const TOPIC_GAP_DAYS = 28;

export type Choices = {
  pillar: DailyPillar;
  topics: DailyTopic[];
  formats: DailyFormat[];
  styles: DailyStyle[];
  lights: DailyLight[];
  settings?: DailySetting[];
  /** Who can be in it, the kinds not in the last two pictures first. */
  casts?: DailyCast[];
  /** The palettes not used in the last three pictures, shuffled. */
  palettes?: DailyPalette[];
  /** The treatments: photography and the technical drawing always, another only if it wasn't in the last three (never anime twice running). */
  renderings?: DailyRendering[];
};

/** A place isn't offered first again for this many days (about 3 posts at 3 a week). */
export const SETTING_GAP_DAYS = 8;

/**
 * What the next concept may use: today's pillar (`pickPillars`, or the one
 * asked for), its angles not used in the last 4 weeks, its forms not used in
 * the last 2 days, shots not used in the last 4 and light not in the last 3,
 * best first. `recent` is the days around, nearest last.
 */
export function pickChoices(
  l: DailyLearnings,
  o: { day: string; recent: Recent[]; rand?: () => number; style?: DailyStyle | null; pillar?: DailyPillar | null },
): Choices {
  const rand = o.rand ?? Math.random;
  const near = (n: number) => o.recent.filter((r) => gap(r.day, o.day) <= n && r.day !== o.day);
  const used = (n: number, f: (r: Recent) => string | null | undefined) => new Set(near(n).map(f).filter(Boolean) as string[]);
  const pillar = o.pillar ?? pickPillars(l, o.day, o.recent.map((r) => ({ day: r.day, pillar: pillarOf(r) })), rand)[0];
  const usedTopics = used(TOPIC_GAP_DAYS, (r) => r.topic);
  const all = topicsOf(pillar);
  const fresh = all.filter((t) => !usedTopics.has(t));
  const topics = rank(fresh.length ? fresh : all, l.topic, rand());
  const usedFormats = used(2, (r) => r.format);
  const fits = DAILY_PILLARS[pillar].formats;
  const formats = [...rank(fits.filter((f) => !usedFormats.has(f)), l.format, rand()), ...fits.filter((f) => usedFormats.has(f))];
  const usedStyles = used(4, (r) => r.style);
  const styles = o.style ? [o.style] : rank(DAILY_STYLE_KEYS.filter((s) => !usedStyles.has(s)), l.style, rand());
  const usedLights = used(3, (r) => r.light);
  const spin = Math.floor(rand() * DAILY_LIGHT_KEYS.length);
  const lights = DAILY_LIGHT_KEYS.filter((k) => !usedLights.has(k)).map((k, i, a) => a[(i + spin) % a.length]);
  // places not used in the last week first (shuffled), the rest after: a meet angle can still go to the meet
  const usedSettings = used(SETTING_GAP_DAYS, (r) => r.setting);
  const turn = Math.floor(rand() * DAILY_SETTING_KEYS.length);
  const spun = DAILY_SETTING_KEYS.map((_, i, a) => a[(i + turn) % a.length]);
  const settings = [...spun.filter((k) => !usedSettings.has(k)), ...spun.filter((k) => usedSettings.has(k))];
  // a kind of person not in the last two pictures first (shuffled), so the feed isn't one lifter over and over
  const usedCasts = new Set(lastPictures(o.recent, o.day, 2).map((r) => r.cast).filter(Boolean) as string[]);
  const castTurn = Math.floor(rand() * DAILY_CAST_KEYS.length);
  const castSpun = DAILY_CAST_KEYS.map((_, i, a) => a[(i + castTurn) % a.length]);
  const casts = [...castSpun.filter((k) => !usedCasts.has(k)), ...castSpun.filter((k) => usedCasts.has(k))];
  // a palette not in the last three pictures
  const usedPalettes = new Set(lastPictures(o.recent, o.day, 3).map((r) => r.palette).filter(Boolean) as string[]);
  const palTurn = Math.floor(rand() * DAILY_PALETTE_KEYS.length);
  const palettes = DAILY_PALETTE_KEYS.map((_, i, a) => a[(i + palTurn) % a.length]).filter((k) => !usedPalettes.has(k));
  // photography and the technical drawing are the identity; an illustrated or anime treatment only when none of the last three used it,
  // and no two anime-family pictures in a row (Nov 25 2026: the feed read as an anime feed)
  const usedRenderings = new Set(lastPictures(o.recent, o.day, 3).map((r) => r.rendering).filter(Boolean) as string[]);
  const ANIME = new Set<string>(["anime", "soft_anime", "manga_colour"]);
  const lastWasAnime = lastPictures(o.recent, o.day, 1).some((r) => !r.rendering || ANIME.has(r.rendering));
  // Dec 4 2026: anime is the medium every day; only the anime treatment varies (key art always, a softer or manga take when not in the last three)
  void ANIME; void lastWasAnime;
  const renderings = HOUSE_RENDERINGS.filter((k) => k === "anime" || !usedRenderings.has(k));
  return {
    pillar,
    topics,
    formats,
    styles: styles.length ? styles : DAILY_STYLE_KEYS,
    lights: lights.length ? lights : DAILY_LIGHT_KEYS,
    settings,
    casts,
    palettes: palettes.length ? palettes : DAILY_PALETTE_KEYS,
    renderings,
  };
}

/** The last `n` pictures before (or around) the day, nearest last: what the next one shouldn't repeat. */
function lastPictures(recent: Recent[], day: string, n: number): Recent[] {
  return recent
    .filter((r) => r.day !== day && gap(r.day, day) <= 21)
    .sort((a, b) => gap(b.day, day) - gap(a.day, day))
    .slice(-n);
}

/** What's worked, in plain words, for the writer and the coach's card. */
export function learningsText(l: DailyLearnings): string {
  if (l.posts < LEARN_MIN_POSTS) return "Not enough posted yet to tell what works. Trying the full mix of categories, shots and forms.";
  const best = <K extends string>(a: Record<K, Arm>, name: (k: K) => string) =>
    (Object.keys(a) as K[])
      .filter((k) => a[k].n >= 2)
      .sort((x, y) => a[y].mean - a[x].mean)
      .slice(0, 2)
      .map(name);
  const out: string[] = [];
  const pillars = best(l.pillar, (k) => DAILY_PILLARS[k as DailyPillar].name);
  if (pillars.length) out.push(`Categories landing best: ${pillars.join(", ")}.`);
  const topics = best(l.topic, (k) => DAILY_TOPICS[k as DailyTopic].name.toLowerCase());
  if (topics.length) out.push(`Angles landing: ${topics.join(", ")}.`);
  const formats = best(l.format, (k) => DAILY_FORMATS[k as DailyFormat].name.toLowerCase());
  if (formats.length) out.push(`Best caption forms: ${formats.join(", ")}.`);
  const styles = best(l.style, (k) => DAILY_STYLES[k as DailyStyle].name.toLowerCase());
  if (styles.length) out.push(`Best shots so far: ${styles.join(", ")}.`);
  const { short, long } = l.length;
  if (short.n >= LEARN_MIN_POSTS && long.n >= LEARN_MIN_POSTS)
    out.push(long.mean > short.mean ? "Longer captions score higher on engagement and attention." : "Shorter captions score higher on engagement and attention.");
  return out.length ? out.join(" ") : "Too close to call yet. Still trying the full mix.";
}

/* ------------------------------------------------------------------ */
/*  The concept: the moment, the picture, three caption drafts          */
/* ------------------------------------------------------------------ */

export type DailyConcept = {
  pillar: DailyPillar;
  /** The angle (stored as `topic`). */
  topic: DailyTopic;
  crowd: DailyCrowd;
  mood: DailyMood;
  situation: string;
  /** What makes it worth reading: the realization, the joke, the twist (kept for the first version's days). */
  tension: string;
  /** The one idea it lands on. */
  message: string;
  format: DailyFormat;
  /** The shot. */
  style: DailyStyle;
  light: DailyLight;
  /** The anime direction: the lift as a key frame, a character moment or an insert close-up. */
  art: DailyArt;
  /** Where it happens: a different place post to post. */
  setting?: DailySetting;
  /** How it's drawn (anime key art most days); missing on days made before the second look. */
  rendering?: DailyRendering;
  /** Who's in it (or nobody), built like who they are. */
  cast?: DailyCast;
  /** How a woman in it is built (her cast's builds in turn day to day): never a man's or a bodybuilder's upper body. */
  womanBuild?: WomanBuild | null;
  /** Its colours, a different palette post to post. */
  palette?: DailyPalette;
  /** The post read before the picture is planned: what kind of post, about what, for whom, how best to show it. */
  read?: DailyRead;
  /** The frame: who's in it, what they're doing and feeling, where, what's around them. */
  visual: string;
  /** Words in the scene (a text on a phone, a note, a speech bubble), exactly, or "" for none. */
  typography: string;
  /** The writer's drafts (up to three), before the checks and the editor. */
  drafts: string[];
  /** Each draft's form, in the same order (the chosen one's becomes `format`). */
  draftForms: DailyFormat[];
  /** The chosen, polished caption. */
  caption: string;
};

/** The art director's read of a post, before its picture is planned. */
export type DailyRead = {
  kind: DailyKind;
  /** Powerlifting, bodybuilding, general strength, recovery, nutrition or mindset. */
  discipline: string;
  /** Who it speaks to most. */
  audience: string;
  /** The best way to show it, in a sentence. */
  show: string;
  /** Whether people are needed, and how many. */
  people: "none" | "hands" | "one" | "two" | "group";
};

/**
 * His voice, from the coach's own words: how he'd actually type a post (Nov 8
 * 2026, casual, a quick thought in one paragraph) and the two he wrote on Nov
 * 7. References for the writer and the editor, never templates (each is
 * checked against so none can come back near word for word, and the casual
 * one's lowercase and "lol" are his habits sometimes, not a format).
 */
export const VOICE_EXAMPLES = [
  `i think sometimes people get too caught up in how much time they're spending at the gym. if you're getting your main work done, progressing and recovering properly then that's what matters. some sessions are gonna take longer especially when you're lifting heavier but that doesn't mean you need to be there for 3 hours every time lol`,
  `Being in the gym for 3 hours doesn't automatically mean you trained harder.

I care about the quality of your working sets, not how long you occupied a bench.

If your main lifts are progressing, your accessories have a purpose, and you're recovering between sessions, we're doing something right.

More work isn't always better work. Stop confusing time spent training with productive training.`,
  `Your rest day is part of your program. Not a day you failed to train.

You don't get stronger just because you accumulated more fatigue. You get stronger when your body adapts to the training you've already done.

If your performance keeps declining, adding another hard session probably isn't the answer.

The goal isn't to see how much work you can survive. It's to find how much productive work you can recover from.`,
] as const;
/** The examples as one block, for the prompts. */
export const VOICE_EXAMPLE = VOICE_EXAMPLES.join("\n\n---\n\n");

/** The examples' own lines, which a caption never borrows. */
export const EXAMPLE_LINES = [
  "rest day is part of your program",
  "a day you failed to train",
  "how much work you can survive",
  "productive work you can recover from",
  "how long you occupied a bench",
  "time spent training with productive training",
  "more work isn't always better work",
  "we're doing something right",
  "too caught up in how much time",
  "getting your main work done",
  "there for 3 hours every time",
] as const;

/** What it must never sound like: the post he pointed to as scripted (Nov 5's), and the motivation-page lines he banned (Nov 7). */
export const NOT_HIS_VOICE = `Signs you're not "starting over" again, you're just a guy who trains now:

Alarm goes off and you just stand up.
You pack your bag before bed without thinking.
The old you would be shocked. The new you just calls it Thursday.

---

Rest days matter too! Remember to listen to your body and give yourself grace. Every little bit counts. You got this! 💪`;

/** How he writes, said once for the writer, the editor and a rewrite. */
export const VOICE_GUIDE = `HOW JARED WRITES
He's a powerlifting coach who knows his stuff, typing a post to his crew himself. It should read like he wrote it on his phone, not like it was professionally edited. These are him (references for the voice, never templates: don't copy their lines, openings, topics or habits):

${VOICE_EXAMPLE}

Conversational, direct and confident, and he knows the training: execution, recovery, effort, measurable progress. Athlete to athlete, he respects the reader. Sometimes dry or a little sarcastic, never mean. Every post leaves a lifter with something real about their training. Not every post is technical: sometimes it's a quick observation about how lifters train, an opinion, or something competitive lifting teaches, said as a pattern he sees, never as a story or result he didn't live. No generic motivation and no positivity for its own sake.

This is NOT him (scripted copywriting, or a fitness motivation page):

${NOT_HIS_VOICE}

HOW IT READS
- Natural and a bit imperfect, the way people actually write posts. Casual grammar is fine: contractions, a sentence fragment, a run-on joined with "and" or "but", a sentence that starts lowercase. Some posts are lowercase all the way through, some use normal capitals, most are somewhere in between. Vary it from post to post.
- No fixed shape. Don't force a hook, an explanation and a conclusion into every post. Sometimes it's one paragraph, sometimes two to four short thoughts, sometimes he explains something in detail, sometimes it's a quick observation. Not every sentence needs to sound crafted, and the post doesn't need a closing line.
- Easy to read on a phone. One paragraph is fine for a quick thought typed in one go (like his first example); anything longer goes in short paragraphs (one to three sentences, a blank line between them), never a wall of five sentences. Put the lifting decision, mistake or surprising observation in the first sentence so it makes sense before a reader taps more. Pay off that opening in the caption. One idea a post: say it, back it up, stop. Cut anything that restates the line before it or explains what a lifter already knows.
- Words he uses ("i think", "honestly", "gonna", "lol") are his habits, not a format: at most one or two in a post, and most posts have none of them. Never start a post the same way as a recent one.
- Never misspell a word or break grammar on purpose to sound human. Apostrophes stay in (don't, you're, that's).
- About 25 to 100 words. No hashtags, no @tags, no em dashes or semicolons, at most one emoji (usually none), no exclamation-mark hype, no formal transitions ("however", "additionally", "moreover", "furthermore", "in conclusion", "ultimately", "that said").
- Plain words. Training terms lifters use are fine (RPE, top set, back-off sets, bar speed, lockout, hypertrophy); explain anything past that.
- The coaching is accurate even when the writing is casual. Never invent. No personal stories (with or without the "I": no "yesterday a client", no "when I started lifting"), no clients, athletes or results, no studies, research, statistics or percentages (the lessons carry the research, with their sources). An established principle said plainly, his opinion as his, in his own words each time (not the same stock phrase like "my rule of thumb" post after post), and where it depends on the lifter, say so.
- Never these lines or anything like them: "every little bit counts", "give yourself grace", "remember to listen to your body", "you got this", "movement is medicine", "there are worse places to spend your time", "trust the process", "no excuses", "your future self".
- No AI tells ("here's the thing", "the truth is", "let that sink in", "at the end of the day", "the key takeaway", "dive into", "journey", "game changer").
- Never these shapes: a list post or a setup line ending in a colon, a "me: / my legs:" script, a little scene narrated to "you" ("you walk in… you load the bar… you realize…"), "the old you / the new you", "it's not X, it's Y" more than once, words in scare quotes, a moral or slogan to end on.
- Bodies: strength and performance, never how someone looks. Blunt about the training, never about the person.
- No names (his shows on the post). No Bible verses, scripture quotes or references and no preaching.`;

export const CONCEPT_PROMPT = `You write one Athlete Insight for the JF Effect community feed, as Jared McIntyre, the powerlifting coach who runs it. The crew is men and women who lift, from newer lifters to competitive powerlifters. A post is a picture and a caption made together, and it should be worth opening the app for: one real training idea a lifter can use, from a coach who knows his stuff, written the way he'd type it himself. Not another fitness motivation page.

${VOICE_GUIDE}

WORK IT OUT IN THIS ORDER
1. The category is given. Pick one angle from its list.
2. The point: what he wants a lifter to understand or do, in one plain sentence. It must be true for most lifters and defensible to another good coach.
3. Read the post like an art director before you plan any picture ("read"): what it communicates; what kind of post it is (educational, technical, motivational, conversational or humorous); its discipline (powerlifting, bodybuilding, general strength, recovery, nutrition or mindset); who it speaks to most; the best way to show it (a lift, a moment between people, one or two objects, a comparison); and whether people are needed at all (often they aren't: a still life of the right objects or a pair of hands can say it better).
4. Pick one detail the artist can actually draw: the change plate in a hand, the position of a bar, the place someone pauses. Build a frame around it. The caption should explain what that detail means for a lifting decision. A reader should know one thing to look for or try next session. Vary where that payoff lands.
5. Give each draft a different opening: the choice a lifter faces, a mistake with a recognizable cost, or a detail people overlook. A teaser that could sit under any gym picture wastes the preview. Write three different captions, three takes on the point, each labelled with its form, and different in how they're written too (one a quick one-paragraph thought, another a few short lines; their length and capitals vary, and at least one is typed the casual way of his first example: lowercase starts, a run-on, nothing tidied). Pick the one that sounds most like him and is most useful first, not the most dramatic or the most polished.

THE PICTURE
- JF Effect's house style: cinematic 2D sports anime, clean cel shading, crisp line art, bright neutral daylight and one touch of red (the identity is fixed; you choose the treatment, the direction, the shot, the light, the palette, the place and who's in it). Every picture is a cinematic 2D sports anime frame (never a photograph): anime key art most days, a softer slice-of-life anime or manga colour now and then; vary the composition, never the medium. It teaches the post's point: an athlete who only saw the picture should be able to guess what the post is about.
- Bright and clear, made for a phone: daylight or clean, even indoor light, a neutral white balance, open shadows, true colour. Never dark, moody, orange, amber or golden, never a dim gym under hanging lamps, never a spotlight in darkness. One clear subject that reads at a glance.
- Start from the angle's own picture brief (given with each angle) and make it specific to the point. For example: fatigue management, an athlete resting between heavy squat sets; deadlift technique, a clean side-on view of the setup; small jumps, a pair of hands sliding small plates on; eating to train, the meal containers by the gym bag. Don't reach for the same props every time: a training log or a phone only when the post is about logging or video.
- Real places to train, drawn accurately and not always the same kind: a bright club, a commercial gym, a garage, a university room, a performance gym, a community gym, a home setup, an open-air yard, a recovery corner, the meet. Equipment drawn accurately: power racks, monolifts, competition benches, deadlift platforms, calibrated plates (red 25, blue 20, yellow 15, green 10) or bumper plates, belts, knee sleeves, lifting shoes. Equipment and technique correct: one straight barbell, the same plates on both sides with collars, the grip, stance and bar position that lift really uses.
- Tell it with the camera: an interesting angle and perspective (side-on for a lift, over the shoulder toward the platform, a tight insert on hands, a two-shot of coach and athlete, a still life from above), never a flat, centred, posed shot.
- The people (when there are any): pick who they are first ("cast"), and their body follows from that. A newer lifter or an everyday member has an ordinary, healthy build; a man who powerlifts is sturdy and thick through the middle, not shredded, and a woman who powerlifts is strong through her hips and legs with a natural feminine frame; a physique athlete is lean with natural muscle; a masters lifter looks their age. Natural arm and shoulder size, no veins mapped across them. A woman looks like a woman who trains: a feminine face, a natural female frame, slim to lightly toned arms and shoulders, her build in the words WOMEN IN IT gives for her cast; never "sturdy", "thick", "stocky", "broad" or "muscular" for a woman's shoulders, back or arms. Say their age range, gender, hair, skin tone, build and training clothes (in colour, never everyone in black), what they're doing and their expression. Across the feed there are as many women as men, every age from 20s to 60s and every body type. Never the same person, cast, place, palette or composition as a recent post.
- Mature and grounded, made for adults: never cute, childish or comedic in a cartoon way, never a teenager or a school uniform, never fanservice, never an exaggerated or bodybuilding-show physique, never undressed, measuring their body or on a scale outside a meet weigh-in, never a lifestyle scene with no training in it.
- No readable words anywhere in the frame (no speech bubbles, captions, labels or signs; a training log's, clipboard's or whiteboard's writing is unreadable scribbles and boxes; a phone or laptop screen is blank or turned away; no brand names). Never plan words into the picture ("the word REST written in"): "typography" is always "".

Answer with JSON only:
{"topic": "the angle", "mood": "...", "situation": "the moment", "idea": "the point, in one sentence", "read": {"kind": "educational, technical, motivational, conversational or humorous", "discipline": "...", "for": "who it speaks to most", "show": "the best way to show it, in a sentence", "people": "none, hands, one, two or group"}, "rendering": "...", "art": "...", "style": "the shot", "light": "...", "palette": "...", "setting": "the place", "cast": "...", "visual": "...", "typography": "...", "captions": [{"form": "...", "text": "..."}, {"form": "...", "text": "..."}, {"form": "...", "text": "..."}]}`;

/** Ends on a question mark (a closing emoji aside). */
export const endsWithQuestion = (s: string) => /\?\s*(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*\s*)?$/u.test(s.trim());

/** The places, the ones not used lately first; one used in the last week only when the moment needs it. */
export function settingLine(settings: DailySetting[], recent: Recent[], day: string): string {
  const lately = new Set(recent.filter((r) => r.day !== day && gap(r.day, day) <= SETTING_GAP_DAYS).map((r) => r.setting).filter(Boolean) as string[]);
  const fresh = settings.filter((k) => !lately.has(k));
  const used = settings.filter((k) => lately.has(k));
  const list = (ks: DailySetting[]) => ks.map((k) => `${k} = ${DAILY_SETTINGS[k].look}`).join("; ");
  return [
    `PLACE, as "setting" (pick the one that fits the moment, the first ones not used lately): ${list(fresh.length ? fresh : settings)}`,
    fresh.length && used.length ? `Used in the last week, only when the moment needs that place (a meet angle at the meet): ${list(used)}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Props that crept into picture after picture (a training log was in 4 of the
 * 7 anime_v1 frames): one in 2 of the last 4 pictures is left out of the
 * next, unless the post is about it.
 */
export const PICTURE_PROPS: { key: string; name: string; re: RegExp }[] = [
  { key: "log", name: "a training log, notebook, clipboard or program sheet", re: /\b(training log|log ?book|logbook|notebook|journal|clipboard|program sheet|the log)\b/i },
  { key: "phone", name: "a phone", re: /\bphones?\b/i },
  { key: "chalk_bowl", name: "a chalk bowl or bucket", re: /\bchalk (bowl|bucket|tray)\b/i },
  { key: "lamps", name: "hanging lamps or pendant lights", re: /\b(hanging|pendant|industrial) (lamps?|lights?)\b/i },
];
const propsIn = (text: string | null | undefined) => PICTURE_PROPS.filter((p) => p.re.test(text ?? ""));

function propsLately(recent: Recent[], day: string) {
  const last = lastPictures(recent, day, 4);
  return PICTURE_PROPS.filter((p) => last.filter((r) => p.re.test(r.visual ?? "")).length >= 2);
}

/** The props to leave out of the next picture, as a line for the writer (null when there are none). */
export function propsLine(recent: Recent[], day: string): string | null {
  const tired = propsLately(recent, day);
  return tired.length
    ? `LEAVE OUT OF THE PICTURE (in too many recent ones): ${tired.map((p) => p.name).join("; ")}. Only when the post itself is about one of them does it go in.`
    : null;
}

/** A planned picture leaning on a prop the last few pictures already had, when the post isn't about it. */
export function propRepeat(visual: string, recent: Recent[], day: string, about = ""): string | null {
  const tired = new Set(propsLately(recent, day).map((p) => p.key));
  const again = propsIn(visual).filter((p) => tired.has(p.key) && !p.re.test(about));
  return again.length ? `the picture leans on ${again.map((p) => p.name).join(" and ")} again (in two of the last four pictures): show the point another way` : null;
}

/** Today's build for a woman in each cast offered, so the women across the feed vary and none gets a bodybuilder's upper body. */
export function womenLine(casts: readonly DailyCast[], day: string): string {
  const each = casts
    .map((k) => [k, womanBuildFor(k, day)] as const)
    .filter((x): x is readonly [DailyCast, WomanBuild] => !!x[1])
    .map(([k, b]) => `${k} = ${WOMAN_BUILDS[b]}`);
  return `IF A WOMAN IS IN IT (whoever fits the post: a man or a woman, never a woman just because of this line; across the feed men and women about equally), she's built like this for her cast, written in "visual" in these words: ${each.join("; ")}. A training group's women each have a different build (slim, curvy, athletic, soft). ${WOMEN_LOOK}`;
}

export function conceptPrompt(o: {
  bodybuildingBrief?: string;
  day: string;
  theme: DailyTheme;
  audience: DailyAudience;
  crowd: DailyCrowd;
  faith: boolean;
  choices: Choices;
  learnings: string;
  best: string[];
  worst: string[];
  recent: Recent[];
  /** Captions the coach threw out: never write like these. */
  rejected?: string[];
  /** The coach's own never-say words (his voice profile). */
  neverSay?: string[];
  /** A remake of one side only: the caption to keep exactly, or the picture already made (its description). */
  keep?: { caption?: string; picture?: string; style?: DailyStyle } | null;
  /** The art direction to use (a test or the coach's pick), else the writer picks. */
  art?: DailyArt | null;
  /** What the editor said about the last drafts. */
  editorNotes?: string[];
  /** One of the two posts before had words in its picture: today's has none. */
  noWords?: boolean;
  /** A kept caption from before the categories: its angle (and so its category) is read from its words. */
  classify?: boolean;
  /** The person the post is about is a woman or a man (a test of how one is drawn); else the writer picks. */
  lead?: "woman" | "man" | null;
}): string {
  const t = DAILY_THEMES[o.theme];
  const p = DAILY_PILLARS[o.choices.pillar];
  const moods = o.classify ? [...new Set(DAILY_PILLAR_KEYS.flatMap((k) => DAILY_PILLARS[k].moods))] : p.moods;
  const ordered = [...o.recent].sort((a, b) => a.day.localeCompare(b.day)).filter((r) => r.day !== o.day);
  const before = ordered.filter((r) => r.day < o.day).slice(-2);
  const asked = before.length === 2 && before.every((r) => r.caption && endsWithQuestion(r.caption));
  return [
    o.bodybuildingBrief ? "TODAY: a bodybuilding exercise lesson." : `TODAY: ${t.idea}.`,
    o.bodybuildingBrief ?? (o.classify
      ? "CATEGORY: the one the caption below is actually about. It follows from the angle you pick as \"topic\": pick the angle closest to what the caption says, never one it doesn't touch."
      : `CATEGORY: ${p.name}. The goal: ${p.goal}. ${p.guide}`),
    `ANGLES, as "topic" (${o.classify ? "pick the one this caption is about" : "pick one, best first"}; each with the picture that teaches it): ${o.choices.topics.map((k) => `${k} = ${DAILY_TOPICS[k].idea} (picture: ${DAILY_TOPICS[k].picture})`).join("; ")}`,
    `MOOD, as "mood" (pick one): ${moods.join(", ")}`,
    `WHO IT'S FOR: ${DAILY_AUDIENCE_GUIDE.everyone} Today especially ${DAILY_CROWDS[o.crowd].guide}. Never aimed at men or women: it's about their training.`,
    o.faith ? SUNDAY_PRINCIPLE : null,
    `CAPTION FORMS, as each draft's "form" (best first; two drafts can share one): ${o.choices.formats.map((k) => `${k} = ${DAILY_FORMATS[k].guide} (up to ${DAILY_FORMATS[k].max} characters)`).join("; ")}`,
    `SHOTS, as "style" (pick the one that tells this story best, best performers first): ${o.choices.styles.map((k) => `${k} = ${DAILY_STYLES[k].look}`).join("; ")}`,
    `LIGHT, as "light" (pick the one that fits the place and moment; every one is bright): ${o.choices.lights.map((k) => `${k} = ${DAILY_LIGHTS[k].look}`).join("; ")}`,
    `PALETTE, as "palette" (pick one; these weren't in the last few pictures): ${(o.choices.palettes ?? DAILY_PALETTE_KEYS).map((k) => `${k} = ${DAILY_PALETTES[k].look}`).join("; ")}`,
    settingLine(o.choices.settings ?? DAILY_SETTING_KEYS, o.recent, o.day),
    `WHO'S IN IT, as "cast" (pick who the post is about, the first ones not in the last two pictures; "no_people" or "hands" whenever the read says people aren't needed): ${(o.choices.casts ?? DAILY_CAST_KEYS).map((k) => `${k} = ${DAILY_CASTS[k].look}`).join("; ")}`,
    o.lead ? `THE PERSON THE POST IS ABOUT IS A ${o.lead.toUpperCase()}: write them as one in "visual".` : null,
    womenLine(o.choices.casts ?? DAILY_CAST_KEYS, o.day),
    `TREATMENT, as "rendering" (anime key art for most posts; a softer anime or manga colour only when the read calls for it; never a photograph): ${(o.choices.renderings ?? DAILY_RENDERING_KEYS).map((k) => `${k} = ${DAILY_RENDERINGS[k].name}, for ${DAILY_RENDERINGS[k].use}`).join("; ")}`,
    o.art
      ? `DIRECTION, as "art": ${o.art} (${ART_STYLES[o.art].name})`
      : `DIRECTION, as "art" (pick the one that shows the point best): ${DAILY_ART_KEYS.map((k) => `${k} = ${ART_STYLES[k].name}, for ${ART_STYLES[k].use}`).join("; ")}`,
    propsLine(o.recent, o.day),
    o.keep?.caption
      ? `KEEP THIS CAPTION EXACTLY, word for word, as all three "captions" (only plan a new picture for it): ${o.keep.caption}\nThe picture shows exactly what this caption is about, not the angles above: whatever it names (a training log, a deadlift setup, small plates, a meet) is clearly in the frame and the subject of the picture. The angles are only for the category and mood.`
      : null,
    o.keep?.picture
      ? `KEEP THIS PICTURE (it's already made${o.keep.style ? `, ${DAILY_STYLES[o.keep.style].name.toLowerCase()}` : ""}): ${o.keep.picture}\nPlan the post around it and write the captions for it. Describe it as it is in "visual"; "typography" is "".`
      : null,
    asked ? "The last two posts ended with a question: don't end with one." : null,
    o.noWords ? 'NO WORDS IN THE PICTURE: "typography" is "".' : null,
    o.neverSay?.length ? `THE COACH NEVER SAYS: ${o.neverSay.join(", ")}` : null,
    // what landed is said as kinds of posts, never as captions to copy (the early ones were in a voice he's retired)
    `WHAT'S WORKED WITH THIS CREW: ${o.learnings}`,
    o.rejected?.length ? `THE COACH THREW THESE OUT (never write like them):\n${o.rejected.map((l) => `- ${l.replace(/\s+/g, " ").slice(0, 160)}`).join("\n")}` : null,
    ordered.length
      ? `RECENT POSTS (pick a different angle, moment, opening and picture; don't copy how they're written):\n${ordered
          .slice(-14)
          .map(
            (r) =>
              `- ${r.day} · ${pillarOf(r) ?? "?"} · ${r.topic ?? "?"} · ${r.format ?? "?"} · ${[r.style, r.setting, r.cast, r.palette].filter(Boolean).join(" / ") || "?"}: ${(r.caption ?? "").replace(/\s+/g, " ").slice(0, 160)}${r.visual ? ` (picture: ${r.visual.replace(/\s+/g, " ").slice(0, 120)})` : ""}`,
          )
          .join("\n")}`
      : null,
    o.editorNotes?.length ? `THE EDITOR TURNED DOWN YOUR LAST DRAFTS: ${o.editorNotes.join("; ")}. Write new ones that fix it.` : null,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const isKey = <K extends string>(keys: readonly K[], v: unknown): v is K => typeof v === "string" && (keys as readonly string[]).includes(v);

/** The anime direction a category leans to when the writer doesn't pick one. */
export function artForPillar(p: DailyPillar): DailyArt {
  return p === "recovery" || p === "mindset" || p === "comp_prep" || p === "coaches_notes" ? "drama" : p === "powerlifting_iq" ? "explainer" : "key_frame";
}

const READ_PEOPLE = ["none", "hands", "one", "two", "group"] as const;

/** The writer's read of the post, held to the kinds it was given (a missing read stays missing). */
export function parseRead(v: unknown): DailyRead | undefined {
  if (!v || typeof v !== "object") return undefined;
  const j = v as Record<string, unknown>;
  const str = (x: unknown, max: number) => (typeof x === "string" ? x.trim().slice(0, max) : "");
  const kind = str(j.kind, 40).toLowerCase();
  const people = str(j.people, 20).toLowerCase();
  return {
    kind: (DAILY_KIND_KEYS as string[]).includes(kind) ? (kind as DailyKind) : "educational",
    discipline: str(j.discipline, 60),
    audience: str(j.for ?? j.audience, 160),
    show: str(j.show, 300),
    people: (READ_PEOPLE as readonly string[]).includes(people) ? (people as DailyRead["people"]) : "one",
  };
}

/** Who's in it, agreeing with the read: no people means no people, hands means hands. */
export function castFor(cast: unknown, read: DailyRead | undefined, allowed: readonly DailyCast[] = DAILY_CAST_KEYS): DailyCast {
  if (read?.people === "none") return "no_people";
  if (read?.people === "hands") return "hands";
  // only a cast it was offered (every cast on a real day; one when a test asks for one)
  const picked = typeof cast === "string" && (allowed as string[]).includes(cast) ? (cast as DailyCast) : null;
  // a picture the read says has people never comes back empty
  if (picked && !(read && (picked === "no_people" || picked === "hands"))) return picked;
  if (read?.people === "two" && allowed.includes("coach_athlete")) return "coach_athlete";
  if (read?.people === "group" && allowed.includes("crew")) return "crew";
  return allowed.find((k) => k !== "no_people" && k !== "hands") ?? "everyday";
}

/** The concept's JSON (fenced or not), with its choices held to the lists it was given. */
export function parseConcept(
  text: string,
  allowed: Omit<Choices, "lights"> & { lights?: DailyLight[]; art?: DailyArt | null; crowd?: DailyCrowd; classify?: boolean; day?: string },
): DailyConcept | null {
  const m = /\{[\s\S]*\}/.exec(text ?? "");
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
    const unquote = (s: string) => s.replace(/^["“]([\s\S]*)["”]$/, "$1");
    const fallback: DailyFormat = isKey(allowed.formats, j.format) ? j.format : allowed.formats[0];
    // a draft is "text" or {form, text}; a form outside the ones offered reads as the first one offered
    const raw = (Array.isArray(j.captions) ? j.captions : [j.caption])
      .map((c: unknown) =>
        c && typeof c === "object"
          ? { text: unquote(str((c as any).text, 900)), form: isKey(allowed.formats, (c as any).form) ? ((c as any).form as DailyFormat) : fallback }
          : { text: unquote(str(c, 900)), form: fallback },
      )
      .filter((d: { text: string }) => d.text)
      .slice(0, 3) as { text: string; form: DailyFormat }[];
    const drafts = raw.map((d) => d.text);
    const topic: DailyTopic = isKey(allowed.topics, j.topic) ? j.topic : allowed.topics[0];
    // a kept caption read for its angle takes that angle's category
    const pillar = allowed.classify ? DAILY_TOPICS[topic].pillar : allowed.pillar;
    const c: DailyConcept = {
      pillar,
      topic,
      crowd: allowed.crowd ?? "everyone",
      mood: isKey(DAILY_PILLARS[pillar].moods, j.mood) ? j.mood : DAILY_PILLARS[pillar].moods[0],
      situation: str(j.situation, 500),
      tension: str(j.tension, 300),
      message: str(j.idea ?? j.message, 300),
      format: raw[0]?.form ?? fallback,
      style: isKey(allowed.styles, j.style) ? j.style : allowed.styles[0],
      light: isKey(DAILY_LIGHT_KEYS, j.light) ? j.light : (allowed.lights?.[0] ?? DAILY_LIGHT_KEYS[0]),
      // any real place goes (a meet angle can go back to the meet), else the first one offered
      setting: isKey(DAILY_SETTING_KEYS, j.setting) ? j.setting : (allowed.settings?.[0] ?? DAILY_SETTING_KEYS[0]),
      art: allowed.art ?? (isKey(DAILY_ART_KEYS, j.art) ? j.art : artForPillar(pillar)),
      rendering: isKey(DAILY_RENDERING_KEYS, j.rendering) && (!allowed.renderings || allowed.renderings.includes(j.rendering)) ? j.rendering : (allowed.renderings?.[0] ?? "anime"),
      palette: isKey(DAILY_PALETTE_KEYS, j.palette) ? j.palette : (allowed.palettes?.[0] ?? DAILY_PALETTE_KEYS[0]),
      read: parseRead(j.read),
      cast: castFor(j.cast, parseRead(j.read), allowed.casts ?? DAILY_CAST_KEYS),
      womanBuild: null,
      visual: str(j.visual, 1400),
      // a frame carries no readable words (an image model mangles them, and a real gym's are brands)
      typography: "",
      drafts,
      draftForms: raw.map((d) => d.form),
      caption: drafts[0] ?? "",
    };
    // the build the writer was given for a woman in this cast today (WOMEN IN IT), so the picture prompt says it again
    c.womanBuild = womanBuildFor(c.cast, allowed.day);
    return c.drafts.length && c.visual && c.message ? c : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/*  The editor: scores the drafts, picks one, fixes only what's wrong   */
/* ------------------------------------------------------------------ */

export const EDITOR_SCORES = ["natural", "substance", "accuracy", "clarity", "match", "fresh", "worth_it"] as const;
export type EditorScore = (typeof EDITOR_SCORES)[number];
export const EDITOR_FLAGS = ["scripted", "hype", "ai_phrasing", "preachy", "invented", "shaming", "generic", "polished"] as const;
export type EditorFlag = (typeof EDITOR_FLAGS)[number];

/** Each score the chosen draft has to reach. */
export const EDITOR_BARS: Record<EditorScore, number> = { natural: 4, substance: 4, accuracy: 4, clarity: 4, match: 4, fresh: 3, worth_it: 4 };

export const EDITOR_PROMPT = `You're the editor of the JF Effect community feed, a powerlifting coach's app. Every caption has to pass one test: would Jared, an elite powerlifting coach, post this as his own, and would a serious lifter be glad they read it? You get today's post plan (one picture) and up to three caption drafts.

${VOICE_GUIDE}

Score each draft 1 to 5 (5 = excellent, 4 = good enough to publish, 3 = needs work, 2 or 1 = poor):
- natural: reads like Jared typed it himself: casual, conversational, a bit imperfect, not a copywriter, a brand, a motivational speaker, an AI or a professional editor (casual grammar, lowercase starts and fragments are his, never a fault)
- substance: the reader can name a specific check, cue or decision to use next session and why it matters. A slogan or a cue with no explanation scores at most 3
- accuracy: true for most lifters and defensible to another good coach; nothing overstated, opinion said as opinion, "it depends" said where it does
- clarity: you get it on one read on a phone
- match: the caption explains why a visible detail in this particular frame matters. A generic caption interchangeable with another gym scene scores at most 3
- fresh: different from the recent posts in angle, opening, length and shape
- worth_it: the opening gives a lifter a concrete reason to keep reading and the caption delivers on it. An empty teaser, an unanswered hook or a closing request for engagement scores at most 3

Flags (true or false):
- scripted: a formula: a list post, a "me: / my legs:" bit, a scene narrated to "you", "the old you / the new you", "it's not X, it's Y" twice, a kicker line or moral at the end
- hype: motivation-page energy: hype words, exclamation marks, a pep talk, a poster line
- ai_phrasing: phrases, transitions or rhythms that give away an AI
- preachy: moralizing, guilt, or talking down to the reader (direct about the training is fine)
- invented: a fact, number, study, statistic, name, result or personal story it can't stand behind (a story told as his own counts, even with the "I" left off)
- shaming: makes anyone feel bad about their body or themselves
- generic: could sit on any fitness page; says nothing specific about training
- polished: reads professionally edited, not typed by him: a neat hook, explanation and conclusion, formal transitions, every sentence carefully built, textbook grammar all the way through

Then pick the draft that sounds most like him and is most useful (not the most dramatic, clever or polished). Don't polish it: keep his casual grammar, lowercase starts, fragments and run-ons as they are. Only fix what's actually wrong: a fact, a word that's unclear, an em dash or semicolon, a slogan, a misspelling. Never add a closing line, a question, an emoji, a claim or a name, and never change the point. If it's already right, return it unchanged.

Answer with JSON only:
{"drafts": [{"scores": {"natural": 1-5, "substance": 1-5, "accuracy": 1-5, "clarity": 1-5, "match": 1-5, "fresh": 1-5, "worth_it": 1-5}, "flags": {"scripted": false, "hype": false, "ai_phrasing": false, "preachy": false, "invented": false, "shaming": false, "generic": false, "polished": false}, "note": "one line"}], "best": 0, "polished": "...", "why": "one line"}`;

export function editorPrompt(o: {
  concept: Pick<DailyConcept, "pillar" | "topic" | "crowd" | "mood" | "situation" | "message" | "visual" | "typography" | "format"> & { read?: DailyRead };
  audience: DailyAudience;
  drafts: string[];
  /** Each draft's form, when they differ. */
  forms?: DailyFormat[];
  recent: string[];
}): string {
  const p = DAILY_PILLARS[o.concept.pillar];
  const label = (i: number) => (o.forms?.[i] && DAILY_FORMATS[o.forms[i]] ? ` (${DAILY_FORMATS[o.forms[i]].name}: ${DAILY_FORMATS[o.forms[i]].guide})` : "");
  return [
    o.concept.pillar === "hypertrophy" && o.concept.read?.discipline.toLowerCase() === "bodybuilding"
      ? "CATEGORY: Bodybuilding. Score substance at most 2 if the payoff is a stronger competition lift. Keep the exercise and its target muscle central when editing."
      : `CATEGORY: ${p.name}. The goal: ${p.goal}`,
    `ANGLE: ${DAILY_TOPICS[o.concept.topic]?.idea ?? o.concept.topic}`,
    `FOR: ${DAILY_AUDIENCE_GUIDE[o.audience]} Especially ${DAILY_CROWDS[o.concept.crowd]?.guide ?? "anyone who trains"}.`,
    `MOOD: ${o.concept.mood}`,
    `THE MOMENT: ${o.concept.situation}`,
    `THE IDEA: ${o.concept.message}`,
    `THE PICTURE: ${o.concept.visual}`,
    o.concept.typography ? `WORDS IN THE PICTURE: ${o.concept.typography}` : "THE PICTURE HAS NO WORDS IN IT.",
    o.forms?.length ? null : `THE FORM: ${DAILY_FORMATS[o.concept.format]?.guide ?? o.concept.format}`,
    o.recent.length ? `RECENT POSTS:\n${o.recent.slice(-10).map((r) => `- ${r.replace(/\s+/g, " ").slice(0, 160)}`).join("\n")}` : null,
    `THE DRAFTS:\n${o.drafts.map((d, i) => `[${i}]${label(i)}\n${d}`).join("\n\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export type EditorDraft = { scores: Record<EditorScore, number>; flags: Record<EditorFlag, boolean>; note: string };
export type EditorReview = { drafts: EditorDraft[]; best: number; polished: string; why: string };

export function parseEditor(text: string, count: number): EditorReview | null {
  const m = /\{[\s\S]*\}/.exec(text ?? "");
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const n = (v: unknown) => Math.max(1, Math.min(5, Math.round(Number(v) || 1)));
    const drafts: EditorDraft[] = (Array.isArray(j.drafts) ? j.drafts : []).slice(0, count).map((d: any) => ({
      scores: Object.fromEntries(EDITOR_SCORES.map((k) => [k, n(d?.scores?.[k])])) as Record<EditorScore, number>,
      flags: Object.fromEntries(EDITOR_FLAGS.map((k) => [k, d?.flags?.[k] === true])) as Record<EditorFlag, boolean>,
      note: typeof d?.note === "string" ? d.note.trim().slice(0, 300) : "",
    }));
    if (!drafts.length) return null;
    const best = Number.isInteger(j.best) && j.best >= 0 && j.best < drafts.length ? j.best : 0;
    return { drafts, best, polished: typeof j.polished === "string" ? j.polished.trim().slice(0, 900) : "", why: typeof j.why === "string" ? j.why.trim().slice(0, 300) : "" };
  } catch {
    return null;
  }
}

/** A draft's average editor score (1 to 5). */
export const editorScore = (d: Pick<EditorDraft, "scores">) => Math.round((EDITOR_SCORES.reduce((t, k) => t + d.scores[k], 0) / EDITOR_SCORES.length) * 10) / 10;

/** Does the editor's chosen draft clear every bar with no flag? What's short, if not. */
export function editorVerdict(e: EditorReview, _pillar?: DailyPillar | null): { pass: boolean; issues: string[] } {
  const d = e.drafts[e.best];
  const issues: string[] = [];
  for (const k of EDITOR_SCORES) if (d.scores[k] < EDITOR_BARS[k]) issues.push(`${k.replace("_", " ")} ${d.scores[k]}/5`);
  for (const f of EDITOR_FLAGS) if (d.flags[f]) issues.push(f);
  if (issues.length && d.note) issues.push(d.note);
  return { pass: !issues.length, issues };
}

/* ------------------------------------------------------------------ */
/*  Checks                                                             */
/* ------------------------------------------------------------------ */

const CONTRACTIONS: Record<string, string> = {
  dont: "don't", cant: "can't", wont: "won't", isnt: "isn't", arent: "aren't", doesnt: "doesn't", didnt: "didn't", wasnt: "wasn't",
  werent: "weren't", hasnt: "hasn't", havent: "haven't", couldnt: "couldn't", wouldnt: "wouldn't", shouldnt: "shouldn't",
  youre: "you're", youve: "you've", youll: "you'll", youd: "you'd", theyre: "they're", theyve: "they've", thats: "that's",
  whats: "what's", theres: "there's", heres: "here's", im: "i'm", ive: "i've", ill: "i'll", itll: "it'll", lets: "let's",
};
/** "lets" is also a word ("it lets you"), so it's only fixed where it starts a sentence. */
const AMBIGUOUS = new Set(["lets", "ill", "wont", "cant"]);

/** Training terms that are always written in capitals (e1RM keeps its small e). */
const ACRONYMS: Record<string, string> = { rpe: "RPE", pr: "PR", prs: "PRs", rir: "RIR", "1rm": "1RM", e1rm: "e1RM", amrap: "AMRAP" };

/**
 * A caption as it should read in the feed: the way he typed it (Nov 8 2026:
 * casual and a bit imperfect, never professionally edited), so capitals are
 * left as written, lowercase starts and a lowercase "i" included. Only what's
 * actually wrong is fixed: real apostrophes ("dont" and "im" fixed), RPE / PR
 * / RIR in capitals, no em dashes or "&", no stray spaces, at most one blank
 * line between paragraphs, and never wrapped in quotes.
 */
export function tidyCaption(text: string): string {
  let t = String(text ?? "").replace(/\r\n/g, "\n").trim();
  t = t.replace(/^["“]([\s\S]*)["”]$/, "$1").trim();
  // a model's Unicode hyphens (non-breaking "after‑work") read and compare as a plain "-"
  t = t.replace(/[\u2010\u2011\u2012]/g, "-");
  t = t.replace(/(\d)\s*[—–]\s*(\d)/g, "$1-$2");
  t = t.replace(/\s*[—–]\s*/g, ", ");
  t = t.replace(/\s+&\s+/g, " and ");
  t = t.replace(/[‘’]/g, "'");
  t = t.replace(/[“”]/g, '"');
  t = t.replace(/\b([A-Za-z]+)\b/g, (w, _x, i: number) => {
    const fix = CONTRACTIONS[w.toLowerCase()];
    if (!fix) return w;
    const before = t.slice(0, i);
    if (AMBIGUOUS.has(w.toLowerCase()) && !/(^|[.!?\n]\s*)$/.test(before)) return w;
    // his capital (or not) stays: "Dont" → "Don't", "im" → "i'm"
    return /^[A-Z]/.test(w) ? fix[0].toUpperCase() + fix.slice(1) : fix;
  });
  // his capitals stay as he typed them; only the training acronyms are always written the same way
  t = t.replace(/\b(rpe|prs?|rir|1rm|e1rm|amrap)\b/gi, (w) => ACRONYMS[w.toLowerCase()] ?? w);
  t = t.replace(/ +([,.!?])/g, "$1");
  t = t
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
  return t.trim();
}

/** Slogans that make a post read like an auto-filled motivation account. */
export const GENERIC_PHRASES = [
  "trust the process",
  "you got this",
  "keep going",
  "keep pushing",
  "never give up",
  "no excuses",
  "consistency is key",
  "level up",
  "best version of yourself",
  "your future self",
  "one day or day one",
  "rise and grind",
  "beast mode",
  "believe in yourself",
  "dream big",
  "the grind",
  "hustle",
  "stay focused",
  "push through",
  "every day is a new",
  "you are stronger than you think",
  "finish strong",
  "no days off",
  "pain is weakness",
  "comfort zone is",
  "discipline is",
  "motivation is",
  "crush it",
  "crushing it",
  // the lines the coach banned (Nov 7 2026): a fitness motivation page, not a coach
  "every little bit counts",
  "every little bit helps",
  "give yourself grace",
  "listen to your body",
  "you've got this",
  "movement is medicine",
  "worse places to spend your time",
  "every rep counts",
  "proud of you",
  "be kind to yourself",
  "self-care",
  "self care",
  // the first weeks' own clichés: never, not just not twice
  "nobody claps",
  "no one claps",
  "no claps",
  "quiet rep",
  "quiet win",
  "quiet choice",
] as const;

/** Phrases that give away a writer, not a person. */
export const AI_TELLS = [
  "here's the thing",
  "here's the truth",
  "the truth is",
  "real talk",
  "let that sink in",
  "read that again",
  "be real:",
  "let's be honest",
  "let's talk about",
  "reminder:",
  "friendly reminder",
  "remember this",
  "game changer",
  "game-changer",
  "unlock your",
  "embrace the",
  "fuel your",
  "it's not about",
  "isn't about",
  "journey",
  "who can relate",
  "comment below",
  "drop a comment",
  "tag someone",
  "tag a friend",
  // transitions an AI reaches for
  "at the end of the day",
  "the bottom line",
  "the key takeaway",
  "key takeaway",
  "the takeaway",
  "ultimately,",
  "moreover",
  "furthermore",
  "additionally,",
  "dive into",
  "deep dive",
  "it's important to",
  "it's worth noting",
  "in today's",
  "in conclusion",
] as const;

/**
 * Kicker lines, meme slang and clickbait the writer reaches for (from the
 * audit of Nov 2 to 8 and the test posts): none of them is how he writes.
 */
export const SCRIPTED_PHRASES = [
  "the old you",
  "the new you",
  "secretly",
  "plot twist",
  "say less",
  "main character",
  "core memory",
  "this is your sign",
  "your sign to",
  "this is your reminder",
  "nobody talks about",
  "no one talks about",
  "things nobody tells you",
  "hits different",
  "lowkey",
  "low-key",
  "it's giving",
  "rent free",
  "pov:",
  "normalize",
  "chef's kiss",
  "iykyk",
  "the work worked",
  "take the win",
  "worse problems to have",
  "you know you're a",
  "signs you're",
  "signs that you",
  "unpopular opinion",
  "hot take",
  "in this economy",
] as const;

const sentencesOf = (text: string) =>
  text
    .split(/[.!?]+\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);

/** A sentence that walks "you" through a scene, a step at a time. */
const SCENE_TO_YOU = /^you\s+(?:walk|walked|load|loaded|open|opened|see|saw|look|looked|grab|grabbed|pack|packed|step|stepped|check|checked|unrack|sit|sat|stand|stood|wake|woke|get to|realize|realise|feel|notice|hear|pick|put|head|drive|leave|finally)\b/i;

/**
 * The shapes that read as a script, not a person: a list post (a setup line
 * ending in a colon), a "me: / my legs:" bit, a little movie narrated to
 * "you", a "that's not X. that's Y." kicker, hype, scare quotes, or the
 * coach's own example coming back near word for word.
 */
/**
 * His habits ("lol", "gonna", "honestly", "i think") are his sometimes, never
 * a format (Nov 8 2026: "don't turn this example into another rigid
 * template"): each at most once a post and never all four together, "lol" never
 * in a post right after one that had it, and no post opening the way one
 * around it did. `near` is the captions of the posts within a few days.
 */
export const HABIT_WORDS = ["lol", "gonna", "honestly", "i think"] as const;
const habitText = (t: string) => ` ${t.toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ")} `;
const habitCount = (t: string, w: string) => habitText(t).split(` ${w} `).length - 1;
/** The first two words, lowercased: how a post opens. */
export const openingOf = (t: string) => habitText(t).trim().split(" ").slice(0, 2).join(" ");
export function habitProblems(text: string, near: readonly string[] = []): string[] {
  const out: string[] = [];
  for (const w of HABIT_WORDS) {
    const n = habitCount(text, w);
    if (n > 1) out.push(`says "${w}" ${n} times (once at most)`);
  }
  const used = HABIT_WORDS.filter((w) => habitCount(text, w) > 0);
  if (used.length > 3) out.push(`leans on every one of his habits at once (${used.join(", ")})`);
  if (habitCount(text, "lol") && near.some((x) => habitCount(x, "lol"))) out.push('"lol" again (a post around it already has one)');
  const open = openingOf(text);
  if (open.split(" ").length === 2 && near.some((x) => openingOf(x) === open)) out.push(`opens like a post around it ("${open}")`);
  return out;
}

export function scriptedProblems(text: string): string[] {
  const out: string[] = [];
  const t = text.replace(/[’]/g, "'");
  const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.some((l, i) => /:\s*$/.test(l) && i < lines.length - 1)) out.push("a setup line ending in a colon (reads like a list post)");
  // a list in disguise ("Opener: … Second: … Third: …"): labels read edited, not typed (Nov 8 2026)
  const labels = (t.match(/(?:^|[.!?\n]\s*)[A-Za-z][A-Za-z' ]{0,18}:\s/g) ?? []).length;
  if (labels >= 2) out.push(`${labels} labelled parts ("Opener: … Second: …"): say it the way he'd talk, not as a labelled list`);
  if (lines.filter((l) => /^(me|you|also me|my [a-z' ]{1,20}|the [a-z ]{1,20}|everyone|them|coach)\s*:\s*\S/i.test(l)).length >= 2)
    out.push('a "me: / my legs:" script');
  // a coach explains to "you" ("you get stronger when…"); a script narrates "you" through a scene ("you walk in. you load the bar.")
  const toYou = sentencesOf(t).filter((x) => SCENE_TO_YOU.test(x)).length;
  if (toYou >= 3) out.push(`narrates a scene to "you" (${toYou} sentences walk "you" through it)`);
  if (/\b(?:that|this|it)(?:'s| is) not [^.!?\n]{1,40}[.!?]\s+(?:that|this|it)(?:'s| is) [^.!?\n]{1,40}[.!?]?\s*$/i.test(t))
    out.push('ends on a "that\'s not X. that\'s Y." kicker');
  const last = sentencesOf(t).pop() ?? "";
  const lastTwo = sentencesOf(t).slice(-2).join(". ");
  if (/\b(?:isn't|is not|aren't|are not) (?:just|only) [^.!?]{1,60}[.!?,]?\s*(?:it's|it is|they're|they are)(?: also)? /i.test(lastTwo) || /\b(?:isn't|aren't) (?:just|only)\b.*\b(?:it's|they're) also\b/i.test(last))
    out.push('ends on a moral ("X isn\'t just Y. it\'s also Z")');
  if (/\bjust (?:a )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(t)) out.push('the "it\'s just tuesday now" trope');
  if (firstPersonStory(t)) out.push("tells a story as his own (it never happened to him)");
  if ((t.match(/!/g) ?? []).length >= 2) out.push("more than one exclamation mark");
  if ((t.match(/"[^"\n]{1,40}"/g) ?? []).length >= 2) out.push("words in scare quotes");
  if (VOICE_EXAMPLES.some((x) => captionSimilarity(t, x) >= 0.25)) out.push("copies a voice example (they're references, not templates)");
  // their own lines don't come back either (the first test batch closed on its example's "that's progress too." twice in ten)
  const plain = ` ${t.toLowerCase().replace(/[^a-z']+/g, " ")} `;
  for (const line of EXAMPLE_LINES) if (plain.includes(` ${line} `)) out.push(`borrows "${line}" from the voice example`);
  return out;
}

/**
 * A story told as the coach's own: something he did or that happened to him
 * ("i'm checking the clock", "i went", "my legs", "a lot of my clients"), or
 * the same with the "i" dropped at the start of a sentence ("planned a quick
 * lift.", "called it a quick workout"). His opinions and what he notices are
 * fine ("i think", "i've noticed", "i'm convinced"), and so is advice ("hit
 * the reps").
 */
const FIRST_PERSON_STORY = [
  /\bi'm (?!(?:not |just |still )?(?:saying|talking|guessing|telling|thinking|asking|wondering|convinced|sure|curious|a big|a fan|all for)\b)\w+ing\b/i,
  /\bi (?:was|went|did|had|got|planned|tried|spent|walked|left|showed|took|finished|started|ran|lifted|ate|sat|woke|remember)\b/i,
  /\bi've (?:been|got|had|done|hit|spent|tried)\b/i,
  /\bmy (?:legs|arms|back|workout|session|squat|bench|deadlift|lift|gym|program|clients?|wife|kids|son|daughter|husband|girlfriend|boyfriend|friends?|buddy|partner|coach|mom|dad|brother|sister)\b/i,
  /(?:^|[.!?]\s+|\n)(?:called|told|said|went|walked|left|showed|decided|planned|tried|grabbed|started|finished|spent|took|woke|realized)\b/i,
];
export const firstPersonStory = (text: string): boolean => FIRST_PERSON_STORY.some((re) => re.test(text.replace(/[’]/g, "'")));

/** A crew member's first name in a caption (their name shows on their own posts; a daily post names nobody). */
export function namedPeople(text: string, names: readonly string[]): string[] {
  const lower = ` ${text.toLowerCase().replace(/[^a-z']+/g, " ")} `;
  return [...new Set(names.map((n) => n.trim().toLowerCase()).filter((n) => n.length >= 3 && lower.includes(` ${n} `)))];
}

/**
 * "It's not X, it's Y" said twice in one caption: the contrast every AI
 * writer leans on. Once is natural; twice reads like a template.
 */
const CONTRAST = /\b(?:not|isn't|aren't|wasn't|doesn't|don't|never)\b[^.!?\n]{0,70}?[,.!?]\s+(?:it's|that's|they're|you're|it is|that is|this is)\b/gi;
export function contrastCount(text: string): number {
  const t = text.replace(/[’]/g, "'");
  // "if you're not logging, you're guessing" is a condition, not the contrast
  return [...t.matchAll(CONTRAST)].filter((m) => !/(?:^|[.!?\n])\s*if\b[^.!?\n]*$/i.test(t.slice(0, m.index))).length;
}

/** Talking down to the reader, not coaching them (a direct "stop doing X" about the training is a coach; these are about the person). */
const LECTURING = [
  /\bstop (being|pretending|making excuses)\b/i,
  /\bthe lie\b/i,
  /\bbe honest with yourself\b/i,
  /\bno one cares\b/i,
  /\bnobody cares\b/i,
  /\byou're (just )?(lazy|scared|weak)\b/i,
];

/** Putting a body down (any of these, anywhere, fails: the crew should never feel judged for how they look). */
const BODY_PUTDOWN = [
  /\b(stomach|love handles|muffin top|cellulite|flab|flabby|jiggly|chubby|fatty|overweight|double chin|thunder thighs|man boobs|moobs)\b/i,
  // "fat" about a body, never "fat loss", "low-fat" or "healthy fats" (no lookbehind: it has to parse on older phones)
  /(^|[^\w-])fat\b(?![\s-]*(loss|burning|free))/i,
  /\b(ugly|hideous)\b/i,
  /\bhate (your|my|their) (body|reflection|arms|legs|face|thighs)\b/i,
  /\bskipp(ing|ed) (dinner|meals|lunch|breakfast)\b/i,
];

const NEGATIVE = /\b(hate|hated|worst|failure|failing|failed|lazy|quit|quitting|guilt|guilty|shame|ashamed|pathetic|weak|trash|miserable|exhausted|drained|dread|dreading|cringe|embarrass\w*|insecur\w*|excuses?|broken|stress(ed|ful)?|anxious|anxiety|overwhelm\w*|scared|afraid|alone|lonely|sad|depress\w*)\b/gi;
const POSITIVE = /\b(proud|love|loved|enjoy\w*|fun|funny|laugh\w*|excit\w*|grateful|strong|stronger|easier|better|glad|happy|friend\w*|celebrat\w*|progress|win|wins|won|smil\w*|confiden\w*|look forward|favourite|favorite|best|cheer\w*|hype\w*|good)\b/gi;

/** How the caption leans: negative words against positive ones (a challenge can lean a little more before it counts). */
export function negativeLean(caption: string): { negative: number; positive: number } {
  return { negative: (caption.match(NEGATIVE) ?? []).length, positive: (caption.match(POSITIVE) ?? []).length };
}

const EMOJI_RE = /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*/gu;
/** Words half of all captions start with ("you", "the"): two of them together are the opening that can repeat. */
const COMMON_OPENERS = new Set(["you", "your", "youre", "i", "im", "the", "a", "an", "its", "it", "this", "that", "thats", "when", "if", "we", "my", "and", "but", "so", "some", "nobody", "no", "every", "theres", "there", "to"]);
/** The opening that would read as a template if it came back: the first word, or the first two when the first is a common one. */
const opener = (s: string) => {
  const w = s.trim().toLowerCase().replace(/[’']/g, "").match(/[a-z]+/g) ?? [];
  return w[0] && COMMON_OPENERS.has(w[0]) ? w.slice(0, 2).join(" ") : (w[0] ?? "");
};
const lastEmoji = (s: string) => s.match(EMOJI_RE)?.pop() ?? "";

/** A post that opens the same way, or ends on the same emoji, as a day near it reads like a template. */
export function repeatsNearby(line: string, near: string[]): string | null {
  const w = opener(line);
  if (w && near.some((n) => opener(n) === w)) return `opens with "${w}" like a day near it`;
  const e = lastEmoji(line);
  if (e && near.some((n) => lastEmoji(n) === e)) return `ends on ${e} like a day near it`;
  return null;
}

const trigrams = (s: string) => {
  const w = s.toLowerCase().replace(/[’']/g, "").replace(EMOJI_RE, " ").match(/[a-z]+/g) ?? [];
  const out = new Set<string>();
  for (let i = 0; i + 2 < w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  return out;
};
/** How much two captions share (word three-grams, 0 to 1). */
export function captionSimilarity(a: string, b: string): number {
  const x = trigrams(a);
  const y = trigrams(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const g of x) if (y.has(g)) both++;
  return both / Math.min(x.size, y.size);
}
/** "Psalm 46:10", "1 peter 5:7": a verse named in a caption (a time like "5:30" isn't one). */
/** Scripture's own words or a sermon's: King James English, God by name, "the Bible says". */
const SCRIPTURE_WORDS = /\b(?:thee|thou|thy|thine|hath|unto|saith|cometh|shalt|ye|god|jesus|lord|bible|scripture|verse|amen)\b/i;
const BIBLE_REF =
  /\b(?:[1-3]\s?)?(?:genesis|exodus|deuteronomy|joshua|psalms?|proverbs|ecclesiastes|isaiah|jeremiah|lamentations|micah|matthew|mark|luke|john|acts|romans|corinthians|galatians|ephesians|philippians|colossians|thessalonians|timothy|hebrews|james|peter|revelation)\s+\d{1,3}:\d{1,3}\b/i;

/**
 * Stock moments the writer falls back on (the first week used "nobody claps"
 * and the quiet win four times): one used in a recent post can't come back.
 */
export const STOCK_MOTIFS = [
  "no one claps",
  "nobody claps",
  "no one cheered",
  "nobody cheered",
  "no one notices",
  "nobody notices",
  "no one sees",
  "nobody sees",
  "quiet win",
  "quiet choice",
  "quiet rep",
  "quiet truth",
  "group chat",
  "doomscroll",
  "the sink",
  "the couch",
  "friday night",
  "its friday",
  "no selfie",
  "no post",
  // the new voice's own habits in its first test batch and rewrite
  "sneaks up",
  "funny how",
  "wild how",
  "crazy how",
  "the shift is",
] as const;

/** Stock moments in a caption that a recent post already used. */
export function motifRepeats(caption: string, recent: string[]): string[] {
  const norm = (t: string) => ` ${t.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ")} `;
  const mine = norm(caption);
  const theirs = recent.map(norm);
  return STOCK_MOTIFS.filter((m) => mine.includes(` ${m} `) && theirs.some((t) => t.includes(` ${m} `)));
}

/** Past this share of three-word runs, a caption is a rerun. */
export const SIMILAR_MAX = 0.3;
/** The hook (the first sentence) shows alone in the feed's preview: past these it's cut mid-thought on a phone. */
export const HOOK_MAX_WORDS = 22;
export const HOOK_MAX_CHARS = 140;
// Empty teasers earn no space in the preview; a question that names a training decision can.
const EMPTY_TEASER = /^(?:read (?:this|that) again|let (?:that|this) sink in|here[’']?s (?:the thing|why)|you (?:need|have) to (?:see|hear|read) this|keep (?:reading|swiping)(?: to find out(?: why)?)?|want to know (?:the secret|why)|this changes everything)[.!?…]*$/i;
/** Plain enough to read in one pass on a phone (a coach explaining, not a 5th-grade drill: his own example reads at 7.3). */
export const DAILY_GRADE_MAX = 9;
export const DAILY_SENTENCE_MAX = 30;
/**
 * Words lifters know: fine in a coach's post (the plain-words list still
 * catches study-speak like "participants" or "protocol").
 */
export const LIFTER_TERMS = ["hypertrophy", "eccentric", "concentric", "isometric", "velocity", "adaptation", "stimulus", "periodization", "rir", "1rm"] as const;
const DAILY_JARGON = Object.keys(JARGON).filter((j) => !(LIFTER_TERMS as readonly string[]).includes(j));

/**
 * Research said as fact in a daily post: the lessons carry studies with their
 * sources; a daily post is coaching, so it never cites research or a
 * statistic it can't show.
 */
const RESEARCH = /\b(stud(?:y|ies)|research(?:ers)?|scientists?|science (?:says|shows)|evidence (?:says|shows)|data (?:says|shows)|journal|meta-?analys[ie]s|statistic\w*|proven)\b|\d\s?%|\bpercent\b/i;

/** Names that must never be dropped into a caption (the coach's own, and placeholders). */
export const NO_NAMES = /\b(jared|jf effect|coach jared)\b|\[name\]|\{name\}|<name>/i;

const letters = (s: string) => s.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** The first sentence (or line), the hook. */
export function hookOf(caption: string): string {
  const first = caption.trim().split("\n")[0] ?? "";
  const m = /^.*?[.!?…](?=\s|$)/.exec(first);
  return (m ? m[0] : first).trim();
}

/**
 * What's wrong with a caption (empty = it can go out). `recent` = earlier
 * posts' captions, `near` = the days around it, `asked` = the last two
 * posts ended with a question, `picture` = the words in the picture.
 */
export function captionProblems(
  caption: string,
  o: { format: DailyFormat; pillar?: DailyPillar; recent?: string[]; near?: string[]; asked?: boolean; picture?: string; names?: readonly string[] },
): string[] {
  const out: string[] = [];
  const f = DAILY_FORMATS[o.format] ?? DAILY_FORMATS.coach_note;
  const text = caption.trim();
  if (!text) return ["empty"];
  if (text.length > f.max) out.push(`${text.length} characters (a ${f.name.toLowerCase()} is ${f.max} at most)`);
  if (wordsOf(text).length < DAILY_MIN_WORDS) out.push(`${wordsOf(text).length} words: too thin for a coaching point (about 25 to 100)`);
  if (RESEARCH.test(text)) out.push("cites research or a statistic (daily posts are coaching; the lessons carry studies with their sources)");
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length > 5) out.push(`${paragraphs.length} paragraphs (5 at most)`);
  if (paragraphs.some((p) => p.split("\n").length > 1)) out.push("line breaks inside a paragraph (write sentences, not a poem of one-line lines)");
  const hook = hookOf(text);
  if (EMPTY_TEASER.test(hook)) out.push("the first line is an empty teaser; open on a specific training detail");
  if (wordsOf(hook).length > HOOK_MAX_WORDS || hook.length > HOOK_MAX_CHARS) out.push(`the first sentence runs long (${wordsOf(hook).length} words): it's the hook, keep it short`);
  if ((text.match(EMOJI_RE) ?? []).length > 1) out.push("more than one emoji");
  if (/#\w/.test(text)) out.push("has a hashtag");
  if (/@\w/.test(text)) out.push("tags someone");
  if (NO_NAMES.test(text)) out.push("drops in a name");
  for (const n of namedPeople(text, o.names ?? [])) out.push(`names someone (${n})`);
  if (BIBLE_REF.test(text)) out.push("quotes or names a Bible verse (no verses: a principle in plain words)");
  else if (SCRIPTURE_WORDS.test(text)) out.push("reads like scripture or a sermon (a principle in plain lifting terms only)");
  const lower = ` ${text.toLowerCase().replace(/[’]/g, "'")} `;
  for (const g of GENERIC_PHRASES) if (lower.includes(g)) out.push(`says "${g}" (a slogan)`);
  for (const g of AI_TELLS) if (lower.includes(g)) out.push(`says "${g}" (reads like AI)`);
  for (const g of SCRIPTED_PHRASES) if (lower.includes(g)) out.push(`says "${g}" (scripted)`);
  for (const x of scriptedProblems(text)) out.push(x);
  for (const x of habitProblems(text, o.near ?? [])) out.push(x);
  if (LECTURING.some((re) => re.test(text))) out.push("lectures the reader");
  if (contrastCount(text) >= 2) out.push(`"it's not X, it's Y" ${contrastCount(text)} times (reads like AI)`);
  if (BODY_PUTDOWN.some((re) => re.test(text))) out.push("puts a body down");
  const lean = negativeLean(text);
  if (lean.negative >= 5 && lean.negative > lean.positive) out.push(`leans negative (${lean.negative} heavy words, ${lean.positive} light ones)`);
  if (o.asked && endsWithQuestion(text)) out.push("ends on a question again (the last two did)");
  const pic = letters(o.picture ?? "");
  if (pic.split(" ").length >= 4 && letters(text).includes(pic)) out.push("repeats the words in the picture");
  if (wordsOf(text).length >= 25 && readingGrade(text) > DAILY_GRADE_MAX) out.push(`hard to read (grade ${readingGrade(text)}, aim ${DAILY_GRADE_MAX} or under)`);
  if (longestSentence(text) > DAILY_SENTENCE_MAX) out.push(`a ${longestSentence(text)}-word sentence (${DAILY_SENTENCE_MAX} at most)`);
  for (const j of DAILY_JARGON) if (new RegExp(`[^\\p{L}]${j}s?[^\\p{L}]`, "iu").test(lower)) out.push(`"${j}" (say "${JARGON[j]}")`);
  const repeat = repeatsNearby(text, o.near ?? []);
  if (repeat) out.push(repeat);
  const close = (o.recent ?? []).find((r) => captionSimilarity(text, r) >= SIMILAR_MAX);
  if (close) out.push(`too close to a recent post ("${close.slice(0, 50)}…")`);
  for (const m of motifRepeats(text, o.recent ?? [])) out.push(`uses "${m}" like a recent post (find a new moment)`);
  // "leverages" is a lifting word (limb lengths); "leverage" the verb is on his never-say list
  const liftingLeverages = /\bleverages\b/i.test(text) && !/\bleverag(?:e|ed|ing)\b/i.test(text);
  for (const p of voiceProblems(text)) if (!out.includes(p) && !(liftingLeverages && p === 'says "leverage"')) out.push(p);
  return [...new Set(out)];
}

/** Words set in the picture: a few, plain letters, nothing an image model will mangle. */
export function typographyProblems(text: string): string[] {
  const t = text.trim();
  if (!t) return [];
  const out: string[] = [];
  if (t.split(/\s+/).length > 12) out.push("more than 12 words in the picture");
  if (t.length > 72) out.push("too many letters in the picture");
  if (/[^A-Za-z0-9 ,.!?'’&:\n-]/.test(t)) out.push("characters in the picture an image model gets wrong");
  return out;
}

/* ------------------------------------------------------------------ */
/*  The picture                                                        */
/* ------------------------------------------------------------------ */

/** Put first when the image model gets a style reference with the prompt. */
export const STYLE_REFERENCE =
  "The attached image is the style reference. Match its art style exactly: its colour, saturation and lighting, its linework and cel shading, how its people are drawn and how detailed its background is. Draw a completely new scene from the description below; never copy the reference's people, place, objects or composition.";

/** How each mood should feel in the frame. */
const MOOD_LOOK: Record<DailyMood, string> = {
  direct: "focused and determined, clear intent in the faces",
  analytical: "concentrated, studying the detail that matters",
  dry_humour: "lightly funny, a wry moment readable in the faces",
  matter_of_fact: "an ordinary training moment, calm and competent",
  focused: "quiet concentration before or during a lift",
  calm: "calm and restorative, bright and fresh",
  curious: "engaged, a little 'aha' over the detail",
};

/** How bodies are shown in each family of treatment. */
const BODY_RENDER = {
  anime: "Bodies are drawn the polished anime way: smooth, simple forms and clean cel shading, muscle suggested with a few confident lines, never mapped out muscle by muscle (no striations, no vein maps, no every-muscle outlines).",
  line: "Bodies are drawn with simple, accurate forms and clean outlines, muscle suggested by the silhouette, never mapped out muscle by muscle.",
  photo: "Real, natural skin and bodies in natural light: no oil, no extreme vascularity, no airbrushed or plastic skin, no body that looks enhanced.",
} as const;

/** The people line: who they are decides how they're built, never one heavily muscled type, and a woman always a woman's build. */
export function peopleLine(cast: DailyCast | string | null | undefined, womanBuild?: WomanBuild | string | null, rendering?: string | null): string {
  if (cast === "no_people") return "No people in the frame: the objects and the place tell it.";
  const who = cast && cast in DAILY_CASTS ? `Who's in it: ${DAILY_CASTS[cast as DailyCast].look}. ` : "";
  const build = womanBuild && womanBuild in WOMAN_BUILDS ? `A woman in it is ${WOMAN_BUILDS[womanBuild as WomanBuild]}. ` : "";
  return `${who}${build}People look like real lifters: realistic, natural human proportions that fit who they are, natural arm and shoulder size, no veins mapped across the skin, never exaggerated or bodybuilding-show muscle. ${WOMEN_LOOK} ${MEN_LOOK} ${BODY_RENDER["anime"]} Adults drawn with correct joints and proportions, five fingers on each hand, their own faces, hair and skin tones, training clothes in real colours that suit the palette (a plain black t-shirt at most once in a frame, never on the main person), natural expressions, caught mid-moment, never posing for the viewer.`;
}

/** The image model's prompt: the house style and its treatment, the direction, the read, the shot, the light, the palette, the place, the moment and who's in it, the words in it (exactly) or none, and what it must never look like. */
export function picturePrompt(
  c: Pick<DailyConcept, "style" | "visual" | "typography" | "message"> & {
    light?: DailyLight | string | null;
    art?: DailyArt | string | null;
    mood?: DailyMood | string | null;
    setting?: DailySetting | string | null;
    rendering?: DailyRendering | string | null;
    cast?: DailyCast | string | null;
    womanBuild?: WomanBuild | string | null;
    palette?: DailyPalette | string | null;
    read?: DailyRead | null;
  },
  o: { faith?: boolean; fix?: string | null; reference?: boolean } = {},
): string {
  const shot = DAILY_STYLES[c.style as DailyStyle] ?? DAILY_STYLES.medium_candid;
  const light = DAILY_LIGHTS[(c.light && c.light in DAILY_LIGHTS ? c.light : "big_windows") as DailyLight];
  const art = ART_STYLES[(c.art && c.art in ART_STYLES ? c.art : "key_frame") as DailyArt];
  // a concept made before the treatments (Nov 2026) was anime; anything new names its own
  const rendering = DAILY_RENDERINGS[houseRendering(c.rendering)];
  const palette = c.palette && c.palette in DAILY_PALETTES ? DAILY_PALETTES[c.palette as DailyPalette] : null;
  const place = c.setting && c.setting in DAILY_SETTINGS ? DAILY_SETTINGS[c.setting as DailySetting] : null;
  const mood = c.mood && c.mood in MOOD_LOOK ? MOOD_LOOK[c.mood as DailyMood] : null;
  const read = c.read ?? null;
  const words = c.typography.trim();
  const lifting = c.cast !== "no_people" || /\b(bar|barbell|plate|rack|squat|bench|deadlift|platform)\b/i.test(c.visual);
  return [
    o.reference ? STYLE_REFERENCE : null,
    FILM_LOOK,
    rendering.look,
    art.look,
    read
      ? `The post is ${/^[aeiou]/.test(read.kind) ? "an" : "a"} ${read.kind} post${read.discipline ? ` about ${read.discipline}` : ""}${read.audience ? ` for ${read.audience}` : ""}: the frame should feel ${DAILY_KINDS[read.kind]}.${read.show ? ` Show it this way: ${read.show}` : ""}`
      : null,
    `The shot: ${shot.look}`,
    `Light: ${light.look}. Exposure bright and even, a neutral white balance, shadows soft and open.`,
    palette ? `Colours: ${palette.look}, with one small JF Effect red accent.` : null,
    place ? `The place: ${place.look}.` : null,
    `What happens in the frame: ${c.visual}`,
    `The feeling: ${c.message}${mood ? ` (${mood})` : ""}`,
    // a concept from before the builds (Nov 20 2026) takes its cast's most fitting one
    peopleLine(c.cast ?? null, c.womanBuild ?? (c.cast && c.cast in CAST_WOMAN_BUILDS ? (CAST_WOMAN_BUILDS[c.cast as DailyCast][0] ?? null) : null), c.rendering ?? null),
    lifting
      ? "Equipment and technique are correct: one straight barbell with identical plates on both ends (the same colours in the same order from the collar out, including the far end seen across the frame) and collars on, calibrated plates in their real colours and sizes (red 25, blue 20, yellow 15, green 10), a real power rack, monolift, competition bench or deadlift platform; the grip width, stance and bar position that lift actually uses (the bar on the upper back for a squat, feet planted and shoulder blades set on the bench, the bar over the midfoot on a deadlift); chalk, belts and knee sleeves where they belong. Keep the load simple to draw right: one to three plates a side in one or two colours, the same on both ends. A machine is drawn as that real machine and used the way it's used (a hack squat: standing on its angled platform with the shoulders under the pads; a leg press: seated, pushing the sled away)."
      : null,
    o.faith ? "Calm and focused, still a place to train, with no Bible, cross or other religious object or symbol in it." : null,
    words
      ? `The only readable words are exactly these: ${words}. No other text, brand names or logos anywhere.`
      : "No readable text, speech bubbles, labels, subtitles, brand names, logos or watermarks anywhere: a training log's, clipboard's or whiteboard's writing is unreadable scribbles and boxes, any screen is blank or turned away, plate markings small and unreadable.",
    "Vertical portrait. One clear focal point that reads at a glance on a phone; keep it well inside the middle 80% of the height and away from every edge (the feed crops the top and bottom).",
    filmAvoid(c.rendering),
    o.fix ? `Fix from the last try: ${o.fix}` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/* ------------------------------------------------------------------ */
/*  The review                                                         */
/* ------------------------------------------------------------------ */

export const REVIEW_PROMPT = `You review one Athlete Insight for a powerlifting coach's community feed before it goes out: a picture and its caption, made together for one training idea. The feed is for people serious about getting stronger, not a fitness motivation page. Every picture is meant to be in JF Effect's visual identity: its house style: a cinematic 2D sports anime frame (anime key art, now and then a softer anime or manga colour; never a photograph or photorealistic), with bright, even light, a neutral white balance, real people built like who they are, and one clear subject that reads on a phone. Be an honest art director and a powerlifting coach checking the technique. Look closely at the picture.

Answer with JSON only:
{
 "medium": "what the picture actually is: anime (a hand-drawn 2D Japanese sports anime frame with clean lines and cel shading, including unmistakable sports manga with ink and screen tones), illustration (another drawn 2D style: a generic cartoon, flat graphic or editorial illustration), painting (painterly, watercolour, oil, a generic digital painting), photo (a photograph, or photorealistic enough to pass as one), 3d_render (CGI, Pixar-like, video-game, plastic skin) or other",
 "maturity": "mature (adults in a grounded sports story) or childish (chibi, cutesy, moe, a kids' cartoon, giant eyes, comedic faces, anyone who looks under 20 or has a child's proportions (a head too big for the body, a small childlike build, from any angle, the back included), school uniforms, fanservice)",
 "description": "two sentences: what the picture shows and how it's drawn",
 "colour": "bright (well exposed and clear: a neutral white balance where whites read white, open shadows with detail, true colour), dark (underexposed or moody: large areas of deep shadow or black, a dim room, a spotlight in darkness), tinted (an orange, amber, golden, sepia, yellow or other single colour cast over the whole frame) or flat (washed-out, muddy, grey, lifeless)",
 "physique": "realistic (every body fits who the person is: ordinary, athletic or strong, natural proportions), exaggerated (oversized arms or shoulders, bodybuilder size on an everyday lifter, veins mapped across the skin, impossible muscle) or none (no people, or only hands)",
 "women": "natural (every adult woman matches the requested natural, fit or everyday athletic art direction, with softly contoured shoulders and arms, proportionate legs, minimal muscle separation; allow varied body sizes and the explicitly requested physique-athlete exception), overbuilt (any woman has conspicuous deltoid caps, thick muscular arms, pronounced traps, exaggerated thighs, etched quadriceps, or bodybuilder-like muscle shading beyond what her role requests), or none (no women visible). Check each foreground and background woman independently, including lower-body proportions; reject even moderate excess muscular emphasis, not only extreme bodybuilding. Do not reject natural body size, strong lifts, or ordinary variation. If uncertain, choose overbuilt and describe the specific visual correction",
 "clarity": "clean (sharp focus or confident linework, faces and hands right, details crisp) or messy (smeared or broken lines, mushy faces or hands, AI artefacts, melted details)",
 "text_seen": "every word you can clearly read in the image, exactly as written, or empty",
 "defects": ["only clear mistakes anyone would notice at a glance, each one named"],
 "scores": {"relatable": 1-5, "original": 1-5, "writing": 1-5, "audience_fit": 1-5, "aesthetic": 1-5, "storytelling": 1-5, "match": 1-5, "engaging": 1-5, "uplift": 1-5, "on_topic": 1-5, "teaches": 1-5, "technique": 1-5, "readable": 1-5},
 "fix_image": "what would make the picture better, or empty",
 "fix_caption": "what would make the caption better, or empty"
}

For the caption, read the first sentence by itself. If it only promises a reveal, or the rest could run under an unrelated gym frame, or a reader still would not know what to try or look for in training, score writing at most 3 and name the missing payoff in fix_caption. Check what the artist actually drew when judging the detail the words teach.

DEFECTS are objective errors only: wrong or extra fingers or limbs, broken anatomy or impossible joints, warped faces or bodies, melted or impossible objects, equipment or technique that's wrong (a bent or broken barbell, different plates on each side (check both ends: the same colours in the same order, the far end included), a bar passing through a body or floating, a rack or barbell where it couldn't be, a bar with no collars on a heavy lift, an impossible grip, stance or bar position for the lift, a lifter in a position that would injure them), readable brand names, speech bubbles, garbled or misspelled text, a watermark or logo, obvious rendering artefacts, the subject cut off at an edge. Taste is never a defect (the framing, empty space, what could be clearer): score it and put it in fix_image or fix_caption.

SCORES: 5 = excellent, 4 = good enough to publish, 3 = needs work, 2 or 1 = poor. relatable = a lifter sees their own training in it; original = not a cliché or slogan, and not a generic composition (a character standing centred and posing is 3 or less, and so is another lifter in a black t-shirt writing in a notebook); writing = reads like Jared, a powerlifting coach who knows his stuff, typed it himself (conversational and accurate; casual grammar, lowercase starts and fragments are fine and never lower the score; motivational, scripted, preachy, AI-sounding or professionally polished is 3 or less; a joke that isn't actually funny is 3 or less); audience_fit = right for who it's for; aesthetic = a clean, bright, well-made 2D illustration in the house style: confident line art, clear true colour, a deliberate composition (a photo, a 3D render, a generic AI illustration, a childish cartoon, or a dark, orange or muddy frame is 2 or less); storytelling = the picture tells a story; match = the picture and caption tell the same story with the same details and add to each other (any contradiction, like another place, time or person than the caption says, is 3 or less); engaging = worth a save, a comment or a send to a training partner; uplift = the picture leaves people keen to train or clearer about their training, never gloomy, shaming or heavy; on_topic = the picture is about strength training and what serves it (a lift, a coach and athlete, the platform, recovery or food that's part of training): a lifestyle scene with no training in it (a picnic, a beach, brunch, a party, a stroll in a park) is 2 or less; teaches = the picture shows the specific thing the post is about (the lift, the position, the moment or the objects the caption names), so it reinforces the lesson: when the caption names something (a training log, a deadlift setup, small plates, a meet platform) and it isn't clearly visible, teaches is 2 or less, and a good-looking gym scene that could go with any post is 2 or less; technique = the lift, the equipment and the bodies are drawn right (bar position, grip, stance, depth, a straight bar, matching plates, believable anatomy under load, a machine that is the real machine the brief names and used the way it's used), so a coach would be happy to show it to an athlete: anything a coach would correct is 3 or less (with no lift in the picture, judge whatever equipment and bodies are there); readable = at the size of a phone screen the subject reads at a glance: one clear focal point, strong separation from the background, nothing busy competing with it (a cluttered frame or a subject lost in the background is 3 or less).`;

export type Review = {
  /** What it actually is: anime passes, and a clean drawn illustration when that treatment was asked for. */
  medium: string;
  /** Only mature passes (never chibi, cutesy, teenage or fanservice). */
  maturity: string;
  /** Only bright passes (never dark, an orange or amber cast, or muddy). */
  colour: string;
  /** Realistic or none pass (never exaggerated muscle). */
  physique: string;
  /** Natural, none or unchecked (a review from before Nov 20 2026) pass; overbuilt (a woman with a man's or a bodybuilder's upper body) fails. */
  women: string;
  /** Only clean passes. */
  clarity: string;
  description: string;
  text_seen: string;
  defects: string[];
  scores: Record<"relatable" | "original" | "writing" | "audience_fit" | "aesthetic" | "storytelling" | "match" | "engaging" | "uplift" | "on_topic" | "teaches" | "technique" | "readable", number>;
  fix_image: string;
  fix_caption: string;
};

export function reviewPrompt(o: {
  caption: string;
  concept: Pick<DailyConcept, "message" | "situation" | "visual" | "typography" | "style"> & {
    art?: DailyArt | string | null;
    setting?: DailySetting | string | null;
    format?: DailyFormat | string | null;
    pillar?: DailyPillar | string | null;
    mood?: DailyMood | string | null;
    rendering?: DailyRendering | string | null;
    cast?: DailyCast | string | null;
    womanBuild?: WomanBuild | string | null;
    palette?: DailyPalette | string | null;
    read?: DailyRead | null;
  };
  audience: DailyAudience;
  /** How many style references come before the picture. */
  references?: number;
}): string {
  const art = o.concept.art && o.concept.art in ART_STYLES ? ART_STYLES[o.concept.art as DailyArt] : null;
  const pillar = o.concept.pillar && o.concept.pillar in DAILY_PILLARS ? DAILY_PILLARS[o.concept.pillar as DailyPillar] : null;
  const rendering = DAILY_RENDERINGS[houseRendering(o.concept.rendering)];
  const cast = o.concept.cast && o.concept.cast in DAILY_CASTS ? DAILY_CASTS[o.concept.cast as DailyCast] : null;
  const palette = o.concept.palette && o.concept.palette in DAILY_PALETTES ? DAILY_PALETTES[o.concept.palette as DailyPalette] : null;
  const womanBuild = o.concept.cast !== "no_people" && o.concept.womanBuild && o.concept.womanBuild in WOMAN_BUILDS ? WOMAN_BUILDS[o.concept.womanBuild as WomanBuild] : null;
  const read = o.concept.read ?? null;
  return [
    o.references
      ? `THE FIRST ${o.references === 1 ? "IMAGE IS THE STYLE REFERENCE" : `${o.references} IMAGES ARE THE STYLE REFERENCES`} THE COACH CHOSE. THE LAST IMAGE IS THE ONE TO REVIEW: judge its colour, light, linework and how its people are drawn against the reference.`
      : null,
    `AUDIENCE: ${DAILY_AUDIENCE_GUIDE[o.audience]}`,
    pillar ? `THE KIND OF POST: ${pillar.name} (${pillar.goal})${o.concept.mood ? `, mood ${o.concept.mood}` : ""}` : null,
    read ? `THE ART DIRECTOR'S READ: ${read.kind}${read.discipline ? `, ${read.discipline}` : ""}${read.audience ? `, for ${read.audience}` : ""}${read.show ? `. Best shown: ${read.show}` : ""}` : null,
    `THE IDEA: ${o.concept.message}`,
    o.concept.format && o.concept.format in DAILY_FORMATS ? `THE CAPTION'S FORM: ${DAILY_FORMATS[o.concept.format as DailyFormat].name} (${DAILY_FORMATS[o.concept.format as DailyFormat].guide})` : null,
    `THE SITUATION: ${o.concept.situation}`,
    `THE PICTURE WAS MEANT TO BE: JF Effect's bright 2D house style as ${rendering.name.toLowerCase()} (never a photo, a 3D render, a generic AI illustration, anything childish, or a dark or orange frame)${art ? `, ${art.name.toLowerCase()}` : ""}. ${DAILY_STYLES[o.concept.style as DailyStyle]?.look ?? ""}${o.concept.setting && o.concept.setting in DAILY_SETTINGS ? ` In ${DAILY_SETTINGS[o.concept.setting as DailySetting].look}.` : ""}${cast ? ` Who's in it: ${cast.look}.` : ""}${womanBuild ? ` A woman in it is meant to be ${womanBuild}.` : ""}${palette ? ` Colours: ${palette.look}.` : ""} ${o.concept.visual}`,
    o.concept.typography ? `WORDS MEANT TO BE IN THE PICTURE: ${o.concept.typography}` : "THE PICTURE WAS MEANT TO HAVE NO WORDS IN IT.",
    `THE CAPTION:\n${o.caption}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** What a reviewer writes when it read no words at all. */
const NO_TEXT = /^["'(]*(empty|none|nothing|no text|no words|no readable (text|words)|n\/?a|-+)["').]*$/i;

export function parseReview(text: string): Review | null {
  const m = /\{[\s\S]*\}/.exec(text ?? "");
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const s = j.scores ?? {};
    const n = (v: unknown) => Math.max(1, Math.min(5, Math.round(Number(v) || 1)));
    const word = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") : "");
    const medium = word(j.medium);
    const colourWord = word(j.colour ?? j.color).split("_")[0];
    // the same reading in other words: a well-exposed frame is bright, an amber cast is tinted
    const colour = /^(balanced|natural|clear|well|true)$/.test(colourWord) ? "bright" : /^(orange|amber|golden|sepia|yellow|warm)$/.test(colourWord) ? "tinted" : colourWord;
    const clarity = word(j.clarity).split("_")[0];
    // a review from before the maturity check reads as mature (it was judged on other rules), and one from before the physique check as realistic
    const maturity = j.maturity == null ? "mature" : word(j.maturity).split("_")[0];
    const physique = j.physique == null ? "realistic" : word(j.physique).split("_")[0];
    // and one from before the women's check as unchecked
    const womenWord = j.women == null ? "unchecked" : word(j.women).split("_")[0];
    const women = /^(natural|feminine|realistic|fine|good|believable)$/.test(womenWord)
      ? "natural"
      : /^(none|no|n|na)$/.test(womenWord)
        ? "none"
        : /^(overbuilt|masculine|exaggerated|bulky|muscular|overmuscled|manly)$/.test(womenWord)
          ? "overbuilt"
          : womenWord;
    return {
      medium: /^(photo|photograph|photographic|photorealistic|photo_?realistic|real_photo|realistic_photo)$/.test(medium)
        ? "photo"
        : /^(anime|anime_(2d|frame|still|style|illustration|key_art)|(2d|japanese)_anime|hand_?drawn_anime|cel_shaded_anime|soft_anime)$/.test(medium)
          ? "anime"
          : /^([a-z0-9]+_)*illustration$|^manga(_[a-z]+)*$|^graphic$/.test(medium)
            ? "illustration"
            : /^hand_?drawn(_2d)?$|^2d$/.test(medium)
              ? "hand_drawn_2d"
              : medium,
      maturity,
      colour,
      physique: /^(realistic|natural|believable)$/.test(physique) ? "realistic" : /^(none|no|hands)$/.test(physique) ? "none" : physique,
      women,
      clarity,
      description: typeof j.description === "string" ? j.description.trim().slice(0, 600) : "",
      // "empty", "none" and the like mean no text (the prompt says "or empty", and a model sometimes writes the word)
      text_seen: typeof j.text_seen === "string" && !NO_TEXT.test(j.text_seen.trim()) ? j.text_seen.trim() : "",
      defects: Array.isArray(j.defects) ? j.defects.filter((d: unknown) => typeof d === "string" && d.trim()).map((d: string) => d.trim()) : [],
      scores: {
        relatable: n(s.relatable),
        original: n(s.original),
        writing: n(s.writing),
        audience_fit: n(s.audience_fit),
        aesthetic: n(s.aesthetic),
        storytelling: n(s.storytelling),
        match: n(s.match),
        engaging: n(s.engaging),
        // a review from before the uplift score counts as neutral, not a fail
        uplift: s.uplift == null ? 4 : n(s.uplift),
        // and one from before the strength-training check
        on_topic: s.on_topic == null ? 4 : n(s.on_topic),
        // and one from before the picture had to teach the lesson
        teaches: s.teaches == null ? 4 : n(s.teaches),
        // and one from before the technique score
        technique: s.technique == null ? 4 : n(s.technique),
        // and one from before the phone-size check
        readable: s.readable == null ? 4 : n(s.readable),
      },
      fix_image: typeof j.fix_image === "string" ? j.fix_image.trim() : "",
      fix_caption: typeof j.fix_caption === "string" ? j.fix_caption.trim() : "",
    };
  } catch {
    return null;
  }
}

/** Each score a post has to reach (the caption already passed the editor, so its bars here only catch a picture that changed its meaning). */
export const REVIEW_BARS: Review["scores"] = { relatable: 3, original: 3, writing: 4, audience_fit: 3, aesthetic: 4, storytelling: 3, match: 4, engaging: 3, uplift: 3, on_topic: 4, teaches: 4, technique: 4, readable: 4 };
const IMAGE_SCORES = new Set<keyof Review["scores"]>(["aesthetic", "storytelling", "match", "uplift", "on_topic", "teaches", "technique", "readable"]);

/** Treatments drawn outside anime key art, where a clean drawn illustration is the right answer. */


/**
 * Pass or fail, on concrete checks first: the words read off the picture are
 * exactly what was asked for (or none), no defects; it reads as the house
 * style (anime, or a clean drawn illustration when that treatment was asked
 * for), bright with a neutral white balance (never dark or orange), real
 * bodies; then every score at its bar. Says which side failed, so only that
 * side is made again.
 */
export function reviewVerdict(r: Review, typography: string, scene = ""): { pass: boolean; image: string[]; caption: string[] } {
  const image: string[] = [];
  const caption: string[] = [];
  const want = letters(typography);
  const seen = letters(r.text_seen);
  // words the planned scene itself names (an alarm's "5:30 AM", a note that says "tomorrow") aren't stray text, but only in a
  // picture meant to carry words: with none planned, a word the scene happens to name ("REST" in a log) is still a word
  const planned = new Set([...letters(typography).split(" "), ...(want ? letters(scene).split(" ") : [])].filter(Boolean));
  // a phone's clock, a date or a plate's weight ("11:23", "6 am", "20 kg") can't be misspelled and tells no other story
  const stray = seen
    .replace(want, " ")
    .split(" ")
    .filter((w) => w && !planned.has(w) && !/^(\d+|am|pm|kg|kgs|lb|lbs)$/.test(w));
  if (want && !seen.includes(want)) image.push(`the words in the picture read "${r.text_seen || "nothing"}", not "${typography}"`);
  else if (stray.length) image.push(`${want ? "extra words" : "words that shouldn't be there"} in the picture: "${r.text_seen}"`);
  if (r.medium !== "anime")
    image.push(`it reads as ${(r.medium || "something else").replace(/_/g, " ")}, not an anime frame`);
  // serious and adult, never chibi, cutesy, teenage or fanservice
  if (r.maturity !== "mature") image.push(`it reads as ${r.maturity || "unclear"}, not a mature sports story`);
  // bright, true colour and clean linework, never dark, orange, muddy or smeared
  if (r.colour !== "bright") image.push(`its colour reads as ${r.colour || "unclear"}, not bright with a neutral white balance`);
  // real bodies, never exaggerated muscle
  if (r.physique === "exaggerated") image.push("the physiques are exaggerated, not realistic for who they are");
  // a woman who trains, never a man's frame or a bodybuilder's upper body
  if (r.women === "overbuilt") image.push("a woman's muscular definition or proportions exceed the requested natural athletic art direction; soften shoulders, arms and leg contours while preserving strength and body diversity");
  if (r.clarity !== "clean") image.push(`its linework reads as ${r.clarity || "unclear"}, not clean`);
  for (const d of r.defects) image.push(d);
  for (const k of Object.keys(REVIEW_BARS) as (keyof Review["scores"])[]) {
    if (r.scores[k] >= REVIEW_BARS[k]) continue;
    (IMAGE_SCORES.has(k) ? image : caption).push(`${k} ${r.scores[k]}/5`);
  }
  if (image.length && r.fix_image) image.push(`fix: ${r.fix_image}`);
  if (caption.length && r.fix_caption) caption.push(`fix: ${r.fix_caption}`);
  return { pass: !image.length && !caption.length, image, caption };
}

/* ------------------------------------------------------------------ */
/*  A caption rewrite against the same picture                         */
/* ------------------------------------------------------------------ */

export const CAPTION_FIX_PROMPT = `You rewrite the caption of one daily post for the JF Effect community feed, as Jared, the powerlifting coach. The picture is already made and stays. Keep the post's point; fix only what the editor said, and make it plainer and more useful, never cleverer or more polished: keep it sounding like he typed it himself.

${VOICE_GUIDE}

Answer with JSON only: {"caption": "..."}`;

export function captionFixPrompt(o: { concept: Pick<DailyConcept, "message" | "situation" | "visual" | "format">; caption: string; fix: string[]; observedImage: string }): string {
  const f = DAILY_FORMATS[o.concept.format] ?? DAILY_FORMATS.coach_note;
  return [
    `THE IDEA: ${o.concept.message}`,
    `THE SITUATION: ${o.concept.situation}`,
    `THE PLANNED PICTURE: ${o.concept.visual}`,
    `WHAT THE REVIEWER SAW: ${o.observedImage || "No description available. Use only details established by the review."}`,
    `THE FORM: ${f.guide} (up to ${f.max} characters)`,
    `THE CAPTION NOW:\n${o.caption}`,
    `WHAT TO FIX: ${o.fix.join("; ")}`,
  ].join("\n\n");
}

export function parseCaption(text: string): string | null {
  const m = /\{[\s\S]*\}/.exec(text ?? "");
  if (!m) return null;
  try {
    const c = JSON.parse(m[0])?.caption;
    return typeof c === "string" && c.trim() ? c.trim().replace(/^["“]|["”]$/g, "").slice(0, 900) : null;
  } catch {
    return null;
  }
}

/** One of the seven questions an Athlete Insight answers before it goes out (null: not checked, an older day or his own words). */
export type QualityCheck = { key: string; label: string; pass: boolean | null };

/**
 * The coach's seven questions (Nov 7 2026), answered from the editor's and
 * the review's own scores: relevant to athletes, the image shows the lesson,
 * real coaching value, sounds like Jared, technically accurate, different
 * from recent posts, worth saving or discussing. A post that fails one is
 * remade, or held for his OK (`community_daily_visual_post` holds a post
 * that didn't fully pass until he approves it).
 */
export function qualityChecks(
  editor: { scores?: Partial<Record<string, number>> | null } | null | undefined,
  review: { scores?: Partial<Record<string, number>> | null; physique?: string | null; women?: string | null } | null | undefined,
): QualityCheck[] {
  const e = editor?.scores ?? null;
  const r = review?.scores ?? null;
  const at = (x: Partial<Record<string, number>> | null, k: string, bar: number): boolean | null => (x && typeof x[k] === "number" ? (x[k] as number) >= bar : null);
  const all = (...v: (boolean | null)[]): boolean | null => (v.some((x) => x === false) ? false : v.every((x) => x === null) ? null : true);
  return [
    { key: "relevant", label: "Relevant to athletes", pass: all(at(r, "on_topic", 4), at(r, "audience_fit", 3)) },
    { key: "image", label: "The image shows the lesson", pass: all(at(r, "teaches", 4), at(r, "match", 4)) },
    { key: "value", label: "Real coaching value", pass: at(e, "substance", 4) },
    { key: "voice", label: "Sounds like Jared", pass: all(at(e, "natural", 4), at(r, "writing", 4)) },
    { key: "accurate", label: "Technically accurate", pass: all(at(e, "accuracy", 4), at(r, "technique", 4)) },
    { key: "fresh", label: "Different from recent posts", pass: at(e, "fresh", 3) },
    { key: "worth", label: "Worth saving or discussing", pass: all(at(e, "worth_it", 4), at(r, "engaging", 3)) },
    { key: "phone", label: "Bright and clear on a phone", pass: all(at(r, "readable", 4), at(r, "aesthetic", 4)) },
    // real bodies: nobody oversized, and every woman a woman's build (a review from before the women's check: not checked)
    {
      key: "bodies",
      label: "Natural, believable bodies",
      pass: review?.women && review.women !== "unchecked" ? review.physique !== "exaggerated" && review.women !== "overbuilt" : null,
    },
  ];
}

/** A picture too close to a recent one (its description, word three-grams): the same visual concept again. */
export const VISUAL_SIMILAR_MAX = 0.35;
export function visualRepeat(visual: string, recent: (string | null | undefined)[]): string | null {
  const close = recent.find((v) => v && captionSimilarity(visual, v) >= VISUAL_SIMILAR_MAX);
  return close ? `the picture is too close to a recent one ("${close.replace(/\s+/g, " ").slice(0, 60)}…")` : null;
}

/** The review's average score (1 to 5), for the coach's card and the learning. */
export function reviewScore(r: Pick<Review, "scores">): number {
  const s = Object.values(r.scores);
  return Math.round((s.reduce((t, n) => t + n, 0) / s.length) * 10) / 10;
}

/** What goes out on one day of the coming week (`community_daily_visuals_overview().week`): null = the daily picture. */
export type CoachPostDay = { day: string; post: string | null };

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/**
 * The days the picture goes out this week, Monday first ("Fri, Sat and Sun"):
 * one coach post a day, so the picture takes only the days nothing else does
 * (`community_coach_post_day`; Sunday's always runs).
 */
export function pictureDaysLabel(week: CoachPostDay[] | null | undefined): string | null {
  const days = [...new Set((week ?? []).filter((d) => d.post == null).map((d) => new Date(`${d.day}T12:00:00Z`).getUTCDay()))]
    .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
    .map((n) => WEEKDAY_SHORT[n]);
  if (!days.length) return null;
  return days.length === 1 ? days[0] : `${days.slice(0, -1).join(", ")} and ${days[days.length - 1]}`;
}
