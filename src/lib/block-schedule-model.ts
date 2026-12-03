/**
 * CANONICAL CLIENT BLOCK SCHEDULE MODEL
 * =====================================
 *
 * Root cause this module fixes: the Training Program page derived "current"
 * and "previous" blocks from two different rules. `pl_blocks.status` is a free
 * text column maintained by several flows (template assignment, manual edits,
 * mark-complete), so a block whose `end_date` passed months ago could still
 * read `status = "Active"`. The page's own grouping used dates, which is why
 * "Current Blocks: No active blocks" could render directly above a "Previous
 * Blocks" card badged "Active".
 *
 * Canonical rule, single source of truth:
 *
 *   PROGRAM (pl_preps)       — what the client is training toward
 *   BLOCK   (pl_blocks)      — a dated phase of that program
 *   SCHEDULED WORKOUT        — the actual calendar date (pl_scheduled_workouts)
 *   COMPLETION               — what actually happened (never rewritten)
 *
 * A block's status is derived from its DATES first and its status column only
 * as a tiebreaker / explicit terminal flag. Exactly one block can be Active.
 *
 * "Ended early" needs no schema change: a block is ended early when its stored
 * `end_date` is before the end its own length implies (start + weeks *
 * week_duration_days - 1). The implied date is the audit trail of the original
 * scheduled end.
 */
import { addDays, format } from "date-fns";
import { plannedStart } from "@/lib/program-intel/horizon";
import { parseLocalDate } from "@/lib/today";

export type ScheduleBlockStatus =
  | "Active"
  | "Upcoming"
  | "Draft"
  | "Completed"
  | "EndedEarly"
  | "Archived";

export type ScheduleBlockInput = {
  id: string;
  block_meta?: unknown;
  name?: string | null;
  prep_id?: string | null;
  status?: string | null;
  archived?: boolean | null;
  /** false: a coach's draft the client can't see yet (a generated program waiting to be assigned). */
  client_visible?: boolean | null;
  completed_at?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  weeks?: number | null;
  week_duration_days?: number | null;
  sort_order?: number | null;
  created_at?: string | null;
};

export type ScheduleBlock = ScheduleBlockInput & {
  status_derived: ScheduleBlockStatus;
  /** end implied by start + length, i.e. the ORIGINAL scheduled end. */
  original_end: string | null;
  /** the start actually in effect (real scheduled workouts, else stored). */
  effective_start: string | null;
  /** the end actually in effect (real scheduled workouts, else stored). */
  effective_end: string | null;
  /** first/last ACTUAL scheduled workout date, when the block has any. */
  schedule_start: string | null;
  schedule_end: string | null;
  /** true when the effective dates come from real scheduled workouts. */
  dates_from_schedule: boolean;
  /** next scheduled, incomplete workout in this block. */
  next_workout_date: string | null;
  /** 1-based week the client is in today, when active. */
  week_of: number | null;
  total_weeks: number | null;
};


export const STATUS_LABEL: Record<ScheduleBlockStatus, string> = {
  Active: "Active",
  Upcoming: "Upcoming",
  Draft: "Draft",
  Completed: "Completed",
  EndedEarly: "Ended early",
  Archived: "Archived",
};

export function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDaysISO(iso: string, days: number): string {
  const d = parseLocalDate(iso);
  if (!d) return iso;
  return format(addDays(d, days), "yyyy-MM-dd");
}

/** End date implied by the block's own length. Null when start/length unknown. */
export function impliedEnd(b: ScheduleBlockInput): string | null {
  if (!b.start_date) return null;
  const weeks = Number(b.weeks ?? 0);
  if (!weeks) return null;
  const dur = Number(b.week_duration_days ?? 7) || 7;
  return addDaysISO(b.start_date, weeks * dur - 1);
}

export function effectiveEnd(b: ScheduleBlockInput): string | null {
  return b.end_date ?? impliedEnd(b);
}

/** A block whose stored end is earlier than its own length implies. */
export function isEndedEarly(b: ScheduleBlockInput): boolean {
  const implied = impliedEnd(b);
  const stored = b.end_date ?? null;
  return !!implied && !!stored && stored < implied;
}

