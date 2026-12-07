/** Internal first-program draft. No model calls or personal-data export. */
import { builtBlockSchema, strategySchema, type BuiltExercise, type BuiltProgram, type Strategy } from "./generator-schemas";
import { missingEquipment } from "./equipment";
import { blockStructure, type GenerationSetup, type SetupField } from "./recommend";
import type { GeneratorIntel } from "./intelligence";
import type { CatalogExercise } from "./next-program";
import { continuationRestrictions } from "./history-draft";
import { starterPrescription } from "./periodization";
import { PRIORITY_GROUPS } from "./first-program";
import { estimateDay } from "./session-time";

const clean = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, " ").trim();
// Recognizable library movements only. Equipment is checked before selection.
type Slot = { target: string; re: RegExp; main?: boolean; isolation?: boolean };
const squat = /^(competition squat|barbell back squat|back squat|low bar squat|high bar squat|goblet squat|dumbbell squat|leg press|bodyweight squat|air squat|bodyweight split squat|split squat|bodyweight reverse lunge)$/;
const bench = /^(competition bench|competition bench press|barbell bench press|bench press|dumbbell bench press|flat dumbbell bench press|machine chest press|chest press machine|push up|push ups|incline push up|incline push ups)$/;
const hinge = /^(competition deadlift|conventional deadlift|sumo deadlift|barbell deadlift|deadlift|barbell romanian deadlift|romanian deadlift|dumbbell romanian deadlift|dumbbell rdl|seated leg curl|lying leg curl|leg curl|bodyweight glute bridge|glute bridge|single leg glute bridge)$/;
const row = /^(seated cable row|cable row|seated row|dumbbell row|single arm dumbbell row|one arm dumbbell row|barbell row|inverted row|chest supported dumbbell row|prone y raise|prone t raise|reverse snow angel)$/;
const vertical = /^(lat pulldown|lat pull down|pull up|pull ups|chin up|chin ups|band lat pulldown)$/;
const core = /^(plank|front plank|dead bug|bird dog|side plank|reverse crunch|crunch|bodyweight crunch)$/;
const accessories: Slot[] = [
  {target:"Quads",re:squat},
  {target:"Chest",re:bench},
  {target:"Hamstrings",re:hinge},
  {target:"Glutes",re:/^(hip thrust machine|barbell hip thrust|dumbbell hip thrust|bodyweight glute bridge|glute bridge|single leg glute bridge|bodyweight reverse lunge|split squat|bodyweight split squat)$/},
  {target:"Back",re:row},
  {target:"Lats",re:vertical},
  {target:"Shoulders",re:/^(dumbbell lateral raise|cable lateral raise|dumbbell shoulder press|seated dumbbell shoulder press|machine shoulder press|band lateral raise|pike push up|prone y raise)$/},
  {target:"Biceps",re:/^(dumbbell curl|dumbbell bicep curl|dumbbell biceps curl|barbell curl|cable curl|dumbbell hammer curl|band bicep curl)$/,isolation:true},
  {target:"Triceps",re:/^(cable tricep pushdown|cable triceps pushdown|rope pushdown|dumbbell tricep extension|overhead dumbbell tricep extension|close grip push up|close grip push ups)$/,isolation:true},
  {target:"Calves",re:/^(bodyweight calf raise|standing dumbbell calf raise|seated dumbbell calf raise|single leg calf raise)$/,isolation:true},
  {target:"Core",re:core,isolation:true},
];
export function firstInternalDraft(intel: GeneratorIntel, setup: GenerationSetup, catalog: CatalogExercise[], adaptation?: { reason: string; edited: SetupField[] }): { program: BuiltProgram; strategy: Strategy; restrictions: string[]; setup: GenerationSetup } {
  const restrictions = continuationRestrictions(intel, setup);
  const prior = new Set((intel.prev?.exercises ?? []).flatMap(e => e.exerciseId ? [e.exerciseId] : []));
  const pain = adaptation ? intel.development.progression.filter(p => p.pain) : [];
  const painNames = new Set(pain.map(p => clean(p.exercise)));
  const painIds = new Set(pain.flatMap(p => p.exerciseId ? [p.exerciseId] : []));
  for (const p of pain) {
    const restriction = "Review reported pain associated with " + p.exercise + ".";
    if (!restrictions.includes(restriction)) restrictions.push(restriction);
  }
  const matches = (ref: {id:string|null;name:string}, e: CatalogExercise) =>
    (!!ref.id && ref.id === e.id) || clean(ref.name) === clean(e.name);
  const explicitlyReplace = adaptation?.edited.includes("replace") === true;
  const eq = { items: setup.equipment.items, confidence: setup.equipment.confidence === "unknown" ? "stated" as const : setup.equipment.confidence };
  const excluded = (e: CatalogExercise) => setup.excluded.some(r => matches(r,e))
    || (adaptation != null && (painIds.has(e.id) || painNames.has(clean(e.name))
      || (explicitlyReplace && setup.replace.some(r=>matches(r,e)) && !setup.required.some(r=>matches(r,e)))));
  // Only real, explicitly recognized library movements. Unknown equipment permits bodyweight choices only.
  const bodyweight = /^(bodyweight |air squat$|split squat$|push ups?$|incline push ups?$|close grip push ups?$|pike push up$|glute bridge$|single leg glute bridge$|prone [yt] raise$|reverse snow angel$|plank$|front plank$|dead bug$|bird dog$|side plank$|reverse crunch$|crunch$)/;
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
  const level = intel.ctx.profile.level ?? "beginner";
  const required = setup.required.map(r => {
    const e = candidates.find(e => e.id === r.id || clean(e.name) === clean(r.name));
    if (!e) throw new Error("Required exercise " + r.name + " is unavailable for the selected equipment. Edit the requirement or equipment.");
    return e;
  });
  const plans = setup.blocks.length ? setup.blocks : blockStructure(setup.brain, setup.weeks, null);
  if (plans.reduce((n,b) => n+b.weeks, 0) !== setup.weeks) throw new Error("Block lengths do not match the requested program duration.");
  // sessionMinutes already represents lifting time. Only subtract appended cardio from the total-session cap.
  const minutes = Math.min(setup.sessionMinutes ?? 45, (setup.maxSessionMinutes ?? 240) - (setup.cardio?.trainingDay?.minutes ?? 0));
  if (minutes < 8) throw new Error("Not enough lifting time remains after cardio. Review the session length or cardio target.");
  const budget = Math.max(5,minutes-3);
  const priorities = new Set(setup.priorities.flatMap(p=>PRIORITY_GROUPS[p.toLowerCase()]??[p]).map(clean));
  const slots: Slot[] = [
    ...(strength ? [{target:"Squat",re:squat,main:true},{target:"Bench",re:bench,main:true},{target:"Deadlift",re:hinge,main:true}] : []),
    ...accessories,
  ];
  const dayRows: BuiltExercise[][] = Array.from({length:setup.daysPerWeek},()=>[]);
  const byId = new Map(candidates.map(e=>[e.id,e]));
  const missed: string[] = [];
  const estimate = (rows: BuiltExercise[])=>estimateDay(rows.map(e=>({name:e.exercise_name,equipment:byId.get(e.exercise_id??"")?.equipment,sets:e.sets,reps:e.reps,restSeconds:e.rest_seconds??null})),{adjustableDumbbells:eq.items.includes("adjustable_dumbbells")}).minutes;
  const make = (e:CatalogExercise, slot:Slot|undefined,sets:number):BuiltExercise => {
    const main=!!slot?.main;
    return {exercise_id:e.id,exercise_name:e.name,role:main?"Primary":"Accessory",sets,reps:main?"5-8":/plank/.test(clean(e.name))?"20-30 sec":slot?.isolation||slot?.target==="Shoulders"?"10-15":"8-12",rpe:"6",rir:null,percentage:null,percentage_of:null,rest_seconds:main?180:slot?.isolation?75:105,tempo:null,progression:restrictions.length ? "Hold progression until the coach reviews all restrictions and the exercise prescription." : "Add reps within the range; increase load only once all sets meet the target effort and technique.",notes:null,weeks:[],substitutions:[]};
  };
  const choicesFor = (slot:Slot):CatalogExercise[] => {
    const rank=(e:CatalogExercise)=> {
      const n=clean(e.name);
      const familiar = adaptation ? (prior.has(e.id) ? 25 : 0) + (setup.retain.some(r=>matches(r,e)) ? 15 : 0) : 0;
      if(slot.main) return (/competition/.test(n)?100: /^(barbell |back squat|low bar squat|conventional deadlift|sumo deadlift|deadlift|bench press)/.test(n)?80: /dumbbell|goblet/.test(n)?50:30) + familiar;
      return familiar+(level==="beginner"&&/machine|leg press|leg curl|dumbbell/.test(n)?20:0)+(e.history?5:0)-(/competition/.test(n)?20:0);
    };
    return candidates.filter(e=>slot.re.test(clean(e.name))).sort((a,b)=>rank(b)-rank(a)||a.name.localeCompare(b.name));
  };
  // Required exercises are scheduled first, never silently dropped.
  for(const e of required){
    const slot=slots.find(g=>g.re.test(clean(e.name)));
    const row=make(e,slot,level==="beginner"?2:3);
    const order=dayRows.map((d,i)=>({i,cost:estimate(d)})).sort((a,b)=>a.cost-b.cost);
    const fitDay=order.find(({i})=>dayRows[i].length<12&&estimate([...dayRows[i],row])<=budget);
    if(!fitDay)throw new Error("Required exercises do not fit the selected training time. Increase session time or review requirements.");
    dayRows[fitDay.i].push(row);
  }
  const targetFor=(t:string)=>setup.volume.find(v=>clean(v.target)===clean(t))?.setsPerWeek;
  const freqFor=(t:string)=>setup.frequency.find(v=>clean(v.target)===clean(t))?.perWeek;
  const work=slots.map(slot=>{
    const explicit=targetFor(slot.target),freq=freqFor(slot.target);
    // Avoid duplicating the full competition-lift dose as accessory work.
    const lift=slot.target==="Chest"?"Bench":slot.target==="Quads"?"Squat":slot.target==="Hamstrings"||slot.target==="Glutes"?"Deadlift":null;
    const credit=strength&&lift?Math.round((targetFor(lift)??0)*(slot.target==="Glutes"?0.5:0.75)):0;
    const raw=explicit??(slot.main?(level==="beginner"?4:6):slot.target==="Core"?2:strength?3:slot.isolation?3:4);
    const sets=Math.max(0,Math.round(raw-credit));
    const exposures=Math.min(setup.daysPerWeek,Math.max(0,Math.round(freq??(slot.main&&slot.target==="Deadlift"?1:slot.isolation?1:Math.min(2,setup.daysPerWeek)))));
    return {slot,sets,exposures,choices:choicesFor(slot),priority:priorities.has(clean(slot.target))};
  }).sort((a,b)=>Number(!!b.slot.main)-Number(!!a.slot.main)||Number(b.priority)-Number(a.priority)||Number(!b.slot.isolation)-Number(!a.slot.isolation));
  const placed=new Map<string,Array<{day:number,row:BuiltExercise}>>();
  // First allocate exposure slots, then grow sets across the whole week.
  for(const w of work){
    if(!w.sets||!w.exposures)continue;
    if(!w.choices.length){missed.push(w.slot.target+" (no recognized compatible movement)");continue;}
    const own=dayRows.flatMap((d,i)=>d.filter(e=>w.choices.some(c=>c.id===e.exercise_id)&&required.some(c=>c.id===e.exercise_id)&&((e.role==="Primary")===!!w.slot.main)).map(row=>({day:i,row}))).slice(0,w.exposures);
    const used=new Set(own.map(x=>x.day));
    for(let k=own.length;k<Math.min(w.sets,w.exposures);k++){
      const options=dayRows.map((d,i)=>({i,cost:estimate(d),distance:used.size?Math.min(...[...used].map(j=>Math.min(Math.abs(i-j),setup.daysPerWeek-Math.abs(i-j)))):0})).filter(x=>!used.has(x.i)).sort((a,b)=>b.distance-a.distance||a.cost-b.cost||a.i-b.i);
      for(const {i} of options){
        if(dayRows[i].length>=Math.min(12,minutes<35?4:minutes<65?7:9))continue;
        const choice=w.choices.find(e=>!dayRows[i].some(r=>r.exercise_id===e.id)&&(!strength||w.slot.main||!dayRows.some(d=>d.some(r=>r.role==="Primary"&&r.exercise_id===e.id))));
        if(!choice)continue;
        const row=make(choice,w.slot,1);
        if(estimate([...dayRows[i],row])>budget)continue;
        dayRows[i].push(row);own.push({day:i,row});used.add(i);break;
      }
    }
    placed.set(w.slot.target,own);
    if(own.length<Math.min(w.exposures,w.sets))missed.push(w.slot.target+" (frequency limited by equipment or time)");
  }
  for(let round=0;round<15;round++){
    let progress=false;
    for(const w of work){
      const own=placed.get(w.slot.target)??[];
      if(!own.length||own.reduce((n,x)=>n+x.row.sets,0)>=w.sets)continue;
      const cap=w.slot.main?(level==="beginner"?3:5):level==="beginner"?3:4;
      for(const x of [...own].sort((a,b)=>a.row.sets-b.row.sets||estimate(dayRows[a.day])-estimate(dayRows[b.day]))){
        if(x.row.sets>=cap)continue;
        x.row.sets++;
        if(estimate(dayRows[x.day])<=budget){progress=true;break;}
        x.row.sets--;
      }
    }
    if(!progress)break;
  }
  for(const w of work){
    const actual=(placed.get(w.slot.target)??[]).reduce((n,x)=>n+x.row.sets,0);
    if(w.sets&&actual<w.sets&&!missed.some(m=>m.startsWith(w.slot.target+" (")))missed.push(w.slot.target+" ("+actual+" of "+w.sets+" planned direct sets)");
  }
  const days=dayRows.map((exercises,i)=>{
    if(!exercises.length){
      const easy=candidates.find(e=>core.test(clean(e.name)));
      if(!easy)throw new Error("Not enough compatible movements for every selected day. Review training frequency or equipment.");
      const row=make(easy,accessories[accessories.length-1],1);
      if(estimate([row])>budget)throw new Error("Session time is too short for the selected program.");
      exercises.push(row);
    }
    exercises.sort((a,b)=>Number(b.role==="Primary")-Number(a.role==="Primary"));
    return {day:i+1,title:"Training day "+(i+1),focus:adaptation ? "Adapted training dose; verify effort and recovery" : "Individualized starting dose; establish reliable working weights",exercises};
  });
  const name = adaptation ? "Adapted training cycle" : "First training program";
  const summary = adaptation
    ? "Conservative internal redesign based on the selected setup and previous training. Familiar compatible exercises are preferred; the coach must verify the new dose, notes and goal alignment. No external AI was used."
    : "Conservative internal starter draft from the approved setup and available library exercises. No training history or external AI was used.";
  const progression = restrictions.length ? "Hold progression until coach review of restrictions." : "Calibrate working weights over the first 2–3 comparable sessions. Increase reps or load only when target effort and technique are repeatable. Review completion, pain and recovery after two trained weeks before changing volume. Reassess before each block. No absolute loads or maxes are assumed.";
  const recovery = "Adjust frequency and volume after reviewing recovery and the first logged sessions.";
  const adaptationWatch = adaptation ? [
    adaptation.reason,
    "This is a redesigned draft, not a copy of previous prescriptions. Review retained and changed movements, effort, progression, coaching instructions and any specialized loading before assigning.",
    ...(setup.cardio?.origin === "program_rows" ? ["Previous workout-row cardio was not copied into the new split. Verify and restore the intended cardio dose in the editor before assignment."] : []),
    ...(setup.meetDate || setup.durationMode === "goal" ? ["Verify the goal timeline and phase-specific prescriptions; the internal engine cannot independently establish a competition-ready strategy."] : []),
    ...pain.map(p=>"Omitted "+p.exercise+" because of reported pain; review before any reintroduction."),
  ] : [];
  const watch = [...adaptationWatch,...(missed.length?["Starting targets not fully met: "+missed.join("; ")+". Review priorities or session time."]:[]),"Review every exercise, equipment match, session duration and coaching instruction before assigning.", "Confirm that the draft fits the client's goal and experience. Free-text instructions and injuries have not been interpreted automatically."];
  let offset=0;
  const blocks=plans.map((b,blockIndex)=>{const start=offset; offset+=b.weeks; return builtBlockSchema.parse({...b,days:days.map(d=>({...d,exercises:d.exercises.map(e=>starterPrescription(e,{brain:setup.brain,level,blockIndex,blockCount:plans.length,offset:start,weeks:b.weeks,restricted:restrictions.length>0,peak:!!setup.meetDate&&/peak|taper|realization/i.test(b.name)}))})),week_phases:[{week:1,phase:blockIndex===0?"Assessment and working weights":"Review previous block before advancing"}],progression_rules:[progression],deload_rule:recovery});});
  const program: BuiltProgram = {program_name:name,summary,blocks,progression,recovery,changes:[{change:adaptation?"Adapt the training split":"Establish starting prescriptions",why:adaptation?adaptation.reason:"No logged program is available; use conservative repeatable sets and effort.",evidence:[],basis:"fact"},...pain.map(p=>({change:"Omit "+p.exercise,why:"Related pain report needs coach review.",evidence:p.evidence??[],basis:"hypothesis" as const}))],watch};
  const strategy = strategySchema.parse({program_name:name,athlete_read:summary,previous_program:{intent:adaptation?"Adapt the previous program":"First program",outcome:adaptation?intel.prevLabel:"No trained program available"},keep:[],change:[],prioritize:setup.priorities.map(item=>({item,why:"Coach-approved priority; allocate available training time first.",evidence:[]})),reduce:[],progression:{model:progression,expected:"Establish baseline",fatigue:recovery,success_criteria:["Record working loads, reps and effort on the main exercises.","Review session completion, pain, fatigue and recovery before advancing."]},structure:{weeks:setup.weeks,days_per_week:setup.daysPerWeek,session_minutes:setup.sessionMinutes,blocks:blocks.map(b=>({name:b.name,weeks:b.weeks,objective:b.objective,phases:b.week_phases}))},weekly_layout:days.map(d=>({day:d.day,title:d.title,focus:d.focus,primary:d.exercises.slice(0,2).map(e=>e.exercise_name),notes:"Coach review required"})),frequency_targets:setup.frequency.map(f=>({target:f.target,per_week:f.perWeek})),volume_targets:setup.volume.map(v=>({target:v.target,sets_per_week:v.setsPerWeek,vs_previous:adaptation?"New setup target; verify against prior workload":"No measured baseline; starting target"})),intensity:restrictions.length?"Conservative effort pending coach review.":"Conservative, experience-specific effort progression.",exercise_plan:{retain:adaptation?days.flatMap(d=>d.exercises.filter(e=>e.exercise_id&&prior.has(e.exercise_id)).map(e=>({exercise_id:e.exercise_id,name:e.exercise_name,why:"Previously trained compatible exercise"}))):[],replace:[],add:days.flatMap(d=>d.exercises.filter(e=>!adaptation||!e.exercise_id||!prior.has(e.exercise_id)).map(e=>({name:e.exercise_name,why:"Verified library exercise compatible with selected equipment"})))},decisions:[{area:"starting dose",observation:adaptation?adaptation.reason:"No prior trained program is available.",change:adaptation?"Adapt the training split and verify new prescriptions against prior workload.":"Start with conservative effort and review the workload.",evidence:[],benefit:"Build a repeatable baseline.",monitor:"Review first sessions",basis:"hypothesis",confidence:"medium"}],coach_requirements:[],conflicts:[],data_limits:["Internal rules do not interpret free-text notes or restrictions. Coach review is required.",...adaptationWatch,...missed],monitor:watch});
  return {program,strategy,restrictions,setup};
}
