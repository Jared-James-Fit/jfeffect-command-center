import { z } from "zod";
import { competitionPriorities, priorityLabel, type CompetitionPriority, type CompetitionTarget } from "./record-opportunities";
import { attemptOptions, checkGameplan, LIFTS, type AttemptLine, type GameplanDoc } from "./gameplan";
import type { FederationRules } from "./rules";
import type { Lift } from "./types";

export const ATTEMPT_CONFIRMATION_FORM = "c0a1e7e0-5a7e-4c0d-9f00-000000000711";
export const ATTEMPT_CONFIRMATION_QUESTION = "c0a1e7e0-5a7e-4c0d-9f00-000000000712";
export const ATTEMPTS = ["opener", "second", "third"] as const;
export const LIFT_LABEL: Record<Lift, string> = { squat: "Squat", bench: "Bench press", deadlift: "Deadlift" };

export const attemptChoiceSchema = z.object({
  opener: z.number().positive().max(600).optional(),
  second: z.number().positive().max(600).optional(),
  third: z.number().positive().max(600).optional(),
}).strict();
export const attemptChoicesSchema = z.object({
  squat: attemptChoiceSchema.optional(),
  bench: attemptChoiceSchema.optional(),
  deadlift: attemptChoiceSchema.optional(),
}).strict();

export const REVIEW_FIELDS = {
  weight_class: "Weight class",
  division: "Division",
  venue: "Venue",
  session: "Session or flight",
  weigh_in: "Weigh-in time",
  bodyweight: "Recent bodyweight (kg)",
  rack_squat: "Squat rack height",
  rack_bench: "Bench rack height",
  warmups: "Warm-up preference",
  recovery: "Training, recovery or pain concerns",
  logistics: "Travel or equipment concerns",
} as const;

export const reviewFieldSchema = z.enum(["weight_class", "division", "venue", "session", "weigh_in", "bodyweight",
  "rack_squat", "rack_bench", "warmups", "recovery", "logistics"]);
export type ReviewField = z.infer<typeof reviewFieldSchema>;
export type ReviewPrompt = { key: ReviewField; value: string | null; essential: boolean };
const detailResponse = z.object({
  state: z.enum(["provided", "later", "unknown", "na"]),
  value: z.string().trim().max(240).optional(),
}).strict().refine(detail => detail.state !== "provided" || !!detail.value, "Enter the detail or choose a status.");
const attemptNotes = z.object({ opener: z.string().trim().max(240).optional(), second: z.string().trim().max(240).optional(),
  third: z.string().trim().max(240).optional() }).strict();
export const warmupReviewKey = z.string().regex(/^(?:squat|bench|deadlift)\.warmup\.(?:[0-9]|1[0-3])$/);
export const warmupReviewWeights = z.record(warmupReviewKey, z.number().positive().max(600));

export const confirmationSchema = z.object({
  choices: attemptChoicesSchema,
  note: z.string().trim().max(600).optional(),
  details: z.record(reviewFieldSchema, detailResponse).optional(),
  reasons: z.object({ squat: attemptNotes.optional(), bench: attemptNotes.optional(), deadlift: attemptNotes.optional() }).strict().optional(),
  discuss: z.boolean().optional(),
  priorities: competitionPriorities.optional(),
  annotations: z.record(z.string().regex(/^(?:(?:squat|bench|deadlift)\.warmup\.(?:[0-9]|1[0-3])|equipment|arrival|nutrition|goals|instructions)$/),
    z.object({ value: z.string().trim().max(120).optional(), note: z.string().trim().max(240).optional() }).strict()).optional(),
}).strict();

export type AttemptChoices = z.infer<typeof attemptChoicesSchema>;
export type AttemptConfirmation = z.infer<typeof confirmationSchema>;
export type SharedAttempts = {
  versionId: string;
  version: number;
  federation: string | null;
  coachFirst?: string | null;
  rules: FederationRules;
  attempts: GameplanDoc["attempts"];
  priorities?: CompetitionPriority[];
  targets?: CompetitionTarget[];
  details?: ReviewPrompt[];
  essentials?: { key: string; label: string; state: "done" | "open" | "na" }[];
  preparation?: { warmups: GameplanDoc["warmups"]; equipment: string[]; arrival: string | null; nutrition: string[];
    instructions: string[]; goals: string | null };
};
export type CompetitionFormContext = {
  name: string;
  date: string;
  weight_class: string | null;
  clean_sport_needed?: boolean;
  sent_at?: string;
  message_id?: string;
  version_id?: string;
  version_number?: number;
  strategy?: SharedAttempts;
};

export function competitionFormContext(settings: any, competitionId: string): CompetitionFormContext | null {
  return settings?.prep_competitions?.[competitionId]
    ?? (settings?.competition_id === competitionId ? settings?.meet : null)
    ?? null;
}

