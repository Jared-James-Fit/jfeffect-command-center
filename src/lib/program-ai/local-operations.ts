/** Local, bounded instruction compiler. No provider calls or database writes. */
import { missingEquipment } from "@/lib/program-intel/equipment";
import { expertReviewFor, privateExpertReview } from "./expert-review";
import { isGeneralOptimizationRequest } from "./expert-review-asks";
import type { EngineCtx } from "./engine";
import type { GenerationSetup } from "@/lib/program-intel/recommend";
import { replySchema, type EditOp, type EditReply, type RxPatch } from "./ops";
import type { CatalogExercise, ProgramSnapshot, RowSnap } from "./types";

type Input = { instruction: string; snap: ProgramSnapshot; catalog: CatalogExercise[]; equipment: GenerationSetup["equipment"] | null; hasRestrictions: boolean; signals?: EngineCtx["signals"] };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const protectedPhase = (s: string) => /taper|peak|test|meet|deload|recovery/i.test(s);
const answer = (message: string): EditReply => replySchema.parse({intent:"question",answer:message,changes:[]});
const proposal = (title: string, ops: EditOp[], why: string): EditReply => {
  if (!ops.length) return answer("No eligible future rows match this request. Nothing was changed.");
  if (ops.length > 80) return answer("This edit is too large for one safe proposal. Select a smaller scope.");
  const parsed = replySchema.safeParse({intent:"edit",answer:title+". Review the exact changes before applying.",changes:[{id:"local-edit",title,why,basis:"requested",ops}]});
  return parsed.success ? parsed.data : answer("The requested prescription or scope is outside supported limits. Nothing was changed.");
};

