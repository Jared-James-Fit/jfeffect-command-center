/**
 * New program: one dialog, three starts, one builder (Dec 12 2026).
 *   blank      one block, the days and weeks asked for, nothing else
 *   structure  blocks of chosen types, each with its own weeks and days a week
 *   full       the structure, then the generator fills it (Edit with AI on the
 *              new template, with an instruction written from the coach's choices;
 *              the coach sends it and reviews every change before it's kept)
 * Pure: the payload the builder opens and the generator's instruction.
 */
import type { TrainingStyle } from "@/lib/pl-programs";

export type StartMode = "blank" | "structure" | "full";
export type GeneratorMode = "powerlifting" | "bodybuilding" | "general";

export type BlockSpec = { type: string; weeks: number; days: number };

export const BLOCK_TYPE_CHOICES = [
  "Introduction", "Foundation", "Volume", "Hypertrophy", "Strength", "Peak", "Taper", "Deload", "Maintenance", "Custom",
] as const;

/** The block-types.ts key each choice stands for (null: the builder reads it from the words). */
const TYPE_KEY: Record<string, string | null> = {
  Introduction: "introduction", Foundation: "general_prep", Volume: "volume", Hypertrophy: "hypertrophy",
  Strength: "strength", Peak: "peaking", Taper: "taper", Deload: "deload", Maintenance: "maintenance", Custom: null,
};

export const MAX_BLOCKS = 8;
export const MAX_WEEKS = 16;

export function clampBlock(b: BlockSpec): BlockSpec {
  const n = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number(v) || lo)));
  return { type: b.type || "Custom", weeks: n(b.weeks, 1, MAX_WEEKS), days: n(b.days, 1, 7) };
}

/** A sensible first structure for the style (every value editable). Powerlifting is the default. */
export function defaultStructure(mode: GeneratorMode, days = 4): BlockSpec[] {
  switch (mode) {
    case "bodybuilding":
      return [{ type: "Hypertrophy", weeks: 4, days }, { type: "Hypertrophy", weeks: 4, days }, { type: "Deload", weeks: 1, days }];
    case "general":
      return [{ type: "Foundation", weeks: 4, days }, { type: "Strength", weeks: 4, days }];
    default:
      return [{ type: "Volume", weeks: 4, days }, { type: "Strength", weeks: 4, days }, { type: "Peak", weeks: 3, days }];
  }
}

export function modeForStyle(style: TrainingStyle): GeneratorMode {
  if (style === "powerlifting" || style === "strength") return "powerlifting";
  if (style === "bodybuilding" || style === "hybrid") return "bodybuilding";
  return "general";
}

export type Split = "full_body" | "upper_lower" | "ppl" | "bro" | "custom";
export const SPLIT_LABEL: Record<Split, string> = {
  full_body: "Full Body", upper_lower: "Upper / Lower", ppl: "Push / Pull / Legs", bro: "Bro Split", custom: "Custom",
};

/** The split that usually fits the days a week. */
export function suggestSplit(days: number): Split {
  if (days <= 3) return "full_body";
  if (days === 4) return "upper_lower";
  if (days === 5 || days === 6) return "ppl";
  return "ppl";
}

const BRO = ["Chest", "Back", "Legs", "Shoulders", "Arms", "Legs", "Upper"];

/** Day titles for a split (Day N when the split doesn't name it). */
export function dayTitles(days: number, split: Split | null): string[] {
  return Array.from({ length: days }, (_, i) => {
    switch (split) {
      case "full_body": return `Full Body ${String.fromCharCode(65 + i)}`;
      case "upper_lower": return i % 2 === 0 ? `Upper ${Math.floor(i / 2) + 1}` : `Lower ${Math.floor(i / 2) + 1}`;
      case "ppl": return ["Push", "Pull", "Legs"][i % 3] + (days > 3 ? ` ${Math.floor(i / 3) + 1}` : "");
      case "bro": return BRO[i] ?? `Day ${i + 1}`;
      default: return `Day ${i + 1}`;
    }
  });
}

/** The payload the builder opens: one block per spec, each week with that block's days. */
export function scaffoldPayload(blocks: BlockSpec[], split: Split | null = null): { template_type: "block" | "full_prep"; payload: any; weeks: number; days: number } {
  const list = (blocks.length ? blocks : [{ type: "Custom", weeks: 4, days: 4 }]).map(clampBlock);
  const weekList = (b: BlockSpec) => {
    const titles = dayTitles(b.days, split);
    return Array.from({ length: b.weeks }, (_, w) => ({
      week_index: w + 1,
      days: titles.map((title, d) => ({ day_index: d + 1, title, rows: [] })),
    }));
  };
  const total = list.reduce((n, b) => n + b.weeks, 0);
  const days = Math.max(...list.map((b) => b.days));
  if (list.length === 1 && list[0].type === "Custom") {
    return { template_type: "block", payload: { weeks_data: weekList(list[0]) }, weeks: total, days };
  }
  const seen = new Map<string, number>();
  return {
    template_type: "full_prep",
    weeks: total,
    days,
    payload: {
      prep: { event_name: null, event_date: null },
      blocks_data: list.map((b, i) => {
        const n = (seen.get(b.type) ?? 0) + 1;
        seen.set(b.type, n);
        const repeats = list.filter((x) => x.type === b.type).length > 1;
        const custom = b.type === "Custom";
        return {
          name: custom ? `Block ${i + 1}` : repeats ? `${b.type} ${n}` : b.type,
          phase: custom ? null : b.type,
          block_type: TYPE_KEY[b.type] ?? null,
          weeks: b.weeks,
          days_per_week: b.days,
          training_focus: null,
          weeks_data: weekList(b),
        };
      }),
    },
  };
}

