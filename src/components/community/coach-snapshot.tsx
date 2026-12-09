import { useEffect, useRef, useState } from "react";
import { ChevronRight, MapPin, MessageCircle, Plus, X, BadgeCheck } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { UserAvatar } from "@/components/user-avatar";
import { NameMarks } from "@/components/name-marks";
import { ChoiceChips } from "@/components/community/crew-preferences-sheet";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import type { CommunityAuthor } from "@/lib/community";
import { useCommunityProfile } from "@/lib/community.queries";
import { disciplineLabel } from "@/lib/community-discover";
import { COACH_SERVICES, CREW_TOPICS, MAX_COACH_LOCATIONS, MAX_COACH_LOCATION_LENGTH, cleanCoachLocations, supportsInPersonLocation, choiceLabel, type CoachSnapshot } from "@/lib/crew-preferences";
import { useCoachSnapshot, useSaveCoachSnapshot, useSendCoachingInquiry, useCrewPreferencesReady } from "@/lib/crew-preferences.queries";
type Draft = Pick<CoachSnapshot,"locations"|"specialties"|"services"|"introduction"|"credentials"|"accepting"|"published">;
const empty: Draft = { locations:[],specialties:[],services:[],introduction:"",credentials:"",accepting:false,published:false };
/** The existing server-provided coach role controls the mark. The Snapshot
 * database controls only what opens, never whether the role is displayed.
 * Keep the selected sheet stable for the duration of a tap. */
export function CoachMark({ author, size = 14 }: { author: CommunityAuthor; size?: number }) {
  const [sheet,setSheet] = useState<"snapshot"|"about"|null>(null);
  const { isImpersonating } = useClientImpersonation();
  const ready = useCrewPreferencesReady(!!author.is_coach && !isImpersonating);
  if (!author.is_coach) return <NameMarks person={author} userId={author.user_id} size={size} />;
  return <>
    <button type="button" data-coach-badge aria-label={`About coach ${author.name}`} onClick={e=>{e.stopPropagation();setSheet(ready?"snapshot":"about");}} className="inline-flex shrink-0 items-center gap-1 rounded-md text-inherit focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
      <NameMarks person={author} userId={author.user_id} size={size} />
      <span data-coach-label className="text-[11px] font-medium leading-none opacity-80">Coach</span>
    </button>
    {sheet==="snapshot" && <CoachSnapshotSheet userId={author.user_id} open onOpenChange={v=>{if(!v)setSheet(null);}} />}
    {sheet==="about" && <CoachAboutSheet userId={author.user_id} onClose={()=>setSheet(null)} />}
  </>;
}

/** Until the managed migration is installed, display only the public fields
 * already available from the normal permission-checked Crew profile RPC.
 * No guessed services, locations, credentials or private coaching data. */
