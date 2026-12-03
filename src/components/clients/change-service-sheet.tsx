import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ScheduledPlanActions } from "@/components/plans/scheduled-plan-actions";
import { adminGetClientPlan } from "@/lib/plans/plans.functions";
import { ChangePlanSheet } from "@/components/admin/intel/change-plan-sheet";
import { HandlingInviteSheet } from "@/components/competition/prep/handling-sheets";
import { getPlanChangeReviewFn } from "@/lib/admin-intel/membership.functions";
import { listHandlingFn } from "@/lib/competition/handling.functions";
import { listCoachingPackages, listEnrollments, switchClientServicePackageFn } from "@/lib/coaching-packages/packages.functions";

/** Manage membership & services: the one entry point (every account, every list) for changing app membership,
 * coaching service, assigned coach, competition handling and seeing billing, on the same account and history.
 * Package changes move the client between coaching/nutrition panels automatically.
 * A meet is a separate engagement and is managed on the existing Competition workspace. */
export function ChangeServiceSheet({ clientId, clientName, open, onOpenChange }: {
  clientId: string; clientName: string | null; open: boolean; onOpenChange: (value: boolean) => void;
}) {
  const qc = useQueryClient();
  const getClientPlan = useServerFn(adminGetClientPlan);
  const plan = useQuery({ queryKey: ["client-plan", clientId], enabled: open, queryFn: () => getClientPlan({ data: { clientId } }) });
  const managedBilling = plan.data?.canSchedule;
  const getReview = useServerFn(getPlanChangeReviewFn);
  const listPackages = useServerFn(listCoachingPackages);
  const listClientEnrollments = useServerFn(listEnrollments);
  const switchPackage = useServerFn(switchClientServicePackageFn);
  const review = useQuery({ queryKey: ["plan-change-review", clientId], enabled: open,
    queryFn: () => getReview({ data: { clientId } }), staleTime: 0 });
  const enrollments = useQuery({ queryKey: ["coaching-package-enrollments", null, clientId], enabled: open,
    queryFn: () => listClientEnrollments({ data: { clientId } }), staleTime: 0 });
  const packages = useQuery({ queryKey: ["coaching-packages-admin"], enabled: open, queryFn: () => listPackages() });
  const listHandling = useServerFn(listHandlingFn);
  const handling = useQuery({ queryKey: ["competition-handling-list"], enabled: open, staleTime: 30_000,
    queryFn: () => listHandling({ data: { limit: 200 } }) });
  const myHandling = (handling.data?.rows ?? []).filter((h: any) => h.client_id === clientId && !h.cancelled_at && !h.completed_at);
  const current = enrollments.data?.find(e => e.status === "active");
  const choices = (packages.data?.packages ?? []).filter(p => p.status === "active" && p.kind === "subscription");
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [tierOpen, setTierOpen] = useState(false);
  const [handlingOpen, setHandlingOpen] = useState(false);
  const target = choices.find(p => p.id === selected);
  const canSwitch = review.data?.tier === "coaching" && !review.data.inactive && !!target && target.id !== current?.package_id;
  const change = async () => {
    if (!canSwitch || busy || !enrollments.isSuccess) return;
    setBusy(true);
    try {
      await switchPackage({ data: { clientId, packageId: selected, expectedEnrollmentId: current?.id ?? null } });
      await Promise.all([["clients-directory"], ["coaching-package-enrollments"], ["coaching-packages-admin"], ["goals-service-scope"], ["plan-change-review"], ["competition-handling-list"]].map(queryKey => qc.invalidateQueries({ queryKey })));
      toast.success("Service changed. No payment was charged.");
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't change the service.");
      void enrollments.refetch();
    } finally { setBusy(false); }
  };
  if (tierOpen) return <ChangePlanSheet clientId={clientId} open={tierOpen} onOpenChange={setTierOpen}
    onDone={() => { setTierOpen(false); setSelected(""); }} />;
  if (handlingOpen) return <HandlingInviteSheet open={handlingOpen} onClose={() => setHandlingOpen(false)}
    defaults={{ clientId, first: clientName ?? undefined }}
    onCreated={() => {
      void qc.invalidateQueries({ queryKey: ["competition-handling-list"] });
      void qc.invalidateQueries({ queryKey: ["clients-directory"] });
      void qc.invalidateQueries({ queryKey: ["goals-service-scope"] });
    }} />;
  const error = review.error || enrollments.error || packages.error;
  return <Sheet open={open} onOpenChange={value => { if (!busy) onOpenChange(value); }}>
    <SheetContent side="bottom" swipeToClose className="max-h-[88dvh] overflow-y-auto rounded-t-[24px] sm:mx-auto sm:max-w-[520px]">
      <SheetHeader className="text-left"><SheetTitle>Manage membership &amp; services</SheetTitle>
        <SheetDescription>{clientName ?? "Client"} · Same profile and history</SheetDescription>
      </SheetHeader>
      {error ? <p className="py-5 text-sm text-destructive">Couldn't load services. <button type="button" className="underline" onClick={() => { void review.refetch(); void enrollments.refetch(); void packages.refetch(); }}>Retry</button></p>
      : !review.data || !enrollments.isSuccess || !packages.isSuccess ? <div className="grid place-items-center py-10"><Loader2 className="h-5 w-5 animate-spin" /></div>
      : <div className="space-y-4 pt-4 pb-[max(env(safe-area-inset-bottom),1rem)]" data-change-service>
        <dl className="divide-y rounded-xl border text-sm" data-service-summary>
          {([
            ["App membership", review.data.tier === "coaching" ? "Full app, coaching tools on" : "Free app access"],
            ["Coaching service", review.data.tier === "coaching" ? current?.package_name ?? "Coaching · no package assigned" : "None"],
            ["Assigned coach", review.data.coaches.find(c => c.id === review.data.assignedCoachId)?.name ?? "None"],
            ["Competition handling", myHandling.length ? myHandling.map((h: any) => [h.meet ?? "Meet", h.meetDate].filter(Boolean).join(" · ")).join("; ") : "None"],
            ["Billing", review.data.liveCharges.length ? review.data.liveCharges.map(c => c.name).join(", ") : review.data.owedCents > 0 ? "Balance owed" : "No active subscription"],
          ] as const).map(([k, v]) => <div key={k} className="flex items-start justify-between gap-3 px-3 py-2"><dt className="text-muted-foreground">{k}</dt><dd className="text-right font-medium">{v}</dd></div>)}
        </dl>
        {managedBilling && plan.data?.canChange && <ScheduledPlanActions view={plan.data} onChanged={() => {
          void qc.invalidateQueries({ queryKey: ["client-plan", clientId] });
          void qc.invalidateQueries({ queryKey: ["client-billing", clientId] });
          void qc.invalidateQueries({ queryKey: ["client-purchases", clientId] });
          void qc.invalidateQueries({ queryKey: ["plan-change-review", clientId] });
        }} />}
        <details className="rounded-xl border px-3 py-2" open={managedBilling ? undefined : true}>
        <summary className="cursor-pointer text-sm font-medium">Advanced Options</summary>
        {!managedBilling && plan.isSuccess && review.data.tier === "coaching" && <div className="space-y-2">
          <label htmlFor="next-service" className="text-sm font-medium">Move to</label>
          <select id="next-service" className="w-full h-11 rounded-lg border bg-background px-3 text-sm" value={selected} onChange={e => setSelected(e.target.value)} disabled={busy}>
            <option value="">Choose a coaching service</option>
            {choices.map(p => <option key={p.id} value={p.id} disabled={p.id === current?.package_id}>{p.name}</option>)}
          </select>
          {target && <p className="text-xs text-muted-foreground">{target.slug === "nutrition" ? "Moves into Nutrition coaching." : "Moves into the regular coaching list."} Previous service history stays. Existing billing does not change.</p>}
          <Button className="w-full" disabled={!canSwitch || busy} onClick={change}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <><ArrowRight className="h-4 w-4" /> Change service</>}</Button>
        </div>}
        <div className="space-y-2 border-t pt-3">
          <Button variant="outline" className="w-full justify-between" onClick={() => setHandlingOpen(true)} disabled={busy || review.data.inactive}>
            Add competition handling <ArrowRight className="h-4 w-4" />
          </Button>
          <Button asChild variant="ghost" className="w-full justify-between">
            <Link to="/admin/clients/$id" params={{ id: clientId }} search={{ tab: "competition" } as any} onClick={() => onOpenChange(false)}>Manage existing handling <ArrowRight className="h-4 w-4" /></Link>
          </Button>
          <p className="text-xs text-muted-foreground">Handling follows the actual meet service. Existing meet records stay on this account.</p>
          {!managedBilling && plan.isSuccess && <Button variant="outline" className="w-full justify-between" onClick={() => setTierOpen(true)} disabled={busy}>
            {review.data.tier === "coaching" ? "Move to free app (keeps handling & history)" : "Move to coaching"} <ArrowRight className="h-4 w-4" />
          </Button>}
          {!review.data.hasLogin && <p className="text-xs text-muted-foreground">Have the athlete activate or claim their invitation before moving them to coaching. This protects their existing account and meet history.</p>}
          {plan.isError && <Button variant="ghost" onClick={() => plan.refetch()}>Retry plan controls</Button>}
        </div>
        </details>
      </div>}
    </SheetContent>
  </Sheet>;
}
