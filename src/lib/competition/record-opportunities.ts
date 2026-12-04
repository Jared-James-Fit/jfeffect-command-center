import { z } from "zod";
import { ceilTo, displayWeightClass, type FederationRules } from "./rules";

export const RECORD_LEVELS = ["personal", "provincial", "regional", "national", "international", "world"] as const;
export const RECORD_LEVEL_LABEL = { personal: "Personal", provincial: "Provincial / state", regional: "Regional",
  national: "National", international: "International", world: "World" };
export const TARGET_LIFTS = ["squat", "bench", "deadlift", "total"] as const;
const targetLift = z.enum(TARGET_LIFTS);
const recordLevel = z.enum(RECORD_LEVELS);
const recordTarget = z.object({
  lift: targetLift,
  level: recordLevel.optional(),
  title: z.string().max(100),
  kg: z.number().positive().max(2000).nullable(),
  source: z.string().max(240),
  verifiedOn: z.string().max(10),
  eligibilityKey: z.string().max(320).nullable(),
});
const references = z.object({ v: z.literal(1), note: z.string(), targets: z.array(recordTarget).max(24) });
export type RecordTarget = z.infer<typeof recordTarget>;

const priority = z.object({
  id: z.string().min(1).max(80),
  label: z.string().trim().max(100),
  kind: z.enum(["record", "qualifying", "placing", "priority"]),
  level: recordLevel.optional(),
  lift: targetLift.optional(),
  kg: z.number().positive().max(2000).optional(),
  place: z.number().int().positive().max(1000).optional(),
  important: z.boolean().optional(),
});
export const competitionPriorities = z.array(priority).max(12)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length, "Each goal needs its own identifier.");
export type CompetitionPriority = z.infer<typeof priority>;
export type CompetitionTarget = { id: string; kind: CompetitionPriority["kind"]; title: string; lift: RecordTarget["lift"];
  kg: number | null; required: number | null; status: "verified" | "standard" | "goal" | "check" | "logged"; source?: string;
  level?: RecordTarget["level"]; standardAttemptKg?: number };

export function priorityLabel(goal: CompetitionPriority) {
  const title = goal.label || (goal.kind === "record" ? `${RECORD_LEVEL_LABEL[goal.level ?? "personal"]} ${goal.lift ?? "total"} record` :
    goal.kind === "qualifying" ? "Qualification goal" : goal.kind === "placing" ? "Placement goal" : "Custom priority");
  return [title, goal.label && goal.kind === "record" ? `${RECORD_LEVEL_LABEL[goal.level ?? "personal"]} ${goal.lift ?? "total"}` : null,
    goal.kind === "placing" && goal.place ? `Place ${goal.place}` : null,
    (goal.kind === "record" || goal.kind === "qualifying") && goal.kg ? `${goal.kg} kg` : null].filter(Boolean).join(" · ");
}

export function targetLabel(target: CompetitionTarget) {
  const weight = target.kind === "record" && target.required != null && target.kg != null
    ? `${target.required} kg to exceed ${target.kg} kg` : target.kg != null ? `${target.kg} kg` : null;
  return [target.title, target.level && target.level !== "personal" ? RECORD_LEVEL_LABEL[target.level] : null, weight,
    target.standardAttemptKg ? `${target.standardAttemptKg} kg with standard loading` : null,
    target.status === "verified" ? "Verified record" : target.status === "standard" ? "Qualifying standard" :
      target.status === "check" ? "Eligibility to verify" : target.status === "logged" ? "Logged meet result" : "Target"].filter(Boolean).join(" · ");
}

type TargetMeet = Parameters<typeof recordEligibilityKey>[0] & { meet_date: string; records_note?: string | null;
  qualification_total_kg?: number | null; target_total_kg?: number | null; athlete_goal_total_kg?: number | null; target_place?: number | null };

export function competitionTargets(meet: TargetMeet, rules: FederationRules, personal: Partial<Record<RecordTarget["lift"], number>> = {}): CompetitionTarget[] {
  const eligibility = recordEligibilityKey(meet);
  const references = readRecordReferences(meet.records_note).targets.flatMap((row, index): CompetitionTarget[] => {
    if (!row.title.trim() || row.kg == null) return [];
    const required = recordAttempt(row, eligibility, meet.meet_date, rules);
    const standard = required != null && row.lift !== "total" ? ceilTo(required, rules.incrementKg) : null;
    return [{ id: `record-${index}`, kind: "record", title: row.title, lift: row.lift, kg: row.kg, required, level: row.level,
      standardAttemptKg: standard != null && required != null && standard > required ? standard : undefined,
      status: required == null ? "check" : "verified", source: /^https:\/\//i.test(row.source) ? row.source : undefined }];
  });
  for (const lift of TARGET_LIFTS) {
    const kg = personal[lift];
    if (!kg) continue;
    references.push({ id: `personal-${lift}`, kind: "record", title: `Personal ${lift} best`, lift, kg,
      required: rules.confirmed ? ceilTo(kg + 0.0001, rules.incrementKg) : null, status: "logged" });
  }
  if (meet.qualification_total_kg) references.unshift({ id: "qualification", kind: "qualifying", title: "Qualification", lift: "total",
    kg: meet.qualification_total_kg, required: meet.qualification_total_kg, status: "standard" });
  if (meet.target_place) references.push({ id: "placing", kind: "placing", title: `Placement goal · Place ${meet.target_place}`,
    lift: "total", kg: null, required: null, status: "goal" });
  const total = meet.athlete_goal_total_kg ?? meet.target_total_kg;
  if (total) references.push({ id: "target-total", kind: "priority", title: "Target total", lift: "total", kg: total, required: total, status: "goal" });
  return references;
}

type LoggedResult = { equipment?: string | null; event?: string | null; meet_date: string;
  squat_kg: number | null; bench_kg: number | null; deadlift_kg: number | null; total_kg: number | null };

export function personalMeetBests(rows: LoggedResult[], meet: TargetMeet) {
  const currentEquipment = meet.equipment_event?.toLowerCase() ?? "";
  const equipped = /equipped|single.ply|multi.ply/.test(currentEquipment);
  const wraps = /wraps/.test(currentEquipment);
  const compatible = rows.filter(row => {
    const equipment = row.equipment?.trim().toLowerCase() ?? "";
    return row.meet_date < meet.meet_date && (row.event ?? "SBD").toUpperCase() === "SBD"
      && (equipped ? /equipped|single.ply|multi.ply/.test(equipment) : wraps ? /wraps/.test(equipment) :
        !equipment || /raw|classic/.test(equipment) && !/wraps/.test(equipment));
  });
  return Object.fromEntries(TARGET_LIFTS.flatMap(lift => {
    const highest = Math.max(0, ...compatible.map(row => Number(row[`${lift}_kg`]) || 0));
    return highest ? [[lift, highest]] : [];
  })) as Partial<Record<RecordTarget["lift"], number>>;
}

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
