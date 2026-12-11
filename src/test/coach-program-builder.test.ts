/**
 * The coach's program builder: answers in, a program out (no AI), swaps per
 * block, prescriptions made on the server from the final plan.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildPlan,
  defaultDays,
  defaultSetup,
  indexLibrary,
  planToBuiltProgram,
  prescribe,
  setupProblems,
  swapInPlan,
  swapOptions,
  type LibraryExercise,
} from "@/lib/coach-builder/build";

const lib: LibraryExercise[] = [
  { id: "s", name: "Competition Squat", is_competition_lift: true, competition_lift_type: "squat", movement_family: "squat" },
  { id: "b", name: "Competition Bench Press", is_competition_lift: true, competition_lift_type: "bench", movement_family: "bench" },
  { id: "d", name: "Competition Deadlift", is_competition_lift: true, competition_lift_type: "deadlift", movement_family: "deadlift" },
  { id: "ps", name: "Pause Squat", movement_family: "squat" },
  { id: "hbs", name: "High Bar Squat", movement_family: "squat" },
  { id: "cgb", name: "Close Grip Bench Press", movement_family: "bench" },
  { id: "lp", name: "Larsen Press", movement_family: "bench" },
  { id: "dd", name: "Deficit Deadlift", movement_family: "deadlift" },
  { id: "rdl", name: "Romanian Deadlift", movement_family: "deadlift" },
  { id: "lc", name: "Seated Leg Curl", movement_family: "accessory" },
  { id: "llc", name: "Lying Leg Curl", movement_family: "accessory" },
  { id: "row", name: "Chest Supported Row", movement_family: "accessory" },
  { id: "crow", name: "Seated Cable Row", movement_family: "accessory" },
  { id: "pd", name: "Lat Pulldown", movement_family: "accessory" },
  { id: "tp", name: "Tricep Pushdown", movement_family: "accessory" },
  { id: "lr", name: "Dumbbell Lateral Raise", movement_family: "accessory" },
  { id: "bss", name: "Bulgarian Split Squat", movement_family: "accessory" },
  { id: "ht", name: "Barbell Hip Thrust", movement_family: "accessory" },
  { id: "pl", name: "Plank", movement_family: "accessory" },
  { id: "curl", name: "Dumbbell Curl", movement_family: "accessory" },
];

describe("building from the coach's answers", () => {
  it("defaults cover every lift and stay within a day's limit", () => {
    for (const n of [2, 3, 4, 5, 6]) {
      const days = defaultDays(n);
      expect(days).toHaveLength(n);
      for (const l of ["squat", "bench", "deadlift"]) expect(days.some((d) => d.lifts.includes(l as any))).toBe(true);
    }
    expect(setupProblems(defaultSetup())).toEqual([]);
  });

  it("each day has its competition lifts, then variations, then that many accessories", () => {
    const setup = { ...defaultSetup(), days: [{ lifts: ["squat", "bench"] as any, variations: 1, accessories: 3 }, { lifts: ["deadlift"] as any, variations: 1, accessories: 2 }] };
    const plan = buildPlan(setup, lib);
    const [d1, d2] = plan.blocks[0].days;
    expect(d1.title).toBe("Squat + Bench");
    expect(d1.exercises.map((e) => e.role)).toEqual(["Competition", "Competition", "Variation", "Accessory", "Accessory", "Accessory"]);
    expect(d1.exercises.slice(0, 2).map((e) => e.exerciseId)).toEqual(["s", "b"]);
    // squat + bench day: the variation is the bench's (the last-listed lift)
    expect(d1.exercises[2].lift).toBe("bench");
    expect(d2.exercises.map((e) => e.exerciseId).slice(0, 2)).toEqual(["d", "dd"]);
    // no accessory twice in the week
    const acc = plan.blocks[0].days.flatMap((d) => d.exercises.filter((e) => e.role === "Accessory").map((e) => e.exerciseId));
    expect(new Set(acc).size).toBe(acc.length);
  });

  it("variations move on each block; accessories stay", () => {
    const setup = { ...defaultSetup(), blocks: [{ name: "A", weeks: 4, focus: "hypertrophy" as const, deloadLastWeek: true }, { name: "B", weeks: 3, focus: "strength" as const, deloadLastWeek: false }] };
    const plan = buildPlan(setup, lib);
    const v = (b: number) => plan.blocks[b].days[0].exercises.find((e) => e.role === "Variation")!.exerciseId;
    expect(v(0)).not.toBe(v(1));
    const acc = (b: number) => plan.blocks[b].days[0].exercises.filter((e) => e.role === "Accessory").map((e) => e.exerciseId);
    expect(acc(0)).toEqual(acc(1));
  });

  it("a swap changes this block only, or every block", () => {
    const setup = { ...defaultSetup(), blocks: [{ name: "A", weeks: 4, focus: "hypertrophy" as const, deloadLastWeek: true }, { name: "B", weeks: 4, focus: "strength" as const, deloadLastWeek: true }] };
    const plan = buildPlan(setup, lib);
    const i = plan.blocks[0].days[0].exercises.findIndex((e) => e.role === "Accessory");
    const one = swapInPlan(plan, { block: 0, day: 0, index: i }, { exerciseId: "curl", name: "Dumbbell Curl" }, "block");
    expect(one.blocks[0].days[0].exercises[i].exerciseId).toBe("curl");
    expect(one.blocks[1].days[0].exercises[i].exerciseId).toBe(plan.blocks[1].days[0].exercises[i].exerciseId);
    const all = swapInPlan(plan, { block: 0, day: 0, index: i }, { exerciseId: "curl", name: "Dumbbell Curl" }, "all");
    expect(all.blocks[1].days[0].exercises[i].exerciseId).toBe("curl");
  });

  it("swapping a day's main lift leaves the other days' alone", () => {
    const plan = buildPlan({ programName: "", blocks: [{ name: "A", weeks: 4, focus: "hypertrophy", deloadLastWeek: true }, { name: "B", weeks: 4, focus: "strength", deloadLastWeek: true }], days: defaultDays(3) }, lib);
    const out = swapInPlan(plan, { block: 0, day: 0, index: 0 }, { exerciseId: "hbs", name: "High Bar Squat" }, "all");
    expect(out.blocks[0].days[0].exercises[0].exerciseId).toBe("hbs");
    expect(out.blocks[1].days[0].exercises[0].exerciseId).toBe("hbs");
    expect(out.blocks[0].days[2].exercises[0].exerciseId).toBe("s");
  });

  it("swap options: the lift's family for a main lift, similar muscles for an accessory", () => {
    const ix = indexLibrary(lib);
    const opts = swapOptions(ix, { exerciseId: "ps", name: "Pause Squat", role: "Variation", lift: "squat" }).map((e) => e.id);
    expect(opts).toContain("hbs");
    expect(opts).not.toContain("cgb");
    const acc = swapOptions(ix, { exerciseId: "lc", name: "Seated Leg Curl", role: "Accessory", lift: null }).map((e) => e.id);
    expect(acc[0]).toBe("llc");
  });

  it("effort climbs through the block and the last week deloads", () => {
    const rx = prescribe("Competition", "hypertrophy", 4, true);
    expect(rx).toMatchObject({ sets: 4, reps: "6", rpe: "6.5" });
    expect(rx.weeks.map((w) => w.rpe)).toEqual(["7.5", "8", "6"]);
    expect(rx.weeks[2].sets).toBe(3);
    const acc = prescribe("Accessory", "strength", 4, false);
    expect(acc).toMatchObject({ rir: "2", rpe: null });
  });

  it("the saved program is the plan, prescribed on the server", () => {
    const p = planToBuiltProgram(buildPlan(defaultSetup(), lib), "Squat Program");
    expect(p.program_name).toBe("Squat Program");
    expect(p.blocks[0].days[0].exercises[0]).toMatchObject({ exercise_id: "s", role: "Primary", sets: 4 });
  });
});

describe("who gets what", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("Program Intelligence is the admin's alone, on the server", () => {
    const fns = read("src/lib/program-intel/intel.functions.ts");
    const gate = fns.slice(fns.indexOf("async function assertCoach("), fns.indexOf("export const programIntelAiAccessFn"));
    // a coach gets through only for Cleo's AI-availability preflight
    expect(gate).toMatch(/if \(admin\) return "admin";\s*if \(opts\.cleoPreflight\)/);
    expect(fns.match(/cleoPreflight: true/g)).toHaveLength(1);
    expect(read("src/lib/program-intel/jobs.server.ts")).toContain('if (!isAdmin) throw new Error("Program Intelligence is for the JF Effect admin.");');
  });

  it("coaches are sent to the builder; its pages and links are the admin's", () => {
    for (const p of ["src/routes/_authenticated/admin/client-programs.$clientId.intelligence.tsx", "src/routes/_authenticated/admin/client-programs.$clientId.next-program.tsx"]) {
      expect(read(p)).toContain("<ProgramIntelAdminOnly clientId={clientId}>");
    }
    expect(read("src/components/program-intel/admin-only.tsx")).toContain('if (role !== "admin") return <Navigate to="/admin/client-programs/$clientId/generator"');
    const tab = read("src/components/clients/client-training-tab.tsx");
    expect(tab.match(/isAdmin \? \(/g)?.length).toBeGreaterThanOrEqual(3);
    expect(read("src/components/program-ai/edit-with-ai.tsx")).toContain("{r.generate && clientId && isAdmin && (");
  });

  it("two ways in: Build a program (blank, straight into the builder) and Generate a program", () => {
    const tab = read("src/components/clients/client-training-tab.tsx");
    expect(tab).toContain('title="Build a program" text="Start blank and go straight into the program builder." onClick={onNew}');
    // the admin's Generate is Program Intelligence; a coach's is the question-led generator
    expect(tab).toContain('title="Generate a program" text="From their training so far');
    expect(tab).toContain('title="Generate a program" text="Answer a few questions');
    expect(tab).toContain('to: "/admin/client-programs/$clientId/generator"');
    expect(tab).not.toContain("Build a new block");
  });

  it("the builder's server function lets the client's coach in and makes prescriptions itself", () => {
    const fn = read("src/lib/coach-builder/coach-builder.functions.ts");
    expect(fn).toContain('rpc("is_assigned_coach", { _client_id: clientId })');
    expect(fn).toContain("const program = planToBuiltProgram(plan,");
    expect(fn).not.toMatch(/sets:\s*z\./);
  });
});
