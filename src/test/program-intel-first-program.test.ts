import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { buildBrief } from "@/lib/program-intel/brief";
import { dataMaturity, maturityGuidance, experienceLevel, goalBrain, setupNotes, startingDose } from "@/lib/program-intel/first-program";
import { constructSystemPrompt, FIRST_PROGRAM_RULES, PIPELINE_PROMPT_VERSION, strategySystemPrompt, strategyUserPrompt } from "@/lib/program-intel/generator-prompts";
import { buildGeneratorIntel } from "@/lib/program-intel/intelligence";
import { blockStructure, findConflicts, redistribution } from "@/lib/program-intel/recommend";
import type { IntelRecords, RawGoals } from "@/lib/program-intel/types";
import { buildRecords, HOME_EXERCISES, homeGym, sparse } from "./program-intel-scenarios";

// A client who just joined: no programs, no logged sets, only what they told you at setup.
const COMMERCIAL_GYM = ["Barbell", "Squat rack", "Bench", "Dumbbells", "Machines", "Cable station", "Leg press", "Leg extension", "Leg curl", "Lat pulldown", "Seated row"];
const goals = (over: Partial<RawGoals>): RawGoals =>
  ({
    main_goal: "Build muscle",
    main_goal_other: null,
    goal_target: null,
    training_days_per_week: 3,
    workout_length_minutes: 60,
    training_experience: "Beginner",
    training_styles: ["Coach can decide"],
    training_location: "Commercial gym",
    equipment: COMMERCIAL_GYM,
    injuries_has: false,
    injuries_details: null,
    final_notes: null,
    available_weekdays: ["mon", "wed", "fri"],
    updated_at: "2026-11-01T00:00:00Z",
    ...over,
  }) as RawGoals;
const newClient = (g: Partial<RawGoals> | null, over: Partial<IntelRecords> = {}, days = ["Monday", "Wednesday", "Friday"]): IntelRecords => {
  const rec = buildRecords({ exercises: HOME_EXERCISES, blocks: [], over: { goals: g ? goals(g) : null, bodyweight: [{ date: "2026-11-01", kg: 72 }], ...over } });
  rec.client = { ...rec.client, committed_training_days: days, committed_training_frequency: days.length } as any;
  return rec;
};
const conflictsOf = (rec: IntelRecords) => {
  const intel = buildGeneratorIntel(rec);
  return { intel, conflicts: findConflicts(intel.recommendation.setup, intel.ctx, intel.recommendation.baseline, () => null) };
};

describe("setup answers, read for a first program", () => {
  it("experience: under a year is a beginner, 1–5 years intermediate, more than 5 advanced", () => {
    expect(experienceLevel("Beginner")).toBe("beginner");
    expect(experienceLevel("Less than 1 year")).toBe("beginner");
    expect(experienceLevel("1–3 years")).toBe("intermediate");
    expect(experienceLevel("3–5 years")).toBe("intermediate");
    expect(experienceLevel("More than 5 years")).toBe("advanced");
    expect(experienceLevel("intermediate")).toBe("intermediate");
    expect(experienceLevel(null)).toBeNull();
    expect(experienceLevel("")).toBeNull();
  });

  it("the setup's last answer counts when it says something; 'No', 'Na', 'nope' don't", () => {
    for (const nothing of ["No", "Na", "nope", "No other concerns.", "None", "n/a", " "]) expect(setupNotes(nothing)).toBeNull();
    expect(setupNotes("I have PCOS, so I am on medication")).toBe("I have PCOS, so I am on medication");
  });

  it("the goal they picked sets the framework, the styles settle what it leaves open", () => {
    expect(goalBrain({ main: "Build muscle" }, "beginner")?.brain).toBe("bodybuilding");
    expect(goalBrain({ main: "Build glutes" }, null)?.brain).toBe("bodybuilding");
    expect(goalBrain({ main: "Build muscle", styles: ["Strength"] }, "intermediate")?.brain).toBe("powerbuilding");
    expect(goalBrain({ main: "Build muscle", styles: ["Strength"] }, "beginner")?.brain).toBe("bodybuilding");
    expect(goalBrain({ main: "Get stronger" }, "beginner")?.brain).toBe("general_strength");
    expect(goalBrain({ main: "Powerlifting" }, null)?.brain).toBe("powerlifting");
    expect(goalBrain({ main: "Prepare for a competition", styles: ["Powerlifting"] }, "advanced")?.brain).toBe("powerlifting");
    expect(goalBrain({ main: "Prepare for a competition", styles: ["Bodybuilding"] }, "advanced")?.brain).toBe("bodybuilding");
    expect(goalBrain({ main: "Lose body fat", styles: ["General fitness", "Coach can decide"] }, "beginner")?.brain).toBe("general_fitness");
    // the real client waiting for a first program: fat loss after 3–5 years of strength and bodybuilding training
    expect(goalBrain({ main: "Lose body fat", styles: ["General fitness", "Strength", "Bodybuilding"] }, "intermediate")?.brain).toBe("powerbuilding");
    expect(goalBrain({ main: "Other", styles: ["Bodybuilding"] }, null)?.brain).toBe("bodybuilding");
    expect(goalBrain({ main: "Other", styles: ["Coach can decide"] }, null)).toBeNull();
  });
});

