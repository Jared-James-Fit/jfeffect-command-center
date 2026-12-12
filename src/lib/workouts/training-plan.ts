/**
 * The Training Plan page's timeline (pure, tested in training-plan-page.test.ts):
 * Program → Block → Week → Workout, from the same roadmap the Program card
 * reads (`buildProgramRoadmap`) and the same workouts and dates the calendar
 * shows, so week numbers, dates and "N of M done" agree with the rest of the
 * app. Weeks are numbered across the program, the Full plan's way (`planWeeks`:
 * week 7 of 12, never block 2 week 1), a week's own name never repeats its
 * number (`weekParts`). Done counts leave out optional workouts, like the
 * month's progress. The block today falls in opens expanded, the rest folded;
 * inside it, this week (else the next one to come) opens.
 */
import type { ProgramRoadmap, RoadmapBlockView, RoadmapStatus, RoadmapWeekView } from "@/lib/training-roadmap";

export type PlanDayKind = "done" | "missed" | "progress" | "scheduled" | "skipped";

export type PlanEntry = {
  key: string;
  dayId: string;
  weekId: string | null;
  blockId: string | null;
  /** yyyy-mm-dd it's on the calendar, or null when it has no date */
  iso: string | null;
  title: string;
  kind: PlanDayKind | null;
  /** how far an unfinished workout is (0–100), for its ring */
  pct?: number;
  optional: boolean;
  dayIndex: number;
};

export type PlanWeekRow = {
  id: string;
  /** numbered across the whole program */
  n: number;
  name: string | null;
  focus: string | null;
  start: string | null;
  end: string | null;
  status: RoadmapStatus;
  days: PlanEntry[];
  done: number;
  planned: number;
  /** the coach's phase says deload */
  deload: boolean;
};

export type PlanBlockRow = {
  id: string;
  /** 1-based, within the program */
  no: number;
  title: string;
  status: RoadmapStatus;
  start: string | null;
  end: string | null;
  purpose: string | null;
  weeks: PlanWeekRow[];
  done: number;
  planned: number;
  /** the block's programmed type key ("deload", "taper" …), null when unset */
  type: string | null;
};

export type PlanTimeline = {
  blocks: PlanBlockRow[];
  /** the block that opens expanded */
  openBlockId: string | null;
  /** the week that opens expanded */
  openWeekId: string | null;
  done: number;
  planned: number;
};

/** "Week 2 · Base volume" → its own name only ("Base volume"); "Week 2" → null. */
export function weekName(w: Pick<RoadmapWeekView, "label">): string | null {
  const label = (w.label ?? "").trim();
  const m = label.match(/^week\s*\d+\s*(?:[·:|\-–—]\s*)?(.*)$/i);
  if (m) return m[1].trim() || null;
  return label || null;
}

/** "Block 1 — Volume 5s/7s" → "Volume 5s/7s": the block by its own name, the roadmap's label first. */
export function blockTitleOf(b: Pick<RoadmapBlockView, "label" | "name">): string {
  if (b.label) return b.label;
  const m = /^(block\s*\d+)\s*[—–:-]\s*(.+)$/i.exec((b.name ?? "").trim());
  return m ? m[2].trim() : b.name;
}

const byDay = (a: PlanEntry, b: PlanEntry) =>
  a.iso && b.iso ? (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : a.dayIndex - b.dayIndex) : a.iso ? -1 : b.iso ? 1 : a.dayIndex - b.dayIndex;

