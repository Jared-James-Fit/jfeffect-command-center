import { describe, expect, it } from "vitest";
import { buildProgramRoadmap, isProgramRoadmapRequest, personalizeProgramRoadmap, PROGRAM_ROADMAP_REQUEST, programRoadmapText } from "./extension-roadmap";
import type { ProgramSnapshot } from "./types";

const snap = (...blocks: number[][]): ProgramSnapshot => ({
  today: "2026-12-05",
  blocks: blocks.map((work, index) => ({
    name: `Coach block ${index + 1}`, weekCount: work.length, start: index === 0 ? "2026-12-07" : null,
    weeks: work.map((sets, i) => ({weekIndex: i + 1, days: [{ rows: sets ? [{ exerciseId: "squat", name: "Pause squat", sets, reps: "5" }] : [] }]})),
  })),
} as unknown as ProgramSnapshot);
const four = [3, 3, 3, 3];
const positions = (plan: ReturnType<typeof buildProgramRoadmap>) => plan.blocks.map(b => [b.number, ...b.weeks.map(w => w.week)]);

describe("continuing an authored program", () => {
  it("maps only weeks 5–12 across two distinct new blocks for a four-week base", () => {
    const plan = buildProgramRoadmap(snap(four), {brain:"powerlifting"});
    expect(positions(plan)).toEqual([[2,5,6,7,8],[3,9,10,11,12]]);
    expect(plan.writtenWeeks).toBe(4);
    expect(plan.blocks[0].weeks[0].focus).toContain("Pause squat");
    expect(plan.blocks[1].weeks[0].focus).not.toBe(plan.blocks[0].weeks[0].focus);
    expect(programRoadmapText(plan)).toContain("outline");
  });
  it("preserves the existing block, fills only its gaps and plans the remaining block", () => {
    const program = snap(four, [3,0,3,0]);
    const before = structuredClone(program);
    const plan = buildProgramRoadmap(program);
    expect(positions(plan)).toEqual([[2,6,8],[3,9,10,11,12]]);
    expect(plan.blocks[0]).toMatchObject({existing: true, title:"Coach block 2"});
    expect(program).toEqual(before);
    expect(buildProgramRoadmap(program)).toEqual(plan);
  });
  it("handles empty and partly authored bases and programs longer than the horizon", () => {
    expect(buildProgramRoadmap(snap([0, 0])).blocks).toEqual([]);
    expect(buildProgramRoadmap(snap([3, 0])).blocks).toEqual([]);
    expect(buildProgramRoadmap(snap(four, four, four, four)).blocks).toEqual([]);
    expect(positions(buildProgramRoadmap(snap(four, four)))).toEqual([[3,9,10,11,12]]);
    expect(positions(buildProgramRoadmap(snap([3,3], [3,3], [3,3])))).toEqual([[3,7,8,9,10,11,12]]);
    expect(buildProgramRoadmap(snap(Array(12).fill(3))).note).toContain("weeks 1–4 / weeks 5–8 / weeks 9–12");
    expect(buildProgramRoadmap(snap([3,3,3], Array(9).fill(3))).note).toContain("weeks 1–3 / weeks 4–8 / weeks 9–12");
  });
  it("stops at an earlier dated goal and keeps partial historical weeks untouched", () => {
    const program = snap(four, [3,0,3,0]);
    program.blocks[1].weeks[1].days[0].lock = "started";
    const plan = buildProgramRoadmap(program, {deadlines:[{name:"Meet", kind:"meet", date:"2027-01-28", source:"meet"}]});
    expect(positions(plan)).toEqual([[2,8]]);
    expect(plan.note).toContain("week 8");
    program.blocks[1].start = "2027-02-01";
    const withBreak = buildProgramRoadmap(program, {deadlines:[{name:"Meet",kind:"meet",date:"2027-01-28",source:"meet"}]});
    expect(withBreak.targetWeeks).toBe(4);
    expect(withBreak.blocks).toEqual([]);
    const shortPrep = buildProgramRoadmap(snap(four), {deadlines:[{name:"Meet",kind:"meet",date:"2027-01-15",source:"meet"}]});
    expect(positions(shortPrep)).toEqual([[2,5,6]]);
  });
  it("rejects duplicate, extra and missing AI slots while preserving coach block titles", () => {
    const plan = buildProgramRoadmap(snap(four, [3,0,0,0]));
    const copy = structuredClone(plan);
    copy.blocks[0].title = "Overwrite";
    copy.blocks[1].title = "New phase";
    expect(personalizeProgramRoadmap(plan, JSON.stringify(copy))?.blocks.map(x => x.title)).toEqual(["Coach block 2", "New phase"]);
    copy.blocks[1].weeks[0].week = copy.blocks[1].weeks[1].week;
    expect(personalizeProgramRoadmap(plan, JSON.stringify(copy))).toBeNull();
    expect(personalizeProgramRoadmap(plan, "malformed")).toBeNull();
  });
  it("routes roadmap asks without taking over new programming and single-week edits", () => {
    expect(isProgramRoadmapRequest("[Looking at: the whole program]\n"+PROGRAM_ROADMAP_REQUEST)).toBe(true);
    expect(isProgramRoadmapRequest("Can you map out the next few weeks?")).toBe(true);
    expect(isProgramRoadmapRequest("Update the roadmap for a meet")).toBe(true);
    expect(isProgramRoadmapRequest("Generate the next 12 weeks")).toBe(false);
    expect(isProgramRoadmapRequest("Plan a new program for the next 12 weeks")).toBe(false);
    expect(isProgramRoadmapRequest("Plan next week's squat workout")).toBe(false);
  });
});
