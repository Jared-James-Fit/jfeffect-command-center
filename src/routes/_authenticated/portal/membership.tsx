import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { getMyJfBilling, openBillingPortal, reactivateFullMembership, syncMyStripeStatus, keepMembership, restartMembership } from "@/lib/jf-billing.functions";
import { usePovTarget } from "@/lib/pov/pov-target";
import { PageHeader } from "@/components/app-shell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CancelFlow } from "@/components/billing/cancel-flow";
import { toast } from "sonner";
import { CreditCard, RefreshCw, ExternalLink, AlertTriangle, ShieldAlert, Info as InfoIcon } from "lucide-react";
import { isNative } from "@/platform";
import { goToPayment } from "@/lib/native-purchases";

export const Route = createFileRoute("/_authenticated/portal/membership")({ component: BillingPage });

const STATUS_TONE: Record<string, string> = {
  "Trialing": "bg-amber-500/10 text-amber-300 border-amber-500/30",
  "Active": "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  "Active (Cancels at period end)": "bg-amber-500/10 text-amber-300 border-amber-500/30",
  "Past Due": "bg-rose-500/10 text-rose-300 border-rose-500/30",
  "Past Due (Access Restricted)": "bg-rose-600/15 text-rose-300 border-rose-500/40",
  "Payment Failed": "bg-rose-500/10 text-rose-300 border-rose-500/30",
  "Paused": "bg-sky-500/10 text-sky-300 border-sky-500/30",
  "Hold Plan": "bg-violet-500/10 text-violet-300 border-violet-500/30",
  "Cancelled": "bg-zinc-500/10 text-zinc-300 border-zinc-500/30",
  "Expired": "bg-zinc-500/10 text-zinc-300 border-zinc-500/30",
};

function fmt(d: string | null | undefined) { return d ? new Date(d).toLocaleDateString() : "—"; }