describe("a brand-new client: the recommended first program", () => {
  it("'Build muscle' reads as bodybuilding (it used to fall to general fitness), 12 weeks, with a starting dose", () => {
    const { intel, conflicts } = conflictsOf(newClient({ goal_target: "Bigger chest and arms" }));
    const s = intel.recommendation.setup;
    const why = intel.recommendation.why;
    expect(intel.firstProgram).toBe(true);
    expect(intel.brain).toBe("bodybuilding");
    expect(intel.classification.reasons[0]).toBe('No training on file yet: their goal is "Build muscle"');
    expect(s.weeks).toBe(12);
    expect(why.weeks?.source).toBe("Default");
    expect(why.weeks?.reason).toMatch(/Week 1 finds their working weights/);
    expect(s.priorities).toEqual(["Biceps", "Triceps", "Chest"]);
    const vol = Object.fromEntries(s.volume.map((v) => [v.target, v.setsPerWeek]));
    expect(vol).toMatchObject({ Chest: 10, Quads: 8, Hamstrings: 8, Glutes: 8, Back: 6, Lats: 6, Shoulders: 6, Biceps: 8, Triceps: 8, Calves: 6 });
    expect(s.frequency.find((f) => f.target === "Chest")?.perWeek).toBe(2);
    expect(s.frequency.find((f) => f.target === "Calves")?.perWeek).toBe(1);
    expect(s.intensity).toBe("Compounds 8–12 reps, isolation 10–15 · no percentages: no maxes or logged loads on file yet");
    expect(s.effort).toMatch(/^Week 1 at RPE 6–7/);
    expect(s.progression).toMatch(/^Double progression/);
    expect(why.volume?.reason).toMatch(/A starting dose for a beginner \(Goals & Setup: "Beginner"\).*Fits 3 × 60-min sessions/);
    expect(s.retain).toEqual([]);
    expect(why.retain?.source).toBe("First program");
    expect(conflicts).toEqual([]);
  });

  it("an experienced lifter who wants to lose fat keeps strength and muscle work, with more volume", () => {
    const { intel } = conflictsOf(newClient({ main_goal: "Lose body fat", training_experience: "3–5 years", training_styles: ["General fitness", "Strength", "Bodybuilding"], training_days_per_week: 4, workout_length_minutes: 75 }, {}, ["Monday", "Tuesday", "Thursday", "Friday"]));
    const s = intel.recommendation.setup;
    expect(intel.brain).toBe("powerbuilding");
    expect(s.volume.find((v) => v.target === "Chest")?.setsPerWeek).toBe(10);
    expect(s.volume.find((v) => v.target === "Squat")?.setsPerWeek).toBe(7);
    expect(s.frequency.find((f) => f.target === "Deadlift")?.perWeek).toBe(1);
    expect(s.intensity).toMatch(/^Main lifts 4–6 reps \(top set \+ back-offs\)/);
    expect(s.effort).toMatch(/^Week 1 at RPE 7 to set the loads/);
  });

  it("a week that wouldn't fit their minutes is scaled down, and it says so", () => {
    const { intel } = conflictsOf(newClient({ workout_length_minutes: 30, training_experience: "3–5 years" }));
    const s = intel.recommendation.setup;
    expect(intel.recommendation.why.volume?.reason).toMatch(/Scaled to \d+% to fit 3 × 30-min sessions/);
    expect(s.volume.find((v) => v.target === "Chest")!.setsPerWeek).toBeLessThan(12);
    expect(s.volume.every((v) => v.setsPerWeek >= 3)).toBe(true);
  });

  it("a powerlifter with a max entered at setup: lift doses and percentages only for that lift", () => {
    const rec = newClient({ main_goal: "Powerlifting", training_experience: "More than 5 years", training_styles: ["Powerlifting"], workout_length_minutes: 90 }, {
      maxes: [{ lift: "squat", exercise_id: null, one_rm: 180, training_max: null, estimated_1rm: null, unit: "kg", tested_at: "2026-10-01", source: "intake", active: true }],
    }, ["Monday", "Tuesday", "Thursday", "Saturday"]);
    const intel = buildGeneratorIntel(rec);
    const s = intel.recommendation.setup;
    expect(intel.brain).toBe("powerlifting");
    expect(Object.fromEntries(s.volume.map((v) => [v.target, v.setsPerWeek]))).toEqual({ Squat: 12, Bench: 14, Deadlift: 6 });
    expect(s.frequency.find((f) => f.target === "Bench")?.perWeek).toBe(3);
    expect(s.frequency.find((f) => f.target === "Deadlift")?.perWeek).toBe(2);
    expect(s.intensity).toMatch(/percentages only for a lift with a max on file$/);
    const brief = buildBrief(intel, { setup: s, edited: [], conflicts: [], redistribution: null });
    expect(brief.text).toMatch(/Maxes on file: squat (396|397)lb/);
  });

  it("missing setup answers are named before generating", () => {
    expect(conflictsOf(newClient(null)).conflicts.map((c) => c.id)).toContain("first-no-setup");
    expect(conflictsOf(newClient({ training_experience: null })).conflicts.map((c) => c.id)).toEqual(["first-no-experience"]);
    const noEquipment = conflictsOf(newClient({ equipment: [], training_location: null }));
    expect(noEquipment.conflicts.map((c) => c.id)).toContain("first-no-equipment");
    // a warning, never a blocker: a coach can still build from defaults and their notes
    expect(conflictsOf(newClient(null)).conflicts.every((c) => c.severity === "warning")).toBe(true);
  });

  it("an athlete with training on file is read from it exactly as before", () => {
    const intel = buildGeneratorIntel(homeGym());
    expect(intel.firstProgram).toBe(false);
    expect(intel.recommendation.why.volume?.source).toBe("Last program");
    expect(intel.recommendation.why.weeks?.source).not.toBe("First program");
  });
});

