/**
 * The coach's program builder (Dec 10 2026): a program built from the coach's
 * own spec, with no AI. Program Intelligence is the admin's; a coach answers a
 * few questions instead (which of squat, bench and deadlift each day, how many
 * variations and accessories, how the blocks run), gets a program built from
 * the exercise library, swaps any exercise per block, and creates it.
 *
 * Pure and deterministic: the same answers and library give the same program.
 * The page builds the plan (exercise picks) here, the coach swaps, and the
 * server turns the final plan into prescriptions with `planToBuiltProgram`, so
 * sets, reps and RPE are never taken from the browser.
 */
import { classifyExercise, swapScore, type MovementPattern } from "@/lib/exercise-classifier";
import { resolveMovementFamily } from "@/lib/exercise-family";
import type { BuiltExercise, BuiltProgram } from "@/lib/program-intel/generator-schemas";

export const LIFTS = ["squat", "bench", "deadlift"] as const;
export type Lift = (typeof LIFTS)[number];
export const LIFT_LABEL: Record<Lift, string> = { squat: "Squat", bench: "Bench", deadlift: "Deadlift" };

export const BLOCK_FOCUSES = ["hypertrophy", "strength", "peak"] as const;
export type BlockFocus = (typeof BLOCK_FOCUSES)[number];
export const FOCUS_LABEL: Record<BlockFocus, string> = { hypertrophy: "Volume", strength: "Strength", peak: "Peak" };

export const LIMITS = { days: [2, 6], blocks: 4, weeks: [1, 8], variations: 3, accessories: 6 } as const;

export type DaySpec = { lifts: Lift[]; variations: number; accessories: number };
export type BlockSpec = { name: string; weeks: number; focus: BlockFocus; deloadLastWeek: boolean };
export type CoachBuilderSetup = { programName: string; blocks: BlockSpec[]; days: DaySpec[] };

export type Role = "Competition" | "Variation" | "Accessory";
/** One exercise's week-1 prescription. `edited`: the coach changed it from the optimal one. */
export type ExerciseRx = { sets: number; reps: string; rpe: number | null; rir: string | null; edited: boolean };
export type PlanExercise = { exerciseId: string | null; name: string; role: Role; lift: Lift | null; rx?: ExerciseRx };
export type PlanDay = { title: string; exercises: PlanExercise[] };
export type PlanBlock = BlockSpec & { days: PlanDay[] };
export type CoachPlan = { programName: string; blocks: PlanBlock[] };

/** What the builder reads from an exercise-library row. */
export type LibraryExercise = {
  id: string;
  name: string;
  category?: string | null;
  muscle_group?: string | null;
  equipment?: string | null;
  is_competition_lift?: boolean | null;
  competition_lift_type?: string | null;
  movement_family?: string | null;
};

/** A sensible week for the number of days: every lift at least once, squat and bench more often. */
export function defaultDays(count: number): DaySpec[] {
  const layouts: Record<number, Lift[][]> = {
    2: [["squat", "bench"], ["deadlift", "bench"]],
    3: [["squat", "bench"], ["deadlift", "bench"], ["squat", "bench"]],
    4: [["squat", "bench"], ["deadlift"], ["bench", "squat"], ["deadlift", "bench"]],
    5: [["squat", "bench"], ["deadlift"], ["bench"], ["squat"], ["deadlift", "bench"]],
    6: [["squat", "bench"], ["deadlift"], ["bench"], ["squat", "bench"], ["deadlift"], ["bench"]],
  };
  const n = Math.min(LIMITS.days[1], Math.max(LIMITS.days[0], Math.round(count)));
  return layouts[n].map((lifts) => ({ lifts: [...lifts], variations: 1, accessories: lifts.length > 1 ? 3 : 4 }));
}

export function defaultSetup(): CoachBuilderSetup {
  return {
    programName: "",
    blocks: [{ name: "Volume", weeks: 4, focus: "hypertrophy", deloadLastWeek: true }],
    days: defaultDays(3),
  };
}

