import { DEFAULT_PROGRAM_WEEKS, weekOf, type Deadline } from "@/lib/program-intel/horizon";
import type { Brain } from "@/lib/program-intel/types";
import { blockWeekCount, isAuthoredWeek, programAuthoringReadiness } from "./authoring-readiness";
import type { ProgramSnapshot } from "./types";

export const PROGRAM_ROADMAP_REQUEST = "Map the next weeks toward 12 weeks across 3 blocks";
export const STANDARD_PROGRAM_BLOCKS = 3;

/** A roadmap is a coach's outline. Its week numbers are positions in the existing program. */
export type ProgramExtensionRoadmap = {
  writtenWeeks: number;
  totalWeeks: number;
  blockCount: number;
  targetWeeks: number;
  note: string;
  blocks: Array<{
    number: number;
    title: string;
    purpose: string;
    existing: boolean;
    weeks: Array<{ week: number; focus: string }>;
  }>;
};

export function isProgramRoadmapRequest(instruction: string): boolean {
  const ask = instruction.replace(/^\[Looking at:[^\n]*\]\s*/i, "").trim();
  // A weekly edit or a new-program request stays with its existing workflow.
  if (/\b(?:brand[- ]new|new program|from scratch|rebuild|replace the program)\b/i.test(ask)) return false;
  const request = ask.replace(/^(?:please\s+)?(?:(?:can|could|would) you\s+)?/i, "");
  if (/^(?:create|draft|build|revise|update|adjust|show(?: me)?)\b.{0,55}\broadmap\b/i.test(request)) return true;
  if (/^extend\b/i.test(request)) return /\b(?:12[- ]weeks?|3 blocks|three blocks)\b/i.test(request);
  return /^(?:map(?: out)?|outline|sketch|plan)\b/i.test(request)
    && /\b(?:roadmap|(?:next|remaining|future)\s+(?:(?:few|two|three|four|eight|\d+)\s+)?(?:weeks|blocks)|rest of (?:the |their |this )?program|12[- ]week(?:s)?|(?:3|three) blocks)\b/i.test(request);
}

type RoadmapInput = { brain?: Brain; restrictions?: boolean; deadlines?: Deadline[] };
const styleFrom = (snap: ProgramSnapshot, brain?: Brain): Brain => {
  if (brain && brain !== "other") return brain;
  const text = snap.blocks.map(b => [b.name, b.blockType, b.trainingFocus].join(" ")).join(" ");
  if (/bodybuilding|hypertrophy/i.test(text)) return "bodybuilding";
  if (/powerlifting|competition lifts|squat.bench.deadlift/i.test(text)) return "powerlifting";
  return brain ?? "other";
};

/** The draft uses only movements already prescribed. Without enough history it asks for a check before progressing. */
function weekFocus(brain: Brain, index: number, length: number, movement: string, restricted: boolean, final: boolean): string {
  if (restricted) return index === 0 ? "Review the saved restrictions and the last tolerated week with the athlete before selecting the next dose."
    : index === length - 1 ? "Review symptoms, completed work and recovery with the athlete before choosing the next phase."
    : "Repeat the last tolerated work within the saved restrictions. Record the athlete’s response before progressing.";
  const first = index === 0, last = index === length - 1;
  if (brain === "bodybuilding" && final) return first ? `Choose one repeatable rep target for ${movement} from the preceding block. Keep its setup and rest consistent.`
    : last ? "Compare reps at the same load and RIR with the first week. Use that result and local recovery to decide which exercises and set counts to carry forward."
    : index % 2 ? "Progress the priority muscle’s stable exercises within their rep ranges. Hold set count steady while rep performance is improving."
    : "Repeat the best recoverable weekly dose. If performance has fallen across comparable sessions, remove one set from the most fatiguing exercise.";
  if (["powerlifting", "powerbuilding", "general_strength"].includes(brain) && final) return first ? `Identify the working set on ${movement} that best represents the athlete’s strength goal. Set a repeatable rep target and effort cap.`
    : last ? "Repeat the benchmark at the same effort cap. Compare reps, load and technique to decide the opening prescription for the following block."
    : index % 2 ? "Use the same primary variation as the benchmark. Progress the load only if the previous set was within the cap and the reps stayed consistent."
    : "Keep the benchmark exposure and review the back-offs. Reduce the back-off dose if it interferes with the next primary session.";
  if (brain === "bodybuilding") return first ? `Keep the same setup on ${movement}. Record reps and reps in reserve (RIR) to establish a repeatable starting point.`
    : last ? `Compare reps on ${movement} at the same RIR. Keep the dose if performance is improving and recovery is on track.`
    : index % 2 ? "Add a rep within the existing range where the target RIR and technique held. Repeat the load elsewhere."
    : "When every set reaches the top of its rep range at the intended RIR, use the smallest available load increase.";
  if (["powerlifting","powerbuilding","general_strength"].includes(brain)) return first ? `Use the last repeatable prescription for ${movement}. Compare the logged effort with the target before changing load.`
    : last ? `Compare ${movement} at similar reps and RPE. Use that comparison and recovery to choose the next block’s starting load.`
    : index % 2 ? "Increase the primary lift by the smallest step only if the last exposure met reps and effort with consistent technique."
    : "Repeat the working load if the last set exceeded its effort target. Review back-off quality before adding work.";
  return first ? `Carry forward the exercise order from the authored block. Record how ${movement} compares with its last completed exposure.`
    : last ? "Compare completed sessions, effort and recovery with the start of this phase before choosing the next dose."
    : index % 2 ? "Repeat the planned sessions. Advance one manageable variable on exercises whose previous targets were met."
    : "Hold the current dose when technique or recovery slips. Compare the next session with the last successful one.";
}

