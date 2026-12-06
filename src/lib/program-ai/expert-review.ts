import { percentOf1RM } from "@/lib/analytics/e1rm";
import { isCompetitionMaxName, type LiftFamily } from "@/lib/workouts/load-reference";
import { type EngineCtx } from "./engine";
import { replySchema, type EditChange, type EditOp, type EditReply, type RxPatch } from "./ops";
import type { BlockSnap, DaySnap, ProgramSnapshot, RowSnap, WeekSnap } from "./types";
import type { ExpertReview } from "./expert-review-asks";

export { expertReviewFor } from "./expert-review-asks";

type Session = { b: BlockSnap; w: WeekSnap; d: DaySnap };
type RowEdit = { row: RowSnap; set: RxPatch };
const lifts: LiftFamily[] = ["squat", "bench", "deadlift"];
const protectedPhase = /deload|recovery|rehab|peak|taper|test|meet/i;

function rowUpdates(edits: RowEdit[]): EditOp[] {
  const groups = new Map<string, { rows: string[]; set: RxPatch }>();
  for (const { row, set } of edits) {
    const key = JSON.stringify(set);
    const group = groups.get(key) ?? { rows: [], set };
    group.rows.push(row.ref);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(({ rows, set }) => {
    const ops: EditOp[] = [];
    for (let i = 0; i < rows.length; i += 500) ops.push({ op: "update", rows: rows.slice(i, i + 500), set });
    return ops;
  });
}

/** Conservative local alternatives when a coach requests a specialist pass without an external model. */
export function privateExpertReview(mode: ExpertReview, snap: ProgramSnapshot, sessions: Session[], wholeBlocks: boolean, restricted: boolean, signals?: EngineCtx["signals"]): EditReply {
  const changes: EditChange[] = [];
  const add = (id: string, title: string, why: string, ops: EditOp[], evidence: string) => {
    if (ops.length) changes.push({ id, title, why, basis: "speculative", evidence: [evidence], ops });
  };
  const open = sessions.filter(({ b, d }) => !d.lock && !(b.end && b.end < snap.today) && !/^(completed|archived)$/i.test(b.status));
  const eligible = open.filter(({ b, w }) => !protectedPhase.test([w.phase, b.blockType, b.name, b.typeLine?.split(";")[0]].join(" ")));
  const rows = eligible.flatMap(({ d }) => d.rows).filter(r => {
    const signal = r.exerciseId ? signals?.get(r.exerciseId) : null;
    return r.exerciseId && r.ref && !r.structuredPrescription && !r.cardio && !r.notes?.trim() && !r.manualOverride &&
      r.loadKg == null && r.loadLb == null && !signal?.pain && signal?.decision !== "regress" &&
      !["duration", "time"].includes(r.measurementType) && !["conditioning", "warmup_mobility"].includes(r.timeProfile);
  });
  if (mode === "readability") {
    // The overview describes what's already written. A day/week request cannot rename its parent block.
    const blocks = wholeBlocks && snap.kind === "client" ? [...new Set(open.map(s => s.b))] : [];
    const blockOps: EditOp[] = [];
    for (const block of blocks) {
      const firstExercises = [...new Set(open.filter(s => s.b === block).map(s => s.d.rows.find(r => r.exerciseId && !r.cardio && r.timeProfile !== "warmup_mobility")?.name).filter((name): name is string => !!name))];
      if (!firstExercises.length) continue;
      // The effective type line carries the coach's custom purpose. Only use an explicitly selected type.
      const purpose = block.blockType ? /(?:^|; )purpose: ([^;]+)/.exec(block.typeLine ?? "")?.[1]?.trim() : null;
      const title = /^(?:untitled(?: block)?|block(?:\s+\d+)?|new block)$/i.test(block.name.trim());
      const focus = !block.trainingFocus?.trim() && purpose;
      if (title || focus) blockOps.push({ op: "update_block", blocks: [block.ref],
        ...(title ? { name: (firstExercises.length === 1 ? firstExercises[0] + " focus" : firstExercises.slice(0, 2).join(" & ")).slice(0, 100) } : {}),
        ...(focus ? { focus: focus.slice(0, 500) } : {}) });
    }
    add("block-overviews", "Clarify block overviews", "Use the opening lifts and the coach's selected block purpose to clarify what the athlete will train.", blockOps, "These blocks have a placeholder name or an empty objective.");
    const dayNames = new Map<string, string[]>();
    for (const { d } of open) {
      if (!/^(?:(?:workout|day|session)(?:\s+\d+)?|untitled(?: workout)?)?$/i.test((d.title?.trim() || d.subtitle?.trim() || ""))) continue;
      const first = d.rows.find(r => r.exerciseId && !r.cardio && r.timeProfile !== "warmup_mobility");
      if (!first) continue;
      const name = ("Day " + d.dayIndex + " · " + first.name).slice(0, 80);
      const group = dayNames.get(name) ?? [];
      group.push(d.ref);
      dayNames.set(name, group);
    }
    const dayOps: EditOp[] = [];
    for (const [name, days] of dayNames) {
      for (let i = 0; i < days.length; i += 300) dayOps.push({ op: "rename_day", days: days.slice(i, i + 300), name });
    }
    add("session-names", "Name workouts by their opening lift", "The workout list will show the opening exercise beside the day number.", dayOps, "The selected workouts use a default title.");
    const capRows = restricted ? [] : rows.filter(r => r.percentage != null && r.rpe);
    add("cap-cues", "Explain the effort cap", "Tell the athlete how to respond when a percentage feels too heavy.", rowUpdates(capRows.map(row => ({ row, set: { notes: "If a set exceeds the effort cap, reduce the weight on the next set." } }))), "These percentage prescriptions already include an RPE cap and have no coaching cue.");
  } else if (!restricted && mode === "powerlifting") {
    const percentages: RowEdit[] = [];
    const effort: RowEdit[] = [];
    for (const row of rows) {
      const lift = lifts.find(f => isCompetitionMaxName(row.name, f));
      const reps = Number(row.reps);
      if (!lift || !row.sets || !Number.isInteger(reps) || reps < 1 || reps > 8 || row.percentage != null || row.rir) continue;
      // An RPE chart estimates a percentage of an actual/estimated 1RM; a TM and a meet PR
      // are different bases. Only offer a % when the appropriate reference is plannable.
      if (row.rpe && snap.pctRefs?.est_1rm.includes(lift)) {
        const rpe = Number(row.rpe);
        if (!(rpe >= 6 && rpe <= 8.5)) continue;
        const fraction = percentOf1RM(reps, 10 - rpe);
        if (fraction) percentages.push({ row, set: { percentage: Math.floor(fraction * 100), percentage_of: "est_1rm" } });
      } else if (!row.rpe) {
        effort.push({ row, set: { rpe: "7" } });
      }
    }
    add("comp-pct", "Anchor main-lift loads to estimated maxes", "Translate the existing rep and RPE targets into estimated starting percentages. The prescribed RPE caps the load on the day.", rowUpdates(percentages), "Each selected competition lift has a plannable estimated max and a single numeric RPE.");
    add("comp-effort", "Give main lifts an effort target", "Try RPE 7 as a starting point and review the first logged exposure before progressing.", rowUpdates(effort), "These competition-lift rows specify sets and reps but have no loading or effort target.");
  } else if (!restricted && mode === "bodybuilding") {
    const accessories = rows.filter(r => /^accessory_(?:compound|isolation)$/.test(r.timeProfile) && r.sets && r.percentage == null &&
      /^(?:[6-9]|[12]\d|30)(?:\s*[-–]\s*(?:[6-9]|[12]\d|30))?$/.test(r.reps?.trim() ?? ""));
    const noEffort = accessories.filter(r => !r.rpe && !r.rir);
    add("accessory-rir", "Set accessory effort in reps in reserve", "Try finishing with two clean reps left. Review how the athlete performs across sets before increasing the load.", rowUpdates(noEffort.map(row => ({ row, set: { rir: "2" } }))), "These accessory sets have reps prescribed and no load or effort target.");
    const ranged = accessories.filter(r => (r.rpe || r.rir) && /[-–]/.test(r.reps ?? ""));
    add("rep-progression", "Explain when to increase the weight", "Give a lifter using a rep range a clear rule for their next session.", rowUpdates(ranged.map(row => ({ row, set: { notes: "When every set reaches the top of the rep range at the target effort, try the next weight increment." } }))), "These accessory rows already have a rep range and an effort target.");
  }
  if (changes.some(c => c.ops.length > 80)) return replySchema.parse({ intent: "question", answer: "Choose a smaller block or week to review these changes together." });
  const answer = changes.length ? "Review the suggested changes and select the ones that fit this block." :
    restricted && mode !== "readability" ? "Saved restrictions need coach judgment before changing these prescriptions." :
    "The saved prescriptions do not show a gap this review can address in the selected scope.";
  return replySchema.parse({ intent: changes.length ? "edit" : "question", answer, changes });
}
