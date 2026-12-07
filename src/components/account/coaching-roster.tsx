import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowRightLeft, Plus, Users, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { UserAvatar } from "@/components/user-avatar";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { useAuth } from "@/lib/auth";
import { useOpenClientProfile } from "@/lib/open-client-profile";
import { accessContact } from "@/lib/account-onboarding";
import { addRosterClient, getCoachingRoster, sendCoachHandoff, answerCoachHandoff } from "@/lib/coach-roster.functions";
import { ROSTER_TYPES, HANDOFF_LABELS, availableRecipients, incomingCount, type RosterBoard, type Handoff } from "@/lib/coach-roster";

const rosterKey = ["coaching-roster"];
function useRoster(enabled = true) {
  const { user, role, viewOnly } = useAuth();
  const load = useServerFn(getCoachingRoster);
  return useQuery({
    queryKey: [...rosterKey, user?.id],
    queryFn: () => load(),
    enabled: enabled && !!user?.id && !viewOnly && (role === "admin" || role === "coach"),
    staleTime: 15_000, refetchInterval: 30_000, refetchIntervalInBackground: false, retry: false,
  });
}

function useRosterRefresh() {
  const qc = useQueryClient();
  return async () => {
    await Promise.all([rosterKey, ["clients-directory"], ["clients"], ["clients-assignable"], ["team-access"], ["coach-access-record"], ["clients-for-coach-workload"], ["coaches"]].map(queryKey => qc.invalidateQueries({ queryKey })));
  };
}
const selectClass = "block h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

export function CoachRosterAddButton() {
  const [open,setOpen] = useState(false);
  const board = useRoster();
  return <>
    <Button size="sm" className="h-10 gap-1" onClick={() => setOpen(true)} disabled={!board.data?.selfCoachId || board.isError}>
      <Plus className="h-4 w-4" /> Add client
    </Button>
    {open && <AddRosterClientDialog onClose={() => setOpen(false)} />}
  </>;
}