describe("what the AI is told for a first program", () => {
  const rec = newClient({ final_notes: "I want to look more jacked", injuries_has: true, injuries_details: "Sore left shoulder overhead" });
  const intel = buildGeneratorIntel(rec);
  const setup = { ...intel.recommendation.setup, coachNotes: "Upper / lower split\nNo barbell back squat yet" };
  const brief = buildBrief(intel, { setup, edited: ["coachNotes"], conflicts: [], redistribution: redistribution(setup, intel.recommendation.baseline) }).text;

  it("the brief: their setup answers, what isn't known yet, and the coach's notes as direction", () => {
    expect(brief).toContain('Anything else they told you at setup: "I want to look more jacked"');
    expect(brief).toContain("experience: Beginner (beginner)");
    expect(brief).toContain("## First program setup (approved by the coach)");
    expect(brief).toContain("FIRST PROGRAM: no training logged yet");
    expect(brief).toContain("Maxes on file: none (no percentages; never write a starting weight).");
    expect(brief).toContain("Coach's notes & ideas for this program (the head coach's direction: follow each one and say how in coach_requirements): Upper / lower split\nNo barbell back squat yet");
    const later = buildBrief(buildGeneratorIntel(homeGym()), { setup: buildGeneratorIntel(homeGym()).recommendation.setup, edited: [], conflicts: [], redistribution: null }).text;
    expect(later).toContain("## Next program setup (approved by the coach)");
    expect(later).not.toContain("FIRST PROGRAM");
  });

  it("the prompts: first-program rules only for a first program; the coach's notes are followed either way", () => {
    expect(PIPELINE_PROMPT_VERSION).toBe(15);
    const first = strategySystemPrompt("bodybuilding", { first: true });
    expect(first).toContain(FIRST_PROGRAM_RULES);
    expect(first).toContain('"previous_program" is { "intent": "None: first program", "outcome": "None" }');
    expect(strategySystemPrompt("bodybuilding")).not.toContain("FIRST PROGRAM");
    expect(strategyUserPrompt(brief, setup, { first: true })).toMatch(/^Write the programming strategy for their first 12-week, 3-day program/);
    const build = constructSystemPrompt("bodybuilding", { first: true });
    expect(build).toContain("Never write a starting weight: nothing is logged.");
    expect(build).toContain("Week 1 doubles as an assessment");
    for (const p of [first, strategySystemPrompt("powerlifting"), build, constructSystemPrompt("general_fitness")]) expect(p).toContain("The coach's notes & ideas for this program are the head coach's direction");
    expect(build).toContain('then library exercises marked "demo video"');
  });

  it("the worker passes the flag, the maxes as load references, and which library exercises have a demo", () => {
    const pipeline = readFileSync("src/lib/program-intel/pipeline.server.ts", "utf8");
    expect(pipeline).toContain("first_program: intel.firstProgram,");
    expect(pipeline).toContain("strategySystemPrompt(brain, { first: !!ctxRow.first_program })");
    expect(pipeline.match(/constructSystemPrompt\(brain, \{ first: !!ctxRow.first_program \}\)/g)).toHaveLength(2);
    expect(pipeline).toContain("loadReferences(intel.prev ?? (intel.history.lifts.some((l) => l.maxOnFileKg != null) ? intel.history : null))");
    expect(pipeline).toContain('history: e.video_url ? "demo video" : null');
  });
});

