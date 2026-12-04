import { z } from "zod";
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

export const confirmationSchema = z.object({
  choices: attemptChoicesSchema,
  note: z.string().trim().max(600).optional(),
  details: z.record(reviewFieldSchema, detailResponse).optional(),
  reasons: z.object({ squat: attemptNotes.optional(), bench: attemptNotes.optional(), deadlift: attemptNotes.optional() }).strict().optional(),
  discuss: z.boolean().optional(),
}).strict();

export type AttemptChoices = z.infer<typeof attemptChoicesSchema>;
export type AttemptConfirmation = z.infer<typeof confirmationSchema>;
export type SharedAttempts = {
  versionId: string;
  version: number;
  federation: string | null;
  rules: FederationRules;
  attempts: GameplanDoc["attempts"];
  details?: ReviewPrompt[];
  essentials?: { key: string; label: string; state: "done" | "open" | "na" }[];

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
  return !!(answer.discuss || answer.note || missingReviewDetails(shared, answer).length ||
    Object.values(answer.details ?? {}).some(detail => detail?.state === "provided") ||
    LIFTS.some(lift => ATTEMPTS.some(key => answer.choices[lift]?.[key] != null && answer.choices[lift]?.[key] !== shared.attempts[lift]?.[key])));
}

export function applyAttemptChoices(plan: GameplanDoc, choices: AttemptChoices): GameplanDoc {
  const attempts = { ...plan.attempts };
  for (const lift of LIFTS) {
    const line = plan.attempts[lift];
    const changes = choices[lift];
    if (!line || !changes || !ATTEMPTS.some(key => changes[key] !== undefined && changes[key] !== line[key])) continue;
    attempts[lift] = { ...line, ...changes, source: "coach", status: "confirmed" };
  }
  return { ...plan, attempts };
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
        if (!line || Math.abs(kg / step - Math.round(kg / step)) > 1e-6 || kg < step)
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
