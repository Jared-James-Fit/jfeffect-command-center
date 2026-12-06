import { beforeEach, describe, expect, it, vi } from "vitest";
import { runProgramAiEdit, rankedReviewChanges } from "./worker.server";
import { applyEdit } from "./apply.server";
import { snapshotFingerprint } from "./conversation";
import { FIRST_BLOCK_BRIEF } from "./authoring-readiness";
import { PROGRAM_ROADMAP_REQUEST } from "./extension-roadmap";
import { EXPERT_REVIEW_ASK } from "./expert-review-asks";
import type { ProgramSnapshot } from "./types";

const io = vi.hoisted(() => ({
  snapshot: vi.fn(), allowed: vi.fn(), model: vi.fn(), intel: vi.fn(), review: vi.fn(),
}));
vi.mock("./load.server", () => ({
  loadClientSnapshot: io.snapshot, loadTemplateSnapshot: io.snapshot,
  isUnassignedProgram: () => false, programScopeSignature: () => "b:assigned",
  loadCatalog: async () => [], loadRules: async () => [],
}));
vi.mock("@/lib/ai-consent/consent.server", () => ({clientAllowsAi: io.allowed}));
vi.mock("@/lib/ai/model-client.server", () => ({callModel: io.model, ModelHttpError: class extends Error {}}));
vi.mock("@/lib/program-intel/load", () => ({loadIntelRecords: io.intel}));
vi.mock("@/lib/program-intel/intelligence", () => ({buildGeneratorIntel: () => ({
  recommendation: {setup: {brain:"powerlifting", maxSessionMinutes:60, restrictions:[], equipment:null}},
  ctx:{unit:"kg",competition:{next:null},goals:{longTerm:null}}, history:{lifts:[]}, development:{progression:[],missing:[]},
})}));
vi.mock("@/lib/program-intel/brief", () => ({buildBrief: () => ({text:"",warnings:[]}), setupText: () => ""}));
vi.mock("@/lib/strength-intel/read", () => ({fetchStrengthIntel: async () => null}));
vi.mock("@/lib/client-intel/brief.server", () => ({otherPlansForTraining: async () => null}));
vi.mock("./internal-edit", () => ({internalProgramReply: io.review}));

const complete = (kind: "client" | "template", written: boolean): ProgramSnapshot => ({
  kind, today:"2026-12-05", title:"Strength", unit:"kg", trainingDays:["mon"], blocks:[{
    id:"b", ref:"B1", name:"Strength base", visible:true, start:"2026-12-07",
    weeks: Array.from({length: 4}, (_, i) => ({id:"w"+i, ref:"B1W"+(i+1), weekIndex:i+1, days:[{
      id:"d"+i, ref:"B1W"+(i+1)+"D1", dayIndex:1, rows: written ? [{id:"r"+i, ref:"B1W"+(i+1)+"D1E1", name:"Squat", exerciseId:"s", reps:"5", sets:3}] : [],
    }]})),
  }],
} as unknown as ProgramSnapshot);

/** Minimal query fake that records every mutation, including attempts to write to program tables. */
function editorDb(instruction: string, kind: "client" | "template" = "client", earlier: unknown[] = []) {
  const writes: Array<{table:string; value:any}> = [];
  const edit = {id:"turn", thread_id:"thread", status:"pending", attempts:0, target_kind:kind, focus_block_id:"b",
    client_id:kind === "client" ? "client" : null, template_id:kind === "template" ? "tpl" : null,
    created_by:"coach", created_at:"2026-12-05T12:00:00Z", instruction};
  const db = {
    rpc: async () => ({data: true}),
    from(table: string) {
      let mutation: Record<string, unknown> | null = null;
      let previous = false, single = false;
      const query: any = {
        select() {return query;}, eq() {return query;}, in() {return query;}, limit() {return query;}, order() {return query;},
        lt() {previous = true; return query;}, maybeSingle() {single = true; return query;},
        update(value:any) {mutation = value; writes.push({table, value}); return query;},
        insert(value:any) {mutation = value; writes.push({table, value}); return query;},
        then(resolve: Function, reject: Function) {
          const data = table === "program_ai_edits" ? mutation ? (single ? {...edit, ...mutation} : null) : previous ? earlier : [edit] : single ? null : [];
          return Promise.resolve({data, error:null}).then(resolve as any, reject as any);
        },
      };
      return query;
    },
  };
  return {db, writes, last: () => [...writes].reverse().find(w => w.value.result)?.value.result};
}

