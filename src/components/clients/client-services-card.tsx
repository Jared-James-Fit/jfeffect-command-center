/**
 * What a client gets and what their coach is responsible for, on their
 * Summary: one read of the records (entitlements.ts), with access and billing
 * said apart (a failed charge isn't "no coaching"; a comped client isn't "not
 * paying"). The admin sets access by hand here (complimentary, or keep access
 * so nothing moves them to the free app on its own) and changes their package
 * through the one Change service sheet. A coach reads it.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CalendarClock, ClipboardList, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ChangeServiceSheet } from "@/components/clients/change-service-sheet";
import { getClientServicesFn, setClientAccessFn } from "@/lib/entitlements/entitlements.functions";
import { billingDay } from "@/lib/date-range";
import { cn } from "@/lib/utils";

type Mode = "automatic" | "complimentary" | "keep_access";

const BILLING_TONE: Record<string, string> = {
  failing: "text-destructive",
  owing: "text-warning",
  current: "text-success",
  complimentary: "text-muted-foreground",
  none: "text-muted-foreground",
};

export const clientServicesKey = (clientId: string) => ["client-services", clientId] as const;

export function ClientServicesCard({ clientId, clientName }: { clientId: string; clientName: string | null }) {
  const qc = useQueryClient();
  const getFn = useServerFn(getClientServicesFn);
  const setFn = useServerFn(setClientAccessFn);
  const q = useQuery({ queryKey: clientServicesKey(clientId), queryFn: () => getFn({ data: { clientId } }), staleTime: 30_000 });
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<Mode>("automatic");
  const [reason, setReason] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [changeOpen, setChangeOpen] = useState(false);
  const [showDuties, setShowDuties] = useState(false);

  if (q.isLoading) return <div className="h-28 jf-skeleton rounded-2xl bg-muted" />;
  if (q.isError || !q.data) {
    return (
      <Card className="p-4 text-center">
        <p className="text-[14px] text-muted-foreground">Their services couldn't be loaded.</p>
        <Button size="sm" variant="outline" className="mt-2 h-10" onClick={() => q.refetch()}>Try again</Button>
      </Card>
    );
  }
  const v = q.data;
  const e = v.entitlements;
  const ov = e.override?.active ? e.override : null;
  const coveredBy = e.grants.filter((g) => g.kind !== "booked").map((g) => g.label);
  const accessLine = ov
    ? ov.mode === "complimentary"
      ? `Complimentary${ov.ends_on ? ` until ${billingDay(ov.ends_on)}` : ""}${ov.reason ? ` · ${ov.reason}` : ""}`
      : `Kept by you${ov.ends_on ? ` until ${billingDay(ov.ends_on)}` : ""}${ov.reason ? ` · ${ov.reason}` : ""}`
    : e.tier === "self_serve"
      ? "Free app (self-serve)"
      : coveredBy.length
        ? `Covered by ${coveredBy.slice(0, 2).join(" · ")}${coveredBy.length > 2 ? ` +${coveredBy.length - 2}` : ""}`
        : v.autoFree.why ?? "Nothing on file pays for coaching";
  const duties = e.responsibilities;

  const openEditor = () => {
    setMode(ov ? ov.mode : "automatic");
    setReason(ov?.reason ?? "");
    setEndsOn(ov?.ends_on ?? "");
    setEditing(true);
  };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res: any = await setFn({ data: { clientId, mode, reason: mode === "automatic" ? null : reason.trim() || null, endsOn: mode === "automatic" ? null : endsOn || null } });
      toast.success(mode === "automatic" ? (res?.scheduled ? "Access is automatic. Their move to Free is scheduled" : "Access is automatic again") : mode === "complimentary" ? "Complimentary access on" : "Access kept");
      setEditing(false);
      void qc.invalidateQueries({ queryKey: clientServicesKey(clientId) });
      void qc.invalidateQueries({ queryKey: ["client-plan", clientId] });
    } catch (err: any) {
      toast.error(err?.message ?? "Couldn't change their access");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-4 p-4" data-client-services>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <ClipboardList className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
          <h3 className="text-[16px] font-semibold">Services</h3>
        </div>
        {v.canManage && e.tier === "coaching" && !e.inactive && (
          <Button size="sm" variant="outline" className="h-9" onClick={() => setChangeOpen(true)}>Manage services</Button>
        )}
      </div>

      <ul className="space-y-2" data-services-list>
        {e.services.map((s) => (
          <li key={s.key} className="min-w-0">
            <p className="text-[15px] font-medium">{s.label}</p>
            {s.detail && <p className="text-[13px] text-muted-foreground">{s.detail}</p>}
          </li>
        ))}
      </ul>

      {v.pending && (
        <div className="flex gap-2 rounded-xl border border-warning/40 p-3" data-auto-free-pending>
          <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0 space-y-1">
            <p className="text-[14px] font-medium">Moves to the free app {v.pending.effectiveAt ? `on ${billingDay(v.pending.effectiveAt.slice(0, 10))}` : "soon"}</p>
            <p className="text-[13px] text-muted-foreground">Their paid access ended and nothing else covers coaching. Renew it in Billing, or keep their access, before then. Everything they logged stays either way.</p>
            {v.canManage && (
              <Button size="sm" variant="outline" className="mt-1 h-9" onClick={() => { openEditor(); setMode("keep_access"); }}>Keep their access</Button>
            )}
          </div>
        </div>
      )}

      <dl className="grid gap-2 text-[14px] sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-[13px] text-muted-foreground">Access</dt>
          <dd className="flex items-center gap-1.5" data-access-line>
            {ov && <ShieldCheck className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
            <span className="min-w-0">{accessLine}</span>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[13px] text-muted-foreground">Billing</dt>
          <dd className={cn(BILLING_TONE[e.billing.state])} data-billing-line={e.billing.state}>{e.billing.label}</dd>
        </div>
      </dl>

      {duties.length > 0 && (
        <div>
          <button type="button" className="text-[13px] font-medium text-muted-foreground underline-offset-2 hover:underline" aria-expanded={showDuties} onClick={() => setShowDuties((x) => !x)}>
            {showDuties ? "Hide" : "What you're responsible for"} ({duties.length})
          </button>
          {showDuties && (
            <ul className="mt-2 list-disc space-y-1 pl-5 text-[14px]" data-responsibilities>
              {duties.map((d) => <li key={d}>{d}</li>)}
            </ul>
          )}
        </div>
      )}

      {v.canManage && !editing && (
        <Button size="sm" variant="ghost" className="h-9 px-2 text-[13px]" onClick={openEditor}>Set access by hand</Button>
      )}
      {v.canManage && editing && (
        <div className="space-y-3 border-t border-border pt-3" data-access-editor>
          <div className="grid gap-2" role="radiogroup" aria-label="Access">
            {([
              ["automatic", "Automatic", "Follows what they pay. Once paid access ends and nothing else covers it, they move to the free app after " + v.autoFree.graceDays + " days."],
              ["complimentary", "Complimentary", "Coaching stays on with nothing billed."],
              ["keep_access", "Keep access", "Never moved on its own, while you sort out a renewal or a special case."],
            ] as const).map(([m, label, help]) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                className={cn("rounded-lg border p-3 text-left", mode === m ? "border-foreground" : "border-border")}
                onClick={() => setMode(m)}
              >
                <span className="block text-[14px] font-medium">{label}</span>
                <span className="block text-[13px] text-muted-foreground">{help}</span>
              </button>
            ))}
          </div>
          {mode !== "automatic" && (
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-[13px] text-muted-foreground">
                Until (optional)
                <Input type="date" className="mt-1 h-10" value={endsOn} onChange={(ev) => setEndsOn(ev.target.value)} />
              </label>
              <label className="text-[13px] text-muted-foreground sm:col-span-2">
                Why (only staff see it)
                <Textarea className="mt-1 min-h-[64px]" maxLength={500} value={reason} onChange={(ev) => setReason(ev.target.value)} />
              </label>
            </div>
          )}
          <p className="text-[13px] text-muted-foreground">Nothing here charges, refunds or changes a subscription.</p>
          <div className="flex gap-2">
            <Button size="sm" className="h-10" loading={busy} onClick={save}>Save</Button>
            <Button size="sm" variant="ghost" className="h-10" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </div>
      )}

      {changeOpen && (
        <ChangeServiceSheet
          clientId={clientId}
          clientName={clientName}
          open={changeOpen}
          onOpenChange={(o) => {
            setChangeOpen(o);
            if (!o) void qc.invalidateQueries({ queryKey: clientServicesKey(clientId) });
          }}
        />
      )}
    </Card>
  );
}
