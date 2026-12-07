// Validates a Program Library template payload for missing prescription
// requirements. Used in two places:
//   1) The workout builder shows a per-day banner so coaches see gaps live.
//   2) The "Assign to client" flow blocks confirmation when any day is
//      incomplete and lists every issue so nothing silent ships to a client.

export type DayIssue = {
  /** Human-readable location, e.g. "Block: Hypertrophy · Week 2 · Day 1 — Push". */
  location: string;
  /** One short bullet per missing requirement on this day. */
  missing: string[];
};

export type RowProblem =
  | "exercise"   // no exercise picked and no custom name
  | "sets"       // sets blank
  | "reps"       // reps blank
  | "duration"   // duration blank (time-mode)
  | "intensity"  // none of RPE / RIR / suggested load set
  | "percent";   // a % with nothing to take it of (no max, top set or typed load)

export const ROW_LABEL: Record<RowProblem, string> = {
  exercise: "exercise name",
  sets: "sets",
  reps: "reps",
  duration: "duration",
  intensity: "RPE, RIR, or suggested load",
  percent: "what its % is of",
};

/** The % bases the app can work a load out from (load-reference.ts, the logger's top-set read). */
export const READABLE_PCT_BASES = new Set(["training_max", "1rm", "est_1rm", "comp_pr", "var_e1rm", "top_set", "prev_set"]);

/**
 * What a prescription row still needs before an athlete can follow it: one
 * rule for the builder's "Still needs filling in", Assign's check and the
 * coach's Missing program data (program-gaps.ts). A timed row (a cardio
 * walk, a hold, a run) is prescribed by its time: an RPE is welcome but never
 * required. A % only counts as an intensity when the app can work a weight
 * out from it; a "manual" % with no typed weight shows the athlete nothing.
 */
export function rowProblems(row: any): RowProblem[] {
  const issues: RowProblem[] = [];
  const hasExercise =
    (row?.exercise_id != null && row.exercise_id !== "") ||
    (typeof row?.exercise_name_override === "string" && row.exercise_name_override.trim().length > 0);
  if (!hasExercise) issues.push("exercise");
  if (row?.sets == null || row.sets === "") issues.push("sets");
  const isTime = row?.measurement_type === "time";
  if (isTime) {
    const d = row?.duration_seconds;
    // a timed row with no time target says what it is instead ("5 km", "Race")
    const named = typeof row?.reps_text === "string" && row.reps_text.trim().length > 0;
    if ((d == null || d === "" || Number(d) <= 0) && !named) issues.push("duration");
  } else {
    if (typeof row?.reps_text !== "string" || row.reps_text.trim().length === 0) issues.push("reps");
  }
  const hasRpe = row?.rpe != null && String(row.rpe).trim() !== "";
  const hasRir = row?.rir != null && String(row.rir).trim() !== "";
  const pctTyped = row?.percentage != null && String(row.percentage).trim() !== "";
  const hasPct = pctTyped && READABLE_PCT_BASES.has(String(row?.percentage_basis ?? ""));
  const hasManualLoad = (row?.load_kg != null && row.load_kg !== "") ||
    (row?.load_lb != null && row.load_lb !== "");
  // nothing to pick a weight by: say "what its % is of" when a % is typed the
  // app can't read ("manual" with no weight), else what's missing in general
  if (!isTime && !hasRpe && !hasRir && !hasPct && !hasManualLoad) {
    const basis = String(row?.percentage_basis ?? "");
    issues.push(pctTyped && basis !== "" && basis !== "none" ? "percent" : "intensity");
  }
  return issues;
}

/**
 * Validate a single day. Returns the list of human-readable missing items
 * for the day, e.g. ["Day has no exercises", "Row 2 — Squat: missing reps"].
 * Pass `exerciseNames` (exercise_id → name) so linked rows are identified
 * by exercise name instead of "Row N".
 */
