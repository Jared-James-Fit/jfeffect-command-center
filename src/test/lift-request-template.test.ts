import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeLiftDraft, liftRequestCount, liftRequestQuestions, validateLiftDraft, liftRequestHint, LIFT_REQUEST_GUIDANCE, FINAL_PREP_INSTRUCTIONS, liftRequestInstructions, liftRequestShareText, finalPrepView, materializeExpandableFinalPrep, isExpandableFinalPrepDraft, visibleFinalPrepItems } from "@/lib/lift-request-template";
const ids = () => { let i=0; return ()=>String(++i); };
describe("lift request draft",()=>{
  it("creates three initial rows and 36 optional private slots with private native video fields",()=>{
    const draft=makeLiftDraft("final",ids());
    expect(liftRequestCount(draft)).toBe(3);
    expect(isExpandableFinalPrepDraft(draft)).toBe(true);
    const questions=liftRequestQuestions(materializeExpandableFinalPrep(draft,()=>crypto.randomUUID()));
    expect(questions.filter(q=>q.question_type==="video")).toHaveLength(36);
    expect(questions.every(q=>!q.required)).toBe(true);
    expect(questions.map(q=>q.order_index)).toEqual(questions.map((_,i)=>i));
    expect(new Set(questions.map(q=>(q.validation.lift_request as {item_id:string}).item_id)).size).toBe(36);
  });
  it("gives athletes specific lift choices and instructions",()=>{
    const d=makeLiftDraft("final",ids());
    expect(d.instructions).toBe(FINAL_PREP_INSTRUCTIONS);
    expect(d.groups[0].items.map(i=>i.title)).toEqual(["Lift 1"]);
    expect(d.groups.every(g=>g.items.length===1&&g.items.every(i=>!liftRequestHint(i.title)))).toBe(true);
    expect(d.instructions).toContain("rep sets");
    expect(d.instructions).toContain("at least one recent heavy set for each lift from your current prep, if possible");
    expect(d.instructions).toContain("better idea of how you’re lifting");
    expect(d.instructions).not.toContain("warm-up");
    expect(liftRequestHint("Final warm-up before heaviest lift")).toContain("immediately before");
    expect(LIFT_REQUEST_GUIDANCE).toContain("You can submit an incomplete form");
    expect(liftRequestHint("1st heaviest of prep")).toBeTruthy();
    expect(liftRequestHint("custom title")).toBe("");
  });
  it("shows the approved instructions once and preserves custom wording",()=>{
    expect(liftRequestInstructions(FINAL_PREP_INSTRUCTIONS)).toBe(FINAL_PREP_INSTRUCTIONS);
    expect(liftRequestInstructions("Share at least one recent heavy set for each lift if possible. Singles and rep sets are welcome. Add more if you think they’ll give me a better idea of how you lift. Include weight, reps, RPE and video where possible.")).toBe(FINAL_PREP_INSTRUCTIONS);
    expect(liftRequestInstructions("Share your three heaviest successfully completed lifts from this competition prep, ranked by weight (not RPE), for each exercise. Choose three separate lifts and include the final warm-up before your heaviest lift. This helps your coach review technique, strength and potential competition attempts.")).toContain("last warm-up");
    expect(liftRequestInstructions("Send your last heavy single.")).toBe("Send your last heavy single.\n\n"+LIFT_REQUEST_GUIDANCE);
    expect(liftRequestInstructions(null)).toBe(LIFT_REQUEST_GUIDANCE);
  });
  it("shares readable requests with athletes outside the app",()=>{const d=makeLiftDraft("final",ids());const text=liftRequestShareText(d);expect(text).toContain("from your current prep");expect(text).toContain("Squat");expect(text).toContain("Bench Press");expect(text).toContain("Deadlift");expect(text).toContain("another coach");expect(text).toContain("No need to record or perform new lifts");expect(text).not.toContain("/portal/");});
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

describe("previously issued final prep requests",()=>{
  const legacy=()=> {
    const draft=makeLiftDraft("final",ids());
    draft.instructions="Please share your 3 heaviest completed lifts from this prep and your last warm-up before your heaviest lift.\n\n"+LIFT_REQUEST_GUIDANCE;
    const titles=["Heaviest lift","2nd heaviest lift","3rd heaviest lift","Final warm-up before heaviest lift"];
    for(const g of draft.groups)g.items=titles.map((title,index)=>({id:g.id+"-"+index,title,instructions:""}));
    const questions=liftRequestQuestions(draft).map((q,i)=>({...q,id:"q-"+i,form_id:"old-form"}));
    return {form:{title:draft.title,description:draft.instructions,settings:{lift_request:true}},questions};
  };
  it("displays nine slots, short labels and new instructions without mutating historical question IDs",()=>{
    const {form,questions}=legacy();
    const original=JSON.stringify(questions);
    const view=finalPrepView(form,questions)!;
    expect(view).not.toBeNull();
    expect(view.instructions).toBe(FINAL_PREP_INSTRUCTIONS);
    expect([...view.titles.values()]).toEqual(["Lift 1","Lift 2","Lift 3","Lift 1","Lift 2","Lift 3","Lift 1","Lift 2","Lift 3"]);
    expect(questions.filter(q=>q.question_type==="video"&&!view.hidden.has(q.id))).toHaveLength(9);
    expect(questions.filter(q=>q.question_type==="video"&&view.hidden.has(q.id))).toHaveLength(3);
    expect(JSON.stringify(questions)).toBe(original);
  });
  it("does not change custom requests, required warm-ups or new templates",()=>{
    const {form,questions}=legacy();
    expect(finalPrepView({...form,description:"Coach-specific instructions"},questions)).toBeNull();
    expect(finalPrepView({...form,title:"Attempt Selection"},questions)).toBeNull();
    expect(finalPrepView(form,questions.map((q,i)=>i===0?{...q,required:true}:q))).toBeNull();
    expect(finalPrepView({...form,description:FINAL_PREP_INSTRUCTIONS},questions)).toBeNull();
  });
});

describe("expandable final prep",()=>{
  it("starts with one row, reveals requested and saved rows including gaps",()=>{
    const items=Array.from({length:12},(_,i)=>({id:String(i+1)}));
    expect(visibleFinalPrepItems(items,new Set(),()=>false).map(i=>i.id)).toEqual(["1"]);
    expect(visibleFinalPrepItems(items,new Set(["2"]),i=>i.id==="7").map(i=>i.id)).toEqual(["1","2","7"]);
  });
  it("supports all 12 slots per lift and never expands a customized draft",()=>{
    const draft=makeLiftDraft("final",ids());
    const expanded=materializeExpandableFinalPrep(draft,()=>crypto.randomUUID());
    const questions=liftRequestQuestions(expanded).map((q,i)=>({...q,id:"q-"+i,form_id:"new"}));
    const form={title:draft.title,description:draft.instructions,settings:{lift_request:true,dynamic_final_prep:true}};
    const view=finalPrepView(form,questions);
    expect(view?.titles.size).toBe(36);
    expect(view?.instructions).toBe(FINAL_PREP_INSTRUCTIONS);
    expect(finalPrepView({...form,description:"Share at least one recent heavy set for each lift if possible. Singles and rep sets are welcome. Add more if you think they’ll give me a better idea of how you lift. Include weight, reps, RPE and video where possible."},questions)?.instructions).toBe(FINAL_PREP_INSTRUCTIONS);
    expect(view?.hidden.size).toBe(0);
    draft.groups[0].items[0].title="My heavy set";
    expect(materializeExpandableFinalPrep(draft)).toBe(draft);
  });
});

describe("final prep messenger count",()=>{
  it("uses the same final prep view as the form and never shows capacity as the target",()=>{
    const card=readFileSync("src/components/messages/messenger-checkin-card.tsx","utf8");
    expect(card).toContain("const prepView=finalPrepView(form,");
    expect(card).toContain("!prepView?.hidden.has(q.id)");
    expect(card).toContain("expandable:!!prepView");
    expect(card).toContain('status.liftProgress.done===1?"lift":"lifts"');
    expect(card).toContain('} added` : `${status.liftProgress.done} of ${status.liftProgress.total} lifts provided');
  });
});
