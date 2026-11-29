import { format } from "date-fns";
import { PAIN_SITES } from "@/lib/pain/sites";

export const REGIONS = [
  { key: "hands", label: "Hands & fingers", sites: ["wrist_hand"] },
  { key: "head", label: "Head & neck", sites: ["head", "face", "jaw", "neck"] },
  { key: "feet", label: "Feet & toes", sites: ["ankle_foot"] },
] as const;
export type TrainingRegion = typeof REGIONS[number]["key"];
export const regionForSite = (region: string | null | undefined): TrainingRegion | null =>
  REGIONS.find(r => (r.sites as readonly string[]).includes(region ?? ""))?.key ?? null;

const EXTRA = [
  { key: "grip", label: "Grip", region: "wrist_hand" },
  { key: "finger_flexors", label: "Finger flexors", region: "wrist_hand" },
  { key: "finger_extensors", label: "Finger extensors", region: "wrist_hand" },
  { key: "hand_intrinsics", label: "Intrinsic hand muscles", region: "wrist_hand" },
  { key: "wrist_flexors", label: "Wrist flexors", region: "wrist_hand" },
  { key: "wrist_extensors", label: "Wrist extensors", region: "wrist_hand" },
  { key: "neck_flexors", label: "Neck flexors", region: "neck" },
  { key: "foot_intrinsics", label: "Intrinsic foot muscles", region: "ankle_foot" },
  { key: "toe_flexors", label: "Toe flexors", region: "ankle_foot" },
  { key: "toe_extensors", label: "Toe extensors", region: "ankle_foot" },
  { key: "ankle_control", label: "Ankle control", region: "ankle_foot" },
  { key: "tibialis_anterior", label: "Tibialis anterior", region: "ankle_foot" },
] as const;
export const TRAINING_SITES = [...PAIN_SITES.filter(s => regionForSite(s.region)), ...EXTRA];
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const tags = new Map<string, string>();
for (const s of TRAINING_SITES) {
  tags.set(normalize(s.key), s.key);
  tags.set(normalize(s.label), s.key);
}
for (const [tag, key] of Object.entries({ hands:"hand", feet:"foot_intrinsics", "grip muscles":"grip", "neck extensors":"neck_back", masseter:"jaw_muscle", suboccipitals:"skull_base", "hallux":"big_toe", "thumb muscles":"thumb" })) tags.set(tag,key);

type Result = { date?: string; exercise_name?: string; primary_muscles?: unknown; secondary_muscles?: unknown; muscle_group?: string | null; reps?: number | string | null; duration_seconds?: number | string | null; counts_toward_volume?: boolean; category?: string | null; day_id?: string | null; measurement_type?: string | null };
type Side = "L" | "R" | "unspecified";
export type RegionalExposure = { log: number; day: string; exercise: string; region: TrainingRegion; site: string; direct: boolean; side: Side; kind: "strength" | "mobility" | "timed" | "other"; seconds: number | null };
const RULES: ReadonlyArray<[RegExp, string[]]> = [
  [/\b(?:hand grippers?|grippers?|grip trainers?|hand grip|grip strength)\b/, ["grip","finger_flexors"]],
  [/\b(?:plate pinch|pinch grip|pinch hold)s?\b/, ["grip","thumb"]],
  [/\b(?:dead hangs?|farmer(?: s|s)? (?:carry|carries|hold)|suitcase carry)\b/, ["grip"]],
  [/\b(?:finger curls?|finger flexion|finger flexors?)\b/, ["finger_flexors"]],
  [/\b(?:finger extensions?|finger extensor|finger abduction|finger spread)s?\b/, ["finger_extensors"]],
  [/\b(?:wrist curls?|wrist flexion)\b/, ["wrist_flexors"]],
  [/\b(?:reverse wrist curls?|wrist extensions?)\b/, ["wrist_extensors"]],
  [/\b(?:wrist rotations?|wrist circles?|wrist mobility)\b/, ["wrist_front"]],
  [/\b(?:neck curls?|neck flexion|chin tucks?)\b/, ["neck_flexors"]],
  [/\b(?:neck extensions?|neck extension isometric)\b/, ["neck_back"]],
  [/\b(?:neck lateral flexion|neck side bends?|neck rotations?)\b/, ["neck_side"]],
  [/\b(?:jaw exercises?|jaw opening|jaw closing|jaw isometric|masseter exercise)\b/, ["jaw_muscle"]],
  [/\b(?:short foot|foot doming|arch lifts?|intrinsic foot)\b/, ["foot_intrinsics"]],
  [/\b(?:toe curls?|toe flexion|towel scrunch(?:es)?)\b/, ["toe_flexors"]],
  [/\b(?:toe extensions?|toe extension)\b/, ["toe_extensors"]],
  [/\b(?:toe yoga|toe spreads?|toe splay)\b/, ["toes"]],
  [/\b(?:tibialis raises?|tib raises?|ankle dorsiflexion)\b/, ["tibialis_anterior"]],
  [/\b(?:ankle circles?|ankle rotations?|ankle mobility|ankle inversion|ankle eversion)\b/, ["ankle_control"]],
];
const DIGITS: ReadonlyArray<[RegExp, string]> = [
  [/\bthumb\b/, "thumb"], [/\bindex finger\b/, "index_finger"], [/\bmiddle finger\b/, "middle_finger"], [/\bring finger\b/, "ring_finger"], [/\b(?:little|pinky) finger\b/, "little_finger"],
  [/\b(?:big toe|hallux)\b/, "big_toe"], [/\bsecond toe\b/, "second_toe"], [/\bthird toe\b/, "third_toe"], [/\bfourth toe\b/, "fourth_toe"], [/\b(?:little|pinky) toe\b/, "little_toe"],
];