describe("the screens", () => {
  it("notes & ideas are their own card, always in view, never also inside the folded controls", () => {
    const setupUi = readFileSync("src/components/program-intel/generator/setup.tsx", "utf8");
    expect(setupUi).toContain("export function ProgramNotesCard(");
    expect(setupUi).toContain("Notes & ideas for this program");
    expect(setupUi).not.toContain("Coach notes for this program");
    expect(setupUi).toContain('testId="gen-row-starting-point"');
    // Nov 23 2026: the instructions are the page's first section (typed or spoken to Cleo), never folded away
    const ws = readFileSync("src/components/program-intel/generator/workstation.tsx", "utf8");
    expect(ws).toContain('onChange={(v) => change("coachNotes", v)}');
    expect(ws.indexOf("<SetupSummary")).toBeLessThan(ws.indexOf("<CoachDirectionCard"));
    expect(ws.indexOf("<CoachDirectionCard")).toBeLessThan(ws.indexOf("<InsightList"));
    expect(ws.indexOf("<CoachDirectionCard")).toBeLessThan(ws.indexOf("data-workflow-section=\"generate\""));
    expect(ws).toContain('label: useHistory ? "Generate internal draft" : intel.firstProgram ? "Generate first program" : "Generate next program"');
    expect(readFileSync("src/components/program-intel/workflow/coach-direction.tsx", "utf8")).toContain('data-testid="gen-notes"');
  });

  it("a client with no program gets 'Generate a program' on the Training tab, and the Intelligence button says first program", () => {
    const tab = readFileSync("src/components/clients/client-training-tab.tsx", "utf8");
    expect(tab).toContain('data-testid="training-write-with-ai"');
    expect(tab).toContain('title="Generate a program"');
    // Program Intelligence is the workflow: generating is its own step on the same page
    expect(readFileSync("src/components/program-intel/ProgramIntelligencePage.tsx", "utf8")).toContain("<NextProgramWorkstation clientId={clientId} reportSearch={search} />");
    expect(readFileSync("src/components/program-intel/generator/overview.tsx", "utf8")).toContain("Starting from their setup");
  });

  it("startingDose on its own: an advanced powerlifter benches 3× when there are 4+ days", () => {
    const d = startingDose({ brain: "powerlifting", level: "advanced", days: 4, liftingMinutes: 90, priorities: [], maxesOnFile: false });
    expect(d.frequency.find((f) => f.target === "Bench")?.perWeek).toBe(3);
    expect(d.volume.some((v) => v.target === "Chest")).toBe(false);
  });
});