/** Anchor the week number to real dated phases, including a break between blocks. */
function deadlineWeek(snap: ProgramSnapshot, date: string): number | null {
  const anchors: { week: number; date: string }[] = [];
  let offset = 0;
  for (const block of snap.blocks) {
    if (block.start) anchors.push({week: offset + 1, date: block.start});
    for (const week of block.weeks) {
      if (week.start) anchors.push({week: offset + week.weekIndex, date: week.start});
    }
    offset += blockWeekCount(block);
  }
  if (!anchors.length) return null;
  anchors.sort((a, b) => a.date.localeCompare(b.date));
  const prior = anchors.filter(a => a.date <= date).at(-1);
  const next = anchors.find(a => a.date > date);
  if (!prior) return Math.max(0, next!.week - 1 + weekOf(next!.date, date));
  const estimated = prior.week - 1 + weekOf(prior.date, date);
  return next ? Math.min(estimated, next.week - 1) : estimated;
}

/** Suggest phase labels across the known weeks while retaining each existing boundary. */
function suggestedBoundaries(lengths: number[]): string {
  const parts = lengths.filter(length => length > 0);
  if (parts.length === 1) {
    const total = parts[0];
    const first = Math.ceil(total / 3);
    const second = Math.ceil((total - first) / 2);
    parts.splice(0, 1, first, second, total - first - second);
  } else if (parts.length === 2) {
    const index = parts[0] >= parts[1] ? 0 : 1;
    const first = Math.ceil(parts[index] / 2);
    parts.splice(index, 1, first, parts[index] - first);
  }
  let end = 0;
  return parts.map(length => {
    const start = end + 1;
    end += length;
    return length === 1 ? `week ${start}` : `weeks ${start}–${end}`;
  }).join(" / ");
}