export function daysBetween(fromISO: string, toISO: string): number {
  const a = parseLocalDate(fromISO);
  const b = parseLocalDate(toISO);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

/** Which 1-based week of the block `today` falls in (null when outside). */
export function weekOf(b: ScheduleBlockInput, today: string): number | null {
  if (!b.start_date) return null;
  const dur = Number(b.week_duration_days ?? 7) || 7;
  const offset = daysBetween(b.start_date, today);
  if (offset < 0) return null;
  const wk = Math.floor(offset / dur) + 1;
  const total = Number(b.weeks ?? 0);
  if (total && wk > total) return null;
  return wk;
}

function terminalStatus(b: ScheduleBlockInput): ScheduleBlockStatus | null {
  if (b.archived || b.status === "Archived") return "Archived";
  if (b.status === "Completed" || b.completed_at) {
    return isEndedEarly(b) ? "EndedEarly" : "Completed";
  }
  return null;
}

function orderKey(b: ScheduleBlockInput, i: number): [number, string, string] {
  const so = Number(b.sort_order);
  return [
    b.start_date ? 0 : 1,
    b.start_date ?? "",
    `${Number.isFinite(so) ? String(so).padStart(6, "0") : String(i).padStart(6, "0")}|${b.created_at ?? ""}`,
  ];
}

/**
 * SCHEDULE EVIDENCE — what the client's calendar actually says.
 *
 * `pl_blocks.start_date/end_date/status` are declarations. The rows that drive
 * the client's real workouts (scheduled instances, else the day's own
 * scheduled_date) are the truth. When a coach reschedules or reorders blocks,
 * the declared window goes stale while the calendar keeps running — that is
 * how a client can be training today under a block whose `end_date` passed
 * and whose `status` was flipped to Completed.
 */
export type BlockEvidence = {
  blockId: string;
  first: string | null;
  last: string | null;
  /** next scheduled, not-yet-completed workout on/after today */
  nextIncomplete: string | null;
  /** scheduled workouts still outstanding on/after today */
  remaining: number;
  total: number;
};

export type EvidenceWorkout = {
  blockId: string;
  date: string;
  completed?: boolean;
};

export type EvidenceMap = Map<string, BlockEvidence>;

/** Collapse scheduled workouts into one evidence record per block. */
export function buildEvidence(
  workouts: EvidenceWorkout[],
  today: string = todayISO(),
): EvidenceMap {
  const map: EvidenceMap = new Map();
  for (const w of workouts ?? []) {
    if (!w?.blockId || !w?.date) continue;
    const date = String(w.date).slice(0, 10);
    const ev =
      map.get(w.blockId) ??
      { blockId: w.blockId, first: null, last: null, nextIncomplete: null, remaining: 0, total: 0 };
    ev.total += 1;
    if (!ev.first || date < ev.first) ev.first = date;
    if (!ev.last || date > ev.last) ev.last = date;
    if (!w.completed && date >= today) {
      ev.remaining += 1;
      if (!ev.nextIncomplete || date < ev.nextIncomplete) ev.nextIncomplete = date;
    }
    map.set(w.blockId, ev);
  }
  return map;
}

/**
 * The window the block really occupies.
 *
 * When the block has ANY actual scheduled workouts, those bounds are the
 * truth and the stored `pl_blocks.start_date/end_date` are treated as stale
 * metadata / audit only. Stored dates are used solely as a fallback for
 * blocks with nothing on the calendar yet.
 */
export function coveredSpan(
  b: ScheduleBlockInput,
  ev?: BlockEvidence,
): { start: string | null; end: string | null; fromSchedule: boolean } {
  if (ev?.first && ev.last) {
    if ((b.block_meta as any)?.training_schedule && b.start_date && b.end_date) {
      return { start: b.start_date < ev.first ? b.start_date : ev.first, end: b.end_date > ev.last ? b.end_date : ev.last, fromSchedule: true };
    }
    return { start: ev.first, end: ev.last, fromSchedule: true };
  }
  return { start: b.start_date ?? null, end: effectiveEnd(b), fromSchedule: false };
}

/** Schedule says this block is still running today (rest days included). */
export function scheduleSaysRunning(
  b: ScheduleBlockInput,
  today: string,
  ev?: BlockEvidence,
): boolean {
  if (!ev || !ev.first) return false;
  if (!ev.remaining) return false;          // nothing left to do → not current
  const { start } = coveredSpan(b, ev);
  return !!start && start <= today;          // started, and work remains
}

/**
 * Derive one canonical status per block.
 *
 * Order of truth: archived flag → actual scheduled workouts → explicit
 * terminal flags → stored dates. A block is Active for its whole scheduled
 * span, rest days included; "no workout today" never means "no current
 * block". A stale Completed flag can never hide live scheduled workouts, and
 * a stale Active flag can never keep a fully finished schedule current.
 *
 * `evidence` is optional so date-only callers keep working.
 */
export function deriveSchedule(
  blocks: ScheduleBlockInput[],
  today: string = todayISO(),
  evidence?: EvidenceMap,
): ScheduleBlock[] {
  const ordered = (blocks ?? [])
    .filter(Boolean)
    .map((b, i) => ({ b, k: orderKey(b, i) }))
    .sort((x, y) =>
      x.k[0] - y.k[0] ||
      x.k[1].localeCompare(y.k[1]) ||
      x.k[2].localeCompare(y.k[2]),
    )
    .map((e) => e.b);

  // Pass 1 — provisional status from schedule evidence, then flags and dates.
  const provisional = ordered.map((b) => {
    const ev = evidence?.get(b.id);
    const term = terminalStatus(b);
    const span = coveredSpan(b, ev);
    let status: ScheduleBlockStatus;
    if (b.archived || b.status === "Archived") {
      status = "Archived";
    } else if (span.fromSchedule) {
      // The client's own calendar outranks stale declared dates and a stale
      // status column. This is the Nicole Yusi case.
      if (scheduleSaysRunning(b, today, ev)) {
        status = "Active";
      } else if (span.end && span.end < today) {
        // Scheduled span is fully in the past with nothing outstanding.
        status = term === "EndedEarly" || isEndedEarly(b) ? "EndedEarly" : "Completed";
      } else if (span.start && span.start > today) {
        status = "Upcoming";
      } else {
        // Span covers today; every scheduled session already logged.
        status = term ?? "Active";
      }
    } else if (term) {
      status = term;
    } else if (!b.start_date) {
      status = "Draft";
    } else if (b.start_date > today) {
      status = "Upcoming";
    } else if (span.end && span.end < today) {
      // Past its end, nothing on the calendar. It is history, and it is
      // "ended early" only when the coach shortened it.
      status = isEndedEarly(b) ? "EndedEarly" : "Completed";
    } else {
      status = "Active";
    }
    return { b, status, ev };
  });

  // Pass 2 — exactly one Active. Blocks with real outstanding scheduled work
  // win; among equals the latest-starting span wins, i.e. the phase the coach
  // most recently put the client into.
  const actives = provisional.filter((p) => p.status === "Active");
  if (actives.length > 1) {
    const withWork = actives.filter((p) => (p.ev?.remaining ?? 0) > 0);
    const pool = withWork.length ? withWork : actives;
    const winner = pool.reduce((best, p) => {
      const a = coveredSpan(p.b, p.ev).start ?? "";
      const b = coveredSpan(best.b, best.ev).start ?? "";
      return a >= b ? p : best;
    }, pool[0]);
    for (const p of actives) if (p !== winner) p.status = "Completed";
  }

  // Pass 3 — assignment scoping. Blocks belonging to a different program
  // assignment are never merged into the current sequence: an older
  // assignment is history, no matter what its own dates claim.
  const current = provisional.find((p) => p.status === "Active");
  if (current?.b.prep_id) {
    for (const p of provisional) {
      if (p === current) continue;
      if (!p.b.prep_id || p.b.prep_id === current.b.prep_id) continue;
      if (p.status === "Active") p.status = "Completed";
    }
  }

  return provisional.map(({ b, status, ev }) => {
    const span = coveredSpan(b, ev);
    return {
      ...b,
      status_derived: status,
      original_end: impliedEnd(b),
      effective_start: span.start ?? b.start_date ?? null,
      effective_end: span.end ?? effectiveEnd(b),
      schedule_start: ev?.first ?? null,
      schedule_end: ev?.last ?? null,
      dates_from_schedule: span.fromSchedule,
      next_workout_date: ev?.nextIncomplete ?? null,
      week_of: status === "Active" ? weekOf({ ...b, start_date: span.start ?? b.start_date }, today) : null,
      total_weeks: b.weeks ?? null,
    };
  });

}

/** The program assignment (prep) the client is actually training under. */
export function currentAssignmentId(list: ScheduleBlock[]): string | null {
  const active = list.find((b) => b.status_derived === "Active");
  if (active?.prep_id) return active.prep_id ?? null;
  const upcoming = list.find((b) => b.status_derived === "Upcoming");
  return upcoming?.prep_id ?? null;
}

/** Blocks belonging to the client's current assignment only. */
export function blocksInAssignment(list: ScheduleBlock[], prepId: string | null): ScheduleBlock[] {
  if (!prepId) return [];
  return list.filter((b) => b.prep_id === prepId);
}


export function currentBlock(list: ScheduleBlock[]): ScheduleBlock | null {
  return list.find((b) => b.status_derived === "Active") ?? null;
}

export function upcomingBlocks(list: ScheduleBlock[]): ScheduleBlock[] {
  return list.filter((b) => b.status_derived === "Upcoming");
}

export function draftBlocks(list: ScheduleBlock[]): ScheduleBlock[] {
  return list.filter((b) => b.status_derived === "Draft");
}

/** History = everything finished or archived. Never rendered as Active. */
export function historyBlocks(list: ScheduleBlock[]): ScheduleBlock[] {
  return list
    .filter((b) =>
      b.status_derived === "Completed" ||
      b.status_derived === "EndedEarly" ||
      b.status_derived === "Archived",
    )
    .slice()
    .reverse();
}

export type BlockOverlap = { a: ScheduleBlock; b: ScheduleBlock };

/** Overlaps among live (non-history) blocks only. */
export function findOverlaps(list: ScheduleBlock[]): BlockOverlap[] {
  const live = list.filter(
    (b) =>
      (b.status_derived === "Active" || b.status_derived === "Upcoming") &&
      (b.effective_start ?? b.start_date),
  );
  const out: BlockOverlap[] = [];
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i];
      const b = live[j];
      const aStart = a.effective_start ?? a.start_date!;
      const bStart = b.effective_start ?? b.start_date!;
      const aEnd = a.effective_end ?? aStart;
      const bEnd = b.effective_end ?? bStart;
      if (aStart <= bEnd && bStart <= aEnd) out.push({ a, b });
    }
  }
  return out;
}