describe("default block structure", () => {
  it("uses three four-week blocks for a normal 12-week program", () => {
    for (const brain of ["bodybuilding", "powerlifting", "powerbuilding", "general_strength", "general_fitness", "hybrid", "other"] as const) {
      expect(blockStructure(brain, 12, null).map(b => b.weeks)).toEqual([4, 4, 4]);
    }
    const intel = buildGeneratorIntel(newClient({}));
    expect(intel.recommendation.setup.weeks).toBe(12);
    expect(intel.recommendation.setup.blocks.map(b => b.weeks)).toEqual([4, 4, 4]);
  });
  it("fits custom durations and preserves the meet-specific taper", () => {
    expect(blockStructure("bodybuilding", 10, null).map(b => b.weeks)).toEqual([4, 4, 2]);
    expect(blockStructure("bodybuilding", 24, null).map(b => b.weeks)).toEqual([4, 4, 4, 4, 4, 4]);
    const prep = blockStructure("powerlifting", 12, 12);
    expect(prep.reduce((n, b) => n + b.weeks, 0)).toBe(12);
    expect(prep.at(-1)?.name).toContain("taper");
  });
});

describe("mobile-first program intelligence", () => {
  it("keeps mobile generation accessible without bypassing access or setup checks", () => {
    const ws = readFileSync("src/components/program-intel/generator/workstation.tsx", "utf8");
    expect(ws).toContain('data-program-mobile-action');
    expect(ws).toContain('var(--mobile-bar-top)');
    expect(ws).toContain('!actionVisible && !typing && !setupOpen && !equipmentOpen');
    expect(ws).toContain('(!recordAccessReady && !useHistory) || busy || blockers.length > 0 || busyRun || !jobs.data');
    expect(ws).toMatch(/stage !== "setup" && <Card[^>]*data-testid="gen-actions"[^>]*>[\s\S]*?<ol[^>]*data-generate-steps/);
    expect(ws).toContain('primary={stage === "setup" ?');
    expect(ws).not.toContain('data-testid="gen-fast"');
  });
  it("keeps block lengths and actual training days visible, with details available", () => {
    const ui = readFileSync("src/components/program-intel/workflow/setup-summary.tsx", "utf8");
    expect(ui).toContain('data-setup-block-timeline');
    expect(ui).toContain('data-setup-weekdays');
    expect(ui).toContain('setup.trainingDays.map');
    expect(ui).toContain('total !== setup.weeks');
    expect(ui).toContain('data-setup-details');
    const notes = readFileSync("src/components/program-intel/workflow/coach-direction.tsx", "utf8");
    expect(notes).not.toContain('data-direction-ideas');
    expect(notes).toContain('Optional coaching instructions.');
  });
});