beforeEach(() => {
  vi.clearAllMocks();
  io.intel.mockResolvedValue({client: {preferred_weight_unit:"kg"}, maxes:[]});
  io.allowed.mockResolvedValue({ok:false});
  io.review.mockReturnValue({intent:"question", answer:"Review the existing squat work.", changes:[], drop:[], analysis:[], questions:[], remember:[]});
});

describe("coach planning turns in the program editor worker", () => {
  it.each([PROGRAM_ROADMAP_REQUEST, EXPERT_REVIEW_ASK.powerlifting, "Optimize this program"])("asks for an authored block before %s", async instruction => {
    const {db, writes, last} = editorDb(instruction);
    io.snapshot.mockResolvedValue({snap: complete("client", false), meta:new Map()});
    expect(await runProgramAiEdit(db, "turn")).toMatchObject({status:"ready"});
    expect(last()).toMatchObject({answer:FIRST_BLOCK_BRIEF, changes:[], proposal:[], generate:null});
    expect(io.model).not.toHaveBeenCalled();
    expect(io.intel).not.toHaveBeenCalled();
    expect(writes.every(x => x.table === "program_ai_edits")).toBe(true);
  });
  it("maps an opted-out client's program without carrying pending edits or writing workouts", async () => {
    const previous = [{id:"earlier",status:"ready",target_kind:"client",client_id:"client",instruction:"Update cue",result:{
      proposal:[{id:"c1",title:"Previous cue edit",ops:[{op:"update",rows:["B1W1D1E1"],set:{notes:"Prior proposal"}}]}],
    }}];
    const {db, writes, last} = editorDb(PROGRAM_ROADMAP_REQUEST, "client", previous);
    io.snapshot.mockResolvedValue({snap:complete("client", true), meta:new Map()});
    expect(await runProgramAiEdit(db, "turn")).toMatchObject({status:"ready"});
    expect(last()).toMatchObject({changes:[], proposal:[], generate:null, extensionRoadmap:{writtenWeeks:4}});
    expect(last().extensionRoadmap.blocks.map((b:any) => b.weeks.map((w:any) => w.week))).toEqual([[5,6,7,8],[9,10,11,12]]);
    expect(io.allowed).toHaveBeenCalledWith("client");
    expect(io.model).not.toHaveBeenCalled();
    expect(writes.every(x => x.table === "program_ai_edits")).toBe(true);
  });
  it("lets the next refinement pick up the original pending changes after a read-only roadmap", async () => {
    const snap = complete("client", true);
    const saved = {id:"c1",title:"Coach cue",why:"Keep the brace",basis:"requested",evidence:[],ops:[{op:"update",rows:["B1W1D1E1"],set:{notes:"Brace"}}]};
    const previous = [
      {id:"edits",status:"ready",target_kind:"client",client_id:"client",instruction:"Update cue",result:{proposal:[saved],fingerprint:snapshotFingerprint(snap)}},
      {id:"outline",status:"ready",target_kind:"client",client_id:"client",instruction:PROGRAM_ROADMAP_REQUEST,result:{planningOnly:true,proposal:[],extensionRoadmap:{}}},
    ];
    const {db, last} = editorDb("Keep that cue", "client", previous);
    io.snapshot.mockResolvedValue({snap, meta:new Map()});
    expect(await runProgramAiEdit(db, "turn")).toMatchObject({status:"ready"});
    expect(last().proposal).toEqual([saved]);
  });
  const cue = {id:"cue", title:"Clarify the cue", why:"Use a consistent brace", basis:"speculative", evidence:[], ops:[{op:"update",rows:["B1W1D1E1"],set:{notes:"Brace before each rep"}}]};
  const reviewReply = {intent:"edit",answer:"Review this cue.",changes:[cue],drop:[],analysis:[],questions:[],remember:[]};
  it.each([EXPERT_REVIEW_ASK.powerlifting, "Optimize this program", "Give me bodybuilding nerd suggestions"])("stores exact client specialist diffs for manual editing only: %s", async ask => {
    const { db, writes, last } = editorDb(ask);
    io.snapshot.mockResolvedValue({snap: complete("client",true),meta:new Map()});
    io.review.mockReturnValue(reviewReply);
    expect(await runProgramAiEdit(db, "turn")).toMatchObject({status:"ready"});
    expect(last()).toMatchObject({planningOnly:true,changes:[],proposal:[],generate:null,builderChangeIds:["cue"],builderSuggestions:[{id:"cue",days:[{rows:[{after:expect.anything()}]}]}]});
    expect(writes.at(-1)?.value.status).toBe("superseded");
    expect(writes.every(w => w.table === "program_ai_edits")).toBe(true);
  });
  it("cannot accept a model's extra operation or unknown suggestion, even with a valid candidate ID", () => {
    const changes = [cue] as Parameters<typeof rankedReviewChanges>[1];
    expect(rankedReviewChanges('{"ids":["cue"]}',changes)).toEqual(changes);
    expect(rankedReviewChanges('{"ids":[]}',changes)).toEqual([]);
    for (const bad of [{ids:["other"]},{ids:["cue","cue"]},{ids:["cue"],ops:[{op:"remove_day"}]},{ids:["cue"],generate:{weeks:12}}])
      expect(rankedReviewChanges(JSON.stringify(bad),changes)).toBeNull();
  });
  it("keeps a specialist review on the selected plan when the provider mistakenly requests generation", async () => {
    const {db, writes, last} = editorDb(EXPERT_REVIEW_ASK.powerlifting, "template");
    io.snapshot.mockResolvedValue({snap:complete("template", true), meta:new Map()});
    io.review.mockReturnValue(reviewReply);
    io.model.mockResolvedValue({text: JSON.stringify({intent:"generate",answer:"Start a new program",generate:{weeks:12}}), ms:1});
    expect(await runProgramAiEdit(db, "turn")).toMatchObject({status:"ready"});
    expect(io.model).toHaveBeenCalledOnce();
    expect(io.review).toHaveBeenCalledOnce();
    expect(last()).toMatchObject({intent:"edit",changes:[{id:"cue"}],proposal:[cue],generate:null});
    expect(writes.every(x => ["program_ai_edits","program_ai_edit_calls"].includes(x.table))).toBe(true);
  });
});

describe("manual review application guard", () => {
  it.each([
    ["Review powerlifting prescriptions", {}], ["Please optimize this plan", {}],
    ["Give me bodybuilding nerd suggestions", {}], ["Keep the cue", {builderChangeIds:["c1"]}],
    ["Keep the cue", {planningOnly:true}],
  ])("rejects a manual or legacy review before reading or writing training for %s", async (instruction, flags) => {
    const read = {select() {return this;},eq() {return this;},maybeSingle: async () => ({data: {
      status:"ready",target_kind:"client",instruction,result:{proposal:[{id:"c1"}], ...flags},
    }})};
    const db = {from: vi.fn().mockReturnValue(read),rpc: vi.fn()};
    await expect(applyEdit({supabase:db,userId:"coach"}, "edit", ["c1"])).rejects.toThrow(/program builder|planning answer/);
    expect(db.from).toHaveBeenCalledTimes(1);
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
