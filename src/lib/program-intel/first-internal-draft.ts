/** Internal first-program draft. No model calls or personal-data export. */
import { builtBlockSchema, strategySchema, type BuiltExercise, type BuiltProgram, type Strategy } from "./generator-schemas";
import { missingEquipment } from "./equipment";
import { blockStructure, type GenerationSetup } from "./recommend";
import type { GeneratorIntel } from "./intelligence";
import type { CatalogExercise } from "./next-program";
import { continuationRestrictions } from "./history-draft";

const clean = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, " ").trim();
const patterns: RegExp[][] = [
  [/^(competition squat|barbell back squat|back squat|goblet squat|dumbbell squat|leg press|bodyweight squat|air squat|bodyweight split squat|split squat|bodyweight reverse lunge)$/],
  [/^(competition bench|competition bench press|barbell bench press|bench press|dumbbell bench press|flat dumbbell bench press|machine chest press|chest press machine|push up|push ups|incline push up|incline push ups)$/],
  [/^(competition deadlift|conventional deadlift|barbell romanian deadlift|romanian deadlift|dumbbell romanian deadlift|dumbbell rdl|seated leg curl|lying leg curl|leg curl|bodyweight glute bridge|glute bridge|single leg glute bridge)$/],
  [/^(lat pulldown|lat pull down|seated cable row|cable row|seated row|dumbbell row|single arm dumbbell row|one arm dumbbell row|barbell row|inverted row|pull up|pull ups|prone y raise|prone t raise|reverse snow angel)$/],
  [/^(plank|front plank|dead bug|bird dog|side plank|reverse crunch|crunch|bodyweight crunch)$/],
];
export function firstInternalDraft(intel: GeneratorIntel, setup: GenerationSetup, catalog: CatalogExercise[]): { program: BuiltProgram; strategy: Strategy; restrictions: string[]; setup: GenerationSetup } {
  const restrictions = continuationRestrictions(intel, setup);
  const eq = { items: setup.equipment.items, confidence: setup.equipment.confidence === "unknown" ? "stated" as const : setup.equipment.confidence };
  const excluded = (e: CatalogExercise) => setup.excluded.some(r => r.id === e.id || clean(r.name) === clean(e.name));
  // Only real, explicitly recognized library movements. Unknown equipment permits bodyweight choices only.
  const bodyweight = /^(bodyweight |air squat$|split squat$|push ups?$|incline push ups?$|glute bridge$|single leg glute bridge$|prone [yt] raise$|reverse snow angel$|plank$|front plank$|dead bug$|bird dog$|side plank$|reverse crunch$|crunch$)/;
  const fit = (e: CatalogExercise) => {
    const n = clean(e.name);
    if (excluded(e) || missingEquipment(e, eq).length) return false;
    if (!eq.items.length && !bodyweight.test(n)) return false;
    if (/goblet squat|dumbbell/.test(n) && !eq.items.some(i => i === "dumbbells" || i === "adjustable_dumbbells")) return false;
    if (/inverted row/.test(n) && !eq.items.includes("rack")) return false;
    if (/incline push up/.test(n) && !eq.items.some(i => i === "bench" || i === "adjustable_bench")) return false;
    return true;
  };
  const candidates = catalog.filter(fit);
  const strength = ["powerlifting", "powerbuilding", "general_strength"].includes(setup.brain);
  const groups = patterns.map(([re]) => candidates.filter(e => re.test(clean(e.name))).sort((a,b) =>
    Number(strength && /competition/.test(b.name.toLowerCase())) - Number(strength && /competition/.test(a.name.toLowerCase())) ||
    Number(!!b.history) - Number(!!a.history) || a.name.localeCompare(b.name)));
  const required = setup.required.map(r => {
    const e = candidates.find(e => e.id === r.id || clean(e.name) === clean(r.name));
    if (!e) throw new Error("Required exercise " + r.name + " is unavailable for the selected equipment. Edit the requirement or equipment.");
    return e;
  });
  const plans = setup.blocks.length ? setup.blocks : blockStructure(setup.brain, setup.weeks, null);
  if (plans.reduce((n,b) => n+b.weeks, 0) !== setup.weeks) throw new Error("Block lengths do not match the requested program duration.");
  const minutes = setup.sessionMinutes ?? 45;
  const cap = Math.max(2, Math.min(5, Math.floor((minutes - 5) / 7)));
  const days = Array.from({length:setup.daysPerWeek}, (_,i) => {
    const order = setup.daysPerWeek <= 3 ? [0,1,2,3,4] : i%2===0 ? [0,2,4,3,1] : [1,3,4,0,2];
    const picked: CatalogExercise[] = [];
    for (const g of order) {
      const choices = groups[g];
      const e = choices.length ? choices[strength && g<3 ? 0 : Math.floor(i/2)%choices.length] : undefined;
      if (e && picked.length < cap && !picked.some(p=>p.id===e.id)) picked.push(e);
    }
    // Spread explicitly required movements across the week, without silently dropping them.
    for (const e of required.filter((_,j)=>j%setup.daysPerWeek===i)) if (!picked.some(p=>p.id===e.id)) picked.unshift(e);
    if (!picked.length) throw new Error("No verified exercises fit the saved equipment. Confirm the equipment or choose exercises in the program editor.");
    if (picked.length > 12) throw new Error("Too many required exercises for one workout.");
    const exercises: BuiltExercise[] = picked.map(e => {
      const main = strength && /competition|barbell back squat|barbell bench press|conventional deadlift/.test(clean(e.name));
      const light = setup.daysPerWeek >= 5 || minutes < 35;
      return {exercise_id:e.id,exercise_name:e.name,role:main?"Primary":"Accessory",sets:light?1:2,reps:main?"5-6":/plank/.test(clean(e.name))?"20-30 sec":"8-12",rpe:"6",rir:null,percentage:null,percentage_of:null,rest_seconds:main?180:90,tempo:null,progression:"After coach review, add reps within the range before increasing load. Keep at least 3 reps in reserve.",notes:null,weeks:[],substitutions:[]};
    });
    return {day:i+1,title:setup.daysPerWeek<=3?"Full body "+(i+1):(i%2===0?"Lower emphasis":"Upper emphasis")+" "+(i+1),focus:"Establish technique and a repeatable baseline",exercises};
  });
  const name = "First training program";
  const summary = "Conservative internal starter draft from the approved setup and available library exercises. No training history or external AI was used.";
  const progression = "Review technique, restrictions and weekly workload before progressing; no absolute loads or maxes are assumed.";
  const recovery = "Adjust frequency and volume after reviewing recovery and the first logged sessions.";
  const watch = ["Review every exercise, equipment match, session duration and coaching instruction before assigning.", "Confirm that the draft fits the client's goal and experience. Free-text instructions and injuries have not been interpreted automatically."];
  const program: BuiltProgram = {program_name:name,summary,blocks:plans.map(b=>builtBlockSchema.parse({name:b.name,objective:b.objective,weeks:b.weeks,days,week_phases:[],progression_rules:[progression],deload_rule:recovery})),progression,recovery,changes:[{change:"Establish starting prescriptions",why:"No logged program is available; use conservative repeatable sets and effort.",evidence:[],basis:"fact"}],watch};
  const strategy = strategySchema.parse({program_name:name,athlete_read:summary,previous_program:{intent:"First program",outcome:"No trained program available"},keep:[],change:[],prioritize:[],reduce:[],progression:{model:progression,expected:"Establish baseline",fatigue:recovery,success_criteria:[]},structure:{weeks:setup.weeks,days_per_week:setup.daysPerWeek,session_minutes:setup.sessionMinutes,blocks:plans.map(b=>({...b,phases:[]}))},weekly_layout:days.map(d=>({day:d.day,title:d.title,focus:d.focus,primary:d.exercises.slice(0,2).map(e=>e.exercise_name),notes:"Coach review required"})),frequency_targets:[],volume_targets:[],intensity:"Conservative effort, RPE 6.",exercise_plan:{retain:[],replace:[],add:days.flatMap(d=>d.exercises.map(e=>({name:e.exercise_name,why:"Verified library exercise compatible with selected equipment"})))},decisions:[{area:"starting dose",observation:"No prior trained program is available.",change:"Start with conservative effort and review the workload.",evidence:[],benefit:"Build a repeatable baseline.",monitor:"Review first sessions",basis:"fact",confidence:"medium"}],coach_requirements:[],conflicts:[],data_limits:["Internal rules do not interpret free-text notes or restrictions. Coach review is required."],monitor:watch});
  return {program,strategy,restrictions,setup};
}