import { starterPrescription, repeatedBlockIssues } from "@/lib/program-intel/periodization";
import { builtBlockSchema, builtExerciseSchema } from "@/lib/program-intel/generator-schemas";
describe("cross-block programming",()=>{
 const e=builtExerciseSchema.parse({exercise_id:"squat",exercise_name:"Squat",role:"Primary",sets:3,reps:"5",rpe:"6",percentage:null,rest_seconds:180,tempo:null,progression:"Add load when all reps meet effort target"});
 const block=(name:string,exercise= e)=>builtBlockSchema.parse({name,weeks:4,days:[{title:"Lower",exercises:[exercise]}]});
 it("plans meaningful first-program progression without inventing loads",()=>{
  const a=starterPrescription(e,{brain:"powerlifting",level:"intermediate",offset:0,weeks:4,blockIndex:0,blockCount:3,restricted:false});
  const b=starterPrescription(e,{brain:"powerlifting",level:"intermediate",offset:8,weeks:4,blockIndex:2,blockCount:3,restricted:false});
  expect(a.reps).toBe("5-8");expect(b.reps).toBe("3-5");expect(Number(b.rpe)).toBeGreaterThan(Number(a.rpe));expect(b.percentage).toBeNull();
 });
 it("identifies cosmetic block changes but permits intentional stable double progression",()=>{
  expect(repeatedBlockIssues([block("Accumulation"),block("Intensification")],"powerlifting")[0].severe).toBe(true);
  expect(repeatedBlockIssues([block("A"),block("B")],"bodybuilding")[0].severe).toBe(false);
  expect(repeatedBlockIssues([block("A"),block("B",{...e,progression:null})],"bodybuilding")[0].severe).toBe(true);
 });
 it("does not advance a restricted prescription",()=>expect(starterPrescription(e,{brain:"powerlifting",level:"advanced",offset:8,weeks:4,blockIndex:2,blockCount:3,restricted:true}).rpe).toBe("6"));
 it("uses distinct default objectives for multi-block strength development",()=>expect(new Set(blockStructure("powerlifting",12,null).map(b=>b.objective)).size).toBe(3));
});


import { firstInternalDraft } from "@/lib/program-intel/first-internal-draft";
import { rxForWeek } from "@/lib/program-intel/program-view";
import { estimateDay } from "@/lib/program-intel/session-time";
import type { CatalogExercise } from "@/lib/program-intel/next-program";