export function isAssignedToCompetition(settings: any, competitionId: string) {
  return settings?.competition_id === competitionId || Object.hasOwn(settings?.prep_competitions ?? {}, competitionId);
}

export function missingReviewDetails(shared: SharedAttempts, answer?: AttemptConfirmation | null) {
  return (shared.details ?? []).filter(item => item.essential && !item.value && answer?.details?.[item.key]?.state !== "provided");
}

export function reviewNeedsAttention(shared: SharedAttempts, answer: AttemptConfirmation) {
  return !!(answer.discuss || answer.note || answer.priorities !== undefined || missingReviewDetails(shared, answer).length ||
    Object.values(answer.annotations ?? {}).some(item => item.note || item.value) ||
    LIFTS.some(lift => ATTEMPTS.some(key => answer.reasons?.[lift]?.[key])) ||
    Object.values(answer.details ?? {}).some(detail => detail?.state === "provided") ||
    LIFTS.some(lift => ATTEMPTS.some(key => answer.choices[lift]?.[key] != null && answer.choices[lift]?.[key] !== shared.attempts[lift]?.[key])));
}

export function applyAttemptChoices(plan: GameplanDoc, choices: AttemptChoices): GameplanDoc {
  const attempts = { ...plan.attempts };
  for (const lift of LIFTS) {
    const line = plan.attempts[lift];
    const changes = choices[lift];
    if (!changes || !ATTEMPTS.some(key => changes[key] !== undefined && changes[key] !== line?.[key])) continue;
    attempts[lift] = { opener: null, second: null, third: null, ...line, ...changes, source: "coach", status: "confirmed" };
  }
  return { ...plan, attempts };
}

export function reviewFeedback(shared: SharedAttempts, answer: AttemptConfirmation) {
  const outline = LIFTS.flatMap(lift => ATTEMPTS.flatMap(key => {
    const original = shared.attempts[lift]?.[key];
    const requested = answer.choices[lift]?.[key];
    const note = answer.reasons?.[lift]?.[key];
    if ((requested == null || requested === original) && !note) return [];
    return [{ key: `${lift}.${key}`, label: `${LIFT_LABEL[lift]} ${key}`, original: original == null ? null : `${original} kg`,
      requested: requested == null || requested === original ? null : `${requested} kg`, note: note ?? null }];
  }));
  for (const [key, value] of Object.entries(answer.annotations ?? {})) {
    if (!value.value && !value.note) continue;
    const [lift, , index] = key.split(".");
    const prep = shared.preparation;
    const row = prep?.warmups[lift as Lift]?.rows[Number(index)];
    const label = row ? `${LIFT_LABEL[lift as Lift]} warm-up ${Number(index) + 1}` : key[0].toUpperCase() + key.slice(1);
    const original = row ? `${row.kg} kg × ${row.reps}` : prep?.[key as "goals" | "arrival" | "equipment" | "nutrition" | "instructions"];
    outline.push({ key, label, original: Array.isArray(original) ? original.join(" · ") : original ?? null, requested: value.value ?? null, note: value.note ?? null });
  }
  for (const prompt of shared.details ?? []) {
    const detail = answer.details?.[prompt.key];
    if (detail?.state === "provided" && detail.value !== prompt.value) {
      outline.push({ key: prompt.key, label: REVIEW_FIELDS[prompt.key], original: prompt.value, requested: detail.value ?? null, note: null });
    }
  }
  if (answer.priorities !== undefined) {
    outline.push({ key: "priorities", label: "Competition goals",
      original: shared.priorities?.map(priorityLabel).join(", ") || null,
      requested: answer.priorities.map(priorityLabel).join(", ") || "Clear the current goals", note: null });
  }
  return outline;
}

export function applyReviewedWarmups(plan: GameplanDoc, shared: SharedAttempts, answer: AttemptConfirmation, selected: string[],
  adjustments: Record<string, number> = {}) {
  const warmups = structuredClone(plan.warmups);
  for (const key of selected) {
    const [lift, , indexValue] = key.split(".") as [Lift, string, string];
    const index = Number(indexValue);
    const prior = shared.preparation?.warmups[lift]?.rows[index];
    const ladder = warmups[lift];
    const current = ladder?.rows[index];
    const value = adjustments[key] ?? Number(answer.annotations?.[key]?.value?.replace(",", "."));
    if (!prior || !ladder || !current || prior.kg !== current.kg || prior.reps !== current.reps || prior.minutesBefore !== current.minutesBefore) {
      throw new Error("This warm-up changed after the review was sent. Check the current warm-up before editing it.");
    }
    if (!Number.isFinite(value) || value <= 0 || value > 600) throw new Error("Enter an actual warm-up weight in kg.");
    current.kg = value;
    ladder.status = "confirmed";
    ladder.source = "coach";
  }
  return { ...plan, warmups };
}

