import { JF_TEMPLATE_IDS, RUN_TEMPLATE_IDS } from "@/lib/jf-programs/template-ids";

export type CoverProgram = {
  source_template_id?: string | null;
  cover_image_url?: string | null;
  public_title?: string | null;
  name?: string | null;
  title?: string | null;
  goal?: string | null;
  difficulty?: string | null;
  level?: string | null;
  training_style?: string | null;
  tags?: string[] | null;
  day_titles?: string[] | null;
};

const officialCovers = new Map(
  Object.entries({ ...JF_TEMPLATE_IDS, ...RUN_TEMPLATE_IDS }).map(([slug, id]) => [id, slug.replace(/^jf-/, "")]),
);

/** Match a new or member-authored program locally from the activity its author specified. */
function coverForFocus(program: CoverProgram): string {
  const title = program.public_title || program.title || program.name || "";
  const focus = [title, program.goal, program.training_style, ...(program.tags ?? []), ...(program.day_titles ?? [])]
    .join(" ").toLowerCase().replace(/[-_]/g, " ");
  const level = program.level || program.difficulty || "";
  const advanced = /advanced|elite/i.test(level);
  if (/\bhalf marathon\b/.test(focus)) return "distance-builder";
  if (/\bmarathon\b/.test(focus)) return "marathon-performance";
  if (/\b(?:run|running|runner|5k|10k|distance|tempo)\b/.test(focus)) {
    return /beginner|novice/i.test(level) ? "run-foundation" : "distance-builder";
  }
  if (/\b(?:bodyweight|calisthenics|no equipment)\b/.test(focus)) return "bodyweight-foundation";
  if (/\bhome\b/.test(focus)) return "at-home-physique-builder";
  if (/\bdumbbells?\b/.test(focus)) return "dumbbell-muscle-builder";
  if (/\b(?:glutes?|hip thrust)\b/.test(focus)) return advanced ? "advanced-physique" : "glute-physique-builder";
  if (/\bpowerbuilding\b/.test(focus)) return "muscle-strength";
  if (/\b(?:powerlifting|sbd|strength)\b/.test(focus)) {
    if (advanced) return "elite-powerlifting";
    return /intermediate/i.test(level) ? "strength-development" : "strength-foundation";
  }
  if (/\b(?:muscle|hypertrophy|bodybuilding|physique)\b/.test(focus)) {
    return advanced ? "physique-specialization" : "muscle-foundation";
  }
  return "fitness-foundation";
}

export function programCover(program: CoverProgram) {
  const slug = officialCovers.get(program.source_template_id ?? "") ?? coverForFocus(program);
  const fallback = `/program-covers/${slug}.webp`;
  const custom = program.cover_image_url?.trim();
  return { src: custom || fallback, fallback };
}
