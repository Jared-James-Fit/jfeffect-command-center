/** Each Saturday's exercise is stable across retries. The writer varies the hook and coaching cue. */
const exercises = [
  { name: "seated leg curl", muscle: "hamstrings", exercise: /\bleg curls?\b/i, target: /\bhamstrings?\b/i, cue: "Keep the hips against the seat. Compare two reps before adding weight." },
  { name: "cable lateral raise", muscle: "side delts", exercise: /\blateral raises?\b/i, target: /\b(delts?|deltoids?|shoulders?)\b/i, cue: "Show the cable and working arm. Help a lifter notice when a torso swing changes the rep." },
  { name: "leg extension", muscle: "quads", exercise: /\bleg extensions?\b/i, target: /\b(quads?|quadriceps)\b/i, cue: "Show the thigh and shin pad. Use a repeatable range to compare hard reps." },
  { name: "preacher curl", muscle: "biceps", exercise: /\bpreacher curls?\b/i, target: /\bbiceps?\b/i, cue: "Show where the upper arm meets the pad. Explain what changes if the elbow lifts away." },
  { name: "machine chest press", muscle: "pecs", exercise: /\bchest press(?:es)?\b/i, target: /\b(pecs?|pectorals?|chest muscles?)\b/i, cue: "Show the seat and handles. Explain how to pick a seat setting for repeatable chest work." },
  { name: "chest-supported row", muscle: "upper back", exercise: /\b(?:machine |supported |seated )?rows?\b/i, target: /\b(upper back|lats?|rhomboids?|traps?|trapezius)\b/i, cue: "Show the chest pad and the working elbow. Pick a range that can be repeated without lifting the chest from the pad." },
] as const;
export type BodybuildingExercise = (typeof exercises)[number];

export function saturdayExercise(row: { day: string; regen: string | null; regen_reason: string | null; status: string; post_id: string | null; approved_at?: string | null; coach_line: string | null; picture?: unknown }) {
  const date = new Date(row.day + "T12:00:00Z");
  const automatic = row.regen_reason === "new" && row.status === "planned" && !row.picture;
  const replacement = row.regen_reason === "bodybuilding_saturday" && (row.status === "planned" || row.status === "ready");
  if (date.getUTCDay() !== 6 || row.regen !== "full" || (!automatic && !replacement) || row.post_id || row.approved_at || row.coach_line) return null;
  const week = Math.floor((date.getTime() - Date.UTC(2026, 11, 12, 12)) / (7 * 86400000));
  return exercises[((week % exercises.length) + exercises.length) % exercises.length];
}

export function bodybuildingBrief(plan: BodybuildingExercise) {
  return `SATURDAY BODYBUILDING. Today's subject is the ${plan.name} for ${plan.muscle}. Write an original hypertrophy lesson for someone training this muscle. Draw the athlete mid-rep on the exact equipment so the joint, implement and relevant contact points are visible. Name the exercise and target muscle in the caption, teach one observable adjustment and why it matters for growth. ${plan.cue} Write as Jared coaching a bodybuilder. Muscle growth is the goal in its own right, including in the opener and the last sentence. Describe the visible change and how to repeat the rep. The home feed's powerlifting examples supply voice only. Choose a bodybuilding gym and mark the discipline as bodybuilding. Leave out strength-sport comparisons, meet preparation, competition lifts and stronger-total payoffs.`;
}

// A bench can support a chest or arm. The competitive lift needs its own wording.
const strengthFraming = [
  /\b(?:squat(?:s|ted|ting)?|dead[- ]?lift(?:s|ed|ing)?|bench[- ]press(?:es|ed|ing)?|power[- ]?lift(?:s|er|ers|ing)?)\b/i,
  /\b(?:main|big|competition) lifts?\b|\b(?:improve|boost|increase) (?:your|their|my) (?:bench|total)\b/i,
  /\bmeet[- ]?(?:day|prep\w*|week|performance)\b|\b(?:next|first|the|your|their|a) (?:powerlifting )?meet\b/i,
  /\b(?:one[- ]rep max\w*|1[- ]rep max\w*|1rm|bar speed|heavy singles?|stronger singles?|peaking|strength sports?)\b/i,
  /\b(?:competition|athletic|platform|meet) performance\b|\bcarry[- ]?over\b/i,
  /\b(?:size (?:for|into|builds?|before|then) strength|(?:muscle|size) (?:into|for) (?:more |greater |maximum )?strength)\b/i,
  /\b(?:(?:size|muscle) so (?:you|they) can lift (?:more|heavier)|(?:build|gain) (?:size|muscle) (?:for|to build) strength)\b/i,
];

export function bodybuildingCaptionIssue(plan: BodybuildingExercise | null, caption: string): string | null {
  if (!plan) return null;
  if (!plan.exercise.test(caption) || !plan.target.test(caption))
    return `Name the ${plan.name} and ${plan.muscle} in the caption. Tie the visible cue to the working muscle.`;
  if (/\b(?:new meat|slab(?:s)? of meat)\b/i.test(caption))
    return `Use the name of the muscle and an observable coaching cue instead of a meat metaphor.`;
  if (strengthFraming.some((pattern) => pattern.test(caption)))
    return `Rewrite the hook and payoff around growing the ${plan.muscle} on the ${plan.name}. Replace the strength-sport reference with a cue the lifter can check on the next rep.`;
  return null;
}
