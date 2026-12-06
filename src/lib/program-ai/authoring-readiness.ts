import type { BlockSnap, ProgramSnapshot, RowSnap, WeekSnap } from "./types";

export const FIRST_BLOCK_BRIEF = "Write your first block. Give each required workout an exercise with a rep target or duration. Cleo can then review the loading and coaching notes, or map the next weeks toward a 12-week, three-block program.";

function hasPrescription(row: RowSnap): boolean {
  if (row.cardio || !(row.exerciseId || row.nameOverride?.trim())) return false;
  return Boolean(row.reps?.trim() || (row.durationSeconds ?? 0) > 0 || (row.structuredRepTarget ?? row.structuredPrescription));
}

export function isAuthoredWeek(week: WeekSnap): boolean {
  let hasTraining = false;
  for (const day of week.days) {
    if (day.rows.some(hasPrescription)) {
      hasTraining = true;
    } else if (!day.optional && (!day.rows.length || day.rows.some(row => !row.cardio))) {
      // A blank required workout is unfinished. A separately managed cardio day is independent.
      return false;
    }
  }
  return hasTraining;
}

export function blockWeekCount(block: BlockSnap): number {
  return Math.max(block.weekCount ?? 0, block.weeks.length, ...block.weeks.map(w => w.weekIndex));
}

export function programAuthoringReadiness(snap: Pick<ProgramSnapshot, "blocks">) {
  let completeBlocks = 0;
  let writtenWeeks = 0;
  let totalWeeks = 0;
  for (const block of snap.blocks) {
    const count = blockWeekCount(block);
    const written = new Set(block.weeks.filter(isAuthoredWeek).map(w => w.weekIndex)).size;
    if (written > 0 && written === count) completeBlocks++;
    totalWeeks += count;
    writtenWeeks += written;
  }
  return { ready: completeBlocks > 0, completeBlocks, writtenWeeks, blockCount: snap.blocks.length, totalWeeks };
}