export function warmupReviewIssue(shared: SharedAttempts, choices: AttemptChoices, annotations: AttemptConfirmation["annotations"]) {
  for (const [key, item] of Object.entries(annotations ?? {})) {
    if (!item.value || !warmupReviewKey.safeParse(key).success) continue;
    const [lift, , index] = key.split(".") as [Lift, string, string];
    const label = `${LIFT_LABEL[lift]} warm-up ${Number(index) + 1}`;
    if (!shared.preparation?.warmups[lift]?.rows[Number(index)]) return `${label} is no longer in the strategy.`;
    const kg = Number(item.value.replace(",", "."));
    if (!Number.isFinite(kg) || kg <= 0 || kg > 600) return `Enter a valid weight for ${label}.`;
    const opener = choices[lift]?.opener ?? shared.attempts[lift]?.opener;
    if (opener != null && kg >= opener) return `${label} needs to be below the opener.`;
  }
  return null;
}

export function confirmationIssue(shared: SharedAttempts, choices: AttemptChoices): string | null {
  const step = shared.rules.incrementKg;
  for (const lift of LIFTS) {
    const changes = choices[lift];
    if (!changes) continue;
    const line = shared.attempts[lift];
    const options = attemptOptions(line, step);
    let previous: number[] = [0];
    for (const [index, key] of ATTEMPTS.entries()) {
      const kg = changes[key];
      if (kg === undefined) {
        const current = options[index];
        const branch = [current.conservative, current.preferred, current.aggressive]
          .filter((weight): weight is number => weight != null && previous.some(before => weight >= before + step - 1e-6));
        if (!branch.length && line?.[key] != null) return `${LIFT_LABEL[lift]} needs an available ${key} above the previous attempt.`;
        previous = branch.length ? branch : previous;
      } else {
        if (Math.abs(kg / step - Math.round(kg / step)) > 1e-6 || kg < step)
          return `${LIFT_LABEL[lift]} ${key} must be in ${step} kg increments.`;
        if (!previous.some(before => kg >= before + step - 1e-6))
          return `${LIFT_LABEL[lift]} ${key} needs to be above an available previous attempt.`;
        previous = [kg];
      }
    }
  }
  return null;
}

/** A compatible set can include interdependent changes to the same lift. */
export function compatibleAttemptChoices(plan: GameplanDoc, choices: AttemptChoices, rules: FederationRules): AttemptChoices {
  const accepted: AttemptChoices = {};
  for (const lift of LIFTS) {
    const offered = choices[lift];
    if (!offered) continue;
    const keys = ATTEMPTS.filter(key => offered[key] !== undefined);
    const subsets = Array.from({ length: 2 ** keys.length }, (_, mask) => keys.filter((_, index) => mask & (1 << index)))
      .sort((a, b) => b.length - a.length);
    for (const subset of subsets) {
      const next = Object.fromEntries(subset.map(key => [key, offered[key]]));
      const candidate = applyAttemptChoices(plan, { [lift]: next });
      if (!checkGameplan(candidate, rules).some(problem => problem.lift === lift && problem.severity === "error")) {
        if (subset.length) accepted[lift] = next;
        break;
      }
    }
  }
  return accepted;
}

export const alternativesSchema = z.object({
  openerAlternative: z.number().positive().max(600).nullable().optional(),
  openerHigher: z.number().positive().max(600).nullable().optional(),
  secondRange: z.tuple([z.number().positive().max(600).nullable(), z.number().positive().max(600).nullable()]).optional(),
  thirdRange: z.tuple([z.number().positive().max(600).nullable(), z.number().positive().max(600).nullable()]).optional(),
}).strict();
export const attemptAlternativesSchema = z.object({
  squat: alternativesSchema.optional(),
  bench: alternativesSchema.optional(),
  deadlift: alternativesSchema.optional(),
}).strict();
export type AttemptAlternatives = z.infer<typeof attemptAlternativesSchema>;

export function applyAttemptAlternatives(plan: GameplanDoc, alternatives: AttemptAlternatives, rules: FederationRules) {
  const attempts = { ...plan.attempts };
  for (const lift of LIFTS) {
    const changes = alternatives[lift];
    const line = attempts[lift];
    if (!changes || !line) continue;
    const next: AttemptLine = { ...line, ...changes };
    const options = attemptOptions(next, rules.incrementKg);
    const low = [next.openerAlternative, next.secondRange?.[0], next.thirdRange?.[0]];
    const high = [next.openerHigher, next.secondRange?.[1], next.thirdRange?.[1]];
    if (options.some((option, index) =>
      (low[index] != null && option.conservative !== low[index]) ||
      (high[index] != null && option.aggressive !== high[index])
    )) throw new Error(`Check ${LIFT_LABEL[lift].toLowerCase()} alternatives for weight increments and attempt progression.`);
    attempts[lift] = next;
  }
  return { ...plan, attempts };
}