/** Informational training gap in days between one block ending and the next starting. */
export function gapDays(prevEnd: string | null, nextStart: string | null): number {
  if (!prevEnd || !nextStart) return 0;
  const d = daysBetween(prevEnd, nextStart) - 1;
  return d > 0 ? d : 0;
}

type CoverBlock = Pick<ScheduleBlockInput, "start_date" | "end_date" | "weeks" | "week_duration_days"> & {
  effective_start?: string | null;
  effective_end?: string | null;
};

/** The last day a block covers: its own weeks or its last workout, whichever is later. */
export function blockCoverEnd(b: CoverBlock | null | undefined): string | null {
  if (!b) return null;
  const ends = [b.effective_end ?? null, effectiveEnd(b as ScheduleBlockInput)].filter((d): d is string => !!d).sort();
  return ends[ends.length - 1] ?? null;
}

/** The first day a block covers: its own start or its first workout, whichever is earlier. */
export function blockCoverStart(b: CoverBlock | null | undefined): string | null {
  if (!b) return null;
  const starts = [b.effective_start ?? null, b.start_date ?? null].filter((d): d is string => !!d).sort();
  return starts[0] ?? null;
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** First committed training day on or after a calendar date; no schedule means any day. */
export function nextEligibleTrainingDate(date: string, trainingDays?: readonly string[] | null): string {
  const known = new Set((trainingDays ?? []).filter(d => WEEKDAY_NAMES.includes(d)));
  if (!known.size) return date;
  for (let i = 0; i < 7; i++) {
    const candidate = addDaysISO(date, i);
    const parsed = parseLocalDate(candidate);
    if (parsed && known.has(WEEKDAY_NAMES[parsed.getDay()])) return candidate;
  }
  return date;
}

/** Block boundaries are independent of the athlete's workout weekdays. */
export function mondayOnOrAfter(date: string): string {
  const day = parseLocalDate(date);
  if (!day) throw new Error("Choose a valid date.");
  return addDaysISO(date, (8 - day.getDay()) % 7);
}

export type ProgramBreak = { start: string; end: string };
export type BlockDateOverride = { blockId: string; start?: string; end?: string; breakBefore?: ProgramBreak | null };
export function savedBlockDateOverride(block: Pick<ScheduleBlockInput, "id" | "block_meta">): BlockDateOverride {
  const meta = block.block_meta as { training_schedule?: { customStart?: string; customEnd?: string; mode?: "smart" | "custom"; breakBefore?: ProgramBreak } } | null;
  const entry = meta?.training_schedule;
  return { blockId: block.id, ...(entry?.customStart ? { start: entry.customStart } : {}), ...(entry?.customEnd ? { end: entry.customEnd } : {}), ...(entry?.breakBefore ? { breakBefore: entry.breakBefore } : {}) };
}

export function savedProgramScheduleMode(block?: Pick<ScheduleBlockInput, "block_meta"> | null): "smart" | "custom" {
  const meta = block?.block_meta as { training_schedule?: { mode?: string } } | null;
  return meta?.training_schedule?.mode === "custom" ? "custom" : "smart";
}

/** Stable program order, separate from the workout calendar order. */
export function futureProgramSequence(blocks: readonly ScheduleBlock[], anchor: ScheduleBlock, today: string): ScheduleBlock[] {
  const same = blocks.filter(b => b.prep_id && b.prep_id === anchor.prep_id && b.client_visible === true && !b.archived && !b.completed_at && b.status !== "Completed" && b.status !== "Archived")
    .sort((a,b) => (a.sort_order ?? 2147483647) - (b.sort_order ?? 2147483647) || String(a.start_date ?? "9999").localeCompare(String(b.start_date ?? "9999")) || a.id.localeCompare(b.id));
  const idx = same.findIndex(b => b.id === anchor.id);
  if (idx < 0) return [];
  const sequence = same.slice(idx);
  return sequence.every(b => !!b.start_date && b.start_date >= today) ? sequence : [];
}

/** The next block defaults to the Monday after the preceding block, not after a stale gap. */
export function smartProgramStart(anchor: ScheduleBlock, all: readonly ScheduleBlock[], today: string): string {
  const saved = savedBlockDateOverride(anchor);
  const stored = saved.breakBefore?.start ?? saved.start ?? anchor.start_date ?? today;
  if (saved.breakBefore || saved.start || (anchor.block_meta as any)?.training_schedule) return stored < today ? today : stored;
  const prior = all.filter(b => b.id !== anchor.id && b.prep_id === anchor.prep_id && !b.archived && b.client_visible !== false && b.start_date && anchor.start_date && b.start_date < anchor.start_date)
    .map(blockCoverEnd).filter((v): v is string => !!v).sort().pop();
  const date = prior ? addDaysISO(prior, 1) : stored;
  return mondayOnOrAfter(date < today ? today : date);
}

/** Exact preview for future blocks. A vacation/break is an inclusive range between blocks.
 * No training is removed; weeks follow the break, and later blocks follow automatically. */
export function planSmartProgramDates(
  blocks: readonly Pick<ScheduleBlockInput, "id" | "weeks" | "week_duration_days">[],
  requestedStart: string,
  options: { mode: "smart" | "custom"; overrides?: readonly BlockDateOverride[] },
): { blockId: string; start: string; end: string; breakBefore?: ProgramBreak }[] {
  const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && !!parseLocalDate(date) && addDaysISO(date, 0) === date;
  if (!validDate(requestedStart)) throw new Error("Choose a valid program start date.");
  let cursor = requestedStart;
  return blocks.map((b, i) => {
    const override = options.overrides?.find(o => o.blockId === b.id);
    const gap = override?.breakBefore;
    const weeks = Number(b.weeks), dur = Number(b.week_duration_days ?? 7);
    if (!Number.isInteger(weeks) || weeks < 1 || dur !== 7) throw new Error("Only complete seven-day training weeks can be scheduled together.");
    if (gap) {
      if (!validDate(gap.start) || !validDate(gap.end) || gap.end < gap.start || gap.start < cursor) throw new Error("Vacation / Break must start after the preceding block ends and have valid dates.");
      cursor = addDaysISO(gap.end, 1);
    }
    const start = override?.start || (options.mode === "smart" ? mondayOnOrAfter(cursor) : cursor);
    if (!validDate(start) || start < cursor) throw new Error("Block dates overlap or start before the break ends.");
    const minimumEnd = addDaysISO(start, weeks * dur - 1);
    const end = override?.end || minimumEnd;
    if (!validDate(end) || end < minimumEnd) throw new Error("End date must cover every programmed week. Use End block early to shorten an active block.");
    cursor = addDaysISO(end, 1);
    return { blockId: b.id, start, end, ...(gap ? { breakBefore: gap } : {}) };
  });
}

/** Sequential date preview. Coverage includes ordinary rest days; next blocks begin on an eligible day. */
export function planSequentialBlockDates(
  blocks: readonly Pick<ScheduleBlockInput, "id" | "weeks" | "week_duration_days">[],
  requestedStart: string,
  trainingDays?: readonly string[] | null,
): { blockId: string; start: string; end: string }[] {
  let cursor = requestedStart;
  return blocks.map(block => {
    const start = nextEligibleTrainingDate(cursor, trainingDays);
    const weeks = Number(block.weeks);
    const duration = Number(block.week_duration_days ?? 7);
    if (!Number.isInteger(weeks) || weeks < 1 || !Number.isInteger(duration) || duration < 1) throw new Error("Invalid block duration.");
    const end = addDaysISO(start, weeks * duration - 1);
    cursor = addDaysISO(end, 1);
    return { blockId: block.id, start, end };
  });
}


/**
 * A real gap between two blocks: the days between the end of what one covers and the start of
 * the next that the client trains on (every day when no training days are on file). A rest day
 * between the last workout of one block and the first of the next is never a gap, nor are two
 * blocks whose weeks follow on: Jared's Volume 4s/6s ran to Sat Dec 5 and Strength Check-In
 * from Sun Dec 6, yet "1-day gap" showed for the Sunday he never trains on, and Fix dates could
 * never clear it. `suggestedStart` is the day after the first block ends. Pure.
 */
export function blockGap(
  prevEnd: string | null,
  nextStart: string | null,
  trainingDays?: readonly string[] | null,
  plannedBreak?: ProgramBreak | null,
): { days: number; calendarDays: number; suggestedStart: string | null } {
  const calendarDays = gapDays(prevEnd, nextStart);
  const suggestedStart = prevEnd ? addDaysISO(prevEnd, 1) : null;
  if (!prevEnd || !calendarDays) return { days: 0, calendarDays: 0, suggestedStart };
  const known = new Set((trainingDays ?? []).filter((d) => WEEKDAY_NAMES.includes(d)));
  if (calendarDays > 366) return { days: calendarDays, calendarDays, suggestedStart };
  let days = 0;
  for (let i = 1; i <= calendarDays; i++) {
    const date = addDaysISO(prevEnd, i);
    if (plannedBreak && date >= plannedBreak.start && date <= plannedBreak.end) continue;
    const d = parseLocalDate(date);
    if (d && (!known.size || known.has(WEEKDAY_NAMES[d.getDay()]))) days++;
  }
  return { days, calendarDays, suggestedStart };
}

/** Suggested start for the next block: the day after the current one ends. */
/**
 * The best start for the next block: the Monday after the client's most recent program ends, or
 * next Monday when nothing runs past today (the same rule as Generate Next Program's planned start,
 * `plannedStart`), so a new block lines up with the week and never overlaps or leaves a stray gap.
 * `exclude` leaves out the block(s) being scheduled (a draft that already carries dates); a block
 * hidden from the client isn't running for them, so it never pushes the start later. Pure.
 */
export function bestNextStart(
  blocks: ScheduleBlock[],
  today: string = todayISO(),
  exclude: ReadonlySet<string> = new Set(),
): { date: string; why: string; after: ScheduleBlock | null } {
  const last =
    blocks
      .filter((b) => !exclude.has(b.id) && b.client_visible !== false && b.status_derived !== "Archived" && !b.archived && b.status_derived !== "Draft" && blockCoverEnd(b))
      .sort((a, b) => String(blockCoverEnd(b)).localeCompare(String(blockCoverEnd(a))))[0] ?? null;
  const end = blockCoverEnd(last);
  const p = plannedStart(today, end && end >= today ? end : null, end);
  const afterLast = !!last && !!end && p.date > end;
  return {
    date: p.date,
    why: afterLast && end && p.date === addDaysISO(end, 1) ? `after ${last!.name ?? "the last block"} ends` : p.why,
    after: afterLast ? last : null,
  };
}

/**
 * The date the Start dialog opens on: the date the coach already gave this block (or the first
 * block of a generated program) when it's today or later, else the best start. Pure.
 */
export function defaultStartFor(existingStart: string | null | undefined, best: string, today: string = todayISO()): string {
  return existingStart && existingStart >= today ? existingStart : best;
}

export function suggestedNextStart(
  current: ScheduleBlock | null,
  today: string = todayISO(),
): string {
  const end = current?.effective_end ?? null;
  if (!end) return today;
  const next = addDaysISO(end, 1);
  return next > today ? next : today;
}

export type ScheduledInstance = {
  id: string;
  scheduled_date: string;
  completed?: boolean;
};

/**
 * Which scheduled instances an early end would take off the active calendar.
 *
 * NON-NEGOTIABLE: completed workouts are never touched, and nothing on or
 * before the new end date is touched. Only future, uncompleted instances are
 * unscheduled — their program definition (pl_days) stays intact, so the block
 * can be re-extended later.
 */
export function instancesAffectedByEarlyEnd(
  instances: ScheduledInstance[],
  newEnd: string,
): ScheduledInstance[] {
  return (instances ?? []).filter(
    (i) => !!i?.scheduled_date && i.scheduled_date > newEnd && !i.completed,
  );
}

/** Completed instances past the new end — preserved, reported for transparency. */
export function completedPastNewEnd(
  instances: ScheduledInstance[],
  newEnd: string,
): ScheduledInstance[] {
  return (instances ?? []).filter(
    (i) => !!i?.scheduled_date && i.scheduled_date > newEnd && !!i.completed,
  );
}

export function formatRange(start?: string | null, end?: string | null): string {
  const s = parseLocalDate(start ?? null);
  const e = parseLocalDate(end ?? null);
  if (!s && !e) return "No dates set";
  if (s && !e) return `${format(s, "MMM d, yyyy")} → no end date`;
  if (!s && e) return `→ ${format(e, "MMM d, yyyy")}`;
  const sameYear = s!.getFullYear() === e!.getFullYear();
  return `${format(s!, "MMM d")} – ${format(e!, sameYear ? "MMM d, yyyy" : "MMM d, yyyy")}`;
}

export function durationLabel(b: ScheduleBlockInput & { effective_start?: string | null; effective_end?: string | null }): string | null {
  const start = b.effective_start ?? b.start_date ?? null;
  const end = b.effective_end ?? effectiveEnd(b);
  if (!start || !end) return b.weeks ? `${b.weeks} weeks` : null;

  const days = daysBetween(start, end) + 1;
  const dur = Number(b.week_duration_days ?? 7) || 7;
  const wks = days / dur;
  if (Number.isInteger(wks)) return `${wks} week${wks === 1 ? "" : "s"}`;
  return `${days} days`;
}
