// CANPL education: powerlifting.ca/true-sport-clean-e-learning.
// Manitoba event proof: manitobapowerlifting.ca/total-fortification-2026-registration/.
export const CLEAN_SPORT_URL = "https://www.powerlifting.ca/true-sport-clean-e-learning";
export const CLEAN_SPORT_PROOF = "Keep the certificate and membership card offline or printed for check-in.";

export function cleanSportApplies(federation: string | null | undefined) {
  const name = federation?.normalize("NFKD").replace(/\p{Diacritic}/gu, "").trim() ?? "";
  return /\b(canpl|cpu|canad(?:a|ian) powerlifting|powerlifting canada|manitoba powerlifting|ontario powerlifting|alberta powerlifting|saskatchewan powerlifting|british columbia powerlifting|new brunswick powerlifting|nova scotia powerlifting|newfoundland.*powerlifting|prince edward island powerlifting|federation quebecoise de dynamophilie|bcp(a|l)|opa|mpa|apla|fqdh)\b/i.test(name);
}

export const isCleanSportProof = (name: string) =>
  /\b(clean[ _-]*sport|true[ _-]*sport|sport[ _-]*integrity[ _-]*canada|cces|sic)\b/i.test(name);

export type CleanSportProof = {
  completedOn: string;
  validThrough: string;
  courseYear?: number;
  confirmedAt: string;
};

export type CleanSportFile = { id: string; client_id: string; title: string; clean_sport: CleanSportProof | null };
export type CleanSportState = { status: "confirmed" | "missing" | "unconfirmed" | "expired"; file?: CleanSportFile; help: string };

export function cleanSportForMeet(files: CleanSportFile[], meetDate: string): CleanSportState {
  const valid = files.find(file => {
    const proof = file.clean_sport;
    return proof?.confirmedAt && proof.completedOn <= meetDate && proof.validThrough >= meetDate;
  });
  if (valid) return { status: "confirmed", file: valid, help: `Valid through ${valid.clean_sport!.validThrough}. ${CLEAN_SPORT_PROOF}` };
  const unconfirmed = files.find(file => !file.clean_sport && isCleanSportProof(file.title));
  if (unconfirmed) return { status: "unconfirmed", file: unconfirmed, help: `Verify the certificate for this meet date. ${CLEAN_SPORT_PROOF}` };
  const expired = files.find(file => file.clean_sport?.validThrough && file.clean_sport.validThrough < meetDate);
  if (expired) return { status: "expired", file: expired, help: `Certificate expires before this meet. ${CLEAN_SPORT_PROOF}` };
  return { status: "missing", help: `Complete the applicable annual course and add the certificate to Files. ${CLEAN_SPORT_PROOF}` };
}