export function regionalExposures(rows: readonly Result[], start: string, end: string): RegionalExposure[] {
  const out: RegionalExposure[] = [];
  for (const [log, row] of rows.entries()) {
    const time = row.date ? new Date(row.date) : null;
    if (!time || !Number.isFinite(time.getTime())) continue;
    const day = format(time, "yyyy-MM-dd");
    if (day < start || day > end) continue;
    const seconds = Number(row.duration_seconds);
    const timed = Number.isFinite(seconds) && seconds > 0;
    if (!(Number(row.reps) > 0) && !timed) continue;
    const exercise = row.exercise_name ?? "";
    const name = normalize(exercise);
    const hits = new Map<string, boolean>();
    const add = (site: string, direct: boolean) => hits.set(site, direct || hits.get(site) === true);
    const primary = Array.isArray(row.primary_muscles) && row.primary_muscles.length ? row.primary_muscles : [row.muscle_group];
    for (const [list, direct] of [[primary,true],[Array.isArray(row.secondary_muscles) ? row.secondary_muscles : [],false]] as const) {
      for (const tag of list) {
        if (typeof tag !== "string") continue;
        const key = tags.get(normalize(tag));
        if (key) add(key,direct);
      }
    }
    // Explicit, narrow exercise-name rules supplement older generic library tags.
    // Never infer specific digits from a generic grip or toe movement.
    const rule = RULES.find(([re]) => re.test(name) && !(name.includes("reverse wrist") && re.source.includes("wrist curls")));
    if (rule) for (const site of rule[1]) add(site,true);
    if (/\b(?:curl|curls|flexion|extension|extensions|exercise|exercises|hold|holds|mobility|stretch|stretching|abduction|adduction|opposition|raises?|yoga|press|presses)\b/.test(name)) {
      for (const [re, site] of DIGITS) if (re.test(name)) add(site,true);
    }
    const side: Side = /\bleft\b/.test(name) && !/\bright\b/.test(name) ? "L" : /\bright\b/.test(name) && !/\bleft\b/.test(name) ? "R" : "unspecified";
    const mobility = /stretch|mobility|yoga|circles|rotation/.test(name + " " + (row.category ?? "").toLowerCase());
    const kind = mobility ? "mobility" : timed || row.measurement_type === "time" || /\b(?:hold|holds|hang|hangs|carry|carries|isometric)\b/.test(name) ? "timed" : row.counts_toward_volume === false ? "other" : "strength";
    for (const [site, direct] of hits) {
      const region = regionForSite(TRAINING_SITES.find(s => s.key === site)?.region);
      if (region) out.push({log,day,exercise,region,site,direct,side,kind,seconds:timed?seconds:null});
    }
  }
  return out;
}