const clean = (s: string | null | undefined) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The answers kept within what the builder (and the program tables) can hold. */
export function normalizeSetup(s: CoachBuilderSetup): CoachBuilderSetup {
  const clamp = (n: unknown, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number(n) || 0)));
  const days = s.days.slice(0, LIMITS.days[1]).map((d) => ({
    lifts: LIFTS.filter((l) => d.lifts.includes(l)),
    variations: clamp(d.variations, 0, LIMITS.variations),
    accessories: clamp(d.accessories, 0, LIMITS.accessories),
  }));
  const blocks = s.blocks.slice(0, LIMITS.blocks).map((b, i) => ({
    name: String(b.name ?? "").trim().slice(0, 60) || `Block ${i + 1}`,
    weeks: clamp(b.weeks, LIMITS.weeks[0], LIMITS.weeks[1]),
    focus: (BLOCK_FOCUSES as readonly string[]).includes(b.focus) ? b.focus : "hypertrophy",
    deloadLastWeek: !!b.deloadLastWeek,
  }));
  return { programName: String(s.programName ?? "").trim().slice(0, 80), blocks, days };
}

/** Problems that stop a build, in the coach's words. Empty when it can be built. */
export function setupProblems(s: CoachBuilderSetup): string[] {
  const out: string[] = [];
  if (s.days.length < LIMITS.days[0] || s.days.length > LIMITS.days[1]) out.push(`Pick ${LIMITS.days[0]} to ${LIMITS.days[1]} training days.`);
  if (!s.blocks.length) out.push("Add at least one block.");
  s.days.forEach((d, i) => {
    const n = d.lifts.length + d.variations + d.accessories;
    if (!n) out.push(`Day ${i + 1} has nothing in it.`);
    if (n > 12) out.push(`Day ${i + 1} has ${n} exercises; 12 is the most a day holds.`);
  });
  return out;
}

// ---------------------------------------------------------------- picking

const VARIATIONS: Record<Lift, string[]> = {
  squat: ["Pause Squat", "Paused Squat", "Tempo Squat", "High Bar Squat", "Front Squat", "Safety Bar Squat", "Pin Squat", "Box Squat"],
  bench: ["Close Grip Bench Press", "Paused Bench Press", "Pause Bench Press", "Larsen Press", "Spoto Press", "Incline Bench Press", "Feet Up Bench Press", "Pin Press"],
  deadlift: ["Paused Deadlift", "Pause Deadlift", "Deficit Deadlift", "Romanian Deadlift", "Block Pull", "Stiff Leg Deadlift", "Snatch Grip Deadlift"],
};

const COMPETITION_NAMES: Record<Lift, string[]> = {
  squat: ["Competition Squat", "Back Squat", "Barbell Back Squat", "Low Bar Squat", "Squat"],
  bench: ["Competition Bench Press", "Competition Bench", "Bench Press", "Barbell Bench Press"],
  deadlift: ["Competition Deadlift", "Deadlift", "Conventional Deadlift", "Sumo Deadlift", "Barbell Deadlift"],
};

/** Accessory patterns that support each lift, in the order a coach would add them. */
const SUPPORT: Record<Lift, MovementPattern[]> = {
  squat: ["knee_flexion", "lunge", "knee_extension", "core_anti_extension", "calf_raise"],
  bench: ["horizontal_pull", "elbow_extension", "lateral_raise", "rear_delt", "chest_fly"],
  deadlift: ["vertical_pull", "hip_thrust", "back_extension", "core_flexion", "elbow_flexion"],
};
const GENERAL: MovementPattern[] = ["horizontal_pull", "vertical_pull", "knee_flexion", "elbow_flexion", "elbow_extension", "lateral_raise", "rear_delt", "core_anti_extension", "calf_raise"];

const COMMON: Partial<Record<MovementPattern, string[]>> = {
  knee_flexion: ["Seated Leg Curl", "Lying Leg Curl", "Leg Curl"],
  knee_extension: ["Leg Extension"],
  lunge: ["Bulgarian Split Squat", "Walking Lunge", "Reverse Lunge", "Split Squat"],
  horizontal_pull: ["Chest Supported Row", "Seated Cable Row", "Barbell Row", "Dumbbell Row", "Single Arm Dumbbell Row"],
  vertical_pull: ["Lat Pulldown", "Pull Up", "Chin Up", "Wide Grip Lat Pulldown"],
  elbow_extension: ["Tricep Pushdown", "Cable Tricep Pushdown", "Rope Pushdown", "Overhead Tricep Extension", "Skull Crusher"],
  elbow_flexion: ["Dumbbell Curl", "Hammer Curl", "Barbell Curl", "Cable Curl"],
  lateral_raise: ["Dumbbell Lateral Raise", "Cable Lateral Raise", "Lateral Raise"],
  rear_delt: ["Face Pull", "Reverse Pec Deck", "Rear Delt Fly"],
  hip_thrust: ["Barbell Hip Thrust", "Hip Thrust", "Glute Bridge"],
  back_extension: ["Back Extension", "45 Degree Back Extension", "Hyperextension"],
  core_anti_extension: ["Plank", "Ab Wheel Rollout", "Dead Bug"],
  core_flexion: ["Hanging Leg Raise", "Cable Crunch", "Decline Sit Up"],
  calf_raise: ["Standing Calf Raise", "Seated Calf Raise"],
  chest_fly: ["Cable Fly", "Pec Deck", "Dumbbell Fly"],
};