export function buildProgramRoadmap(snap: ProgramSnapshot, input: RoadmapInput = {}): ProgramExtensionRoadmap {
  const { writtenWeeks, totalWeeks, blockCount, ready } = programAuthoringReadiness(snap);
  const base = snap.blocks.filter(b => b.weeks.some(isAuthoredWeek)).at(-1);
  const brain = styleFrom(snap, input.brain);
  const movement = base?.weeks.filter(isAuthoredWeek).at(-1)?.days.flatMap(d => d.rows).find(r => !r.cardio && r.name && (r.sets || r.durationSeconds))?.name ?? "the first main exercise";
  const deadline = input.deadlines?.filter(d => d.date >= snap.today).sort((a, b) => a.date.localeCompare(b.date))[0];
  const datedWeek = deadline ? deadlineWeek(snap, deadline.date) : null;
  const targetWeeks = datedWeek == null ? DEFAULT_PROGRAM_WEEKS : Math.max(0, Math.min(DEFAULT_PROGRAM_WEEKS, datedWeek));
  const notes: string[] = [];
  if (deadline && datedWeek == null) notes.push(`Confirm the program start against ${deadline.name} on ${deadline.date} before placing these weeks.`);
  if (deadline && datedWeek != null && datedWeek <= DEFAULT_PROGRAM_WEEKS)
    notes.push(datedWeek > 0 ? `Map through week ${datedWeek} for ${deadline.name} on ${deadline.date}. Review that checkpoint before planning further.` : `${deadline.name} falls before the program starts. Review the dates first.`);
  const plan: ProgramExtensionRoadmap = { writtenWeeks, totalWeeks, blockCount, targetWeeks, note: "", blocks: [] };
  if (!ready) return plan;
  const slots = snap.blocks.map(b => ({ title: b.name, purpose: b.trainingFocus, count: blockWeekCount(b), weeks: new Map(b.weeks.map(w => [w.weekIndex, w])) }));
  const remaining = Math.max(0, targetWeeks - totalWeeks);
  const availableBlocks = Math.max(0, STANDARD_PROGRAM_BLOCKS - blockCount);
  const newCount = Math.min(availableBlocks, targetWeeks < DEFAULT_PROGRAM_WEEKS ? Math.ceil(remaining / 4) : remaining);
  if (newCount) {
    let left = remaining;
    for (let i = 0; i < newCount; i++) {
      const count = Math.ceil(left / (newCount - i));
      slots.push({title: "", purpose: null, count, weeks: new Map()});
      left -= count;
    }
  } else if (remaining && slots.length) {
    slots[slots.length - 1].count += remaining;
  }
  if (blockCount + newCount < STANDARD_PROGRAM_BLOCKS && targetWeeks === DEFAULT_PROGRAM_WEEKS)
    notes.push(`Suggested block boundaries for coach review: ${suggestedBoundaries(slots.map(s => s.count))}. Use those ranges to describe finished work and review the phase change before the next unstarted week. This grouping leaves the saved workouts and history in place.`);
  // Existing weeks keep their actual program position, including empty shells or missing middle weeks.
  let offset = 0;
  for (const [index, slot] of slots.entries()) {
    if (offset >= targetWeeks) break;
    const final = index === slots.length - 1;
    const strength = ["powerlifting", "powerbuilding", "general_strength"].includes(brain);
    const title = slot.title || (final ? strength ? "Strength and reassessment" : "Consolidate and reassess" : strength ? "Strength development" : "Build working volume");
    const purpose = slot.purpose || (final ? "Compare performance at a repeatable effort and use the result to choose the next training dose." : "Build on the previous block’s successful exercises and progress as the athlete’s performance allows.");
    const weeks: ProgramExtensionRoadmap["blocks"][number]["weeks"] = [];
    for (let local = 1; local <= slot.count && offset + local <= targetWeeks; local++) {
      const present = slot.weeks.get(local);
      if (present && isAuthoredWeek(present)) continue;
      // A past or started week with partial prescriptions can no longer be extended as a new week.
      if (present && (present.end && present.end < snap.today || present.days.some(d => d.lock))) continue;
      weeks.push({week: offset + local, focus: weekFocus(brain, local - 1, Math.min(slot.count, targetWeeks - offset), movement, !!input.restrictions, final)});
    }
    if (weeks.length) plan.blocks.push({number: index + 1, title, purpose, existing: index < blockCount, weeks});
    offset += slot.count;
  }
  plan.note = notes.join(" ");
  return plan;
}

/** Model copy may refine the wording; it can never add a week, reassign a block, or rename the coach’s existing block. */
export function personalizeProgramRoadmap(plan: ProgramExtensionRoadmap, raw: string): ProgramExtensionRoadmap | null {
  let value: unknown;
  try { value = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); } catch { return null; }
  const blocks = (value as { blocks?: unknown } | null)?.blocks;
  if (!Array.isArray(blocks) || blocks.length !== plan.blocks.length) return null;
  const word = (v: unknown, limit: number): v is string => typeof v === "string" && !!v.trim() && v.length <= limit;
  const result = structuredClone(plan);
  for (const block of result.blocks) {
    const copy = blocks.find(b => b?.number === block.number);
    if (!copy || !word(copy.title, 100) || !word(copy.purpose, 350) || !Array.isArray(copy.weeks) || copy.weeks.length !== block.weeks.length) return null;
    if (!block.existing) block.title = copy.title.trim();
    block.purpose = copy.purpose.trim();
    for (const week of block.weeks) {
      const item = copy.weeks.find((w: {week?: unknown} | null) => w?.week === week.week);
      if (!item || !word(item.focus, 350)) return null;
      week.focus = item.focus.trim();
    }
  }
  return result;
}

export function programRoadmapText(plan: ProgramExtensionRoadmap): string {
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  const intro = `${count(plan.writtenWeeks, "week")} written across ${count(plan.blockCount, "existing block")}. Standard program: 12 weeks across 3 blocks.`;
  return [intro, plan.note, ...(plan.blocks.length ? [
    "Proposed roadmap for coach review. These weeks are an outline and have no scheduled workouts.",
    ...plan.blocks.map(b => `Block ${b.number} · ${b.title}\n${b.purpose}\n${b.weeks.map(w => `Week ${w.week} · ${w.focus}`).join("\n")}`),
  ] : ["No additional weeks to outline within this horizon."])].filter(Boolean).join("\n\n");
}