function AddRosterClientDialog({ onClose }: { onClose: () => void }) {
  const create = useServerFn(addRosterClient);
  const refresh = useRosterRefresh();
  const openClient = useOpenClientProfile();
  const [id] = useState(() => crypto.randomUUID());
  const [name,setName] = useState("");
  const [email,setEmail] = useState("");
  const [phone,setPhone] = useState("");
  const [coachingType,setType] = useState<(typeof ROSTER_TYPES)[number]>(ROSTER_TYPES[0]);
  const [invite,setInvite] = useState(false);
  const [busy,setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    if (invite && !accessContact("client",email,phone)) return toast.error("Enter a valid email or mobile number to send an invitation.");
    setBusy(true);
    try {
      const result = await create({ data: { id,name,email,phone,coachingType,invite } });
      if (result.existing) toast.message("Already on your roster. Opening their profile.");
      else if (result.invitation === "failed") toast.warning("Client added. The invitation failed; ask your team admin to resend it.");
      else toast.success(result.invitation === "sent" ? "Client added and invitation queued" : "Client added to your roster");
      await refresh(); onClose(); openClient(result.id);
    } catch(e) { toast.error(e instanceof Error ? e.message : "Could not add client"); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
      <DialogHeader><DialogTitle>Add client</DialogTitle><DialogDescription>New clients go directly onto your own coaching roster. Billing is managed separately.</DialogDescription></DialogHeader>
      <form className="space-y-3" onSubmit={submit}>
        <Label className="block space-y-1"><span>Full name</span><Input required autoFocus value={name} maxLength={200} onChange={e=>setName(e.target.value)} /></Label>
        <Label className="block space-y-1"><span>Email (optional)</span><Input type="email" value={email} maxLength={254} onChange={e=>setEmail(e.target.value)} /></Label>
        <Label className="block space-y-1"><span>Mobile (optional)</span><Input type="tel" value={phone} maxLength={50} onChange={e=>setPhone(e.target.value)} /></Label>
        <Label className="block space-y-1"><span>Coaching type</span><select className={selectClass} value={coachingType} onChange={e=>setType(e.target.value as typeof coachingType)}>{ROSTER_TYPES.map(type=><option key={type}>{type}</option>)}</select></Label>
        <Label className="flex items-center justify-between gap-2 py-2">Send invitation now <Switch checked={invite} onCheckedChange={setInvite} /></Label>
        <DialogFooter><Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" disabled={busy || !name.trim()}>{busy ? "Adding…" : invite ? "Add & invite" : "Add client"}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export function CoachingRosterButton({ admin = false }: { admin?: boolean }) {
  const [open,setOpen] = useState(false);
  const board = useRoster();
  const count = board.isError ? 0 : incomingCount(board.data);
  return <>
    <Button variant="outline" size="sm" className="h-10 gap-1.5" onClick={()=>setOpen(true)}>
      {admin ? <ArrowRightLeft className="h-4 w-4" /> : <Users className="h-4 w-4" />}
      {admin ? "Client assignments" : "Team"}{count > 0 && <span className="rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground">{count}</span>}
    </Button>
    {open && <CoachingRosterDialog onClose={()=>setOpen(false)} />}
  </>;
}

/** Opens the same request form from a client's existing more-actions menu. */
export function CoachingRosterDialog({ onClose, clientId }: { onClose: () => void; clientId?: string }) {
  const roster = useRoster();
  return <Dialog open onOpenChange={open=>{ if (!open) onClose(); }}>
    <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader><DialogTitle>{clientId ? "Assign client to coach" : roster.data?.teamName || "Coaching team"}</DialogTitle>
        <DialogDescription>{clientId ? "The receiving coach must accept the handoff." : roster.data ? "Led by " + roster.data.ownerName : "Your roster and assignment requests."}</DialogDescription></DialogHeader>
      {roster.isError ? <div className="space-y-2"><p className="text-sm text-muted-foreground">{roster.error instanceof Error ? roster.error.message : "Could not load the team."}</p><Button variant="outline" onClick={()=>void roster.refetch()}>Retry</Button></div>
        : !roster.data ? <div className="flex gap-2 items-center text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Loading team…</div>
        : <RosterContent board={roster.data} clientId={clientId} onClose={onClose} />}
    </DialogContent>
  </Dialog>;
}

function RosterContent({ board, clientId, onClose }: { board: RosterBoard; clientId?: string; onClose: () => void }) {
  const [mode,setMode] = useState<"team"|"requests"|"assign">(clientId ? "assign" : incomingCount(board) ? "requests" : "team");
  const [showHistory,setHistory] = useState(false);
  const incoming = board.requests.filter(r=>r.status==="pending" && r.canRespond);
  const outgoing = board.requests.filter(r=>r.status==="pending" && !r.canRespond);
  const past = board.requests.filter(r=>r.status!=="pending");
  return <>
    {!clientId && <div className="grid grid-cols-3 gap-1 rounded-lg border p-1">
      {(["team","requests","assign"] as const).map(tab=><Button key={tab} size="sm" variant={mode===tab?"secondary":"ghost"} onClick={()=>setMode(tab)} aria-pressed={mode===tab}>{tab==="team"?"Coaches":tab==="assign"?"Assign": "Requests"+(incoming.length?" ("+incoming.length+")":"")}</Button>)}
    </div>}
    {mode==="team" && <div className="space-y-2">
      {board.coaches.map(c=><div className="flex items-center gap-3 rounded-xl border bg-card p-3" key={c.id}>
        <UserAvatar src={c.avatar} name={c.name} expandable={false} size={40}/>
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{c.name}{c.id===board.selfCoachId?" (you)":""}</p><p className="text-xs text-muted-foreground">{c.role==="owner"?"Owner":c.role==="admin"?"Admin":"Coach"}</p></div>
        <span className="shrink-0 text-xs text-muted-foreground">{c.count} client{c.count===1?"":"s"}</span>
      </div>)}
      {!board.coaches.length && <p className="py-4 text-sm text-muted-foreground">No active coaches.</p>}
      <Button className="w-full" onClick={()=>setMode("assign")}><ArrowRightLeft className="h-4 w-4 mr-2"/>Assign client</Button>
      <p className="text-xs text-muted-foreground">Only your team owner can invite or manage team accounts. Client profiles remain limited to their assigned coach.</p>
    </div>}
    {mode==="requests" && <div className="space-y-3">
      {incoming.length>0 && <section className="space-y-2"><h3 className="text-sm font-semibold">Incoming · {incoming.length}</h3>{incoming.map(r=><RequestRow key={r.id} request={r}/>)}</section>}
      {outgoing.length>0 && <section className="space-y-2"><h3 className="text-sm font-semibold">{board.isAdmin?"Pending assignments":"Sent requests"}</h3>{outgoing.map(r=><RequestRow key={r.id} request={r}/>)}</section>}
      {!incoming.length&&!outgoing.length&&<p className="rounded-xl border p-4 text-center text-sm text-muted-foreground">No pending assignments.</p>}
      {past.length>0&&<><Button variant="ghost" size="sm" onClick={()=>setHistory(!showHistory)}>{showHistory?"Hide":"Show"} history · {past.length}</Button>{showHistory&&past.map(r=><RequestRow key={r.id} request={r}/>)}</>}
    </div>}
    {mode==="assign" && <HandoffForm board={board} initialClientId={clientId} onSent={()=>{if(clientId) onClose(); else setMode("requests");}}/>}
  </>;
}
function HandoffForm({ board, initialClientId, onSent }: { board: RosterBoard; initialClientId?: string; onSent: () => void }) {
  const [client,setClient] = useState(initialClientId || "");
  const [coach,setCoach] = useState("");
  const [search,setSearch] = useState("");
  const [busy,setBusy] = useState(false);
  const send = useServerFn(sendCoachHandoff);
  const refresh = useRosterRefresh();
  const selected = board.clients.find(c=>c.id===client);
  const recipients = availableRecipients(board,client);
  const valid = !!selected && recipients.some(c=>c.id===coach);
  const clients = board.clients.filter(c=>c.id===client || c.name.toLowerCase().includes(search.toLowerCase().trim()));
  if (initialClientId&&!selected) return <p className="text-sm text-muted-foreground">This client is not in your eligible coaching roster.</p>;
  return <form className="space-y-3" onSubmit={async e=>{
    e.preventDefault(); if (!valid||busy) return;
    setBusy(true);
    try { await send({data:{clientId:client,coachId:coach}}); toast.success("Assignment requested"); await refresh(); onSent(); }
    catch(e){toast.error(e instanceof Error?e.message:"Could not send assignment");}
    finally{setBusy(false);}
  }}>
    {!initialClientId && <><Input type="search" aria-label="Search eligible clients" placeholder="Search your roster" value={search} onChange={e=>setSearch(e.target.value)}/>
    <Label className="block space-y-1"><span>Client</span><select className={selectClass} value={client} onChange={e=>{setClient(e.target.value);setCoach("");}}><option value="">Choose client</option>{clients.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></Label></>}
    {selected && <p className="text-sm text-muted-foreground">{selected.name} · {board.coaches.find(c=>c.id===selected.coachId)?.name || (selected.coachId?"Current coach":"Unassigned")}</p>}
    <Label className="block space-y-1"><span>Receiving coach</span><select className={selectClass} value={coach} onChange={e=>setCoach(e.target.value)} disabled={!client}><option value="">Choose coach</option>{recipients.map(c=><option value={c.id} key={c.id}>{c.name} · {c.count} clients</option>)}</select></Label>
    <p className="text-xs text-muted-foreground">The current assignment stays in place until the receiving coach accepts. No program, payment or account is recreated.</p>
    <Button type="submit" className="w-full" disabled={!valid||busy}>{busy?"Sending…":"Request assignment"}</Button>
  </form>;
}
function RequestRow({ request }: { request: Handoff }) {
  const answer = useServerFn(answerCoachHandoff);
  const refresh = useRosterRefresh();
  const [busy,setBusy] = useState(false);
  const [confirm,setConfirm] = useState<"accept"|"decline"|"cancel"|null>(null);
  async function respond() {
    if(!confirm||busy)return; setBusy(true);
    try {const result=await answer({data:{requestId:request.id,action:confirm}}); toast.success(HANDOFF_LABELS[result.status]);setConfirm(null);await refresh();}
    catch(e){toast.error(e instanceof Error?e.message:"Could not update assignment");}finally{setBusy(false);}
  }
  return <div className="rounded-xl border bg-card p-3 space-y-2">
    <div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="font-semibold text-sm break-words">{request.name}</p><p className="text-xs text-muted-foreground break-words">{request.fromName||"Unassigned"} → {request.toName}</p></div><span className="text-xs text-muted-foreground text-right">{HANDOFF_LABELS[request.status]}</span></div>
    {request.status==="pending"&&<>{confirm ? <div className="space-y-2"><p className="text-xs">{confirm==="accept"?"Accepting moves the client to your roster immediately.":confirm==="decline"?"Declining keeps their current coach.":"Cancel this assignment request?"}</p><div className="flex gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={()=>setConfirm(null)}>Back</Button><Button size="sm" disabled={busy} onClick={()=>void respond()}>{busy?"Saving…":"Confirm"}</Button></div></div> : <div className="flex flex-wrap gap-2">{request.canRespond&&<><Button size="sm" onClick={()=>setConfirm("accept")}>Accept</Button><Button size="sm" variant="outline" onClick={()=>setConfirm("decline")}>Decline</Button></>}{request.canCancel&&<Button size="sm" variant="ghost" onClick={()=>setConfirm("cancel")}>Cancel request</Button>}</div>}</>}
  </div>;
}