function BillingPage() {
  const qc = useQueryClient();
  const fn = useServerFn(getMyJfBilling);
  const portalFn = useServerFn(openBillingPortal);
  const reactivateFn = useServerFn(reactivateFullMembership);
  const keepFn = useServerFn(keepMembership);
  const restartFn = useServerFn(restartMembership);
  const syncFn = useServerFn(syncMyStripeStatus);
  const native = isNative();

  const view = usePovTarget();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: view.key(["my-jf-billing"]),
    enabled: view.ready,
    queryFn: () => fn({ data: view.pov ?? undefined }),
  });
  const [cancelOpen, setCancelOpen] = useState(false);

  const portal = useMutation({
    mutationFn: () => portalFn({ data: { return_url: window.location.href } }),
    onSuccess: (r) => void goToPayment(r.url),
    onError: (e: any) => toast.error(e.message),
  });
  const sync = useMutation({
    mutationFn: () => syncFn(),
    onSuccess: () => { toast.success("Synced"); qc.invalidateQueries({ queryKey: ["my-jf-billing"] }); },
    onError: (e: any) => toast.error(e.message),
  });
  const reactivate = useMutation({
    mutationFn: () => reactivateFn(),
    onSuccess: () => { toast.success("Membership reactivated"); qc.invalidateQueries({ queryKey: ["my-jf-billing"] }); },
    onError: (e: any) => toast.error(e.message),
  });
  const keep = useMutation({
    mutationFn: () => keepFn(),
    onSuccess: () => { toast.success("Membership kept"); qc.invalidateQueries({ queryKey: ["my-jf-billing"] }); },
    onError: (e: any) => toast.error(e.message),
  });
  const restart = useMutation({
    mutationFn: () => restartFn({ data: { origin: window.location.origin } }),
    onSuccess: (r: any) => { if (r?.url) goToPayment(r.url); },
    onError: (e: any) => toast.error(e.message),
  });

  if (isError) return <div role="alert" className="p-6">Membership couldn’t load. <Button variant="outline" onClick={() => void refetch()}>Try again</Button></div>;
  if (!view.ready || isLoading) return <div className="mx-auto w-full max-w-3xl p-6 text-muted-foreground">Loading…</div>;
  const m = data?.member;
  const s = data?.settings;
  const lc = (data as any)?.lifecycle;

  if (!m) return <div className="mx-auto w-full max-w-3xl"><PageHeader title="Billing" /><div className="p-4 md:p-6"><Card className="p-6">No membership on file.</Card></div></div>;

  // A free account (member_free_join): nothing to bill, nothing to cancel.
  if (String(m.subscription_status ?? "").toLowerCase() === "free" && !m.stripe_subscription_id) return <FreeAccount />;

  const status = lc?.status ?? m.subscription_status ?? "—";
  const isHold = s?.is_hold;
  const isPaused = status === "Paused";
  const isCancelled = status === "Cancelled" || status === "Expired" || lc?.subscription_ended;
  const action = lc?.action ?? (isCancelled ? "restart_membership" : "none");
  const showKeep = action === "keep_membership";
  const showRestart = action === "restart_membership";
  const inGrace = lc?.in_grace;
  const accessRestricted = status === "Past Due (Access Restricted)";
  const graceEndsAt = lc?.grace_ends_at;
  const showSyncWarning = !!m.sync_warning_at && !m.cross_account_locked;
  const showCrossAccountLock = !!m.cross_account_locked;

  return (
    <div className="mx-auto w-full max-w-3xl pb-safe-bottom">
      <PageHeader title="Billing" subtitle="Manage your JF Membership subscription." />
      <div className="space-y-5 p-4 md:p-6">

      {/* Native: billing isn't in the app (and never says where else to pay) */}
      {native && (
        <Card className="flex items-start gap-3 border-amber-500/30 bg-amber-500/10 p-4 text-sm">
          <InfoIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <div>
            {/* no pointer to an outside purchase in the App Store build (guideline 3.1.1 / 3.1.3) */}
            <div className="font-semibold">Billing isn't available in the app</div>
            <div className="text-muted-foreground text-xs mt-0.5">
              Your access updates automatically in the app.
            </div>
          </div>
        </Card>
      )}

      <Card id="billing-status-card" className="p-5 space-y-3 scroll-mt-20">
        {showCrossAccountLock && (
          <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200 flex gap-2">
            <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" />
            <div>
              <div className="font-medium">Manual review required</div>
              <div className="text-xs opacity-80">Your billing record is being reviewed. Please contact support before making changes.</div>
            </div>
          </div>
        )}
        {showSyncWarning && (
          <div className="rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            We had trouble syncing the latest billing status. Your access is preserved. {m.sync_warning_reason ? `(${m.sync_warning_reason})` : null}
          </div>
        )}
        {inGrace && (
          <div className="rounded border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200 flex gap-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            <div className="flex-1">
              <div className="font-medium">Payment failed — please update your payment method</div>
              <div className="text-xs opacity-90">
                Your access remains active until <span className="font-semibold">{fmt(graceEndsAt)}</span>.
                After that date your membership features will be paused until payment is recovered.
              </div>
              {!native && (
                <Button size="sm" className="mt-2" onClick={() => portal.mutate()} disabled={view.isPov || portal.isPending}>
                  <CreditCard className="mr-1 h-3.5 w-3.5" /> Update Payment Method
                </Button>
              )}
            </div>
          </div>
        )}
        {accessRestricted && (
          <div className="rounded border border-rose-600/40 bg-rose-600/15 p-3 text-sm text-rose-200">
            <div className="font-medium">Access restricted</div>
            <div className="text-xs opacity-90">Your grace period ended. Your account, history, and progress are preserved — update your payment method to restore full access.</div>
            {!native && (
              <Button size="sm" className="mt-2" onClick={() => portal.mutate()} disabled={view.isPov || portal.isPending}>
                <CreditCard className="mr-1 h-3.5 w-3.5" /> Update Payment Method
              </Button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="text-xs uppercase tracking-wider text-muted-foreground">Current status</div>
            <Badge variant="outline" className={STATUS_TONE[status] ?? ""}>{status}</Badge>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => sync.mutate()} disabled={view.isPov || sync.isPending}>
              <RefreshCw className={`mr-1 h-3.5 w-3.5 ${sync.isPending ? "animate-spin" : ""}`} /> Sync
            </Button>
            {!native && (
              <Button variant="outline" size="sm" onClick={() => portal.mutate()} disabled={view.isPov || portal.isPending}>
                <ExternalLink className="mr-1 h-3.5 w-3.5" /> Stripe Portal
              </Button>
            )}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 pt-2">
          <Info label="Plan" value={isHold ? "Hold Plan" : "JF Membership"} />
          <Info
            label="Price"
            value={isHold ? (s?.hold_price_display ?? "$9/month USD") : (s?.monthly_price_display ?? "$29/month USD")}
            hint={native ? undefined : "Taxes calculated at checkout where applicable."}
          />
          {status === "Trialing" && <Info label="Trial ends" value={fmt(m.trial_end_at)} />}
          <Info label="Next billing date" value={fmt(m.current_period_end)} />
          {m.cancel_at && <Info label="Cancels on" value={fmt(m.cancel_at)} />}
          {m.paused_until && <Info label="Resumes on" value={fmt(m.paused_until)} />}
        </div>

        {/* Payment action buttons — hidden on native */}
        {!native && (
          <div className="flex flex-wrap gap-2 pt-3 border-t border-border">
            {!isCancelled && !isPaused && !isHold && !showKeep && (
              <Button variant="destructive" size="sm" disabled={view.isPov} onClick={() => setCancelOpen(true)}>Cancel Membership</Button>
            )}
            {showKeep && (
              <Button size="sm" onClick={() => keep.mutate()} disabled={view.isPov || keep.isPending}>
                <CreditCard className="mr-1 h-3.5 w-3.5" /> Keep Membership
              </Button>
            )}
            {showRestart && !showCrossAccountLock && (
              <Button size="sm" onClick={() => restart.mutate()} disabled={view.isPov || restart.isPending}>
                <CreditCard className="mr-1 h-3.5 w-3.5" /> Restart Membership
              </Button>
            )}
            {(isHold || isPaused) && (
              <Button size="sm" onClick={() => reactivate.mutate()} disabled={view.isPov || reactivate.isPending}>
                <CreditCard className="mr-1 h-3.5 w-3.5" /> Reactivate Full Membership
              </Button>
            )}
          </div>
        )}
      </Card>

      {s?.refund_policy && (
        <Card className="p-4">
          <div className="text-xs uppercase tracking-wider text-muted-foreground font-semibold mb-2">Refund / cancellation policy</div>
          <p className="text-xs whitespace-pre-line text-muted-foreground">{s.refund_policy}</p>
        </Card>
      )}

      {!native && !view.isPov && (
        <CancelFlow open={cancelOpen} onOpenChange={setCancelOpen} holdPriceDisplay={s?.hold_price_display ?? "$9/month USD"} onDone={() => qc.invalidateQueries({ queryKey: ["my-jf-billing"] })} />
      )}
      </div>
    </div>
  );
}

function Info({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="text-sm">{value}</div>
      {hint && <div className="text-[11px] text-muted-foreground mt-0.5">{hint}</div>}
    </div>
  );
}

function FreeAccount() {
  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader title="Membership" />
      <div className="space-y-4 p-4 md:p-6">
        <Card className="p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[16px] font-semibold">JF Effect Free</div>
              <p className="mt-1 text-sm text-muted-foreground">Programs, your training log, progress and the crew. No charge, nothing to cancel.</p>
            </div>
            <Badge variant="outline" className="shrink-0">Free</Badge>
          </div>
        </Card>
        <Card className="p-5">
          <div className="text-[16px] font-semibold">Want a coach?</div>
          <p className="mt-1 text-sm text-muted-foreground">
            A JF Effect coach writes your program, reviews your lifts and adjusts as you go. Same account, and your history comes with you.
          </p>
          <Button asChild className="mt-4">
            <a href="/portal/plan">See plans</a>
          </Button>
        </Card>
      </div>
    </div>
  );
}
