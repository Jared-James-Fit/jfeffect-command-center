import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  directionSend,
  runInstructions,
  sameInstructions,
} from "@/lib/program-intel/direction-send";

const base = {
  notes: "Bench is the priority. Deadlift once a week.",
  used: null as string | null,
  blocked: false,
  cleo: true,
};

describe("Tell Cleo: what Send does", () => {
  it("has nothing to send with an empty box", () => {
    expect(directionSend({ ...base, stage: "setup", notes: "  \n " })).toBeNull();
  });

  it("writes the strategy when nothing is running", () => {
    const s = directionSend({ ...base, stage: "setup" })!;
    expect(s.action).toBe("strategy");
    expect(s.label).toBe("Send to Cleo");
    expect(directionSend({ ...base, stage: "setup", cleo: false })!.label).not.toMatch(/Cleo/);
  });

  it("never sends past a setup conflict that stops a run", () => {
    for (const stage of ["setup", "strategy_ready", "draft_ready", "draft_error"] as const) {
      const s = directionSend({ ...base, stage, used: "older words", blocked: true })!;
      expect(s.action).toBeNull();
      expect(s.hint).toMatch(/conflicts/);
    }
  });

  it("rewrites a waiting strategy only when the instructions changed after it", () => {
    expect(directionSend({ ...base, stage: "strategy_ready", used: "Squat first." })!.action).toBe(
      "rewrite",
    );
    const same = directionSend({
      ...base,
      stage: "strategy_ready",
      used: "Bench is the priority.\nDeadlift once a week.",
    })!;
    expect(same.action).toBeNull();
    expect(same.hint).toMatch(/follows these/);
  });

  it("builds a new draft beside a waiting one when the instructions changed", () => {
    const s = directionSend({ ...base, stage: "draft_ready", used: "" })!;
    expect(s.action).toBe("rebuild");
    expect(s.hint).toMatch(/Earlier programs/);
    expect(directionSend({ ...base, stage: "draft_ready", used: base.notes })!.action).toBeNull();
  });

  it("starts a stopped run over with new words, and points at Try again with the same ones", () => {
    expect(directionSend({ ...base, stage: "draft_error", used: "x" })!.action).toBe("restart");
    expect(directionSend({ ...base, stage: "strategy_error", used: "x" })!.action).toBe("restart");
    expect(directionSend({ ...base, stage: "draft_error", used: base.notes })!.hint).toMatch(
      /try it again/,
    );
  });

  it("never sends while a run is going, and says whether these are in it", () => {
    for (const stage of ["strategy_running", "building"] as const) {
      expect(directionSend({ ...base, stage, used: "x" })!.action).toBeNull();
      expect(directionSend({ ...base, stage, used: "x" })!.hint).toMatch(
        /Send these once it's done/,
      );
      expect(directionSend({ ...base, stage, used: base.notes })!.hint).not.toMatch(
        /once it's done/,
      );
    }
  });

  it("reads a run's instructions from its setup and ignores spacing", () => {
    expect(runInstructions(null)).toBeNull();
    expect(runInstructions({ options: { setup: { coachNotes: "a" } } })).toBe("a");
    expect(runInstructions({ options: {} })).toBe("");
    expect(sameInstructions(" A  b\nc ", "A b c")).toBe(true);
    expect(sameInstructions("A", "B")).toBe(false);
  });
});

describe("Tell Cleo: wiring", () => {
  const card = readFileSync("src/components/program-intel/workflow/coach-direction.tsx", "utf8");
  const ws = readFileSync("src/components/program-intel/generator/workstation.tsx", "utf8");
  const review = readFileSync("src/components/program-intel/generator/strategy-view.tsx", "utf8");

  it("the card has a Send button and ⌘/Ctrl+Enter", () => {
    expect(card).toMatch(/data-direction-send/);
    expect(card).toMatch(/e\.metaKey \|\| e\.ctrlKey/);
  });

  it("the workstation hands the card what Send does", () => {
    expect(ws).toMatch(/send=\{stage === "setup" \?/);
    expect(ws).toContain("onClick: buildNext");
    expect(card).toContain('data-testid="gen-fast"');
    expect(card).toContain("if (primary) { if (!primary.disabled) primary.onClick(); return; }");
    expect(ws).toMatch(/onSend=\{\(\) => void sendDirection\(\)\}/);
  });

  it("a strategy written before new instructions says so and leads with the rewrite", () => {
    expect(ws).toMatch(/staleInstructions=\{strategyStale\}/);
    expect(review).toMatch(/data-strategy-stale/);
    expect(review).toMatch(/Build it as written/);
  });

  it("keeps the typed instructions on the phone when a run was started from older ones", () => {
    expect(ws).toMatch(
      /if \(!extra\.engine && sameInstructions\(runSetup\.coachNotes, setup\?\.coachNotes\)\) clearDirectionDraft\(clientId\)/,
    );
  });
});


describe("targeted program editing", () => {
  it("offers current-program editing even with an empty instruction and offers draft editing separately", () => {
    const card = readFileSync("src/components/program-intel/workflow/coach-direction.tsx", "utf8");
    const ws = readFileSync("src/components/program-intel/generator/workstation.tsx", "utf8");
    const draft = readFileSync("src/components/program-intel/generator/draft-view.tsx", "utf8");
    expect(card).toContain("{onAdjustCurrent && <Button");
    expect(card).toContain("Edit current program");
    expect(ws).toContain("onImproveDraft={(blockId,title)=>setDraftAdjust({blockId,title})}");
    expect(ws).toContain("focusBlockId: adjust.blockId");
    expect(ws).toContain("focusBlockId:draftAdjust.blockId");
    expect(draft).toContain("Improve this draft");
    expect(draft).toContain("!editedDraft && <Scorecard");
  });

  it("separates draft and assigned blocks and refuses missing targets", async () => {
    const {scopedProgramBlocks} = await import("@/lib/program-ai/load.server");
    const blocks = [
      {id:"a1",prep_id:"p1",client_visible:true,start_date:"2026-11-01",end_date:"2026-12-20"},
      {id:"a2",prep_id:"p1",client_visible:true,start_date:"2026-12-21",end_date:"2027-01-20"},
      {id:"other",prep_id:"p2",client_visible:true,start_date:"2026-12-01",end_date:"2027-01-01"},
      {id:"d1",client_visible:false,start_date:null,end_date:null},
      {id:"d2",client_visible:false,start_date:null,end_date:null},
      {id:"d3",client_visible:false,start_date:null,end_date:null},
    ];
    const ids=(focus?:string,group?:string[])=>scopedProgramBlocks(blocks,"2026-12-01",focus,group).map(b=>b.id);
    expect(ids()).toEqual(["a1","a2","other"]);
    expect(ids("a1")).toEqual(["a1","a2"]);
    expect(ids("d1",["d1","d2","other"])).toEqual(["d1","d2"]);
    expect(ids("d1")).toEqual(["d1"]);
    expect(()=>ids("missing")).toThrow(/no longer available/);
  });

  it("checks the scope again at Apply and requires review of the revised draft", () => {
    const apply = readFileSync("src/lib/program-ai/apply.server.ts", "utf8");
    const fns = readFileSync("src/lib/program-intel/intel.functions.ts", "utf8");
    expect(apply).toContain("edit.result.scopeSignature !== programScopeSignature(snap)");
    expect(apply).toContain("if (!hiddenDraft && (built.schedule || structural))");
    expect(apply).toContain("draftEdited:true");
    expect(fns).toContain('job.result?.draftEdited === true) && !data.acknowledgeAudit');
  });
});
