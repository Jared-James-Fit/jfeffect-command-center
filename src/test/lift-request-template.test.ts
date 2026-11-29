import { describe, expect, it } from "vitest";
import { makeLiftDraft, liftRequestCount, liftRequestQuestions, validateLiftDraft, liftRequestHint, LIFT_REQUEST_GUIDANCE, FINAL_PREP_INSTRUCTIONS, liftRequestInstructions, liftRequestShareText, legacyFinalPrepView } from "@/lib/lift-request-template";
const ids = () => { let i=0; return ()=>String(++i); };
describe("lift request draft",()=>{
  it("creates nine optional lift groups with private native video fields",()=>{
    const draft=makeLiftDraft("final",ids());
    expect(liftRequestCount(draft)).toBe(9);
    const questions=liftRequestQuestions(draft);
    expect(questions.filter(q=>q.question_type==="video")).toHaveLength(9);
    expect(questions.every(q=>!q.required)).toBe(true);
    expect(questions.map(q=>q.order_index)).toEqual(questions.map((_,i)=>i));
    expect(new Set(questions.map(q=>(q.validation.lift_request as {item_id:string}).item_id)).size).toBe(9);
  });
  it("gives athletes specific lift choices and instructions",()=>{
    const d=makeLiftDraft("final",ids());
    expect(d.instructions).toBe(FINAL_PREP_INSTRUCTIONS);
    expect(d.groups[0].items.map(i=>i.title)).toEqual(["Lift 1","Lift 2","Lift 3"]);
    expect(d.groups.every(g=>g.items.length===3&&g.items.every(i=>!liftRequestHint(i.title)))).toBe(true);
    expect(d.instructions).toContain("in any order");
    expect(d.instructions).not.toContain("warm-up");
    expect(liftRequestHint("Final warm-up before heaviest lift")).toContain("immediately before");
    expect(LIFT_REQUEST_GUIDANCE).toContain("You can submit an incomplete form");
    expect(liftRequestHint("1st heaviest of prep")).toBeTruthy();
    expect(liftRequestHint("custom title")).toBe("");
  });
  it("shows the approved instructions once and preserves custom wording",()=>{
    expect(liftRequestInstructions(FINAL_PREP_INSTRUCTIONS)).toBe(FINAL_PREP_INSTRUCTIONS);
    expect(liftRequestInstructions("Share your three heaviest successfully completed lifts from this competition prep, ranked by weight (not RPE), for each exercise. Choose three separate lifts and include the final warm-up before your heaviest lift. This helps your coach review technique, strength and potential competition attempts.")).toContain("last warm-up");
    expect(liftRequestInstructions("Send your last heavy single.")).toBe("Send your last heavy single.\n\n"+LIFT_REQUEST_GUIDANCE);
    expect(liftRequestInstructions(null)).toBe(LIFT_REQUEST_GUIDANCE);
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
    const view=legacyFinalPrepView(form,questions)!;
    expect(view).not.toBeNull();
    expect(view.instructions).toBe(FINAL_PREP_INSTRUCTIONS);
    expect([...view.titles.values()]).toEqual(["Lift 1","Lift 2","Lift 3","Lift 1","Lift 2","Lift 3","Lift 1","Lift 2","Lift 3"]);
    expect(questions.filter(q=>q.question_type==="video"&&!view.hidden.has(q.id))).toHaveLength(9);
    expect(questions.filter(q=>q.question_type==="video"&&view.hidden.has(q.id))).toHaveLength(3);
    expect(JSON.stringify(questions)).toBe(original);
  });
  it("does not change custom requests, required warm-ups or new templates",()=>{
    const {form,questions}=legacy();
    expect(legacyFinalPrepView({...form,description:"Coach-specific instructions"},questions)).toBeNull();
    expect(legacyFinalPrepView({...form,title:"Attempt Selection"},questions)).toBeNull();
    expect(legacyFinalPrepView(form,questions.map((q,i)=>i===0?{...q,required:true}:q))).toBeNull();
    expect(legacyFinalPrepView({...form,description:FINAL_PREP_INSTRUCTIONS},questions)).toBeNull();
  });
});
