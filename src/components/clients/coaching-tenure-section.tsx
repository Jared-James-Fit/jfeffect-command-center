import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { coachingDateLabel, periodDays, priorCoachingStart, tenureLabel, todayUtc, totalCoachingDays, type CoachingPeriod } from "@/lib/coaching-tenure";

type Props = {
  clientId: string;
  assignedCoachId?: string | null;
  suggestedStart?: string | null;
  serviceTier?: string | null;
};

export function CoachingTenureSection({ clientId, assignedCoachId, suggestedStart, serviceTier }: Props) {
  const { user, accountRole, role, viewOnly } = useAuth();
  const admin = accountRole === "admin" && !viewOnly;
  const staff = role === "coach" || role === "admin";
  const qc = useQueryClient();
  const key = ["client-coaching-periods", clientId, user?.id, accountRole, viewOnly];
  const query = useQuery({
    queryKey: key,
    enabled: staff && !!clientId,
    staleTime: 0,
    refetchInterval: 60_000,
    queryFn: async (): Promise<CoachingPeriod[]> => {
      const { data, error } = await (supabase as any).from("client_coaching_periods")
        .select("id, coach_id, coach_name, start_on, end_on, source")
        .eq("client_id", clientId).order("start_on", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<CoachingPeriod | "new" | null>(null);
  const [mode, setMode] = useState<"date" | "duration">("date");
  const [date, setDate] = useState("");
  const [end, setEnd] = useState("");
  const [years, setYears] = useState("");
  const [months, setMonths] = useState("");
  const [days, setDays] = useState("");
  const [saving, setSaving] = useState(false);
  const today = todayUtc();
  const periods = query.data ?? [];
  const current = periods.find(p => p.end_on === null);
  const assigned = assignedCoachId ?? current?.coach_id;
  const ownPeriods = periods.filter(p => p.coach_id === assigned);
  const last = current ?? ownPeriods[0];
  const unknown = ownPeriods.some(p => p.source === "legacy_unverified");
  const total = totalCoachingDays(ownPeriods, today);
  const edit = (period: CoachingPeriod | "new") => {
    setEditing(period); setMode("date"); setYears(""); setMonths(""); setDays("");
    setDate(period === "new" ? "" : period.start_on);
    setEnd(period === "new" ? today : period.end_on ?? "");
  };
  const anchor = editing === "new" ? end : editing?.start_on ?? "";
  const calculated = mode === "duration" ? priorCoachingStart(anchor, Number(years || 0), Number(months || 0), Number(days || 0)) : date;
  const hasDuration = !!(Number(years) || Number(months) || Number(days));
  const valid = !!calculated && calculated >= "1900-01-01" && calculated <= today &&
    (editing !== "new" || (!!end && end <= today && calculated < end)) &&
    (!end || calculated <= end) && (mode !== "duration" || hasDuration);

  async function save() {
    if (!editing || !valid || !admin || !calculated) return;
    setSaving(true);
    try {
      const { error } = await (supabase as any).rpc("admin_save_coaching_period", {
        _client_id: clientId,
        _period_id: editing === "new" ? null : editing.id,
        _start_on: calculated,
        _end_on: editing === "new" ? end : editing.end_on,
      });
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["client-coaching-periods", clientId] });
      setEditing(null);
      toast.success("Coaching history saved");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not save coaching history");
    } finally { setSaving(false); }
  }

  if (!staff || (serviceTier === "self_serve" && query.isSuccess && !periods.length)) return null;
  return (
    <section className="border-y border-border py-3 space-y-2" aria-label="Coaching relationship">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[10px] uppercase tracking-widest text-muted-foreground inline-flex items-center gap-1.5"><CalendarDays className="h-3 w-3" /> Coaching relationship</h4>
        {query.isSuccess && (periods.length > 0 || (admin && assignedCoachId)) && (
          <Button type="button" variant="ghost" size="sm" className="h-8 px-1.5 text-xs" onClick={() => { setEditing(null); setOpen(true); }}>
            {admin ? "Edit history" : "History"} <ChevronRight className="ml-0.5 h-3 w-3" />
          </Button>
        )}
      </div>
      {query.isPending ? <p className="text-xs text-muted-foreground">Loading coaching history…</p> : query.isError ? (
        <button className="text-xs text-muted-foreground underline" onClick={() => void query.refetch()}>History unavailable · Retry</button>
      ) : last ? (
        <>
          <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
            <dt className="text-muted-foreground">Assigned coach</dt><dd className="font-medium break-words">{assignedCoachId ? last.coach_name ?? "Assigned coach" : current?.coach_name ?? "Unassigned"}</dd>
            <dt className="text-muted-foreground">{last.source === "legacy_unverified" ? "Tracking since" : current ? "Current period since" : "Last period since"}</dt><dd className="font-medium">{coachingDateLabel(last.start_on)}</dd>
            <dt className="text-muted-foreground">Time with coach</dt><dd className="font-semibold">{unknown ? "At least " : ""}{tenureLabel(total)}</dd>
            {admin && periods.some(p => p.coach_id !== assigned) && <><dt className="text-muted-foreground">All coaching time</dt><dd className="font-medium">{periods.some(p => p.source === "legacy_unverified") ? "At least " : ""}{tenureLabel(totalCoachingDays(periods, today))}</dd></>}
          </dl>
          {unknown && <p className="text-[11px] text-muted-foreground">Prior coaching time not yet confirmed.</p>}
          {!current && <p className="text-[11px] text-muted-foreground">Not currently accruing coaching time.</p>}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">{assignedCoachId ? "No coaching time recorded yet." : "No assigned coach."}{periods.length > 0 ? " Previous coaching is in History." : ""}</p>
      )}
      <Dialog open={open} onOpenChange={v => { if (!saving) { setOpen(v); setEditing(null); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Coaching history</DialogTitle><DialogDescription>Coaching dates are independent of account age. Breaks and coach changes are kept separately.</DialogDescription></DialogHeader>
          {!editing ? (
            <div className="space-y-3">
              {periods.length === 0 && <p className="text-sm text-muted-foreground">No periods recorded.</p>}
              {periods.map(p => (
                <div key={p.id} className="flex items-center gap-2 border-b border-border pb-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold break-words">{p.coach_name ?? "Coach"} · {p.end_on ? "Ended" : "Active"}</div>
                    <p className="text-xs text-muted-foreground">{coachingDateLabel(p.start_on)} – {p.end_on ? coachingDateLabel(p.end_on) : "Present"} · {periodDays(p, today)} days</p>
                    {p.source === "legacy_unverified" && <p className="text-xs text-muted-foreground">Prior time unconfirmed</p>}
                    {p.source === "manual" && <p className="text-xs text-muted-foreground">Admin-confirmed dates</p>}
                  </div>
                  {admin && <Button variant="outline" size="sm" onClick={() => edit(p)}>Edit</Button>}
                </div>
              ))}
              {admin && assignedCoachId && <Button variant="outline" className="w-full" onClick={() => edit("new")}>Add previous coaching period</Button>}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <Button variant={mode === "date" ? "secondary" : "outline"} onClick={() => setMode("date")}>Start date</Button>
                <Button variant={mode === "duration" ? "secondary" : "outline"} onClick={() => setMode("duration")}>{editing === "new" ? "Enter duration" : "Add prior time"}</Button>
              </div>
              {editing === "new" && <div className="space-y-1"><Label htmlFor="coaching-end">Historical end date</Label><Input id="coaching-end" type="date" value={end} max={today} onChange={e => setEnd(e.target.value)} /></div>}
              {mode === "date" ? (
                <div className="space-y-1">
                  <Label htmlFor="coaching-start">Coaching start date</Label>
                  <Input id="coaching-start" type="date" value={date} min="1900-01-01" max={end || today} onChange={e => setDate(e.target.value)} />
                  {suggestedStart && suggestedStart <= (end || today) && <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setDate(suggestedStart)}>Use existing coaching setup date ({coachingDateLabel(suggestedStart)}) if correct for this coach</button>}
                </div>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">{editing === "new" ? "Duration before the selected end date." : "Adds time before this period’s recorded start. Existing tracked time stays intact."}</p>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="space-y-1"><Label htmlFor="prior-years">Years</Label><Input id="prior-years" type="number" inputMode="numeric" min={0} step={1} max={100} value={years} onChange={e => setYears(e.target.value)} placeholder="0" /></div>
                    <div className="space-y-1"><Label htmlFor="prior-months">Months</Label><Input id="prior-months" type="number" inputMode="numeric" min={0} step={1} max={1200} value={months} onChange={e => setMonths(e.target.value)} placeholder="0" /></div>
                    <div className="space-y-1"><Label htmlFor="prior-days">Days</Label><Input id="prior-days" type="number" inputMode="numeric" min={0} step={1} max={36525} value={days} onChange={e => setDays(e.target.value)} placeholder="0" /></div>
                  </div>
                </>
              )}
              {valid && calculated && <p className="text-sm">New start: <strong>{coachingDateLabel(calculated)}</strong></p>}
              <p className="text-xs text-muted-foreground">Only enter actual coaching time. Overlapping periods cannot be saved. Changes are audited.</p>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" disabled={saving} onClick={() => setEditing(null)}>Back</Button>
                <Button className="flex-1" disabled={!valid || saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