export type PowerliftingSpec = {
  squat: number; bench: number; deadlift: number;
  /** how each lift is trained across the week: main competition lift, then close and far variations */
  exposures: "primary_secondary" | "primary_secondary_tertiary" | "primary_variation";
  accessories: "minimal" | "moderate" | "high";
  progression: "rpe" | "percent" | "top_set_backoff";
};
export type BodybuildingSpec = { split: Split; priorities: string[]; locked: string };
export type GeneralSpec = { goals: string; experience: "beginner" | "intermediate" | "advanced"; equipment: string; limitations: string };

export const PRIORITY_MUSCLES = ["Chest", "Back", "Shoulders", "Arms", "Quads", "Hamstrings", "Glutes", "Calves", "Core"] as const;

export const DEFAULT_PL: PowerliftingSpec = { squat: 2, bench: 3, deadlift: 2, exposures: "primary_secondary", accessories: "moderate", progression: "rpe" };
export const DEFAULT_BB = (days: number): BodybuildingSpec => ({ split: suggestSplit(days), priorities: [], locked: "" });
export const DEFAULT_GENERAL: GeneralSpec = { goals: "", experience: "intermediate", equipment: "Full gym", limitations: "" };

const EXPOSURE_WORDS: Record<PowerliftingSpec["exposures"], string> = {
  primary_secondary: "a primary (competition) exposure and a secondary (close variation) exposure",
  primary_secondary_tertiary: "primary (competition), secondary (close variation) and tertiary (far variation) exposures",
  primary_variation: "one primary (competition) exposure, the rest variations chosen for the lift's weak point",
};
const PROGRESSION_WORDS: Record<PowerliftingSpec["progression"], string> = {
  rpe: "RPE-based loading that rises across each block",
  percent: "percentage-based loading of each lift's max that rises across each block",
  top_set_backoff: "a top set by RPE with percentage back-off sets",
};

/** What the generator is told: the structure already built, the coach's choices, their own words last. */
export function generatorInstruction(input: {
  mode: GeneratorMode;
  blocks: BlockSpec[];
  pl?: PowerliftingSpec;
  bb?: BodybuildingSpec;
  general?: GeneralSpec;
  custom?: string;
}): string {
  const blocks = input.blocks.map(clampBlock);
  const structure = blocks.map((b, i) => `Block ${i + 1} ${b.type}: ${b.weeks} week${b.weeks === 1 ? "" : "s"}, ${b.days} days a week`).join("; ");
  const lines: string[] = [
    `Fill every workout of this program. The blocks, weeks and days are already set: ${structure}. Keep that structure and each block's purpose.`,
    "Write every exercise with sets, reps, an effort target (RPE or RIR) and progression week to week; use relative effort or percentages, never invented starting weights. No junk volume.",
  ];
  if (input.mode === "powerlifting" && input.pl) {
    const p = input.pl;
    lines.push(
      `Powerlifting. Each week: squat ${p.squat}×, bench ${p.bench}×, deadlift ${p.deadlift}×, spread so no two heavy sessions of the same lift fall on back-to-back days.`,
      `Train each lift with ${EXPOSURE_WORDS[p.exposures]}. Progression: ${PROGRESSION_WORDS[p.progression]}.`,
      `Accessories: ${p.accessories} (${p.accessories === "minimal" ? "1–2 a day" : p.accessories === "moderate" ? "2–3 a day" : "3–4 a day"}), chosen to support the competition lifts.`,
    );
  } else if (input.mode === "bodybuilding" && input.bb) {
    const b = input.bb;
    lines.push(`Bodybuilding, ${SPLIT_LABEL[b.split]} split. Hard sets close to failure, stable exercises, loaded at long muscle lengths where it fits; double progression.`);
    if (b.priorities.length) lines.push(`Priority muscles (more weekly sets and earlier in the session): ${b.priorities.join(", ")}.`);
    if (b.locked.trim()) lines.push(`Keep these exercises in the program and build around them: ${b.locked.trim()}.`);
  } else if (input.mode === "general" && input.general) {
    const g = input.general;
    lines.push(`General fitness for a ${g.experience} trainee.${g.goals.trim() ? ` Goals: ${g.goals.trim()}.` : ""} Equipment: ${g.equipment.trim() || "full gym"}.`);
    if (g.limitations.trim()) lines.push(`Work around: ${g.limitations.trim()}.`);
  }
  if (input.custom?.trim()) lines.push(`Coach's instructions: ${input.custom.trim()}`);
  return lines.join("\n").slice(0, 3900);
}

/** "Weeks 1–4", per block, across the program. */
export function specRanges(blocks: BlockSpec[]): string[] {
  let at = 0;
  return blocks.map((b) => {
    const w = clampBlock(b).weeks;
    const s = at + 1;
    at += w;
    return w === 1 ? `Week ${s}` : `Weeks ${s}–${at}`;
  });
}
