import type { AttemptLine, GameplanDoc } from "./gameplan";
import type { Lift } from "./types";

export const WORKSHEET_ATTEMPTS = ["opener", "second", "third"] as const;
export const WORKSHEET_OPTIONS = ["Lower", "Middle", "Top end"] as const;
export type AttemptKey = typeof WORKSHEET_ATTEMPTS[number];

/** Raw saved options, including equal endpoints and blanks; legality is a separate read. */
export function worksheetOptions(line: AttemptLine | undefined, key: AttemptKey) {
  return key === "opener" ? [line?.openerAlternative ?? null, line?.opener ?? null, line?.openerHigher ?? null]
    : [line?.[key === "second" ? "secondRange" : "thirdRange"]?.[0] ?? null,
      line?.[key] ?? null, line?.[key === "second" ? "secondRange" : "thirdRange"]?.[1] ?? null];
}

export function setWorksheetOption(plan: GameplanDoc, lift: Lift, key: AttemptKey, column: number, kg: number | null): GameplanDoc {
  const line: AttemptLine = { opener: null, second: null, third: null, status: "unconfirmed", source: "coach", ...plan.attempts[lift] };
  if (column === 1) line[key] = kg;
  else if (key === "opener") {
    if (column === 0) line.openerAlternative = kg;
    if (column === 2) line.openerHigher = kg;
  } else {
    const field = key === "second" ? "secondRange" : "thirdRange";
    const pair: [number | null, number | null] = [...(line[field] ?? [null, null])];
    if (column === 0) pair[0] = kg;
    if (column === 2) pair[1] = kg;
    line[field] = pair;
  }
  return { ...plan, attempts: { ...plan.attempts, [lift]: line } };
}

export function parseWorksheetWeight(text: string): number | null | undefined {
  if (!text.trim()) return null;
  const value = Number(text.trim().replace(",", "."));
  return Number.isFinite(value) && value >= 0 && value <= 600 ? value : undefined;
}

/** Paste edits only the addressed cells, never adjacent source notes or warm-ups. */
export function pasteWorksheet(plan: GameplanDoc, lift: Lift, row: number, column: number, text: string) {
  let next = plan;
  text.replace(/\r/g, "").replace(/\n$/, "").split("\n").slice(0, 3 - row).forEach((line, offset) => {
    const key = WORKSHEET_ATTEMPTS[row + offset];
    if (!key) return;
    line.split("\t").slice(0, 3 - column).forEach((cell, col) => {
      const value = parseWorksheetWeight(cell);
      if (value !== undefined) next = setWorksheetOption(next, lift, key, column + col, value);
    });
  });
  return next;
}