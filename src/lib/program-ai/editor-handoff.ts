import type { BuilderTarget } from "@/lib/builder-nav";
import { expertReviewFor, isGeneralOptimizationRequest } from "./expert-review-asks";
import type { ResolvedChange } from "./types";

type Review = {
  id: string;
  instruction?: string;
  status?: string;
  applied_changes?: string[] | null;
  target_kind?: string;
  result?: {
    changes?: ResolvedChange[];
    builderSuggestions?: ResolvedChange[];
    builderChangeIds?: string[];
    refs?: Record<string, string>;
    program?: { blocks?: Array<{ id: string; ref: string; name: string }> };
  } | null;
};

export function reviewChanges(turn: Review, client: boolean) {
  const result = turn.result;
  const changes = result?.changes ?? [];
  if (!client) return { writable: changes, manual: [] as ResolvedChange[] };
  const legacyReview = !result?.builderSuggestions && !result?.builderChangeIds &&
    (expertReviewFor(turn.instruction ?? "") || isGeneralOptimizationRequest(turn.instruction ?? ""));
  const manual = new Map((result?.builderSuggestions ?? []).map(c => [c.id, c]));
  const marked = new Set(result?.builderChangeIds);
  for (const c of changes) if (legacyReview || marked.has(c.id)) manual.set(c.id, c);
  if (turn.status === "applied") for (const id of turn.applied_changes ?? []) manual.delete(id);
  return { writable: changes.filter(c => !manual.has(c.id)), manual: [...manual.values()] };
}

/** New review-only turns are terminal and never own an approval. A superseded ordinary proposal is history. */
export function manualReviewVisible(turn: Review): boolean {
  return turn.status === "ready" || turn.status === "applied" ||
    (turn.status === "superseded" && !!turn.result?.builderSuggestions?.length);
}

export type EditorPlace = { dayDiffIndex?: number; blockRef?: string; label: string; blockId: string; weekId?: string; dayId?: string; rowId?: string };

export function editorPlaces(turn: Review, change: ResolvedChange, focusBlockId?: string | null): EditorPlace[] {
  const result = turn.result;
  const blocks = result?.program?.blocks ?? [];
  const refs = result?.refs ?? {};
  const blockFor = (ref: string) => blocks.find(b => b.ref === /^B\d+/.exec(ref)?.[0]);
  const places: EditorPlace[] = [];
  for (const [dayDiffIndex, d] of change.days.entries()) {
    if (d.editorLocation) {
      places.push({ ...d.editorLocation, dayDiffIndex, label: d.label });
      continue;
    }
    // Older saved previews may have only the operation's row, workout or week ID.
    const block = blockFor(d.ref);
    if (!block || !d.ref) continue;
    const row = Object.keys(refs).find(ref => ref.startsWith(d.ref + "E"));
    places.push({ dayDiffIndex, blockId: block.id, weekId: refs[d.ref.replace(/D\d+$/, "")], dayId: refs[d.ref], rowId: row && refs[row], label: d.label });
  }
  for (const metadata of change.blockChanges ?? []) {
    const block = blockFor(metadata.ref);
    if (block) places.push({ blockRef: metadata.ref, blockId: block.id, label: block.name });
  }
  if (!places.length) {
    const block = blocks.find(b => b.id === focusBlockId) ?? (blocks.length === 1 ? blocks[0] : null);
    if (block) places.push({ blockId: block.id, label: block.name });
  }
  return places;
}

type EditorWeek = { _dbId?: string; days?: Array<{ _dbId?: string; rows?: Array<{ _dbId?: string }> }> };

/** Resolve real IDs against the current editor. A deleted record must never jump to its former position. */
export function liveEditorTarget(place: EditorPlace, weeks: EditorWeek[]): BuilderTarget | null {
  for (const [w, week] of weeks.entries()) {
    if (place.weekId && week._dbId !== place.weekId) continue;
    for (const [d, day] of (week.days ?? []).entries()) {
      if (place.dayId && day._dbId !== place.dayId) continue;
      const r = place.rowId ? (day.rows ?? []).findIndex(row => row._dbId === place.rowId) : -1;
      if (place.rowId && r < 0) continue;
      if (place.dayId || place.rowId) return { blockIndex: 0, week: w, day: d, row: r < 0 ? undefined : r, view: "day" };
    }
    if (place.weekId && !place.dayId && !place.rowId) return { blockIndex: 0, week: w, view: "week" };
  }
  return null;
}