export function localProgramOperations({instruction,snap,catalog,equipment,hasRestrictions,signals}: Input): EditReply | null {
  const prefix = /^\[Looking at:\s*([^\]\n]+)\]\s*/i.exec(instruction);
  let raw = instruction.slice(prefix?.[0].length ?? 0).trim().replace(/[.!]$/, "");
  // A question, negation or multi-action instruction must never be partially executed.
  const expert = expertReviewFor(instruction);
  const optimization = isGeneralOptimizationRequest(instruction);
  if (expert || optimization) raw = raw.replace(/\?$/, "");
  if (/[?;\n]|\b(?:don't|do not|never|except|unless|and then|but|without)\b/i.test(raw)) return null;
  let blocks = snap.blocks;
  let weekNumber: number | null = null;
  let dayNumber: number | null = null;
  let scoped = false;
  const context = prefix?.[1] ?? "";
  if (context && !/^(?:the |their )?whole program$/i.test(context)) {
    scoped = true;
    const named = /[“"]([^”"]+)[”"]\s*(?:block)?$/i.exec(context);
    const isBlock = /^the whole (?:[“"].+[”"] )?block$/i.test(context);
    const wd = /^Week (\d+)(?:\s*·\s*Day (\d+)(?:\s+[“"][^”"]+[”"])? )?(?:\s*of [“"][^”"]+[”"])?$/i;
    const w = wd.exec(context) ?? /^Week (\d+)(?:\s*·\s*Day (\d+)(?:\s+[“"][^”"]+[”"])?)?$/i.exec(context);
    if (!isBlock && !w) return null;
    const blockName = isBlock ? named?.[1] : /\bof [“"]([^”"]+)[”"]$/i.exec(context)?.[1];
    if (blockName) blocks = blocks.filter(b=>norm(b.name)===norm(blockName));
    if (blocks.length !== 1) return answer("The selected block could not be identified uniquely. Select a specific block in the builder.");
    if (w) { weekNumber=Number(w[1]); dayNumber=w[2]?Number(w[2]):null; }
  }
  const explicit = /\s+in block (\d+)$/i.exec(raw);
  if (explicit) {
    const target = snap.blocks.find(b=>b.ref==="B"+explicit[1]);
    if (!target || (scoped && !blocks.includes(target))) return answer("The requested block is outside the selected scope.");
    blocks=[target]; raw=raw.slice(0,-explicit[0].length).trim(); scoped=true;
  }
  if ((expert || optimization) && !scoped && /\b(?:this|the|my|their) block\b/i.test(raw)) {
    if (blocks.length > 1) blocks = blocks.filter(b => b.current);
    if (blocks.length !== 1) return answer("Choose the block to review in the builder.");
  }
  const selected = blocks.flatMap(b=>b.weeks.filter(w=>weekNumber===null||w.weekIndex===weekNumber).flatMap(w=>w.days.filter(d=>dayNumber===null||Number(/D(\d+)$/.exec(d.ref)?.[1])===dayNumber).map(d=>({b,w,d}))));
  if (!selected.length && scoped) return answer("The selected workout or week could not be resolved. Nothing was changed.");
  if (expert) return privateExpertReview(expert, snap, selected, weekNumber === null && dayNumber === null, hasRestrictions, signals);
  if (optimization) {
    const reviews = (["powerlifting", "bodybuilding", "readability"] as const).map(mode =>
      privateExpertReview(mode, snap, selected, weekNumber === null && dayNumber === null, hasRestrictions, signals));
    const changes = reviews.flatMap(review => review.changes);
    return replySchema.parse({
      intent: changes.length ? "edit" : "question",
      answer: changes.length ? "Review the suggested changes against the saved workouts." : reviews[0].answer,
      changes,
    });
  }
  const days=selected.filter(({b,w,d})=>!d.lock&&!protectedPhase([w.phase,b.typeLine].filter(Boolean).join(" ")));
  const rows=days.flatMap(({d})=>d.rows.filter(r=>!r.cardio&&!!r.ref).map(r=>({d,r})));
  const label=(r:RowSnap)=>catalog.find(e=>e.id===r.exerciseId)?.muscle??"";
  const muscles: Record<string,RegExp> = {
    back:/\b(back|lats?|latissimus|rhomboids?|traps?|trapezius)\b/i,
    chest:/\b(chest|pecs?|pectorals?)\b/i,
    hamstrings:/\bhamstrings?\b/i, quads:/\b(quads?|quadriceps)\b/i,
    glutes:/\bglutes?\b/i, shoulders:/\b(shoulders?|delts?|deltoids?)\b/i,
    biceps:/\bbiceps?\b/i,triceps:/\btriceps?\b/i,calves:/\b(calves|calf)\b/i,
  };
  const matching = (target:string) => {
    const n=norm(target.replace(/^(?:the|all)\s+/i,""));
    if (n==="all exercises"||n==="all working sets"||n==="all lifts") return rows;
    if (n==="accessories"||n==="accessory exercises") return rows.filter(({r})=>r.timeProfile==="accessory_isolation");
    if (muscles[n]) return rows.filter(({r})=>muscles[n].test(label(r)));
    const exact=rows.filter(({r})=>norm(r.name)===n);
    return exact.length?exact:rows.filter(({r})=>norm(r.name)==="competition "+n);
  };
  const exactExercise=(name:string)=> {
    const hits=catalog.filter(e=>norm(e.name)===norm(name));
    return hits.length===1?hits[0]:null;
  };
  const allowed=(e:CatalogExercise)=>!!equipment&&equipment.confidence!=="unknown"&&!e.standard&&!missingEquipment(e,equipment).length;
  const safeReason="Only matching future, unstarted, non-cardio rows in the selected scope; protected phases and unrelated training are unchanged.";
  const makeUpdate=(target:string,patch:RxPatch,title:string)=> {
    const hits=matching(target);
    if (!hits.length) return answer("No eligible exercise matches “"+target+"”. Use its library name or choose a narrower scope.");
    return proposal(title,Array.from({length:Math.ceil(hits.length/500)},(_,i)=>({op:"update",rows:hits.slice(i*500,i*500+500).map(x=>x.r.ref),set:patch})),safeReason);
  };
  // Review every selected week, not merely the first eligible week. Direct catalog
  // muscle labels are not a measure of indirect stimulus, recoverability or outcomes.
  if (/^(?:review (?:the program(?: against their goals)?|this workout|this week|this block)|identify programming issues|evaluate the progression|check (?:this week's volume|weekly volume across the block)|is (?:their weekly volume|this week) recoverable)$/i.test(raw)) {
    const byWeek=new Map<string,typeof selected>();
    for(const loc of selected) byWeek.set(loc.w.ref,[...(byWeek.get(loc.w.ref)??[]),loc]);
    const summaries:string[]=[];
    const unknown=new Set<string>();
    const gaps=new Map<string,number>();
    let missingSets=0;
    for(const group of byWeek.values()){
      const {b,w}=group[0];
      const rs=group.flatMap(({d})=>d.rows.filter(r=>!r.cardio));
      const total=rs.reduce((n,r)=>n+(r.sets??0),0);
      const counts=Object.entries(muscles).map(([name,re])=>[name,rs.reduce((n,r)=>n+(re.test(label(r))?(r.sets??0):0),0)] as const);
      for(const r of rs){if(!label(r))unknown.add(r.name);if(r.sets==null)missingSets++;}
      for(const [name,count] of counts)if(count===0)gaps.set(name,(gaps.get(name)??0)+1);
      const coverage=counts.filter(([,count])=>count>0).map(([name,count])=>name+" "+count).join(", ")||"no classified sets";
      summaries.push(b.name+" W"+w.weekIndex+": "+total+" prescribed sets; "+coverage);
    }
    const signatures=blocks.map(b=>JSON.stringify(b.weeks.map(w=>w.days.map(d=>d.rows.filter(r=>!r.cardio).map(r=>[r.exerciseId??r.name,r.sets,r.reps,r.rpe,r.rir,r.percentage,r.percentageBasis,r.loadKg,r.loadLb,r.restSeconds,r.tempo])))));
    const repeated=weekNumber===null&&dayNumber===null?blocks.slice(1).filter((b,i)=>signatures[i+1]===signatures[i]&&b.weeks.some(w=>w.days.some(d=>d.rows.length))).map(b=>b.name):[];
    const detail=summaries.slice(0,12).join("\n");
    const flags=[
      repeated.length?"Identical adjacent block prescriptions: "+repeated.join(", ")+". Confirm intentional repetition versus missing progression.":"",
      missingSets?missingSets+" rows have no set count; totals are incomplete.":"",
      unknown.size?unknown.size+" exercises lack a muscle classification; coverage may be understated.":"",
      gaps.size?"No directly classified sets in at least one selected week: "+[...gaps].map(([name,count])=>name+" ("+count+" weeks)").join(", ")+". Check goals and indirect work before adding volume.":""
    ].filter(Boolean).join("\n");
    return answer(("Prescription review — "+byWeek.size+" selected weeks.\n"+detail+(summaries.length>12?"\nAdditional weeks included in the flags.":"")+(flags?"\n"+flags:"")+"\nThis is a design review, not a recovery or goal-alignment score. Actual effort, indirect stimulus, training history and athlete constraints still matter.").slice(0,4900));
  }
  // Explicit block emphasis: adjust existing main-lift prescriptions only, never
  // overwrite fixed loads, percentage prescriptions, protected phases or locked days.
  const focus=/^(?:make|change|turn)\s+(?:(?:this|the)\s+block|block\s+(\d+))\s+(?:more\s+)?(?:strength[- ]focused|strength[- ]oriented|focused on strength)$/i.exec(raw);
  if(focus){
    if(hasRestrictions)return answer("Saved restrictions need coach review before changing block intensity.");
    if(weekNumber!==null||dayNumber!==null)return answer("Select the entire block for a progression change.");
    const chosen=focus[1]?blocks.filter(b=>b.ref==="B"+focus[1]):scoped?blocks:[];
    if(chosen.length!==1)return answer("Select one specific block for the strength-focused progression.");
    const block=chosen[0];
    const weeks=block.weeks.filter(w=>!protectedPhase([w.phase,block.typeLine].filter(Boolean).join(" "))&&w.days.some(d=>!d.lock));
    const ops:EditOp[]=[];
    for(let i=0;i<weeks.length;i++){
      const w=weeks[i];
      const reps=weeks.length===1?5:Math.round(5-2*i/(weeks.length-1));
      const eligible=w.days.filter(d=>!d.lock).flatMap(d=>d.rows.filter(r=>!r.cardio&&r.timeProfile==="main_lift"&&r.percentage==null&&r.loadKg==null&&r.loadLb==null&&!r.manualOverride&&r.rir==null&&r.rpe!=null&&/^\d(?:\.\d)?$/.test(r.rpe)&&r.reps!=null&&/^\d+$/.test(r.reps)&&Number(r.reps)>reps));
      for(const r of eligible){
        const effort=Math.min(Number(r.rpe),7.5);
        ops.push({op:"update",rows:[r.ref],set:{reps:String(reps),rpe:String(effort)}});
      }
    }
    if(!ops.length)return answer("No eligible RPE-only main-lift rows need this rep-range adjustment. Existing low-rep work, fixed loads, percentages and protected phases were preserved.");
    return proposal("Strength-focused main-lift progression",ops,"Conservative 5-to-3 rep progression on eligible main lifts, with effort capped at the existing RPE or 7.5. Set counts, accessories, exercise selection, block metadata and protected phases are unchanged. Review against the athlete's actual strength goals and recovery.");
  }

  let m: RegExpExecArray|null;
  // Explicit changes can use the same checked operation language as the external editor.
  if ((m=/^(?:set|change|make)\s+(.+?)\s+(?:to|at)\s+(\d+)\s*(?:x|×)\s*(\d+(?:\s*-\s*\d+)?)(?:\s+(?:at\s+)?rpe\s*(\d(?:\.\d)?|10))?$/i.exec(raw))) {
    if(hasRestrictions) return answer("Saved restrictions require coach review before increasing or replacing prescriptions.");
    return makeUpdate(m[1],{sets:Number(m[2]),reps:m[3].replace(/\s/g,""),...(m[4]?{rpe:m[4]}:{})},"Update "+m[1]+" prescription");
  }
  if ((m=/^(?:set|change)\s+(.+?)\s+(sets|reps|rpe|rir|rest)\s+to\s+(\d+(?:\.\d+)?(?:-\d+)?)(?:\s*(seconds?|secs?|minutes?|mins?))?$/i.exec(raw))) {
    if(hasRestrictions) return answer("Saved restrictions require coach review before replacing prescriptions.");
    const [,target,field,value,unit]=m;
    const key=field.toLowerCase();
    if(unit&&key!=="rest") return answer("Please use a unit only for rest.");
    if(key==="rest"&&!unit) return answer("Specify rest in seconds or minutes.");
    const patch:RxPatch=key==="sets"?{sets:Number(value)}:key==="reps"?{reps:value}:key==="rpe"?{rpe:value}:key==="rir"?{rir:value}:{rest_seconds:Number(value)*(unit&&/^min/i.test(unit)?60:1)};
    return makeUpdate(target,patch,"Update "+target+" "+key);
  }
  if ((m=/^(increase|reduce|decrease|lower|raise|add|remove)\s+(?:(\d+)\s+sets?\s+(?:to|from)\s+(.+)|(.+?)\s+(?:volume|sets)\s+by\s+(\d+)\s*(%|percent|sets?)|(.+?)\s+volume)$/i.exec(raw))) {
    const up=/increase|raise|add/i.test(m[1]);
    if(up&&hasRestrictions) return answer("Saved restrictions require coach review before increasing volume.");
    const target=m[3]??m[4]??m[7];
    const hits=matching(target);
    if(!hits.length) return answer("No eligible direct work matches "+target+". Name an exercise to add with a prescription; missing volume is not evidence that an arbitrary exercise is safe.");
    const explicitCount=Number(m[2]??m[5]??1);
    const percent=/%|percent/i.test(m[6]??"");
    if(!Number.isFinite(explicitCount)||explicitCount<=0||explicitCount>(percent?50:5)) return answer("Use a smaller, bounded volume adjustment.");
    // A muscle-group or whole-program request changes weekly volume, not every exercise by the full amount.
    const groups=new Map<string,typeof hits>();
    for(const hit of hits) {
      const week=hit.d.ref.replace(/D\d+$/,"");
      groups.set(week,[...(groups.get(week)??[]),hit]);
    }
    const ops:EditOp[]=[];
    for(const group of groups.values()){
      if(group.some(x=>x.r.sets==null||!Number.isInteger(x.r.sets))) return answer("Some matching rows lack valid set counts. Fill those in before changing weekly volume.");
      const total=group.reduce((s,x)=>s+(x.r.sets??0),0);
      const delta=percent?Math.max(1,Math.round(total*explicitCount/100)):explicitCount;
      const sorted=[...group].sort((a,b)=>Number(b.r.timeProfile==="accessory_isolation")-Number(a.r.timeProfile==="accessory_isolation") || (up?(a.r.sets??0)-(b.r.sets??0):(b.r.sets??0)-(a.r.sets??0)));
      let left=delta;
      const counts=new Map(sorted.map(x=>[x.r.ref,x.r.sets!]));
      while(left>0){
        let progressed=false;
        for(const {r} of sorted){
          if(!left)break;
          const n=counts.get(r.ref)!;
          if((up&&n>=8)||(!up&&n<=1))continue;
          counts.set(r.ref,n+(up?1:-1));left--;progressed=true;
        }
        if(!progressed)break;
      }
      if(left)return answer("That change would exceed the conservative set limits or remove entire rows. Choose a smaller amount or explicitly remove an exercise.");
      for(const {r} of sorted){const n=counts.get(r.ref)!;if(n!==r.sets)ops.push({op:"update",rows:[r.ref],set:{sets:n}});}
    }
    // Batch rows by their resulting set count, preserving prescriptions.
    const by=new Map<number,string[]>();
    for(const op of ops)if(op.op==="update"){const n=op.set.sets!;by.set(n,[...(by.get(n)??[]),...op.rows]);}
    return proposal((up?"Increase ":"Reduce ")+target+" weekly sets",[...by].flatMap(([sets,refs])=>Array.from({length:Math.ceil(refs.length/500)},(_,i)=>({op:"update" as const,rows:refs.slice(i*500,i*500+500),set:{sets}}))),safeReason+" The amount is per selected week; isolation rows are preferred, not an automatic optimal-volume claim.");
  }
  if ((m=/^(?:remove|delete|drop)\s+(.+)$/i.exec(raw))) {
    const hits=matching(m[1]);
    if(!hits.length)return answer("No eligible exercise matches that name.");
    if(/^(?:all|accessories|back|chest|hamstrings|quads|glutes|shoulders|biceps|triceps|calves)\b/i.test(m[1]))return answer("Name a specific exercise to remove, or request a bounded weekly volume reduction.");
    if(hits.some(({d})=>d.rows.filter(r=>!r.cardio&&!hits.some(h=>h.r.ref===r.ref)).length===0))return answer("This would leave a workout without strength exercises. Edit the workout explicitly.");
    return proposal("Remove "+m[1],Array.from({length:Math.ceil(hits.length/500)},(_,i)=>({op:"remove",rows:hits.slice(i*500,i*500+500).map(x=>x.r.ref)})),safeReason);
  }
  if ((m=/^(?:swap|replace)\s+(.+?)\s+(?:with|for)\s+(.+)$/i.exec(raw))) {
    if(hasRestrictions)return answer("Saved restrictions require coach review before selecting a substitute.");
    const ex=exactExercise(m[2]);const hits=matching(m[1]);
    if(!ex||!allowed(ex))return answer("The replacement must be an eligible library exercise with verified equipment.");
    if(!hits.length)return answer("No eligible source exercise matches that name.");
    if(new Set(hits.map(x=>x.d.ref)).size!==hits.length||new Set(hits.map(x=>norm(x.r.name))).size!==1)return answer("Name one specific exercise to swap; multiple source exercises or repeated rows matched.");
    if(hits.some(({r,d})=>r.percentage!=null||r.loadKg!=null||r.loadLb!=null||d.rows.some(x=>x.exerciseId===ex.id)))return answer("This swap needs a new load prescription or would create a duplicate. Specify the replacement manually.");
    return proposal("Swap "+m[1]+" for "+ex.name,Array.from({length:Math.ceil(hits.length/500)},(_,i)=>({op:"swap",rows:hits.slice(i*500,i*500+500).map(x=>x.r.ref),exercise:ex.code})),safeReason);
  }
  if ((m=/^(?:move|put)\s+(.+?)\s+(?:to\s+)?(?:position\s+(\d+)|(first|last))$/i.exec(raw))) {
    const hits=matching(m[1]);if(!hits.length)return answer("No eligible exercise matches that name.");
    if(new Set(hits.map(x=>x.d.ref)).size!==hits.length)return answer("More than one matching exercise is in a workout. Select the exact row in the builder.");
    const position=m[2]?Number(m[2]):m[3].toLowerCase()==="first"?1:40;
    return proposal("Reorder "+m[1],Array.from({length:Math.ceil(hits.length/300)},(_,i)=>({op:"move",rows:hits.slice(i*300,i*300+300).map(x=>x.r.ref),position})),safeReason);
  }
  if ((m=/^(?:add|include)\s+(.+?)\s+(?:for\s+)?(\d+)\s*(?:x|×)\s*(\d+(?:-\d+)?)(?:\s+(?:at\s+)?rpe\s*(\d(?:\.\d)?|10))?$/i.exec(raw))) {
    if(hasRestrictions)return answer("Saved restrictions require coach review before adding exercises.");
    if(!scoped||dayNumber===null)return answer("Select a workout in the builder before adding an exercise with this request.");
    const ex=exactExercise(m[1]);if(!ex||!allowed(ex))return answer("Use an eligible exercise library name with verified equipment.");
    const targets=days.filter(({d})=>!d.rows.some(r=>r.exerciseId===ex.id));
    if(targets.length!==1)return answer("The selected workout is locked, protected, ambiguous or already contains this exercise.");
    return proposal("Add "+ex.name,[{op:"add",days:targets.map(x=>x.d.ref),exercise:ex.code,set:{sets:Number(m[2]),reps:m[3],...(m[4]?{rpe:m[4]}:{})}}],safeReason);
  }
  return null;
}