/** The library read once for building: each exercise's family and movement pattern. */
export type LibraryIndex = {
  all: LibraryExercise[];
  byId: Map<string, LibraryExercise>;
  family: Map<string, "squat" | "bench" | "deadlift" | "accessory">;
  profile: Map<string, ReturnType<typeof classifyExercise>>;
};

export function indexLibrary(library: readonly LibraryExercise[]): LibraryIndex {
  const all = library.filter((e) => e?.id && e?.name);
  const family = new Map<string, "squat" | "bench" | "deadlift" | "accessory">();
  const profile = new Map<string, ReturnType<typeof classifyExercise>>();
  for (const e of all) {
    family.set(e.id, resolveMovementFamily(e as any));
    profile.set(e.id, classifyExercise(e.name, e.category ?? null));
  }
  return { all, byId: new Map(all.map((e) => [e.id, e])), family, profile };
}

function byPreference(names: string[], pool: LibraryExercise[]): LibraryExercise[] {
  const rank = (e: LibraryExercise) => {
    const n = clean(e.name);
    const exact = names.findIndex((p) => clean(p) === n || `barbell ${clean(p)}` === n);
    if (exact >= 0) return exact;
    const near = names.findIndex((p) => n.includes(clean(p)));
    return near >= 0 ? 100 + near : 1000 + n.length;
  };
  return [...pool].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

function competitionFor(ix: LibraryIndex, lift: Lift): LibraryExercise | null {
  const comp = ix.all.filter((e) => e.is_competition_lift && String(e.competition_lift_type ?? "").toLowerCase() === lift);
  const pool = comp.length ? comp : ix.all.filter((e) => ix.family.get(e.id) === lift && COMPETITION_NAMES[lift].some((p) => clean(p) === clean(e.name)));
  return byPreference(COMPETITION_NAMES[lift], pool)[0] ?? null;
}

function variationsFor(ix: LibraryIndex, lift: Lift): LibraryExercise[] {
  const named = ix.all.filter((e) => !e.is_competition_lift && VARIATIONS[lift].some((p) => clean(p) === clean(e.name) || `barbell ${clean(p)}` === clean(e.name)));
  const pool = named.length ? named : ix.all.filter((e) => !e.is_competition_lift && ix.family.get(e.id) === lift);
  return byPreference(VARIATIONS[lift], pool);
}

function accessoriesFor(ix: LibraryIndex, pattern: MovementPattern): LibraryExercise[] {
  const pool = ix.all.filter((e) => {
    const p = ix.profile.get(e.id);
    return !!p?.matched && p.pattern === pattern && !e.is_competition_lift && ix.family.get(e.id) === "accessory";
  });
  return byPreference(COMMON[pattern] ?? [], pool).slice(0, 40);
}

const asPlan = (e: LibraryExercise | null, role: Role, lift: Lift | null, fallback: string): PlanExercise =>
  e ? { exerciseId: e.id, name: e.name, role, lift } : { exerciseId: null, name: fallback, role, lift };

function dayTitle(d: DaySpec): string {
  return d.lifts.length ? d.lifts.map((l) => LIFT_LABEL[l]).join(" + ") : "Accessories";
}

/**
 * The program's exercises from the coach's answers. Each day: its competition
 * lifts, then variations (of that day's lifts, a different one each time the
 * lift comes round in the week, a new one each block), then accessories that
 * support the day's lifts without repeating an exercise in the week.
 */
export function buildPlan(rawSetup: CoachBuilderSetup, library: readonly LibraryExercise[] | LibraryIndex): CoachPlan {
  const setup = normalizeSetup(rawSetup);
  const ix = "byId" in library ? library : indexLibrary(library);
  const comp = Object.fromEntries(LIFTS.map((l) => [l, competitionFor(ix, l)])) as Record<Lift, LibraryExercise | null>;
  const variationPool = Object.fromEntries(LIFTS.map((l) => [l, variationsFor(ix, l)])) as Record<Lift, LibraryExercise[]>;
  const accessoryPool = new Map<MovementPattern, LibraryExercise[]>();
  const poolFor = (p: MovementPattern) => {
    if (!accessoryPool.has(p)) accessoryPool.set(p, accessoriesFor(ix, p));
    return accessoryPool.get(p)!;
  };

  // accessories are the same every block (continuity); variations move on each block
  const accessoryWeek: PlanExercise[][] = [];
  const usedThisWeek = new Set<string>();
  for (const d of setup.days) {
    const liftOrder: Lift[] = d.lifts.length ? d.lifts : [...LIFTS];
    const patterns: MovementPattern[] = [];
    const lists = liftOrder.map((l) => SUPPORT[l]);
    for (let i = 0; i < 5; i++) for (const list of lists) if (list[i] && !patterns.includes(list[i])) patterns.push(list[i]);
    for (const p of GENERAL) if (!patterns.includes(p)) patterns.push(p);
    const picks: PlanExercise[] = [];
    for (const p of patterns) {
      if (picks.length >= d.accessories) break;
      const pool = poolFor(p);
      const choice = pool.find((e) => !usedThisWeek.has(e.id)) ?? pool[0];
      if (!choice || picks.some((x) => x.exerciseId === choice.id)) continue;
      usedThisWeek.add(choice.id);
      picks.push(asPlan(choice, "Accessory", null, choice.name));
    }
    accessoryWeek.push(picks);
  }

  const blocks: PlanBlock[] = setup.blocks.map((b, bi) => {
    const turn: Record<Lift, number> = { squat: 0, bench: 0, deadlift: 0 };
    const days: PlanDay[] = setup.days.map((d, di) => {
      const exercises: PlanExercise[] = d.lifts.map((l) => asPlan(comp[l], "Competition", l, `Competition ${LIFT_LABEL[l]}`));
      // variations follow the day's lifts, the last-listed first (squat day: a bench variation after)
      const order: Lift[] = d.lifts.length ? [...d.lifts].reverse() : [...LIFTS];
      for (let k = 0; k < d.variations; k++) {
        const lift = order[k % order.length];
        const pool = variationPool[lift];
        const pick = pool.length ? pool[(bi + turn[lift]++) % pool.length] : null;
        if (pick && exercises.some((x) => x.exerciseId === pick.id)) continue;
        exercises.push(asPlan(pick, "Variation", lift, `${LIFT_LABEL[lift]} variation`));
      }
      exercises.push(...accessoryWeek[di].map((x) => ({ ...x })));
      return { title: dayTitle(d), exercises: exercises.slice(0, 12) };
    });
    return { ...b, days };
  });
  return { programName: setup.programName, blocks };
}

/**
 * Swap one exercise: in this block only, or in the same slot (that day, that
 * place, same role and lift) of every block. Other days keep theirs, so
 * swapping Monday's squat never changes Thursday's.
 */
export function swapInPlan(
  plan: CoachPlan,
  at: { block: number; day: number; index: number },
  to: { exerciseId: string; name: string },
  scope: "block" | "all",
): CoachPlan {
  const from = plan.blocks[at.block]?.days[at.day]?.exercises[at.index];
  if (!from) return plan;
  return {
    ...plan,
    blocks: plan.blocks.map((b, bi) => {
      if (scope === "block" && bi !== at.block) return b;
      return {
        ...b,
        days: b.days.map((d, di) => ({
          ...d,
          exercises: d.exercises.map((e, ei) => {
            const same = di === at.day && ei === at.index && (bi === at.block || (scope === "all" && e.role === from.role && e.lift === from.lift));
            return same ? { ...e, exerciseId: to.exerciseId, name: to.name } : e;
          }),
        })),
      };
    }),
  };
}

/**
 * Good replacements for one exercise, best first: the same lift's family for a
 * competition lift or variation, else the closest muscles and movement
 * (swapScore). The page adds a search over the whole library.
 */
export function swapOptions(ix: LibraryIndex, ex: PlanExercise, limit = 24): LibraryExercise[] {
  if (ex.role !== "Accessory" && ex.lift) {
    const fam = ix.all.filter((e) => ix.family.get(e.id) === ex.lift && e.id !== ex.exerciseId);
    const comp = fam.filter((e) => e.is_competition_lift);
    const rest = byPreference([...VARIATIONS[ex.lift], ...COMPETITION_NAMES[ex.lift]], fam.filter((e) => !e.is_competition_lift));
    return (ex.role === "Competition" ? [...comp, ...rest] : [...rest, ...comp]).slice(0, limit);
  }
  const src = ex.exerciseId ? ix.profile.get(ex.exerciseId) : classifyExercise(ex.name);
  if (!src) return [];
  const meta = (p: ReturnType<typeof classifyExercise>) => ({ pattern: p.pattern, primary: p.primary, secondary: p.secondary });
  return ix.all
    .filter((e) => e.id !== ex.exerciseId && ix.family.get(e.id) === "accessory" && ix.profile.get(e.id)?.matched)
    .map((e) => ({ e, s: swapScore(meta(src), meta(ix.profile.get(e.id)!)) }))
    .filter((x) => x.s >= 40)
    .sort((a, b) => b.s - a.s || a.e.name.length - b.e.name.length || a.e.name.localeCompare(b.e.name))
    .slice(0, limit)
    .map((x) => x.e);
}

// ---------------------------------------------------------------- prescriptions

/**
 * What the client's account says that changes a prescription: Goals & Setup
 * (experience, goal, session length, injuries), their age, a meet coming up,
 * and pain they've reported lately. Every field can be missing.
 */
export type AthleteProfile = {
  firstName: string | null;
  level: "beginner" | "intermediate" | "advanced" | null;
  goal: "strength" | "muscle" | "both" | "general" | null;
  goalWhy: string | null;
  age: number | null;
  sessionMinutes: number | null;
  daysPerWeek: number | null;
  weeksToMeet: number | null;
  meetName: string | null;
  painAreas: string[];
  injuries: string | null;
};

export const EMPTY_PROFILE: AthleteProfile = {
  firstName: null, level: null, goal: null, goalWhy: null, age: null, sessionMinutes: null, daysPerWeek: null, weeksToMeet: null, meetName: null, painAreas: [], injuries: null,
};

type Rx = { sets: number; reps: string; rpe?: [number, number]; rir?: string; rest: number };
const RX: Record<BlockFocus, Record<Role, Rx>> = {
  hypertrophy: {
    Competition: { sets: 4, reps: "6", rpe: [6.5, 8], rest: 180 },
    Variation: { sets: 3, reps: "8", rpe: [6.5, 8], rest: 150 },
    Accessory: { sets: 3, reps: "10-12", rir: "2", rest: 90 },
  },
  strength: {
    Competition: { sets: 4, reps: "4", rpe: [7, 8.5], rest: 210 },
    Variation: { sets: 3, reps: "5", rpe: [7, 8], rest: 180 },
    Accessory: { sets: 3, reps: "8-10", rir: "2", rest: 90 },
  },
  peak: {
    Competition: { sets: 3, reps: "2", rpe: [7.5, 9], rest: 240 },
    Variation: { sets: 2, reps: "3", rpe: [7, 8], rest: 180 },
    Accessory: { sets: 2, reps: "8-10", rir: "2", rest: 90 },
  },
};

const half = (n: number) => Math.round(n * 2) / 2;
const clampN = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Which lift a pain area loads most (knee: squat; low back / hip: deadlift, then squat; shoulder, elbow, wrist, chest: bench). */
const PAIN_LIFTS: Array<[RegExp, Lift[]]> = [
  [/knee|quad|patell/, ["squat"]],
  [/low(er)?_?back|lumbar|si_?joint|hip|glute|hamstring/, ["deadlift", "squat"]],
  [/shoulder|elbow|wrist|pec|chest|tricep/, ["bench"]],
];
export function painLifts(areas: readonly string[]): Set<Lift> {
  const out = new Set<Lift>();
  for (const a of areas) for (const [re, lifts] of PAIN_LIFTS) if (re.test(a.toLowerCase())) lifts.forEach((l) => out.add(l));
  return out;
}

/** Reps as the coach wrote them: "5", "8-10" (any dash), at most 30. Null when it isn't reps. */
export function cleanReps(raw: string): string | null {
  const t = String(raw ?? "").replace(/[–—]/g, "-").replace(/\s+/g, "");
  const m = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const a = Number(m[1]), b = m[2] ? Number(m[2]) : null;
  if (a < 1 || a > 30 || (b != null && (b <= a || b > 30))) return null;
  return b ? `${a}-${b}` : String(a);
}

const shiftReps = (reps: string, by: number) => reps.split("-").map((n) => String(Math.max(1, Number(n) + by))).join("-");

/**
 * The optimal week-1 prescription for one exercise for this client, with the
 * reasons. Starts from the block's focus and the exercise's role, then:
 * experience sets the effort and the main-lift volume, the goal moves
 * variation and accessory reps, age 40+ keeps the top end a little lower,
 * recent pain on the lift it loads eases it.
 */
export function smartRx(role: Role, focus: BlockFocus, lift: Lift | null, profile: AthleteProfile | null): ExerciseRx & { why: string[] } {
  const base = RX[focus][role];
  const p = profile ?? EMPTY_PROFILE;
  let sets = base.sets;
  let reps = base.reps;
  let rpe = base.rpe ? base.rpe[0] : null;
  let rir = base.rir ?? null;
  const why: string[] = [];
  if (p.level === "beginner") {
    if (rpe != null) rpe -= 0.5;
    if (role === "Competition" && focus !== "peak") { sets = Math.max(3, sets - 1); reps = shiftReps(reps, 1); }
    if (role === "Accessory") rir = "3";
    why.push("new to training: lower effort, crisp practice reps");
  } else if (p.level === "advanced") {
    if (role === "Competition" && focus !== "peak") sets += 1;
    if (rpe != null) rpe += 0.5;
    why.push("advanced: more main-lift volume, closer to the top end");
  }
  if (p.goal === "muscle" && focus !== "peak") {
    if (role === "Variation") reps = shiftReps(reps, 2);
    if (role === "Accessory") { sets += 1; reps = focus === "hypertrophy" ? "10-15" : "8-12"; }
    why.push("goal is muscle: more accessory volume, higher reps");
  } else if (p.goal === "strength" && role === "Variation" && focus === "hypertrophy") {
    reps = shiftReps(reps, -2);
    why.push("goal is strength: heavier variation work");
  }
  if (p.age != null && p.age >= 40) {
    if (rpe != null) rpe -= 0.5;
    why.push(`age ${p.age}: a little further from failure`);
  }
  if (lift && painLifts(p.painAreas).has(lift) && role !== "Accessory") {
    if (rpe != null) rpe -= 0.5;
    sets = Math.max(2, sets - 1);
    why.push(`recent ${p.painAreas.join(", ").replace(/_/g, " ")} pain: eased`);
  }
  return { sets: clampN(sets, 1, 10), reps, rpe: rpe == null ? null : clampN(half(rpe), 5, 9.5), rir, edited: false, why };
}

/** Roughly how long a day takes: each set's work plus its rest, and 10 minutes to warm up. */
export function dayMinutes(rows: Array<{ role: Role; sets: number }>, focus: BlockFocus): number {
  const secs = rows.reduce((n, r) => n + r.sets * (RX[focus][r.role].rest + 40), 0);
  return Math.round(secs / 60) + 10;
}

/**
 * Every exercise's optimal prescription for a day, fitted to the client's
 * session length: over it, accessory sets come off first, then variation sets,
 * never below 2 (main lifts are left alone).
 */
export function smartDay(exercises: readonly PlanExercise[], focus: BlockFocus, profile: AthleteProfile | null): Array<ExerciseRx & { why: string[] }> {
  const out = exercises.map((e) => smartRx(e.role, focus, e.lift, profile));
  const limit = profile?.sessionMinutes;
  if (!limit || limit < 20) return out;
  const time = () => dayMinutes(exercises.map((e, i) => ({ role: e.role, sets: out[i].sets })), focus);
  let trimmed = false;
  for (const role of ["Accessory", "Variation"] as Role[]) {
    for (let pass = 0; pass < 3 && time() > limit; pass++) {
      for (let i = out.length - 1; i >= 0 && time() > limit; i--) {
        if (exercises[i].role === role && out[i].sets > 2) { out[i] = { ...out[i], sets: out[i].sets - 1 }; trimmed = true; }
      }
    }
  }
  if (trimmed) out.forEach((r, i) => { if (exercises[i].role !== "Competition") r.why.push(`trimmed to fit ${limit}-minute sessions`); });
  return out;
}

/** Fill in the optimal prescription wherever the coach hasn't set one; theirs are kept. */
export function withSmartRx(plan: CoachPlan, profile: AthleteProfile | null, opts: { reset?: boolean } = {}): CoachPlan {
  return {
    ...plan,
    blocks: plan.blocks.map((b) => ({
      ...b,
      days: b.days.map((d) => {
        const smart = smartDay(d.exercises, b.focus, profile);
        return { ...d, exercises: d.exercises.map((e, i) => (e.rx?.edited && !opts.reset ? e : { ...e, rx: { sets: smart[i].sets, reps: smart[i].reps, rpe: smart[i].rpe, rir: smart[i].rir, edited: false } })) };
      }),
    })),
  };
}

/** The progression from a week-1 prescription: effort climbs to the focus's top end, a deload week drops volume and effort. */
export function progression(start: { sets: number; reps: string; rpe: number | null; rir: string | null }, role: Role, focus: BlockFocus, weeks: number, deloadLastWeek: boolean): Pick<BuiltExercise, "sets" | "reps" | "rpe" | "rir" | "rest_seconds" | "weeks"> {
  const rx = RX[focus][role];
  const deload = deloadLastWeek && weeks >= 3;
  const build = deload ? weeks - 1 : weeks;
  const ramp = rx.rpe ? rx.rpe[1] - rx.rpe[0] : 0;
  const top = start.rpe != null ? Math.min(focus === "peak" ? 9.5 : 9, Math.max(start.rpe, start.rpe + ramp)) : null;
  const rpeAt = (w: number) => (start.rpe != null && top != null ? start.rpe + (build > 1 ? ((top - start.rpe) * (w - 1)) / (build - 1) : 0) : null);
  const list: BuiltExercise["weeks"] = [];
  for (let w = 2; w <= weeks; w++) {
    if (deload && w === weeks) {
      list.push({ week: w, sets: Math.max(1, Math.ceil(start.sets * 0.6)), ...(start.rpe != null ? { rpe: String(half(Math.max(5, start.rpe - 0.5))) } : { rir: "3" }), notes: "Deload week: lighter, crisp reps." });
    } else if (start.rpe != null) {
      list.push({ week: w, rpe: String(half(rpeAt(w)!)) });
    } else if (w === build && build > 2 && start.rir != null && Number(start.rir) > 0) {
      list.push({ week: w, rir: String(Math.max(0, Number(start.rir) - 1)) });
    }
  }
  return {
    sets: start.sets,
    reps: start.reps,
    rpe: start.rpe != null ? String(start.rpe) : null,
    rir: start.rpe != null ? null : start.rir,
    rest_seconds: rx.rest,
    weeks: list,
  };
}

/** One exercise's prescription across its block with no client data: the block's focus and the exercise's role. */
export function prescribe(role: Role, focus: BlockFocus, weeks: number, deloadLastWeek: boolean): Pick<BuiltExercise, "sets" | "reps" | "rpe" | "rir" | "rest_seconds" | "weeks"> {
  return progression(smartRx(role, focus, null, null), role, focus, weeks, deloadLastWeek);
}

/** The final plan as a program the draft writer saves, with every prescription made here. */
export function planToBuiltProgram(plan: CoachPlan, fallbackName: string): BuiltProgram {
  const name = plan.programName.trim() || fallbackName;
  const blocks = plan.blocks.map((b) => ({
    name: b.name,
    objective: `${FOCUS_LABEL[b.focus]} block`,
    weeks: b.weeks,
    week_phases: [],
    deload_rule: b.deloadLastWeek && b.weeks >= 3 ? "Last week is a deload." : null,
    progression_rules: [],
    days: b.days.map((d, di) => ({
      day: di + 1,
      title: d.title,
      focus: null,
      exercises: d.exercises.map((e) => ({
        exercise_id: e.exerciseId,
        exercise_name: e.name,
        role: e.role === "Competition" ? "Primary" : e.role === "Variation" ? "Secondary" : "Accessory",
        station: null,
        superset: null,
        percentage: null,
        tempo: null,
        notes: null,
        progression: null,
        substitutions: [],
        ...(e.rx ? progression(e.rx, e.role, b.focus, b.weeks, b.deloadLastWeek) : prescribe(e.role, b.focus, b.weeks, b.deloadLastWeek)),
      })),
    })),
  }));
  return {
    program_name: name,
    summary: "Built with the coach's program builder.",
    blocks: blocks as any,
    progression: "",
    recovery: "",
    changes: [],
    watch: [],
  } as BuiltProgram;
}
