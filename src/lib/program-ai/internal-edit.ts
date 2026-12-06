/** Deterministic coach-side editing. No provider calls, no external prompts. */
import type { EngineCtx } from "./engine";
import { localProgramOperations } from "./local-operations";
import { missingEquipment } from "@/lib/program-intel/equipment";
import type { GenerationSetup } from "@/lib/program-intel/recommend";
import { replySchema, type EditChange, type EditReply } from "./ops";
import type { CatalogExercise, ProgramSnapshot } from "./types";

const normalized = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const chunks = <T,>(a: T[], n: number) => Array.from({length:Math.ceil(a.length/n)},(_,i)=>a.slice(i*n,(i+1)*n));
const response = (answer: string, changes: EditChange[] = []): EditReply => replySchema.parse({intent:changes.length?"edit":"question",answer,analysis:[],drop:[],changes,remember:[],questions:[]});
const ACCESSORIES = [
  { re:/^(dumbbell lateral raise|lateral raise dumbbell|cable lateral raise|machine lateral raise|lateral raise machine)$/, area:"upper", muscle:"shoulders" },
  { re:/^(dumbbell bicep curl|dumbbell biceps curl|dumbbell curl|dumbbell hammer curl|hammer curl|cable bicep curl|cable curl)$/, area:"upper", muscle:"biceps" },
  { re:/^(cable tricep pushdown|cable triceps pushdown|tricep pushdown|triceps pushdown|rope pushdown|rope tricep pushdown)$/, area:"upper", muscle:"triceps" },
  { re:/^(leg extension|machine leg extension|seated leg extension)$/, area:"lower", muscle:"quads" },
  { re:/^(seated leg curl|lying leg curl|machine leg curl|leg curl)$/, area:"lower", muscle:"hamstrings" },
  { re:/^(standing dumbbell calf raise|dumbbell calf raise|seated calf raise machine|standing calf raise machine)$/, area:"lower", muscle:"calves" },
] as const;

export function internalProgramReply(input: { instruction:string; snap:ProgramSnapshot; catalog:CatalogExercise[]; equipment:GenerationSetup["equipment"] | null; hasRestrictions:boolean; signals?:EngineCtx["signals"] }): EditReply {
  const expanded = localProgramOperations(input);
  if (expanded) return expanded;
  const {snap,catalog,equipment,hasRestrictions}=input;
  const raw=input.instruction.trim().replace(/^\[Looking at:\s*(?:the |their )?whole program\]\s*/i,"");
  // The UI can attach a scoped context. Never silently expand that scope.
  if (/^\[Looking at:/i.test(raw)) return response("Internal editing can't safely interpret a scoped view. Select the whole program or edit that workout directly.");
  const text=normalized(raw);
  const days=snap.blocks.flatMap(b=>b.weeks.flatMap(w=>w.days.map(d=>({d,w}))));
  const editable=days.filter(({d,w})=>!d.lock&&!/taper|peak|test|meet|deload|recovery/i.test(w.phase??""));
  if (/^(review the program|identify programming issues|is their weekly volume recoverable)/.test(text)) {
    const sample=editable[0]?.w;
    const sets=sample?.days.flatMap(d=>d.rows).filter(r=>!r.cardio).reduce((n,r)=>n+(r.sets??0),0)??0;
    return response("Internal review: "+days.length+" scheduled workouts, "+editable.length+" eligible workouts, "+sets+" prescribed non-cardio sets in the first eligible week. Recovery, goal alignment and free-text restrictions need coach review; this is not an AI assessment.");
  }
  const quick=/^(?:i think )?(?:we should )?(?:implement|add|include) more (?:bodybuilding accessories|bodybuilding|accessories)(?: but quick ones| keep them quick| quickly)?$/.test(text)
    || /^(?:add|include) quick (?:bodybuilding )?accessories$/.test(text);
  if (!quick) return response("I can privately edit named exercises, weekly volume, sets, reps, effort, rest, exercise order and substitutions. For example: “Reduce bench volume by 20%”, “Set Competition Bench to 3 x 5 at RPE 7”, or select a workout and say “Add Dumbbell Lateral Raise 2 x 12”. I couldn't resolve this request safely; no new changes were proposed.");
  if (!equipment || equipment.confidence==="unknown") return response("Confirm the client's available equipment first in program setup. The internal editor will not guess what they have.");
  if (hasRestrictions) return response("There are saved restrictions or coaching rules that need your judgment. Use the program builder to choose suitable accessories; the internal editor will not guess around those restrictions.");
  const eligible=catalog.filter(e=>!e.standard&&e.timeProfile==="accessory_isolation"&&!missingEquipment(e,equipment).length).filter(e=>{ const n=normalized(e.name); if (/dumbbell|hammer curl/.test(n)&&!equipment.items.some(i=>i==="dumbbells"||i==="adjustable_dumbbells")) return false; if (/pushdown|cable/.test(n)&&!equipment.items.some(i=>i==="cable_high"||i==="cable_low")) return false; if (/machine/.test(n)&&!equipment.items.some(i=>i==="machines"||i==="leg_extension"||i==="leg_curl")) return false; return true; });
  const byCode=new Map<string,string[]>();
  for (const {d} of editable) {
    // One accessory, appended, no modification of existing work. Do not add to empty workouts.
    const rows=d.rows.filter(r=>!r.cardio);
    if (!rows.length || rows.length>=10) continue;
    const existing=new Set(rows.map(r=>normalized(r.name)));
    const area=/\b(lower|legs?|squat|deadlift|quads|hamstrings)\b/i.test([d.title,d.focus].join(" "))?"lower":/\b(upper|push|pull|bench|chest|back|arms)\b/i.test([d.title,d.focus].join(" "))?"upper":null;
    const options=ACCESSORIES.filter(a=>!area||a.area===area).flatMap(a=>eligible.filter(e=>a.re.test(normalized(e.name))&&!existing.has(normalized(e.name))).map(e=>({e,a})));
    const choice=options.sort((a,b)=>{
      const count=(muscle:string)=>rows.filter(r=>catalog.find(e=>e.id===r.exerciseId)?.muscle?.toLowerCase().includes(muscle)).length;
      return count(a.a.muscle)-count(b.a.muscle)||Number(b.e.video)-Number(a.e.video)||a.e.name.localeCompare(b.e.name);
    })[0]?.e;
    if (!choice) continue;
    const refs=byCode.get(choice.code)??[];refs.push(d.ref);byCode.set(choice.code,refs);
  }
  const changes: EditChange[]=[];
  for (const [code,refs] of byCode) {
    const e=eligible.find(e=>e.code===code)!;
    const ops=chunks(refs,300).map(days=>({op:"add" as const,days,exercise:code,set:{sets:2,reps:"12-15",rpe:"7",rest_seconds:60}}));
    changes.push({id:"a"+code,title:"Add "+e.name,why:"One short accessory per selected workout; keep all existing lifts. Review session duration and recovery before applying.",basis:"requested",evidence:[],ops});
  }
  return changes.length?response("Internal proposal: add at most one quick accessory per eligible workout (2 × 12–15 at RPE 7, 60 seconds rest). Review the exact workouts and time impact before applying. Completed, past, deload and peak workouts stay unchanged.",changes):response("No suitable verified accessory was found for the saved equipment and eligible workouts. No changes were made; use the program builder to choose one.");
}
