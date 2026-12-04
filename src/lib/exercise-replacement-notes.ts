import { supersetPartner, withSuperset, withoutSuperset } from "@/lib/program-editor-superset";

// Keep archived wording in the existing notes field so edits, copies and undo
// follow the prescription through both builders and previously saved plans.
const REVIEW_HEADER = "[Exercise swap — coach review]\n";
const PORTABLE_INTENT = /^(?:progress:\s*)?(?:(?:add|increase|hold|reduce) (?:load|weight|reps)|(?:cap|keep|stay|aim) (?:at |around |under |below )?rpe|(?:leave|keep) \d+ reps? in reserve|(?:use|choose) a pain[- ]free range|stop if (?:it hurts|pain)|(?:double|linear|rpe[- ]based) progression)\b/i;
const EXERCISE_DETAIL = /\b(?:barbell|dumbbells?|cables?|machines?|banded|bands?|grip|stance|feet|elbows?|knees?|chest|hips?|shoulders?|wrists?|toes?|plates?|squats?|bench|deadlifts?|pull-?ups?|push-?ups?|press(?:es)?|foot|video|demo)\b|https?:\/\//i;

export function replacementNoteParts(value: string | null | undefined) {
  const [active, ...earlier] = (value ?? "").split(REVIEW_HEADER);
  return { active: active.trim(), review: earlier.join("\n\n").trim() };
}

export function joinReplacementNotes(active: string, review: string): string | null {
  if (!review.trim()) return active.trim() || null;
  return `${active.trim()}\n\n${REVIEW_HEADER}${review.trim()}`;
}

/** Carry clear programming intent. Hold cues, links and ambiguous instructions for the coach. */
export function notesForReplacement(value: string | null | undefined): string | null {
  const { active, review } = replacementNoteParts(value);
  if (!active) return value ?? null;
  const partner = supersetPartner(active);
  const keep: string[] = [];
  const reconsider: string[] = [];
  for (const line of withoutSuperset(active).split(/\s+·\s+|\r?\n+|(?<=[.!?])\s+/).filter(Boolean)) {
    const text = line.trim();
    (PORTABLE_INTENT.test(text) && !EXERCISE_DETAIL.test(text) ? keep : reconsider).push(text);
  }
  const instruction = keep.join(" · ");
  return joinReplacementNotes(partner ? withSuperset(instruction, partner) : instruction, [review, reconsider.join("\n")].filter(Boolean).join("\n\n"));
}