describe("internal first-program construction",()=>{
  const catalog:CatalogExercise[] = [
    ["squat","Competition Squat","barbell"],["bench","Competition Bench","barbell"],["deadlift","Competition Deadlift","barbell"],
    ["dbs","Goblet Squat","dumbbell"],["dbb","Dumbbell Bench Press","dumbbell"],["rdl","Dumbbell Romanian Deadlift","dumbbell"],
    ["row","Dumbbell Row","dumbbell"],["lat","Lat Pulldown","machine"],["curl","Dumbbell Curl","dumbbell"],
    ["raise","Dumbbell Lateral Raise","dumbbell"],["tri","Cable Tricep Pushdown","cable"],["glute","Bodyweight Glute Bridge","bodyweight"],
    ["bw","Bodyweight Squat","bodyweight"],["push","Push Up","bodyweight"],["core","Plank","bodyweight"]
  ].map(([id,name,equipment])=>({id,name,equipment,family:null,muscle:null}));
  it("honors lift frequency and starting volume without requiring historical sets or inventing loads",()=>{
    const intel=buildGeneratorIntel(newClient({main_goal:"Powerlifting",training_experience:"More than 5 years",training_styles:["Powerlifting"],workout_length_minutes:90},{},["Monday","Tuesday","Thursday","Saturday"]));
    const setup={...intel.recommendation.setup,daysPerWeek:4,sessionMinutes:90,maxSessionMinutes:90,cardio:null};
    const {program,strategy}=firstInternalDraft(intel,setup,catalog);
    const first=program.blocks[0];
    const count=(id:string)=>first.days.filter(d=>d.exercises.some(e=>e.exercise_id===id&&e.role==="Primary")).length;
    expect(count("bench")).toBe(3);
    expect(count("deadlift")).toBe(2);
    expect(first.days.flatMap(d=>d.exercises).filter(e=>e.exercise_id==="bench"&&e.role==="Primary").reduce((n,e)=>n+e.sets,0)).toBeGreaterThanOrEqual(9);
    expect(strategy.frequency_targets.find(t=>t.target==="Bench")?.per_week).toBe(3);
    expect(program.blocks.every(b=>b.days.every(d=>d.exercises.every(e=>e.percentage==null)))).toBe(true);
    const e=first.days.flatMap(d=>d.exercises).find(e=>e.exercise_id==="bench")!;
    expect(rxForWeek(e,4).sets).toBeLessThan(e.sets);
  });
  it("schedules explicit muscle priorities and keeps sessions within the selected time",()=>{
    const intel=buildGeneratorIntel(newClient({training_experience:"3–5 years",workout_length_minutes:60}));
    const setup={...intel.recommendation.setup,sessionMinutes:60,maxSessionMinutes:60,cardio:null,priorities:["Biceps","Shoulders"],frequency:[{target:"Biceps",perWeek:2},{target:"Shoulders",perWeek:2}],volume:[{target:"Biceps",setsPerWeek:6},{target:"Shoulders",setsPerWeek:6}]};
    const {program}=firstInternalDraft(intel,setup,catalog);
    const first=program.blocks[0];
    for(const id of ["curl","raise"])expect(first.days.filter(d=>d.exercises.some(e=>e.exercise_id===id)).length).toBe(2);
    for(const day of first.days)expect(estimateDay(day.exercises.map(e=>({name:e.exercise_name,equipment:catalog.find(c=>c.id===e.exercise_id)?.equipment,sets:e.sets,reps:e.reps,restSeconds:e.rest_seconds??null}))).minutes).toBeLessThanOrEqual(60);
  });
  it("never prescribes equipment not on file for a deliberate bodyweight-only setup",()=>{
    const intel=buildGeneratorIntel(newClient({equipment:["Bodyweight only"],training_location:"Home gym"}));
    const setup={...intel.recommendation.setup,cardio:null};
    const {program}=firstInternalDraft(intel,setup,catalog);
    expect(program.blocks.flatMap(b=>b.days.flatMap(d=>d.exercises)).every(e=>catalog.find(c=>c.id===e.exercise_id)?.equipment==="bodyweight")).toBe(true);
  });
});


describe("training evidence maturity", () => {
  const report = (workingSets: number, sessions: number, trainedWeeks: number) => {
    const base = buildGeneratorIntel(newClient({})).history;
    return { ...base, coverage: { ...base.coverage, workingSets, loggedSets: workingSets + 5, completedDays: sessions, partialDays: 0 }, weeks: Array.from({length:trainedWeeks}, () => ({workingSetsLogged:1})) as typeof base.weeks };
  };
  it("distinguishes warmups and sparse records from repeatable working-set history", () => {
    expect(dataMaturity(report(0,0,0)).stage).toBe("cold_start");
    expect(dataMaturity(report(1,1,1)).stage).toBe("calibrating");
    expect(dataMaturity(report(20,4,2)).stage).toBe("developing");
    expect(dataMaturity(report(40,8,4)).stage).toBe("established");
    expect(dataMaturity(report(100,20,8), report(0,0,0)).stage).toBe("calibrating");
  });
  it("recommends onboarding-derived doses for sparse training, not a misleading average", () => {
    const rec = sparse();
    rec.goals = goals({training_experience:"More than 5 years"});
    const intel = buildGeneratorIntel(rec);
    expect(intel.firstProgram).toBe(false);
    expect(dataMaturity(intel.history,intel.prev).stage).toBe("calibrating");
    expect(intel.recommendation.why.volume?.source).toBe("Early calibration");
    const brief = buildBrief(intel,{setup:intel.recommendation.setup,edited:[],conflicts:[],redistribution:null});
    expect(brief.text).toContain("Evidence maturity: calibrating");
    expect(brief.text).toContain("Do not increase weekly sets from sparse data.");
  });
  it("does not equate evidence maturity with athlete experience", () => {
    expect(maturityGuidance(dataMaturity(report(1,1,1)))).toContain("not the athlete's training age");
  });
});
