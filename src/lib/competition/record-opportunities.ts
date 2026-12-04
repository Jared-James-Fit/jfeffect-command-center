import { z } from "zod";
import { ceilTo, displayWeightClass, type FederationRules } from "./rules";

const recordTarget = z.object({
  lift: z.enum(["squat", "bench", "deadlift", "total"]),
  title: z.string().max(100),
  kg: z.number().positive().max(2000).nullable(),
  source: z.string().max(240),
  verifiedOn: z.string().max(10),
  eligibilityKey: z.string().max(320).nullable(),
});
const references = z.object({ v: z.literal(1), note: z.string(), targets: z.array(recordTarget).max(4) });
export type RecordTarget = z.infer<typeof recordTarget>;

export function readRecordReferences(raw: string | null | undefined): { note: string; targets: RecordTarget[] } {
  if (raw?.startsWith("{")) try {
    const parsed = references.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch { /* Legacy notes are plain text. */ }
  return { note: raw ?? "", targets: [] };
}

export function saveRecordReferences(note: string, targets: RecordTarget[]) {
  return targets.length ? JSON.stringify({ v: 1, note, targets }) : note.trim() || null;
}

export function recordEligibilityKey(meet: { federation?: string | null; division?: string | null; weight_class?: string | null; equipment_event?: string | null }) {
  return [meet.federation, meet.division, displayWeightClass(meet.weight_class), meet.equipment_event]
    .map(value => value?.trim().toLowerCase() ?? "").join("|");
}

export function recordAttempt(target: RecordTarget, eligibilityKey: string, meetDate: string, rules: FederationRules) {
  const [federation, division, weightClass] = eligibilityKey.split("|");
  if (!target.kg || !target.title.trim() || !/^https:\/\//i.test(target.source)
    || !/^\d{4}-\d{2}-\d{2}$/.test(target.verifiedOn) || target.verifiedOn > meetDate
    || !federation || !division || !weightClass || target.eligibilityKey !== eligibilityKey || !rules.confirmed) return null;
  const increment = rules.recordIncrementKg ?? rules.incrementKg;
  return ceilTo(target.kg + 0.0001, increment);
}

export function recordReferenceText(raw: string | null | undefined) {
  const { note, targets } = readRecordReferences(raw);
  return [note, ...targets.filter(entry => entry.title && entry.kg).map(entry =>
    [entry.title, `${entry.kg} kg`, entry.verifiedOn && `checked ${entry.verifiedOn}`, entry.source].filter(Boolean).join(" · "))].filter(Boolean).join("\n");
}
