/**
 * Food pasted into the food log (Smart Import, Dec 12 2026): what someone ate,
 * or a day of a plan, from notes, a message or an AI. Read on the phone with
 * the nutrition studio's own reader: meals split at their headers
 * ("Breakfast", "Meal 2", "Post-workout"), each line matched to their own
 * foods first, then the staples and the cookbook's, and worked out from its
 * amount. A meal that writes its own macros keeps them as written. A line
 * that can't be read is never guessed: the meal waits for it to be dropped or
 * for its macros to be typed. Pure.
 */
import { MEAL_HEADER } from "@/lib/nutrition-targets/meal-plan-structure";
import { readMacroLine } from "@/lib/nutrition-targets/macro-line";
import { foodLineValues } from "@/lib/nutrition-targets/food-values";
import { itemMacros, kcalOf, readItemLine, type Macros } from "@/lib/nutrition-studio/model";
import type { StudioFood } from "@/lib/nutrition-studio/foods";

export type PasteLine = {
  text: string;
  /** The food it was read as, or null when it couldn't be (or needs nothing: "salt", "water"). */
  food: string | null;
  /** Its macros; zero for a free line; null when it couldn't be read. */
  macros: Macros | null;
};
export type PasteMeal = { title: string; lines: PasteLine[]; written: Macros | null };

const ZERO: Macros = { kcal: 0, protein: 0, carbs: 0, fat: 0 };
const add = (a: Macros, b: Macros): Macros => ({ kcal: a.kcal + b.kcal, protein: a.protein + b.protein, carbs: a.carbs + b.carbs, fat: a.fat + b.fat });
const KCAL_LINE = /^(?:~|about\s+|approx\.?\s+)?(\d{2,4})\s*(?:k?cals?|kcal|calories)\b\.?$/i;

function readLine(text: string, foods: StudioFood[], customs: StudioFood[]): PasteLine {
  const item = readItemLine(text, customs);
  if (item.foodId) {
    const food = foods.find((f) => f.id === item.foodId) ?? null;
    const macros = food ? itemMacros(food, item.qty, item.unit) : null;
    if (food && macros) return { text, food: food.name, macros };
  }
  const v = foodLineValues(text);
  if (v === "free") return { text, food: null, macros: ZERO };
  return { text, food: null, macros: v ? { kcal: v.kcal, protein: v.protein, carbs: v.carbs, fat: v.fat } : null };
}

/** The meals in what was pasted: at their headers, or one meal when there are none. */
export function readPastedFood(raw: string, foods: StudioFood[], customs: StudioFood[] = []): PasteMeal[] {
  const meals: PasteMeal[] = [];
  let meal: PasteMeal | null = null;
  let kcal: number | null = null;
  const close = () => {
    if (meal && kcal != null && meal.written) meal.written = { ...meal.written, kcal };
    kcal = null;
  };
  for (const r of raw.replace(/\r\n?/g, "\n").split("\n")) {
    const line = r.replace(/^[-*•·]\s*/, "").trim();
    if (!line) continue;
    const header = line.match(MEAL_HEADER);
    if (header) {
      close();
      const base = header[1].replace(/\b\w/g, (c) => c.toUpperCase());
      const rest = (header[3] ?? "").replace(/^[:–—-]\s*/, "").trim();
      meal = { title: (rest ? `${base} · ${rest}` : base).slice(0, 120), lines: [], written: null };
      meals.push(meal);
      continue;
    }
    if (!meal) {
      meal = { title: "", lines: [], written: null };
      meals.push(meal);
    }
    const k = line.match(KCAL_LINE);
    if (k) {
      kcal = Number(k[1]);
      continue;
    }
    const m = readMacroLine(line);
    if (m && m.protein != null && m.carbs != null && m.fat != null) {
      meal.written = { protein: m.protein, carbs: m.carbs, fat: m.fat, kcal: kcalOf({ protein: m.protein, carbs: m.carbs, fat: m.fat }) };
      continue;
    }
    meal.lines.push(readLine(line, foods, customs));
  }
  close();
  const out = meals.filter((x) => x.lines.length || x.written);
  // a meal with no header is named by what's in it
  for (const x of out) if (!x.title) x.title = mealName(x);
  return out;
}

function mealName(m: PasteMeal): string {
  const names = m.lines.map((l) => l.food ?? l.text.replace(/^[\d.,/½¼¾\s]+(?:g|kg|ml|oz|lb|tbsp|tsp|cups?|scoops?|slices?)?\b\.?\s*/i, "")).filter(Boolean);
  const name = names.slice(0, 3).join(", ");
  return (name || "Pasted meal").slice(0, 120);
}

/**
 * A meal's macros to log: typed ones win, then the meal's own written ones,
 * then its lines added up (the dropped ones left out). Null while a line
 * that's kept can't be read.
 */
export function pasteMealMacros(m: PasteMeal, dropped: ReadonlySet<number> = new Set(), typed: Macros | null = null): Macros | null {
  if (typed) return typed;
  if (m.written) return m.written;
  let sum = ZERO;
  for (const [i, l] of m.lines.entries()) {
    if (dropped.has(i)) continue;
    if (!l.macros) return null;
    sum = add(sum, l.macros);
  }
  return sum;
}

/** What's kept of a meal, as the log's own words (the entry's raw text, 500 characters). */
export function pasteMealText(m: PasteMeal, dropped: ReadonlySet<number> = new Set()): string {
  return m.lines
    .filter((_, i) => !dropped.has(i))
    .map((l) => l.text)
    .join("\n")
    .slice(0, 500);
}
