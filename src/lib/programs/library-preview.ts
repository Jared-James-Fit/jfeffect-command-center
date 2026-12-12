/**
 * The library card's preview: a few spreadsheet lines read from the program's
 * own payload (first active block, first week, first days), so the picture is
 * always the program as it is now. Pure. Plus the grid/list choice, kept on
 * this device.
 */
import { getActiveTemplateBlocks, normalizeTemplatePayload } from "@/lib/pl-template-blocks";

export type PreviewLine =
  | { kind: "day"; label: string }
  | { kind: "row"; name: string; sets: string; reps: string; effort: string };

export type ProgramPreview = { lines: PreviewLine[]; empty: boolean };

function text(v: unknown): string {
  if (v == null) return "";
  const s = String(v).trim();
  return s === "null" || s === "undefined" ? "" : s;
}

function effortOf(r: any): string {
  if (text(r?.percentage)) return `${text(r.percentage)}%`;
  if (text(r?.rpe)) return `@${text(r.rpe)}`;
  if (text(r?.rir)) return `${text(r.rir)} RIR`;
  return "";
}

function rowName(r: any): string {
  return text(r?.exercise_name_override) || text(r?.exercise_name) || text(r?.name) || "Exercise";
}

/** Weeks of the program's first active block (any template type). */
function firstWeek(tpl: any): any | null {
  if (!tpl) return null;
  const type = tpl.template_type;
  const p = tpl.payload ?? {};
  if (type === "week") return p;
  if (type === "day") return { days: [p] };
  try {
    const v2 = normalizeTemplatePayload(p, { templateType: type, templateId: tpl.id });
    const block = getActiveTemplateBlocks(v2)[0];
    const weeks = (block?.weeks ?? []) as any[];
    return weeks[0] ?? null;
  } catch {
    return null;
  }
}

/** At most `max` lines: each day's title, then its first rows, until full. */
export function programPreview(tpl: any, max = 8): ProgramPreview {
  const week = firstWeek(tpl);
  const days = (Array.isArray(week?.days) ? week.days : []).filter((d: any) => d && typeof d === "object");
  const lines: PreviewLine[] = [];
  let rows = 0;
  for (let i = 0; i < days.length && lines.length < max; i++) {
    const d = days[i];
    const dayRows = (Array.isArray(d.rows) ? d.rows : []).filter((r: any) => r && typeof r === "object");
    lines.push({ kind: "day", label: text(d.title) || text(d.focus) || `Day ${d.day_index ?? i + 1}` });
    // leave room for the next day's title when there is one
    const room = Math.max(1, max - lines.length - (i < days.length - 1 ? 1 : 0));
    for (const r of dayRows.slice(0, Math.min(room, i < days.length - 1 ? 3 : room))) {
      if (lines.length >= max) break;
      lines.push({ kind: "row", name: rowName(r), sets: text(r.sets), reps: text(r.reps_text ?? r.reps), effort: effortOf(r) });
      rows++;
    }
  }
  return { lines, empty: rows === 0 };
}

export type LibraryView = "grid" | "list";
export const LIBRARY_VIEW_KEY = "jf-program-library-view-v1";

export function parseLibraryView(raw: string | null | undefined): LibraryView {
  return raw === "list" ? "list" : "grid";
}

export function readLibraryView(): LibraryView {
  if (typeof window === "undefined") return "grid";
  try {
    return parseLibraryView(window.localStorage.getItem(LIBRARY_VIEW_KEY));
  } catch {
    return "grid";
  }
}

export function saveLibraryView(v: LibraryView) {
  try {
    window.localStorage.setItem(LIBRARY_VIEW_KEY, v);
  } catch {
    /* private mode: grid next time */
  }
}
