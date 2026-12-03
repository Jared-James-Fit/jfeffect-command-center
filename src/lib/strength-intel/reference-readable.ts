/**
 * Does a % set give the athlete a weight? One answer for every screen that
 * warns about a % that would show nothing: Program Check and plan quality
 * (the builder's `hasMax`), and Missing program data (program-gaps.ts). It is
 * the logger's own rule: computeRowLoad over their maxes and the strength
 * read's three numbers (strengthLoadInputs), so a warning is only ever about a
 * set the athlete would actually see without a weight.
 */
import { computeRowLoad, type ClientMaxRow } from "@/lib/pl-maxes";
import { isStrengthBasis, strengthLoadInputs, type LiftFamily, type StrengthRefs } from "./planning";

/** The bases a % can read: a max on file, or the strength read. */
export const MAX_FILE_BASES = new Set(["training_max", "1rm"]);

/**
 * True when the % reads a number, false when it reads nothing, null when it
 * can't be judged yet: a basis that needs the strength read before it's in,
 * so nothing is flagged while it loads.
 */
export function pctReferenceReadable(o: {
  basis: string | null | undefined;
  exerciseName: string | null | undefined;
  exerciseId?: string | null;
  family: LiftFamily | null;
  ownCompetition: boolean;
  maxesIndex: Map<string, ClientMaxRow>;
  refs: StrengthRefs | null | undefined;
}): boolean | null {
  const basis = String(o.basis ?? "");
  if (!MAX_FILE_BASES.has(basis) && !isStrengthBasis(basis)) return true;
  if (isStrengthBasis(basis) && !o.refs) return null;
  const inputs = strengthLoadInputs(o.refs ?? null, basis, o.family, o.exerciseId ?? null);
  const out = computeRowLoad({
    exerciseName: o.exerciseName,
    basis,
    percentage: 100,
    manualLoadKg: null,
    manualLoadLb: null,
    unit: "kg",
    maxesIndex: o.maxesIndex,
    family: o.family,
    ownCompetition: o.ownCompetition,
    loggedE1rmKg: inputs.loggedE1rmKg,
    compPrKg: inputs.compPrKg,
    variationE1rmKg: inputs.variationE1rmKg,
  });
  return out.status !== "no-max";
}

const blank = (v: unknown) => v == null || String(v).trim() === "";
/** No RPE and no RIR: nothing for the athlete to go by when the % shows no weight. */
export const noEffortTarget = (r: { rpe?: unknown; rir?: unknown }) => blank(r?.rpe) && blank(r?.rir);

/**
 * Why a % set shows the athlete nothing, in the coach's words, or null.
 * A % of a 1RM or training max nobody entered is always worth saying (the
 * coach chose a fixed reference); a % of the strength read only when the set
 * has no RPE or RIR either, since the RPE is the fallback the logger shows.
 */
export function pctShowsNothingWhy(basis: string | null | undefined, readable: boolean | null, row: { rpe?: unknown; rir?: unknown }): string | null {
  const b = String(basis ?? "");
  if (readable !== false) return null;
  if (b === "1rm") return "no 1RM on file";
  if (b === "training_max") return "no training max on file";
  if (!noEffortTarget(row)) return null;
  if (b === "comp_pr") return "no competition result on file, and no RPE to go by";
  if (b === "var_e1rm") return "no history of its own to plan from yet, and no RPE to go by";
  if (b === "est_1rm") return "no estimated max to plan from yet, and no RPE to go by";
  return null;
}
