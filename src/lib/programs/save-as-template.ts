/**
 * One block saved as its own library program (Dec 2026 builder overhaul):
 * from a library program's block (the template editor) or from a client's
 * block (the block builder). Pure: the caller writes it with createTemplate,
 * so it lands private in the coach's own library like any new program.
 *
 * The copy gets fresh ids and never points back at the source, so editing
 * either one later never changes the other.
 */
import { cloneTemplateBlock, serializeTemplatePayload, type TemplateBlockV2 } from "@/lib/pl-template-blocks";
import type { TrainingStyle } from "@/lib/pl-programs";

export type BlockTemplate = { name: string; payload: Record<string, any>; weeks: number; days_per_week: number | null; training_focus: string | null };

/** Most workouts in any one week of the block: what "days a week" means for it. */
export function daysPerWeek(weeks: ReadonlyArray<{ days?: readonly unknown[] | null }>): number | null {
  const most = Math.max(0, ...weeks.map((w) => (Array.isArray(w?.days) ? w.days.length : 0)));
  return most || null;
}

export function singleBlockTemplate(block: TemplateBlockV2, name?: string | null): BlockTemplate {
  const copy = cloneTemplateBlock(block, { nameSuffix: "" });
  const title = (name?.trim() || block.name || "Block").slice(0, 120);
  copy.name = title;
  copy.order_index = 0;
  // a new program owes nothing to where it came from
  delete copy.source_template_block_id;
  const weeks = Array.isArray(copy.weeks) ? copy.weeks : [];
  return {
    name: title,
    payload: serializeTemplatePayload({ schema_version: 2, blocks: [copy] }),
    weeks: weeks.length,
    days_per_week: daysPerWeek(weeks),
    training_focus: copy.training_focus ?? null,
  };
}

/** The prescription columns a template row keeps (never logged results, dates or ids). */
const ROW_FIELDS = [
  "sort_order", "exercise_id", "exercise_name_override", "sets", "reps_text", "rpe", "rir", "percentage",
  "percentage_basis", "load_kg", "load_lb", "load_unit", "rest_seconds", "tempo", "time_profile", "notes",
  "measurement_type", "tracking_type", "duration_seconds", "reps_text_backup", "duration_seconds_backup",
  "superset_group", "manual_override",
] as const;

/** A client's block (its weeks, workouts and rows as stored) as a library block. Logged work never comes along. */
export function clientBlockAsTemplateBlock(tree: { block: any; weeks: any[]; days: any[]; rows: any[] }): TemplateBlockV2 {
  const live = (x: any) => !x?.archived && !x?.deleted_at;
  const weeks = [...tree.weeks].filter(live).sort((a, b) => (a.week_index ?? 0) - (b.week_index ?? 0));
  return {
    id: "client-block",
    name: tree.block?.name ?? "Block",
    phase: null,
    notes: tree.block?.coach_notes ?? "",
    order_index: 0,
    archived: false,
    archived_at: null,
    deleted_at: null,
    estimated_minutes: tree.block?.est_minutes_per_workout ?? null,
    training_focus: tree.block?.training_focus ?? null,
    goal: tree.block?.goal ?? null,
    block_type: tree.block?.block_type ?? null,
    block_meta: tree.block?.block_meta ?? null,
    weeks: weeks.map((w, wi) => ({
      week_index: wi + 1,
      notes: w.notes ?? null,
      phase: w.phase ?? null,
      days: tree.days
        .filter((d) => d.week_id === w.id && live(d) && !d.at_home_backup_session_key)
        .sort((a, b) => (a.day_index ?? 0) - (b.day_index ?? 0))
        .map((d) => ({
          day_index: d.day_index,
          title: d.title ?? null,
          subtitle: d.subtitle ?? null,
          focus: d.focus ?? null,
          notes: d.notes ?? null,
          is_optional: !!d.is_optional,
          rows: tree.rows
            .filter((r) => r.day_id === d.id)
            .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
            .map((r) => Object.fromEntries(ROW_FIELDS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]))),
        })),
    })),
  };
}

/** A sensible style for a block saved from a client: hypertrophy-type blocks read as bodybuilding, the rest as powerlifting. */
export function styleForBlockType(blockType: string | null | undefined): TrainingStyle {
  return blockType === "hypertrophy" || blockType === "volume" ? "bodybuilding" : "powerlifting";
}
