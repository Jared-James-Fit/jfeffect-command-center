import type { Lift } from "./types";

export const FINAL_MEET_PREP_FORM = "c0a1e7e0-5a7e-4c0d-9f00-000000000701";

export function isCompetitionForm(settings: Record<string, unknown> | null | undefined) {
  return settings?.lift_request === true || settings?.competition_cue_profile === true || settings?.final_meet_prep === true || settings?.attempt_confirmation === true;
}

/** Only an explicitly reported single, with a unit, can stand in for a recent lift. */
export function reportedPrepSingles(text: string): Partial<Record<Lift, number>> {
  const recent: Partial<Record<Lift, number>> = {};
  for (const line of text.split("\n")) {
    const match = /^\s*(squat|bench(?: press)?|deadlift)\s*[:–-]?\s*(\d+(?:[.,]\d+)?)\s*(kg|lb|lbs)\s*[x×]\s*1\s*(?:@\s*(?:RPE\s*)?\d+(?:\.\d+)?)?\s*$/i.exec(line);
    if (!match) continue;
    const lift = match[1].toLowerCase().startsWith("bench") ? "bench" : match[1].toLowerCase() as Lift;
    const kg = Number(match[2].replace(",", ".")) * (match[3].toLowerCase() === "kg" ? 1 : 0.45359237);
    if (kg >= 10 && kg <= 600) recent[lift] = Math.max(recent[lift] ?? 0, kg);
  }
  return recent;
}

export function finalMeetPrepStatus(
  competitionId: string,
  settings: { competition_id?: string; prep_competitions?: Record<string, unknown> } | null | undefined,
  answer: { status: string; submitted_at?: string | null; answers_updated_at?: string | null; reviewed_at?: string | null } | null | undefined,
) {
  if (answer?.submitted_at) {
    return answer.status === "reviewed" && (!answer.answers_updated_at || answer.answers_updated_at <= (answer.reviewed_at ?? answer.submitted_at))
      ? "Reviewed" : "Submitted";
  }
  return settings?.competition_id === competitionId || Object.hasOwn(settings?.prep_competitions ?? {}, competitionId)
    ? "Awaiting response" : "Not sent";
}
