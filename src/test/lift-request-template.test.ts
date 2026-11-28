import { describe, expect, it } from "vitest";
import { makeLiftDraft, liftRequestCount, liftRequestQuestions, validateLiftDraft, liftRequestHint, LIFT_REQUEST_GUIDANCE, liftRequestShareText } from "@/lib/lift-request-template";
const ids = () => { let i=0; return ()=>String(++i); };
describe("lift request draft",()=>{
  it("creates twelve optional lift groups with private native video fields",()=>{
    const draft=makeLiftDraft("final",ids());
    expect(liftRequestCount(draft)).toBe(12);
    const questions=liftRequestQuestions(draft);
    expect(questions.filter(q=>q.question_type==="video")).toHaveLength(12);
    expect(questions.every(q=>!q.required)).toBe(true);
    expect(questions.map(q=>q.order_index)).toEqual(questions.map((_,i)=>i));
    expect(new Set(questions.map(q=>(q.validation.lift_request as {item_id:string}).item_id)).size).toBe(12);
  });
  it("gives athletes specific lift choices and instructions",()=>{
    const d=makeLiftDraft("final",ids());
    expect(d.instructions).toContain("ranked by weight (not RPE)");
    expect(d.groups[0].items.map(i=>i.title)).toEqual(["Heaviest lift","2nd heaviest lift","3rd heaviest lift","Final warm-up before heaviest lift"]);
    expect(d.groups.every(g=>g.items.every(i=>!!liftRequestHint(i.title)))).toBe(true);
    expect(liftRequestHint("Final warm-up before heaviest lift")).toContain("immediately before");
    expect(LIFT_REQUEST_GUIDANCE).toContain("Do not perform new lifts");
    expect(liftRequestHint("1st heaviest of prep")).toBeTruthy();
    expect(liftRequestHint("custom title")).toBe("");
  });
  it("shares readable requests with athletes outside the app",()=>{const d=makeLiftDraft("final",ids());const text=liftRequestShareText(d);expect(text).toContain("Squat:");expect(text).toContain("Bench Press:");expect(text).toContain("Deadlift:");expect(text).toContain("another coach");expect(text).toContain("No need to record or perform new lifts");expect(text).not.toContain("/portal/");});
  it("does not accept an empty or unnamed request",()=>{
    const d=makeLiftDraft("custom",ids()); expect(validateLiftDraft(d)).not.toBeNull();
    d.groups[0].items.push({id:"a",title:"",instructions:""}); expect(validateLiftDraft(d)).not.toBeNull();
    d.groups[0].items[0].title="Last warm-up"; expect(validateLiftDraft(d)).toBeNull();
  });
  it("keeps identity after title and order changes",()=>{
    const d=makeLiftDraft("final",ids()); const id=d.groups[0].items[0].id;
    d.groups[0].items[0].title="Opener practice"; d.groups[0].items.reverse();
    const q=liftRequestQuestions(d).find(q=>(q.validation.lift_request as {item_id:string}).item_id===id);
    expect(q?.label).toContain("Opener practice");
  });
});

import {liftNumberIssue} from "@/lib/lift-request-template";
import type {NfQuestion} from "@/lib/native-forms";
describe("lift metric validation",()=>{const qs=liftRequestQuestions(makeLiftDraft("final",ids())) as NfQuestion[];const weight=qs.find(q=>q.validation.lift_request&&(q.validation.lift_request as {field:string}).field==="weight")!;const rpe=qs.find(q=>q.validation.lift_request&&(q.validation.lift_request as {field:string}).field==="rpe")!;it("accepts unit objects and missing values without blocking partial submission",()=>{expect(liftNumberIssue(weight,{value:"250",unit:"kg"})).toBeNull();expect(liftNumberIssue(weight,{value:"551",unit:"lb"})).toBeNull();expect(liftNumberIssue(weight,{value:"",unit:"kg"})).toBeNull();expect(liftNumberIssue(weight,{value:"-1",unit:"kg"})).not.toBeNull();});it("accepts half point RPE and rejects out of range",()=>{expect(liftNumberIssue(rpe,"8.5")).toBeNull();expect(liftNumberIssue(rpe,"")).toBeNull();expect(liftNumberIssue(rpe,"11")).not.toBeNull();});});