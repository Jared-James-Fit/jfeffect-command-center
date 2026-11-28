import {CompactWeightInput,type WeightDraft} from "@/components/compact-weight-input";
import {QuickValueSelect} from "@/components/workout-day/quick-value-select";
import {RPE_FULL_OPTIONS} from "@/lib/workout-quick-select";
import {toast} from "sonner";
export function LiftWeightInput({value,disabled,onChange,onDone}:{value:WeightDraft;disabled:boolean;onChange:(v:WeightDraft)=>void;onDone:()=>void}){
 return <div data-lift-weight onBlur={onDone}><CompactWeightInput key={value.unit} draft={value} disabled={disabled} onChange={next=>onChange({...next,value:next.value.replace(",",".").replace(/[^0-9.]/g,"").replace(/(\..*)\./g,"$1")})}/><p className="mt-1 text-xs text-muted-foreground">Enter the actual weight used. Both units are shown.</p></div>;
}
const primary=[7,7.5,8,8.5,9,9.5,10];
const more=[0,0.5,1,1.5,2,2.5,3,3.5,4,4.5,...RPE_FULL_OPTIONS.filter(n=>!primary.includes(n))];
export function LiftRpeInput({value,disabled,onChange}:{value:unknown;disabled:boolean;onChange:(v:string)=>void}){
 return <div data-lift-rpe className="space-y-1"><QuickValueSelect value={value==null?"":String(value)} onPick={v=>{if(v===""||(Number.isFinite(Number(v))&&Number(v)>=0&&Number(v)<=10)){onChange(v);return;}toast.error("Choose an RPE from 0 to 10.");}} options={primary} moreOptions={more} ariaLabel="Athlete RPE" title="How hard was this lift?" empty="Select RPE" highlightWhenEmpty={false} focusMode disabled={disabled} inputMode="decimal" sanitize={v=>v.replace(",",".").replace(/[^0-9.]/g,"").replace(/(\..*)\./g,"$1")} customPlaceholder="0–10"/><p className="text-xs text-muted-foreground">10 = maximal effort · 9 = about 1 rep left · 8 = about 2 reps left. Leave blank if unsure.</p></div>;
}