export function validateDay(day: any, exerciseNames?: Map<string, string>): string[] {
  const missing: string[] = [];
  const rows: any[] = Array.isArray(day?.rows) ? day.rows : [];
  if (rows.length === 0) {
    missing.push("Day has no exercises yet");
    return missing;
  }
  rows.forEach((r, i) => {
    const probs = rowProblems(r);
    if (probs.length === 0) return;
    const name =
      (typeof r?.exercise_name_override === "string" && r.exercise_name_override.trim()) ||
      r?.exercise_name ||
      (r?.exercise_id ? exerciseNames?.get(r.exercise_id) : null) ||
      `Row ${i + 1}`;
    missing.push(`${name}: missing ${probs.map((p) => ROW_LABEL[p]).join(", ")}`);
  });
  return missing;
}

function dayLabel(day: any, prefix: string, dayIndex: number): string {
  const base = `${prefix}Day ${day?.day_index ?? dayIndex + 1}`;
  const title = typeof day?.title === "string" && day.title.trim().length > 0 ? ` — ${day.title.trim()}` : "";
  return base + title;
}

function inactive(item: any): boolean {
  return item?.archived === true || !!item?.deleted_at;
}

function walkWeek(week: any, prefix: string, out: DayIssue[]) {
  if (inactive(week)) return;
  const days: any[] = Array.isArray(week?.days) ? week.days : [];
  days.forEach((d, di) => {
    if (inactive(d)) return;
    const missing = validateDay(d);
    if (missing.length > 0) out.push({ location: dayLabel(d, prefix, di), missing });
  });
}

function walkBlock(block: any, prefix: string, out: DayIssue[]) {
  const weeks: any[] = Array.isArray(block?.weeks_data) ? block.weeks_data : [];
  weeks.forEach((w, wi) => {
    const wPrefix = `${prefix}Week ${w?.week_index ?? wi + 1} · `;
    walkWeek(w, wPrefix, out);
  });
}

/**
 * Walk an entire template payload (any template_type) and return every day
 * with missing requirements. Empty array means the template is ready to
 * assign without warnings.
 */
export function validateTemplatePayload(tpl: any): DayIssue[] {
  const out: DayIssue[] = [];
  if (!tpl) return out;
  const type = tpl.template_type;
  const payload = tpl.payload || {};
  // A multi-block template (full_prep, or a v2 "block" / "program" template with
  // blocks_data / blocks) is checked block by block: walking only the payload's
  // own weeks_data found nothing in those and called every one of them ready.
  // The builder treats schema v2 blocks as canonical. Its legacy mirrors can
  // lag or still contain removed work; never audit those instead of v2.
  const canonicalV2 = payload.schema_version === 2 && Array.isArray(payload.blocks);
  const blockList: any[] | null = canonicalV2 ? payload.blocks
    : Array.isArray(payload.blocks_data) && payload.blocks_data.length ? payload.blocks_data
    : Array.isArray(payload.blocks) && payload.blocks.length ? payload.blocks
    : null;
  const walkBlocks = (blocks: any[]) =>
    blocks
      .filter((b) => !inactive(b))
      .forEach((b, bi) => {
        const label = b?.name || `Block ${bi + 1}`;
        const weeks = canonicalV2 ? b?.weeks : Array.isArray(b?.weeks_data) ? b.weeks_data : b?.weeks;
        walkBlock({ ...b, weeks_data: weeks }, `Block: ${label} · `, out);
      });
  if (type === "full_prep") {
    walkBlocks(blockList ?? []);
  } else if ((type === "block" || type === "program") && blockList) {
    walkBlocks(blockList);
  } else if (type === "block" || type === "program") {
    walkBlock(payload, "", out);
  } else if (type === "week") {
    walkWeek(payload, "", out);
  } else if (type === "day") {
    const missing = validateDay(payload);
    if (missing.length > 0) {
      out.push({ location: payload?.title ? `Day — ${payload.title}` : "Day", missing });
    }
  } else if (type === "exercise_row") {
    const probs = rowProblems(payload);
    if (probs.length > 0) {
      out.push({
        location: "Exercise row",
        missing: [`Missing ${probs.map((p) => ROW_LABEL[p]).join(", ")}`],
      });
    }
  }
  return out;
}