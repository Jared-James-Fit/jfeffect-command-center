import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Search, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { CREW_TOPICS, CREW_CONTENT_TYPES, preferencesDue, toggleChoice, type Choice } from "@/lib/crew-preferences";
import { useCrewPreferences, useSaveCrewPreferences } from "@/lib/crew-preferences.queries";
import { useClientImpersonation } from "@/lib/client-impersonation";

export function ChoiceChips({ choices, value, onChange, initial = 8, max = 30, expandable = true }: {
  choices: readonly Choice[]; value: string[]; onChange: (v: string[]) => void; initial?: number; max?: number; expandable?: boolean;
}) {
  const [more, setMore] = useState(false);
  const [search, setSearch] = useState("");
  const visible = more ? choices.filter(x => x.label.toLowerCase().includes(search.toLowerCase().trim()))
    : choices.filter((x, i) => i < initial || value.includes(x.key));
  return <div className="space-y-2">
    {more && expandable && <div className="flex items-center gap-2 rounded-xl border px-3"><Search className="h-4 w-4 text-muted-foreground" /><input aria-label="Search categories" className="h-10 min-w-0 flex-1 bg-transparent text-base outline-none" value={search} onChange={e => setSearch(e.target.value)} placeholder="Find an interest" /></div>}
    <div className="flex flex-wrap gap-1.5">
      {visible.map(x => <button type="button" key={x.key} aria-pressed={value.includes(x.key)} disabled={!value.includes(x.key) && value.length >= max} className={cn("inline-flex min-h-9 items-center gap-1 rounded-full border px-3 text-[13px] font-medium disabled:opacity-40", value.includes(x.key) ? "border-primary bg-primary/10 text-primary" : "border-border text-foreground")} onClick={() => onChange(toggleChoice(value,x.key,max))}>{value.includes(x.key) && <Check className="h-3.5 w-3.5" />}{x.label}</button>)}
    </div>
    {expandable && choices.length > initial && <button type="button" className="text-[13px] font-semibold text-muted-foreground" onClick={() => { setMore(!more); setSearch(""); }}>{more ? "Show less" : "More options"}</button>}
  </div>;
}
export function CrewPreferencesSheet({ open, onOpenChange, automatic = false }: { open: boolean; onOpenChange: (v:boolean)=>void; automatic?: boolean }) {
  const q = useCrewPreferences(open);
  const save = useSaveCrewPreferences();
  const [interests, setInterests] = useState<string[]>([]);
  const [content, setContent] = useState<string[]>([]);
  const [editing, setEditing] = useState(!automatic);
  const loaded = useRef(false);
  useEffect(() => {
    if (!open) { loaded.current = false; return; }
    if (!q.data || loaded.current) return;
    loaded.current = true; setInterests(q.data.interests); setContent(q.data.content_types);
    setEditing(!automatic || !q.data.confirmed_at);
  }, [open, q.data, automatic]);
  const finish = async (action: "save"|"later"|"reset") => {
    try {
      await save.mutateAsync({ interests, content_types:content, action });
      onOpenChange(false);
      if (action !== "later") toast.success(action === "reset" ? "Recommendations reset" : "Preferences saved");
    } catch (e: any) { toast.error(e.message ?? "Couldn't save preferences"); }
  };
  const dismiss = (next: boolean) => { if (!next && automatic && !save.isPending) void finish("later"); else onOpenChange(next); };
  return <Sheet open={open} onOpenChange={dismiss}>
    <SheetContent side="bottom" className="mx-auto max-h-[88dvh] w-full max-w-[520px] overflow-y-auto rounded-t-3xl p-4 pb-[max(env(safe-area-inset-bottom),16px)]">
      <SheetHeader className="text-left">
        <SheetTitle>{editing ? "Make Crew yours" : "Still your kind of training?"}</SheetTitle>
        <SheetDescription>See more of what you're into, sooner. You'll still discover other content.</SheetDescription>
      </SheetHeader>
      {q.isError ? <Button variant="outline" onClick={() => void q.refetch()}>Retry</Button> : !q.data ? <p className="py-5 text-sm text-muted-foreground">Loading your preferences…</p> : <div className="space-y-4">
        {editing ? <>
          <div><p className="mb-2 text-sm font-semibold">Training interests</p><ChoiceChips choices={CREW_TOPICS} value={interests} onChange={setInterests} /></div>
          <div><p className="mb-2 text-sm font-semibold">Content you enjoy <span className="font-normal text-muted-foreground">(optional)</span></p><ChoiceChips choices={CREW_CONTENT_TYPES} value={content} onChange={setContent} initial={5} /></div>
        </> : <div className="flex flex-wrap gap-1.5">{[...CREW_TOPICS,...CREW_CONTENT_TYPES].filter(x=>interests.includes(x.key)||content.includes(x.key)).map(x=><span key={x.key} className="rounded-full bg-muted px-3 py-1.5 text-xs">{x.label}</span>)}</div>}
        <Button className="w-full rounded-xl" disabled={save.isPending} onClick={() => void finish("save")}>{editing ? "Save preferences" : "Looks good"}</Button>
        {!editing && <Button className="w-full" variant="outline" onClick={() => setEditing(true)}>Update interests</Button>}
        {automatic ? <Button variant="ghost" className="w-full text-muted-foreground" disabled={save.isPending} onClick={() => void finish("later")}>Maybe later</Button> : <Button variant="ghost" className="w-full text-muted-foreground" disabled={save.isPending} onClick={() => void finish("reset")}>Reset recommendations</Button>}
      </div>}
    </SheetContent>
  </Sheet>;
}
export function CrewPreferencesRow() {
  const [open, setOpen] = useState(false);
  const { isImpersonating } = useClientImpersonation();
  if (isImpersonating) return null;
  return <><button type="button" className="flex min-h-12 w-full items-center gap-3 rounded-xl border border-border px-3 text-left" onClick={() => setOpen(true)}><SlidersHorizontal className="h-4 w-4 text-primary" /><span className="min-w-0 flex-1"><span className="block text-sm font-semibold">Content preferences</span><span className="block text-xs text-muted-foreground">What you want to see more of</span></span><ChevronRight className="h-4 w-4 text-muted-foreground" /></button>{open && <CrewPreferencesSheet open={open} onOpenChange={setOpen} />}</>;
}
export function CrewPreferencesPrompt({ eligible }: { eligible: boolean }) {
  const q = useCrewPreferences(eligible);
  const [open,setOpen] = useState(false);
  const shown = useRef(false);
  useEffect(() => {
    if (!eligible || shown.current || !preferencesDue(q.data)) return;
    const t = window.setTimeout(() => { shown.current = true; setOpen(true); }, 1200);
    return () => window.clearTimeout(t);
  }, [eligible, q.data]);
  useEffect(() => { if (!eligible) setOpen(false); }, [eligible]);
  return open && eligible ? <CrewPreferencesSheet open={open} onOpenChange={setOpen} automatic /> : null;
}