export function buildPlanTimeline(roadmap: Pick<ProgramRoadmap, "blocks" | "currentBlockId">, entries: PlanEntry[]): PlanTimeline {
  const byWeek = new Map<string, PlanEntry[]>();
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e.weekId || seen.has(e.key)) continue;
    seen.add(e.key);
    byWeek.set(e.weekId, [...(byWeek.get(e.weekId) ?? []), e]);
  }
  let n = 0;
  let done = 0;
  let planned = 0;
  const blocks: PlanBlockRow[] = roadmap.blocks.map((b, i) => {
    let bDone = 0;
    let bPlanned = 0;
    const weeks = b.weeks.map((w): PlanWeekRow => {
      const days = [...(byWeek.get(w.id) ?? [])].sort(byDay);
      const counted = days.filter((d) => !d.optional);
      const wDone = counted.filter((d) => d.kind === "done").length;
      bDone += wDone;
      bPlanned += counted.length;
      return { id: w.id, n: ++n, name: weekName(w), focus: w.focus, start: w.start, end: w.end, status: w.status, days, done: wDone, planned: counted.length, deload: !!w.deload };
    });
    done += bDone;
    planned += bPlanned;
    return { id: b.id, no: i + 1, title: blockTitleOf(b), status: b.status, start: b.start, end: b.end, purpose: b.purpose, weeks, done: bDone, planned: bPlanned, type: b.type ?? null };
  });
  const openBlock =
    blocks.find((b) => b.id === roadmap.currentBlockId) ??
    blocks.find((b) => b.status !== "completed") ??
    blocks[blocks.length - 1] ??
    null;
  const openWeek = openBlock
    ? openBlock.weeks.find((w) => w.status === "current") ?? openBlock.weeks.find((w) => w.status === "upcoming") ?? null
    : null;
  return { blocks, openBlockId: openBlock?.id ?? null, openWeekId: openWeek?.id ?? null, done, planned };
}

/**
 * The program's stages in order (Dec 12 2026), from the timeline the Training plan
 * draws, so the Program card's "Next · …" line and the plan never disagree. Several
 * blocks: a stage per block, tagged by its programmed type when the type isn't
 * already its name. One block: a stage per week, since it has no phases to
 * show. A deload is only what the program says: a block of type deload, or a
 * week whose phase the coach wrote as one. Nothing is inferred from loads.
 */
export type RoadmapStage = {
  id: string;
  title: string;
  /** "Deload", "Taper" …: the block's type when it adds something to the title */
  tag: string | null;
  deload: boolean;
  status: RoadmapStatus;
  start: string | null;
  end: string | null;
  weeks: number;
};

/** A block's programmed type as a tag ("Deload"), when it isn't custom and its title doesn't already say it. */
export function blockTypeTag(b: Pick<PlanBlockRow, "title" | "type">, typeName: (key: string) => string | null): string | null {
  const name = b.type && b.type !== "custom" ? typeName(b.type) : null;
  return name && !b.title.toLowerCase().includes(name.toLowerCase()) ? name : null;
}

export function roadmapStages(
  timeline: Pick<PlanTimeline, "blocks">,
  typeName: (key: string) => string | null,
): { stages: RoadmapStage[]; byWeek: boolean; next: RoadmapStage | null } {
  const byWeek = timeline.blocks.length === 1;
  let stages: RoadmapStage[];
  if (byWeek) {
    const b = timeline.blocks[0];
    stages = b.weeks.map((w) => ({
      id: w.id,
      title: w.name ?? `Week ${w.n}`,
      tag: w.deload && !/deload/i.test(w.name ?? "") ? "Deload" : null,
      deload: w.deload || b.type === "deload",
      status: w.status,
      start: w.start,
      end: w.end,
      weeks: 1,
    }));
  } else {
    stages = timeline.blocks.map((b) => {
      const tag = blockTypeTag(b, typeName);
      return {
        id: b.id,
        title: b.title,
        tag,
        deload: b.type === "deload" || (b.weeks.length > 0 && b.weeks.every((w) => w.deload)),
        status: b.status,
        start: b.start,
        end: b.end,
        weeks: b.weeks.length,
      };
    });
  }
  const nowAt = stages.findIndex((s) => s.status === "current");
  const next = stages.find((s, i) => s.status === "upcoming" && i > nowAt) ?? null;
  return { stages, byWeek, next };
}