function CoachAboutSheet({userId,onClose}:{userId:string;onClose:()=>void}) {
  const profile=useCommunityProfile(userId);
  const d=profile.data;
  const allowed=!!d?.author.is_coach && !d.blocked && d.can_see!==false;
  return <Sheet open onOpenChange={v=>{if(!v)onClose();}}>
    <SheetContent side="bottom" swipeToClose data-coach-about className="mx-auto max-h-[80dvh] w-full max-w-[520px] overflow-y-auto rounded-t-3xl p-4 pb-[max(env(safe-area-inset-bottom),16px)]" onClick={e=>e.stopPropagation()}>
      <SheetHeader className="text-left">
        <SheetTitle>About the coach</SheetTitle>
        <SheetDescription>The Coach badge identifies a coaching role on JF Effect, not an independently verified qualification.</SheetDescription>
      </SheetHeader>
      {profile.isError ? <Button variant="outline" className="w-full" onClick={()=>void profile.refetch()}>Retry</Button> :
        profile.isPending ? <p className="py-4 text-sm text-muted-foreground">Loading…</p> :
        !allowed || !d ? <p className="text-sm text-muted-foreground">Coach information isn't available.</p> :
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <UserAvatar src={d.author.avatar_url} name={d.author.name} size={52}/>
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 font-bold"><span className="truncate">{d.author.name}</span><NameMarks person={d.author} userId={d.author.user_id}/></p>
              <p className="text-xs text-muted-foreground">Coach</p>
            </div>
          </div>
          {d.bio?.trim() && <p className="whitespace-pre-wrap text-sm leading-relaxed">{d.bio}</p>}
          {!!d.disciplines?.length && <div className="flex flex-wrap gap-1.5">{d.disciplines.map(key=><span key={key} className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium">{disciplineLabel(key)}</span>)}</div>}
          {d.home_gym && <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><MapPin className="h-4 w-4 shrink-0"/>{d.home_gym}</p>}
          {!d.bio?.trim() && !d.disciplines?.length && !d.home_gym && <p className="text-sm text-muted-foreground">No public coach details have been added yet.</p>}
        </div>}
    </SheetContent>
  </Sheet>;
}
export function CoachSnapshotEditRow({ userId, bio, specialties }: { userId:string;bio?:string|null;specialties?:string[] }) {
  const [open,setOpen] = useState(false);
  const {isImpersonating}=useClientImpersonation();
  const ready=useCrewPreferencesReady(!isImpersonating);
  if(!ready||isImpersonating) return null;
  return <><button type="button" className="flex min-h-[48px] w-full items-center gap-3 px-3 py-2 text-left active:bg-muted" onClick={()=>setOpen(true)}><BadgeCheck className="h-4 w-4 text-primary"/><span className="min-w-0 flex-1"><span className="block text-sm font-semibold">Coach Snapshot</span><span className="block text-xs text-muted-foreground">About, locations, services & inquiries</span></span><ChevronRight className="h-4 w-4 text-muted-foreground"/></button>{open&&<CoachSnapshotSheet userId={userId} open={open} onOpenChange={setOpen} editFirst initialBio={bio} initialSpecialties={specialties}/>}</>;
}
export function CoachSnapshotSheet({ userId, open, onOpenChange, editFirst=false, automatic=false, initialBio, initialSpecialties }: {userId:string;open:boolean;onOpenChange:(v:boolean)=>void;editFirst?:boolean;automatic?:boolean;initialBio?:string|null;initialSpecialties?:string[]}) {
  const q=useCoachSnapshot(userId,open);
  const save=useSaveCoachSnapshot();
  const send=useSendCoachingInquiry();
  const {role}=useAuth();
  const {isImpersonating}=useClientImpersonation();
  const navigate=useNavigate();
  const [mode,setMode]=useState<"view"|"edit"|"inquiry">(editFirst?"edit":"view");
  const [draft,setDraft]=useState<Draft>(empty);
  const [service,setService]=useState("");
  const [location,setLocation]=useState("");
  const chooseService=(key:string)=>{setService(key);setLocation("");};
  const [note,setNote]=useState("");
  const initialized=useRef(false);
  useEffect(()=>{
    if(!open){initialized.current=false;return;}
    if(!q.isSuccess||initialized.current)return;
    initialized.current=true;
    const d=q.data;
    if(d) setDraft({locations:d.locations??[],specialties:d.specialties.length?d.specialties:initialSpecialties??[],services:d.services,introduction:d.introduction||(!d.published?initialBio??"":""),credentials:d.credentials,accepting:d.accepting,published:d.published});
    setMode(editFirst&&d?.is_me&&!isImpersonating?"edit":"view");
  },[open,q.isSuccess,q.data,editFirst,initialBio,initialSpecialties,isImpersonating]);
  const set=<K extends keyof Draft,>(key:K,value:Draft[K])=>setDraft(d=>({...d,[key]:value}));
  const saveDraft=async(publish=true)=>{
    if(save.isPending)return;
    if(publish&&(!draft.specialties.length||!draft.services.length)){toast.error("Choose your specialties and services first");return;}
    try {
      await save.mutateAsync({...draft,locations:cleanCoachLocations(draft.locations),published:publish,accepting:draft.accepting&&draft.services.length>0});
      toast.success(publish?"Coach Snapshot saved":"Private draft saved");
      if(automatic||!publish)onOpenChange(false);else setMode("view");
    } catch(e:any) {toast.error(e.message??"Couldn't save");}
  };
  const closeSheet=(next:boolean)=>{
    if(next){onOpenChange(true);return;}
    if(automatic&&q.data?.is_me&&mode==="edit"){void saveDraft(false);return;}
    onOpenChange(false);
  };
  const submit=async()=>{
    if(!service||!q.data)return;
    try{
      const r=await send.mutateAsync({coach:q.data.user_id,service,note,location:supportsInPersonLocation(service)?location:undefined});
      onOpenChange(false);
      toast.success(r.repeated?"Your inquiry is already open":"Coaching inquiry sent");
      if(r.group_id){
        if(role==="coach"||role==="admin") void navigate({to:"/admin/communication",search:{tab:"messages",direct:r.group_id} as any});
        else void navigate({to:"/portal/messages",search:{tab:"groups"} as any,hash:`group=${r.group_id}`});
      } else if(r.client_id) void navigate({to:"/portal/messages"});
    }catch(e:any){toast.error(e.message??"Couldn't send inquiry");}
  };
  const d=q.data;
  return <Sheet open={open} onOpenChange={closeSheet}>
    <SheetContent side="bottom" className="mx-auto max-h-[88dvh] w-full max-w-[520px] overflow-y-auto rounded-t-3xl p-4 pb-[max(env(safe-area-inset-bottom),16px)]" onClick={e=>e.stopPropagation()}>
      <SheetHeader className="text-left">
        <SheetTitle>{mode==="edit"?(automatic?"Set up your Coach Snapshot":"Your Coach Snapshot"):mode==="inquiry"?"Inquire about coaching":"Coach Snapshot"}</SheetTitle>
        <SheetDescription>{mode==="edit"?"Choose your specialties and services. Your Snapshot becomes public only when you publish it.":mode==="inquiry"?"Send a private message directly to this coach.":"Get to know the coach."}</SheetDescription>
      </SheetHeader>
      {q.isError?<Button variant="outline" onClick={()=>void q.refetch()}>Retry</Button>:q.isLoading?<p className="py-5 text-sm text-muted-foreground">Loading…</p>:!d?<p className="text-sm text-muted-foreground">Coach information is not available.</p>:
        mode==="edit"&&d.is_me&&!isImpersonating?<div className="space-y-4">
          <div className="space-y-2">
            <p className="text-sm font-semibold">Locations <span className="font-normal text-muted-foreground">(optional)</span></p>
            {(draft.locations.length?draft.locations:[""]).map((value,index)=><div key={index} className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <input aria-label={index===0?"Primary location":`Additional location ${index+1}`} value={value} maxLength={MAX_COACH_LOCATION_LENGTH} onChange={e=>set("locations",(draft.locations.length?draft.locations:[""]).map((x,i)=>i===index?e.target.value:x))} placeholder={index===0?"City, region or gym":"Another city or gym"} className="h-11 w-full rounded-xl border bg-background px-3 text-base"/>
              </div>
              {index>0&&<button type="button" aria-label={`Remove location ${index+1}`} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted" onClick={()=>set("locations",draft.locations.filter((_,i)=>i!==index))}><X className="h-4 w-4"/></button>}
            </div>)}
            {draft.locations.length<MAX_COACH_LOCATIONS&&<button type="button" disabled={!draft.locations.length||!draft.locations[draft.locations.length-1].trim()} className="inline-flex min-h-9 items-center gap-1.5 text-sm font-semibold text-primary disabled:opacity-40" onClick={()=>set("locations",[...draft.locations,""])}><Plus className="h-4 w-4"/>Add another location</button>}
            <p className="text-xs text-muted-foreground">First location is primary. Public cities or gyms only, not your home address.</p>
          </div>
          <div><p className="mb-2 text-sm font-semibold">Specialties</p><ChoiceChips choices={CREW_TOPICS} value={draft.specialties} onChange={v=>set("specialties",v)} max={3}/></div>
          <div><p className="mb-2 text-sm font-semibold">Services offered</p><ChoiceChips choices={COACH_SERVICES} value={draft.services} onChange={v=>set("services",v)} initial={5}/></div>
          <label className="block space-y-1"><span className="text-sm font-semibold">A little about you <span className="font-normal text-muted-foreground">(optional)</span></span><Textarea rows={2} maxLength={240} value={draft.introduction} onChange={e=>set("introduction",e.target.value)} placeholder="Who you help and how you coach" className="resize-none rounded-xl text-base"/></label>
          <details className="rounded-xl border px-3 py-2"><summary className="cursor-pointer text-sm font-medium">Experience & credentials <span className="text-muted-foreground">(optional)</span></summary><Textarea className="mt-2 resize-none text-base" rows={2} maxLength={500} value={draft.credentials} onChange={e=>set("credentials",e.target.value)} placeholder="Qualifications, achievements, experience"/></details>
          <label className="flex items-center justify-between gap-3"><span className="text-sm font-semibold">Accepting new clients</span><Switch checked={draft.accepting&&draft.services.length>0} disabled={!draft.services.length} onCheckedChange={v=>set("accepting",v)}/></label>
          <Button className="w-full rounded-xl" disabled={save.isPending||!draft.specialties.length||!draft.services.length} onClick={()=>void saveDraft()}>Publish Snapshot</Button>
          {automatic&&<Button variant="ghost" className="w-full text-muted-foreground" disabled={save.isPending} onClick={()=>void saveDraft(false)}>Save for later</Button>}
          {d.published&&<Button variant="ghost" className="w-full text-muted-foreground" disabled={save.isPending} onClick={async()=>{try{await save.mutateAsync({...draft,published:false,accepting:false});setMode("view");toast.success("Snapshot hidden");}catch(e:any){toast.error(e.message)}}}>Hide Snapshot</Button>}
        </div>:mode==="inquiry"&&!isImpersonating?<div className="space-y-3">
          <p className="text-sm font-semibold">What are you interested in?</p>
          {d.services.map(key=><button type="button" key={key} aria-pressed={service===key} onClick={()=>chooseService(key)} className={`block min-h-11 w-full rounded-xl border px-3 text-left text-sm ${service===key?"border-primary text-primary":"border-border"}`}>{choiceLabel(COACH_SERVICES,key)}</button>)}
          <button type="button" aria-pressed={service==="unsure"} className={`block min-h-11 w-full rounded-xl border px-3 text-left text-sm ${service==="unsure"?"border-primary text-primary":"border-border"}`} onClick={()=>chooseService("unsure")}>Not sure yet</button>
          {supportsInPersonLocation(service)&&(d.locations??[]).length>1&&<label className="block space-y-1"><span className="text-sm font-semibold">Preferred location <span className="font-normal text-muted-foreground">(optional)</span></span><select value={location} onChange={e=>setLocation(e.target.value)} className="h-11 w-full rounded-xl border bg-background px-3 text-base"><option value="">Any / not sure yet</option>{d.locations.map(place=><option key={place} value={place}>{place}</option>)}</select></label>}
          <Textarea rows={2} maxLength={400} value={note} onChange={e=>setNote(e.target.value)} placeholder="Anything you'd like them to know? (Optional)" className="resize-none rounded-xl text-base"/>
          <Button className="w-full rounded-xl" disabled={!service||send.isPending} onClick={()=>void submit()}>Send inquiry</Button>
          <Button className="w-full" variant="ghost" onClick={()=>setMode("view")}>Back</Button>
        </div>:<div className="space-y-3">
          <div className="flex items-center gap-3"><UserAvatar name={d.name} src={d.avatar_url} size={52}/><div className="min-w-0 flex-1"><div className="flex items-center gap-1.5"><span className="truncate text-lg font-bold">{d.name}</span><NameMarks person={{is_coach:true}}/><span className="text-xs text-muted-foreground">Coach</span></div>{d.locations?.[0]&&<p className="flex items-start gap-1 text-sm text-muted-foreground"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0"/><span className="min-w-0 break-words">{d.locations[0]}</span></p>}</div></div>
          {!d.published?<p className="text-sm text-muted-foreground">This coach hasn't published their Snapshot yet.</p>:<>
          {d.locations?.length>1&&<details className="text-sm text-muted-foreground"><summary className="cursor-pointer font-medium">{d.locations.length} locations</summary><ul className="mt-2 space-y-1">{d.locations.map((place,index)=><li key={place} className="flex items-start gap-2"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0"/><span>{place}{index===0&&<span className="ml-1 text-xs opacity-70">· Primary</span>}</span></li>)}</ul></details>}
          {d.specialties.length>0&&<div className="flex flex-wrap gap-1.5">{d.specialties.map(x=><span key={x} className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium">{choiceLabel(CREW_TOPICS,x)}</span>)}</div>}
          {d.introduction&&<p className="whitespace-pre-wrap text-sm leading-relaxed">{d.introduction}</p>}
          {d.services.length>0&&<div className="border-t pt-3"><p className="mb-1 text-sm font-semibold">Services</p><p className="text-sm text-muted-foreground">{d.services.map(x=>choiceLabel(COACH_SERVICES,x)).join(" · ")}</p></div>}
          {d.credentials&&<details className="border-t pt-3"><summary className="cursor-pointer text-sm font-semibold">Experience & credentials</summary><p className="mt-2 whitespace-pre-wrap text-sm">{d.credentials}</p><p className="mt-1 text-xs text-muted-foreground">Provided by this coach. The Coach badge identifies their platform role.</p></details>}
          </>}
          {d.is_me&&!isImpersonating?<Button className="w-full rounded-xl" onClick={()=>setMode("edit")}>Edit Snapshot</Button>:d.published&&d.accepting&&d.services.length>0&&!isImpersonating?<><p className="text-xs text-muted-foreground">Accepting new clients</p><Button className="w-full rounded-xl" onClick={()=>setMode("inquiry")}><MessageCircle className="mr-2 h-4 w-4"/>Inquire about coaching</Button></>:d.published&&d.services.length>0?<p className="text-sm text-muted-foreground">Not accepting inquiries right now</p>:null}
        </div>}
    </SheetContent>
  </Sheet>;
}
