/**
 * Internal continuation of a trained program. No model, prompts, or network calls.
 * Retains a known training split and progresses supported prescriptions from the
 * shared athlete-development signals. Never silently translates specialized rows.
 */
import { builtBlockSchema, strategySchema, type BuiltProgram, type BuiltExercise, type Strategy } from "./generator-schemas";
import type { GeneratorIntel } from "./intelligence";
import { blockStructure, type GenerationSetup, type SetupField } from "./recommend";
import type { RawRow } from "./types";
import { isTimedCardio } from "@/lib/timed-cardio";

const clean = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const fail = (s: string): never => { throw new Error(s + " Review the setup or use the manual program editor."); };
const unsupportedEdits = ["brain", "frequency", "volume", "intensity", "effort", "progression", "specificity", "replace", "priorities", "newCircumstances"] as const;

/** Fresh records win over removed or outdated restrictions in the submitted setup. */
export function continuationRestrictions(intel: GeneratorIntel, setup: GenerationSetup): string[] {
  return [...new Set([...intel.recommendation.setup.restrictions, ...setup.restrictions].map(s => s.trim()).filter(Boolean))];
}

export function historyDraft(intel: GeneratorIntel, setup: GenerationSetup, edited: SetupField[] = []): { program: BuiltProgram; strategy: Strategy; restrictions: string[]; setup: GenerationSetup; reviewItems: string[] } {
  const rec = intel.prevRec;
  if (!rec || !intel.prev || !intel.prev.coverage.loggedSets) return fail("No trained previous program is available for continuation.");
  if (setup.meetDate || setup.durationMode === "goal" || setup.brain !== intel.classification.auto || edited.some(k => (unsupportedEdits as readonly string[]).includes(k))) return fail("This continuation needs a new programming strategy rather than a repeatable training split.");
  if (setup.trainingDays.length && setup.trainingDays.length !== setup.daysPerWeek) return fail("The selected weekdays do not match training frequency.");
  const restrictions = continuationRestrictions(intel, setup);
  const restricted = restrictions.length > 0;
  const weeks = [...rec.weeks].sort((a,b) => (b.start_date ?? "").localeCompare(a.start_date ?? "") || b.week_index-a.week_index);
  const comparisons = new Map(intel.prev.days.map(d => [d.dayId,d]));
  const source = weeks.find(w => {
    if (!w.start_date || w.start_date > rec.today || /deload|taper|peak|test|recovery/i.test(w.phase ?? "")) return false;
    const days = rec.days.filter(d => d.week_id === w.id);
    return days.length === setup.daysPerWeek && days.filter(d => comparisons.get(d.id)?.status === "completed").length >= Math.ceil(days.length / 2);
  });
  if (!source) return fail("No sufficiently trained week matches the selected training frequency.");
  const sourceDays = rec.days.filter(d=>d.week_id===source.id).sort((a,b)=>a.day_index-b.day_index);
  const signals = new Map(intel.development.progression.filter(p=>p.exerciseId).map(p=>[p.exerciseId!,p]));
  const changed: BuiltProgram["changes"] = [];
  const seen = new Set<string>();
  const reviewItems = new Set<string>();
  const notesFor = (row: RawRow) => row.notes?.slice(0,500) ?? null;
  let retainedCardio = false;
  const separateCardio = setup.cardio?.source === "plan" && setup.cardio.origin !== "program_rows" && !!setup.cardio.trainingDay;
  const days = sourceDays.map((d,i)=>{
    const rows = rec.rows.filter(r=>r.day_id===d.id).sort((a,b)=>(a.sort_order??0)-(b.sort_order??0));
    const topSets = new Set<string>();
    const exercises = rows.flatMap<BuiltExercise>(row=>{
      const id = row.exercise_id;
      const meta = id ? intel.exercises.get(id) : null;
      const name = meta?.name ?? row.exercise_name_override ?? "";
      if (setup.excluded.some(r=>(r.id && r.id===id) || clean(r.name)===clean(name))) return [];
      if (!id || !meta) return fail("The previous prescription for "+name+" has no verified exercise.");
      const p = signals.get(id);
      if (p?.pain) {
        if (!restricted) return fail(name+" has a related pain report.");
        if (!seen.has(id)) {
          seen.add(id);
          changed.push({change:"Omit "+name,why:"A related pain report requires coach review before this exercise is reintroduced.",evidence:p.evidence??[],basis:"hypothesis"});
        }
        return [];
      }
      const specialized = row.manual_override || (row.percentage==null && (row.load_kg!=null || row.load_lb!=null)) || (row.intensity_techniques??[]).length || rec.setBlocks.some(b=>b.row_id===row.id);
      if (isTimedCardio(name) && !specialized && row.percentage==null && (row.measurement_type==null || row.measurement_type==="time" || row.measurement_type==="reps")) {
        const raw = row.reps_text?.trim() ?? "";
        const minutes = row.duration_seconds != null ? row.duration_seconds / 60 : /^\d+(?:\.\d+)?\s*(?:min(?:ute)?s?)?$/i.test(raw) ? Number.parseFloat(raw) : NaN;
        if (!Number.isInteger(minutes) || minutes<1 || minutes>120 || !row.sets || !Number.isInteger(row.sets) || row.sets<1 || row.sets>3) return fail("The previous timed cardio prescription for "+name+" needs a valid duration and set count.");
        // An independent cardio plan is already appended to lifting workouts. Keep a historical
        // row when that is the source of cardio instead, including its original coaching cues.
        const otherRows = rows.some(r=>r.id!==row.id && !isTimedCardio((r.exercise_id ? intel.exercises.get(r.exercise_id)?.name : null) ?? r.exercise_name_override) && !setup.excluded.some(x=>(x.id && x.id===r.exercise_id) || clean(x.name)===clean((r.exercise_id ? intel.exercises.get(r.exercise_id)?.name : null) ?? r.exercise_name_override)));
        const required = setup.required.some(r=>(r.id && r.id===id) || clean(r.name)===clean(name));
        if (separateCardio && otherRows && !required) {
          if (!seen.has(id)) {
            seen.add(id);
            changed.push({change:"Use existing cardio plan for "+name,why:"The separate training-day cardio plan is applied to workouts; avoid adding another cardio row.",evidence:[],basis:"fact"});
          }
          return [];
        }
        retainedCardio = true;
        if (!seen.has(id)) {
          seen.add(id);
          changed.push({change:"Retain "+name,why:"Keep the recorded timed cardio dose; do not apply strength progression to it.",evidence:[],basis:"fact"});
        }
        return [{exercise_id:id,exercise_name:name,role:row.purpose_label,sets:row.sets,reps:minutes+" min",rpe:null,rir:null,percentage:null,percentage_of:null,rest_seconds:0,tempo:null,progression:restricted ? "Hold duration and intensity until coach review." : "Maintain the previous cardio duration and intensity.",notes:notesFor(row),weeks:[],substitutions:[]}];
      }
      if (!row.reps_text || !row.sets || row.sets<1 || row.sets>15 || (row.measurement_type && row.measurement_type!=="reps") || isTimedCardio(name) || specialized) return fail("The previous prescription for "+name+" has specialized loading or tracking that cannot safely be carried forward automatically.");
      const backoff = row.notes?.trim().match(/^back[ -]?off\s*[—–:-]\s*(\d+(?:\.\d+)?)%\s+below$/i);
      const discount = backoff ? Number(backoff[1]) : NaN;
      const relative = !!backoff && topSets.has(id) && discount > 0 && discount <= 30 && row.percentage==null && !row.rpe && !row.rir;
      const missingTarget = !row.rpe && !row.rir && row.percentage==null && !relative;
      if (missingTarget) reviewItems.add(name+": confirm the previous prescription's missing effort or load target before assignment.");
      if (row.notes?.trim().toLowerCase()==="top set" && (row.rpe || row.rir || row.percentage!=null)) topSets.add(id);
      const action = p?.confidence==="moderate" && !missingTarget && !relative && (!restricted || p.decision==="regress") ? p.decision : "not_enough_data";
      // Keep the old load basis, rep range and effort. For repeated underperformance,
      // reduce one set where possible. Do not manufacture a new absolute load.
      const sets = action==="regress" ? Math.max(1,row.sets-1) : row.sets;
      const progression = missingTarget ? "Coach must specify an appropriate target before assignment." : relative ? "Use the prescribed percentage of the same-day top set; do not increase independently." : restricted ? "Hold load and effort; no progression until the coach reviews the restrictions and this prescription." : action==="progress"
        ? (p?.method ?? "Progress within the prescribed effort.")
        : action==="regress" ? "Start conservatively; rebuild only when the prescribed reps and effort are repeatable."
        : "Hold the prescription; progress only when the target reps and effort are consistently met.";
      if (!seen.has(id)) {
        seen.add(id);
        changed.push({change: (action==="regress" ? "Back off " : action==="progress" ? "Progress " : "Retain ")+name,why: p?.why ?? "No reliable recent progression signal; retain the previous prescription.",evidence:p?.evidence??[],basis:"hypothesis"});
      }
      const rawBasis = row.percentage_basis === "est_1rm" ? "e1rm" : row.percentage_basis;
      const basis = rawBasis === "training_max" || rawBasis === "e1rm" || rawBasis === "1rm" || rawBasis === "top_set" ? rawBasis : null;
      if (row.percentage!=null && basis==null) return fail(name+" uses an unsupported percentage basis.");
      return [{exercise_id:id, exercise_name:name,role:row.purpose_label,sets,reps:row.reps_text,rpe:row.rpe,rir:row.rir,percentage:relative ? 100-discount : row.percentage,percentage_of:relative ? "top_set" : basis,rest_seconds:row.rest_seconds,tempo:row.tempo,progression,notes:notesFor(row),weeks:[],substitutions:[]}];
    });
    if (!exercises.length) return fail("A training day would have no exercises after exclusions or pain-related removals.");
    return {day:i+1,title:d.title??"Training day "+(i+1),focus:d.focus,exercises};
  });
  for (const req of setup.required) if (!days.some(d=>d.exercises.some(e=>(req.id && e.exercise_id===req.id)||clean(e.exercise_name)===clean(req.name)))) return fail("Required exercise "+req.name+" is not in the previous split.");
  const plans = setup.blocks.length ? setup.blocks : blockStructure(setup.brain,setup.weeks,null);
  if (plans.reduce((n,b)=>n+b.weeks,0)!==setup.weeks) return fail("Block lengths do not match the requested program duration.");
  const lighter = changed.some(d=>d.change.startsWith("Back off ")) || (intel.ctx.previous?.sessionAdherencePct ?? 100)<75;
  const blocks = plans.map(b=>builtBlockSchema.parse({name:b.name,objective:b.objective,weeks:b.weeks,days:days.map(d=>({...d,exercises:d.exercises.map(e=>({...e,weeks:lighter && b.weeks>=4 && !isTimedCardio(e.exercise_name) ? [{week:b.weeks,sets:Math.max(1,Math.floor(e.sets*0.75)),notes:"Lighter week; keep effort comfortably below failure."}]:[]}))})),week_phases:lighter && b.weeks>=4 ? [{week:b.weeks,phase:"Lighter week"}]:[],progression_rules:[restricted ? "Hold progression until coach review of all restrictions and prescriptions." : "Progress reps or load only when the prescribed effort and reps are consistently met."],deload_rule:"Review fatigue and performance before increasing workload; reduce workload when recovery requires it."}));
  const program: BuiltProgram = {program_name:"Next training cycle",summary:"Continuation of the previous trained split. Review exercise-specific changes and goal alignment before assignment.",blocks,progression:restricted ? "No automatic progression: the coach must check all restrictions and adjust the draft before assignment." : "Use the existing rep and effort prescriptions with evidence-based progression and conservative back-offs.",recovery:"Review recovery and workload before advancing each block.",changes:changed,watch:[...reviewItems,...(restricted ? ["Restrictions require manual review of every retained prescription before assignment; omitted pain-related exercises need a suitable replacement if appropriate."] : []),"Check current goal alignment, workload, and any coach instructions before assignment.","Review exercises marked for reconsideration rather than replacing them without evidence."]};
  const strategy = strategySchema.parse({program_name:program.program_name,athlete_read:program.summary,previous_program:{intent:"Continue the trained program",outcome:intel.prevLabel},keep:[],change:[],prioritize:[],reduce:[],progression:{model:program.progression,expected:"Progress at the prescribed effort.",fatigue:program.recovery,success_criteria:[]},structure:{weeks:setup.weeks,days_per_week:setup.daysPerWeek,session_minutes:setup.sessionMinutes,blocks:plans.map(b=>({...b,phases:[]}))},weekly_layout:days.map(d=>({day:d.day,title:d.title,focus:d.focus??"",primary:d.exercises.slice(0,2).map(e=>e.exercise_name),notes:""})),frequency_targets:[],volume_targets:[],intensity:"Retain previous prescription.",exercise_plan:{retain:days.flatMap(d=>d.exercises.map(e=>({exercise_id:e.exercise_id,name:e.exercise_name,why:"Previous trained split"}))),replace:[],add:[]},decisions:changed.slice(0,16).map(d=>({area:"progression",observation:d.why,change:d.change,evidence:d.evidence,benefit:"",monitor:"Review next cycle",basis:d.basis,confidence:"medium"})),coach_requirements:[],conflicts:[],data_limits:["Internal rules do not interpret free-text coaching instructions. Review the draft against them."],monitor:program.watch});
  // Existing workout cardio is synced on assignment; do not create a competing proposed training-day target.
  const effectiveSetup = retainedCardio && setup.cardio?.source === "proposed" ? {...setup,cardio:{...setup.cardio,trainingDay:null}} : setup;
  return {program,strategy,restrictions,setup:effectiveSetup,reviewItems:[...reviewItems]};
}
