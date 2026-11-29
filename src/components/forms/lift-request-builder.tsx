import { useRef, useState } from "react";
import { Plus, Minus, ChevronDown, ChevronRight, ArrowUp, ArrowDown, Copy, X } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { createLiftRequestDraft, getForm, type NfForm } from "@/lib/native-forms";
import { LIFT_REQUEST_TEMPLATES, makeLiftDraft, liftRequestCount, validateLiftDraft, liftRequestHint, liftRequestShareText, isExpandableFinalPrepDraft, type LiftDraftGroup, type LiftDraftItem, type LiftRequestTemplate } from "@/lib/lift-request-template";

const freshItem = (title = ""): LiftDraftItem => ({ id: crypto.randomUUID(), title, instructions: "" });
const move = <T,>(a: T[], i: number, d: number) => { const j = i + d; if (j < 0 || j >= a.length) return a; const b = [...a]; [b[i], b[j]] = [b[j], b[i]]; return b; };

export function LiftRequestBuilder({ onClose, onCreated }: { onClose: () => void; onCreated: (form: NfForm) => void | Promise<void> }) {
  const [draft, setDraft] = useState(() => makeLiftDraft("final"));
  const [template, setTemplate] = useState<LiftRequestTemplate>("final");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [customize,setCustomize]=useState(false);
  const expandable=isExpandableFinalPrepDraft(draft);
  const saving = useRef(false);
  const created = useRef<string | null>(null);
  const count = liftRequestCount(draft);
  const error = validateLiftDraft(draft);
  function updateGroup(id: string, edit: (g: LiftDraftGroup) => LiftDraftGroup) {
    setDraft(d => ({ ...d, groups: d.groups.map(g => g.id === id ? edit(g) : g) }));
  }
  function updateItem(groupId: string, itemId: string, patch: Partial<LiftDraftItem>) {
    updateGroup(groupId, g => ({ ...g, items: g.items.map(i => i.id === itemId ? { ...i, ...patch } : i) }));
  }
  async function save() {
    if (saving.current || error) return;
    saving.current = true; setBusy(true);
    try {
      const id = created.current ?? await createLiftRequestDraft(draft);
      created.current = id;
      const form = await getForm(id);
      if (!form) throw new Error("Draft saved; reopen it in your Forms library.");
      await onCreated(form);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Couldn't create request."); }
    finally { saving.current = false; setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={v => { if (!v && !busy) onClose(); }}>
      <DialogContent onCloseAutoFocus={e=>e.preventDefault()} className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Request lifts</DialogTitle><DialogDescription>{expandable?"Request recent heavy sets from this prep, with more footage when helpful.":"Choose which lifts you want your athlete to share. They can submit some now and add the rest later."}</DialogDescription></DialogHeader>
        <fieldset disabled={busy || !!created.current} className="space-y-3">
          <label className="block space-y-1 text-sm font-medium">Template
            <select className="block h-11 w-full rounded-md border bg-background px-3 text-base" value={template} onChange={e => { const t = e.target.value as LiftRequestTemplate; setTemplate(t); setDraft(makeLiftDraft(t)); setExpanded({}); setCustomize(false); }}>
              {Object.entries(LIFT_REQUEST_TEMPLATES).map(([key, v]) => <option key={key} value={key}>{v.title}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm font-medium">Title<Input value={draft.title} maxLength={120} onChange={e => setDraft(d => ({...d, title:e.target.value}))} className="text-base" /></label>
          {expandable&&!customize?<div className="divide-y divide-border/60 rounded-xl border px-3" data-expandable-final-prep-builder>{draft.groups.map(g=><div key={g.id} className="flex min-h-12 items-center justify-between gap-2"><span className="text-sm font-medium">{g.exercise}</span><span className="text-xs text-muted-foreground">Athlete adds sets</span></div>)}<button type="button" className="min-h-11 w-full text-left text-xs font-medium text-muted-foreground" onClick={()=>setCustomize(true)}>Customize requested lifts</button></div>:<>
          {draft.groups.map((g) => {
            const open = expanded[g.id] ?? false;
            return <div key={g.id} className="rounded-xl border p-2">
              <div className="flex items-center gap-1">
                <button type="button" className="grid h-10 w-8 shrink-0 place-items-center" aria-label={open ? "Collapse exercise" : "Expand exercise"} aria-expanded={open} onClick={() => setExpanded(e => ({...e,[g.id]:!open}))}>{open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button>
                <Input aria-label="Exercise name" value={g.exercise} maxLength={80} onChange={e => updateGroup(g.id, x => ({...x, exercise:e.target.value}))} className="min-w-0 flex-1 text-base" />
                <Button type="button" size="icon" variant="ghost" disabled={!g.items.length} aria-label="Remove last lift" onClick={() => updateGroup(g.id, x => ({...x, items:x.items.slice(0,-1)}))}><Minus className="h-4 w-4" /></Button>
                <span className="min-w-10 text-center text-xs tabular-nums">{g.items.length} lifts</span>
                <Button type="button" size="icon" variant="ghost" disabled={count >= 36} aria-label="Add lift" onClick={() => { updateGroup(g.id, x => ({...x, items:[...x.items,freshItem()]})); setExpanded(e => ({...e,[g.id]:true})); }}><Plus className="h-4 w-4" /></Button>
              </div>
              {!open && g.items.length>0 && <p className="px-2 pt-1 text-xs leading-relaxed text-muted-foreground">{g.items.map(i=>i.title.trim()||"Untitled lift").join(" · ")}</p>}
              {open && <div className="mt-2 space-y-2">
                {g.items.map((item, i) => <div key={item.id} className="space-y-1 rounded-md bg-muted/40 p-2">
                  <div className="flex items-center gap-1">
                    <Input aria-label={`Lift ${i+1} title`} placeholder="Lift title" value={item.title} maxLength={120} onChange={e => updateItem(g.id,item.id,{title:e.target.value})} className="min-w-0 flex-1 text-base" />
                    <Button type="button" variant="ghost" size="icon" aria-label="Remove lift" onClick={() => updateGroup(g.id,x=>({...x,items:x.items.filter(v=>v.id!==item.id)}))}><X className="h-4 w-4" /></Button>
                  </div>
                  {liftRequestHint(item.title)&&<p className="px-1 text-xs text-muted-foreground">{liftRequestHint(item.title)}</p>}
                  <Input aria-label="Extra instructions for athlete" placeholder="Extra instructions (optional)" value={item.instructions} maxLength={500} onChange={e=>updateItem(g.id,item.id,{instructions:e.target.value})} className="text-base" />
                  <div className="flex justify-end">
                    <Button type="button" variant="ghost" size="icon" disabled={i===0} aria-label="Move lift up" onClick={()=>updateGroup(g.id,x=>({...x,items:move(x.items,i,-1)}))}><ArrowUp className="h-4 w-4" /></Button>
                    <Button type="button" variant="ghost" size="icon" disabled={i===g.items.length-1} aria-label="Move lift down" onClick={()=>updateGroup(g.id,x=>({...x,items:move(x.items,i,1)}))}><ArrowDown className="h-4 w-4" /></Button>
                    <Button type="button" variant="ghost" size="icon" disabled={count>=36} aria-label="Duplicate lift" onClick={()=>updateGroup(g.id,x=>({...x,items:[...x.items.slice(0,i+1),{...item,id:crypto.randomUUID()},...x.items.slice(i+1)]}))}><Copy className="h-4 w-4" /></Button>
                  </div>
                </div>)}
                <Button type="button" variant="outline" size="sm" disabled={!g.items.length || g.items.length*draft.groups.length>36} onClick={()=>setDraft(d=>({...d,groups:d.groups.map(x=>x.id===g.id?x:{...x,items:g.items.map(i=>({...i,id:crypto.randomUUID()}))})}))}>Apply to all exercises</Button>
              </div>}
            </div>;
          })}
          <Button type="button" variant="outline" className="w-full" disabled={draft.groups.length>=12} onClick={()=>setDraft(d=>({...d,groups:[...d.groups,{id:crypto.randomUUID(),exercise:"",items:[freshItem()]}]}))}><Plus className="mr-1 h-4 w-4" /> Add exercise</Button>
          </>}
          <label className="block space-y-1 text-sm font-medium">Instructions the athlete will see<Textarea value={draft.instructions} onChange={e=>setDraft(d=>({...d,instructions:e.target.value}))} placeholder="Explain which lifts you want and why (optional)" maxLength={1500} rows={3}/></label>
        </fieldset>
        <p className="text-sm text-muted-foreground">{isExpandableFinalPrepDraft(draft) ? "Aim for one set per lift · More if helpful" : `${count} requested lifts · Athlete can submit some now and add more later`}</p>
        <Button className="h-12 w-full" disabled={busy || !!error} onClick={()=>void save()}>{busy?"Saving…":"Review & send in JF Effect"}</Button>
        <Button variant="outline" className="w-full" disabled={busy||!!error} onClick={async()=>{try{await navigator.clipboard.writeText(liftRequestShareText(draft));toast.success("Request copied. Share it with your athlete outside JF Effect.");}catch{toast.error("Couldn’t copy the request.");}}}><Copy className="mr-2 h-4 w-4"/>Copy request for text or DM</Button>
      </DialogContent>
    </Dialog>
  );
}
