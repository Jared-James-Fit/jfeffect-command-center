import { readGameplan, type GameplanDoc } from "./gameplan";

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, i) => same(value, right[i]));
  }
  if (!record(left) || !record(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
}

/** Reapply edits to a newer saved plan, keeping independently changed fields. */
export function reconcileGameplan(base: GameplanDoc, edits: GameplanDoc, saved: GameplanDoc) {
  const conflicts: string[] = [];
  function merge(before: unknown, edited: unknown, current: unknown, path: string): unknown {
    if (same(before, edited) || same(edited, current)) return current;
    if (same(before, current)) return edited;
    if (record(edited) && record(current) && (before == null || record(before))) {
      const original = before ?? {};
      return Object.fromEntries([...new Set([...Object.keys(original), ...Object.keys(edited), ...Object.keys(current)])]
        .map(key => [key, merge(original[key], edited[key], current[key], path ? `${path}.${key}` : key)]));
    }
    conflicts.push(path);
    return edited;
  }
  return { plan: readGameplan(merge(base, edits, saved, "")), conflicts };
}
