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
  if (line.selectedWeights?.[key] != null) {
    line.selectedWeights = { ...line.selectedWeights };
    delete line.selectedWeights[key];
  }
  return { ...plan, attempts: { ...plan.attempts, [lift]: line } };
}

export function selectedWorksheetWeight(line: AttemptLine | undefined, key: AttemptKey) {
  return line?.selectedWeights?.[key] ?? line?.[key] ?? null;
}

export function selectedWorksheetColumn(line: AttemptLine | undefined, key: AttemptKey) {
  const kg = selectedWorksheetWeight(line, key);
  const options = worksheetOptions(line, key);
  return kg == null ? -1 : options[1] === kg ? 1 : options.indexOf(kg);
}

/** Presentation-only neighbours: never part of a plan or a total until accepted. */
export function worksheetCells(line: AttemptLine | undefined, key: AttemptKey, step: number, openerFloor = 0) {
  const raw = worksheetOptions(line, key);
  const middle = raw[1];
  const ceiling = Math.max(0, ...WORKSHEET_ATTEMPTS.flatMap(k => worksheetOptions(line, k)).filter((x): x is number => x != null));
  const index = WORKSHEET_ATTEMPTS.indexOf(key);
  const priorKey = WORKSHEET_ATTEMPTS[index - 1];
  const priors = priorKey ? worksheetOptions(line, priorKey).filter((x): x is number => x != null) : [openerFloor];
  return raw.map((kg, column) => {
    if (kg != null) return { kg, suggested: false };
    const neighbour = middle != null && column !== 1 && step > 0 ? middle + (column === 0 ? -step : step) : null;
    const legal = neighbour != null && neighbour > 0 && neighbour <= ceiling && Math.abs(neighbour / step - Math.round(neighbour / step)) < 0.0001
      && priors.some(prior => neighbour >= prior + step) && !raw.includes(neighbour)
      && !line?.dismissedSuggestions?.includes(`${key}:${column}`);
    return { kg: legal ? neighbour : null, suggested: legal };
  });
}

export function selectWorksheetWeight(plan: GameplanDoc, lift: Lift, key: AttemptKey, kg: number, step: number, previous?: { kg: number; result: "good" | "no_lift" | "pending" }) {
  const line = plan.attempts[lift];
  if (!line || step <= 0 || !worksheetOptions(line, key).includes(kg) || kg <= 0 || Math.abs(kg / step - Math.round(kg / step)) > 0.0001) return plan;
  const priorKey = WORKSHEET_ATTEMPTS[WORKSHEET_ATTEMPTS.indexOf(key) - 1];
  const prior = previous?.kg ?? (priorKey ? selectedWorksheetWeight(line, priorKey) : 0);
  if (prior == null || previous?.result === "pending" || kg < prior + (previous?.result === "no_lift" ? 0 : step)) return plan;
  return { ...plan, attempts: { ...plan.attempts, [lift]: { ...line, selectedWeights: { ...line.selectedWeights, [key]: kg } } } };
}

export function dismissWorksheetSuggestion(plan: GameplanDoc, lift: Lift, key: AttemptKey, column: number) {
  const line = plan.attempts[lift];
  return line ? { ...plan, attempts: { ...plan.attempts, [lift]: { ...line, dismissedSuggestions: [...new Set([...(line.dismissedSuggestions ?? []), `${key}:${column}`])] } } } : plan;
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