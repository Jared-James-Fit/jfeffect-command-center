import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { billingDay } from "@/lib/date-range";
import { businessToday } from "@/lib/billing-schedule";
import { money } from "@/lib/plans/plan-engine";
import {
  adminConfirmScheduledPlan,
  adminPreviewScheduledPlan,
  adminUndoClientPlanChange,
  type PlanView,
} from "@/lib/plans/plans.functions";
import { scheduledPlanAction, type PlanScheduleInput, type PlanScheduleQuote } from "@/lib/plans/scheduled-plan";

const date = (value?: string | null) => {
  if (!value) return "";
  const day = value.length === 10 ? value : businessToday(new Date(value));
  return billingDay(day) ?? day;
};

export function PlanStripeLink({ subscription }: { subscription: NonNullable<PlanView["stripeDashboard"]> }) {
  return (
    <Button variant="ghost" size="sm" asChild>
      <a href={subscription.href} target="_blank" rel="noopener noreferrer">
        {subscription.previous ? "View last subscription in Stripe" : "View in Stripe"}
        <ExternalLink className="h-3.5 w-3.5" aria-hidden />
      </a>
    </Button>
  );
}

export function ScheduledPlanActions({
  view,
  onChanged,
  onCheckStripe,
  checkingStripe,
}: {
  view: PlanView;
  onChanged: () => void;
  onCheckStripe: () => void;
  checkingStripe: boolean;
}) {
  const undo = useServerFn(adminUndoClientPlanChange);
  const [draft, setDraft] = useState<PlanScheduleInput | null>(null);
  const [undoing, setUndoing] = useState(false);
  const open = view.open;
  const schedule = open?.schedule;
  const cancellation = view.cancellation;
  const status = cancellation?.status;
  const verified = status === "confirmed" || status === "ended";
  const canEdit = !!open && ["scheduled", "awaiting_payment"].includes(open.status);
  const choices = view.options.filter((option) => !option.transition.configProblem);
  const freePlan = choices.find((option) => option.family === "free");
  const nextPlan =
    choices.find((option) => option.family !== "free" && option.slug !== view.current.slug) ??
    choices.find((option) => option.family !== "free") ?? freePlan;
  const undoChange = async () => {
    if (!open || undoing) return;
    setUndoing(true);
    try {
      await undo({ data: { clientId: view.clientId, changeId: open.id } });
      toast.success("Upcoming change undone");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't undo the change");
    } finally {
      setUndoing(false);
      onChanged();
    }
  };
  return (
    <div className="space-y-2" data-scheduled-plan-actions>
      {open ? (
        <section className="space-y-2 rounded-xl border px-3 py-2.5" aria-label="Upcoming change">
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-sm">
            <strong>
              {cancellation ? `${status === "ended" ? "Paid plan ended" : verified ? "Paid plan ends" : "Requested end date"} · ${date(cancellation.endsOn)}` : `${open.toLabel} · ${date(open.effectiveAt) || "Pending"}`}
            </strong>
            <span className="text-muted-foreground">
              {cancellation
                ? verified ? "Verified in Stripe" : "Stripe confirmation pending"
                : open.status === "awaiting_payment"
                ? "Awaiting authorization"
                : open.status === "scheduled"
                  ? "Scheduled"
                  : "Confirming with Stripe"}
            </span>
          </div>
          {cancellation && (
            <div className="space-y-1 text-[13px] text-muted-foreground" aria-live="polite" data-stripe-cancellation={status}>
              {status === "confirmed" && <p>
                {cancellation.nextRenewalOn === null ? "No next renewal charge for this plan. "
                  : cancellation.nextRenewalOn ? `Next renewal still charges ${date(cancellation.nextRenewalOn)}. ` : "Stripe has confirmed the end date. "}
                Moves this plan to {open.toLabel ?? "free membership"} at the end of the paid term.
              </p>}
              {status === "ended" && <p>Stripe has ended the subscription. The app updates access automatically.</p>}
              {status === "mismatch" && <p className="text-warning">Stripe does not show the requested stop date. The next renewal could still charge.</p>}
              {status === "unavailable" && <p>Stripe couldn’t be reached. Check again to verify the stop date.</p>}
              {status === "pending" && <p>The app is still waiting for Stripe to confirm the stop date.</p>}
              {cancellation.hasOpenInvoice && <p>An existing Stripe invoice still has a balance and may collect payment.</p>}
            </div>
          )}
          {schedule?.firstBillAt && (
            <p className="text-[13px] text-muted-foreground">
              {money(schedule.priceCents, schedule.currency)}/month + tax · First bill{" "}
              {date(schedule.firstBillAt)}
            </p>
          )}
          {open.status === "awaiting_payment" && schedule?.input.action === "cancel" && (
            <p className="text-[13px] text-muted-foreground">
              Moves to free membership if authorization is incomplete.
            </p>
          )}
          {(canEdit || cancellation || view.stripeDashboard) && (
            <div className="flex flex-wrap gap-2">
              {canEdit && schedule && status !== "ended" && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setDraft(schedule.input)}
                  disabled={undoing}
                >
                  Edit or reschedule
                </Button>
              )}
              {canEdit && status !== "ended" && <Button size="sm" variant="ghost" onClick={undoChange} disabled={undoing}>
                {undoing ? "Undoing…" : "Undo"}
              </Button>}
              {cancellation && <Button size="sm" variant="ghost" onClick={onCheckStripe} disabled={checkingStripe}>
                {checkingStripe ? "Checking Stripe…" : "Check Stripe"}
              </Button>}
              {view.stripeDashboard && <PlanStripeLink subscription={view.stripeDashboard} />}
            </div>
          )}
        </section>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <Button
            size="sm"
            onClick={() => setDraft({ action: "change", toSlug: nextPlan?.slug ?? "" })}
            disabled={!nextPlan}
          >
            Change Plan
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setDraft({
                action: "cancel",
                toSlug: freePlan!.slug,
              })
            }
            disabled={!freePlan}
          >
            Cancel Plan
          </Button>
        </div>
      )}
      {draft && (
        <ScheduleSheet
          view={view}
          initial={draft}
          editing={open?.id}
          onClose={() => setDraft(null)}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}

function ScheduleSheet({
  view,
  initial,
  editing,
  onClose,
  onChanged,
}: {
  view: PlanView;
  initial: PlanScheduleInput;
  editing?: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const preview = useServerFn(adminPreviewScheduledPlan);
  const confirm = useServerFn(adminConfirmScheduledPlan);
  const [draft, setDraft] = useState(initial);
  const [timing, setTiming] = useState(
    initial.startDate ? "date" : initial.additionalCycles ? "cycles" : "period",
  );
  const [price, setPrice] = useState(
    initial.priceCents == null ? "" : (initial.priceCents / 100).toFixed(2),
  );
  const [advanced, setAdvanced] = useState(
    Boolean(
      initial.additionalCycles || initial.startDate || initial.billDate || initial.priceCents,
    ),
  );
  const [quote, setQuote] = useState<PlanScheduleQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = view.options.filter((plan) => !plan.transition.configProblem);
  const target = options.find((plan) => plan.slug === draft.toSlug);
  const paid = !!target && target.family !== "free";
  const action = scheduledPlanAction(initial.action, target?.family);
  const cancel = action === "cancel";
  const update = (patch: Partial<PlanScheduleInput>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const selectPlan = (toSlug: string) => {
    const next = options.find((plan) => plan.slug === toSlug);
    if (next?.family === "free") {
      setPrice("");
      update({ toSlug, billDate: undefined, priceCents: undefined });
    } else {
      if (initial.action === "change" && timing === "cycles") setTiming("period");
      update({ toSlug });
    }
    setError(null);
  };
  const run = async () => {
    if (busy) return;
    setError(null);
    const customPrice = price.trim();
    if (paid && customPrice && !/^\d+(\.\d{1,2})?$/.test(customPrice)) {
      setError("Enter a valid monthly price.");
      return;
    }
    const input = {
      action,
      toSlug: draft.toSlug,
      additionalCycles: timing === "cycles" ? (draft.additionalCycles ?? 0) : undefined,
      startDate: timing === "date" ? draft.startDate : undefined,
      billDate: paid ? draft.billDate : undefined,
      priceCents: paid && customPrice ? Math.round(Number(customPrice) * 100) : undefined,
    };
    setBusy(true);
    try {
      if (!quote) {
        setQuote(await preview({ data: { clientId: view.clientId, input, editing } }));
        return;
      }
      const result = await confirm({
        data: { clientId: view.clientId, input, editing, token: quote.token },
      });
      toast.success(
        result.status === "awaiting_payment"
          ? "Payment authorization requested"
          : result.status === "processing"
            ? "Confirming with Stripe"
            : "Plan change scheduled",
      );
      onChanged();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't confirm the plan change");
      onChanged();
      if (quote) setQuote(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <SheetContent
        side="bottom"
        className="max-h-[88dvh] overflow-y-auto rounded-t-[24px] sm:mx-auto sm:max-w-[520px]"
      >
        <SheetHeader className="text-left">
          <SheetTitle>
            {editing ? "Edit upcoming change" : initial.action === "cancel" ? "Cancel Plan" : "Change Plan"}
          </SheetTitle>
          <SheetDescription>
            {view.current.name}
            {view.current.nextBillingDate
              ? ` · Current period ends ${date(view.current.nextBillingDate)}`
              : ""}
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-3 pb-[max(env(safe-area-inset-bottom),1rem)] pt-3 text-sm">
          {quote ? (
            <div className="space-y-2 rounded-xl border p-3" aria-live="polite">
              <p className="font-semibold">
                {quote.from} → {quote.to} · {date(quote.startDate)}
              </p>
              <p>
                Due today <strong>$0</strong>
              </p>
              {quote.billDate ? (
                <p>
                  First new bill <strong>{date(quote.billDate)}</strong> ·{" "}
                  {money(quote.priceCents, quote.currency)}/month + applicable tax
                </p>
              ) : (
                <p>
                  New plan billing <strong>$0</strong>
                </p>
              )}
              <p className="text-muted-foreground">
                {quote.otherAccess
                  ? "Other services keep coaching access active."
                  : quote.losesCoaching
                    ? "Coaching access ends. Workouts, messages and account history stay available."
                    : quote.keepsCoaching
                      ? "The selected coaching services take effect on the change date."
                      : "The account keeps its history and moves to the selected membership."}
              </p>
              {quote.additionalCycles > 0 && (
                <p>
                  Current billing continues for {quote.additionalCycles} additional{" "}
                  {quote.additionalCycles === 1 ? "renewal" : "renewals"}.
                </p>
              )}
              {quote.beforePaidEnd && (
                <p>The change starts before the paid period ends. No proration or refund.</p>
              )}
              {quote.bookingCount > 0 && (
                <p>
                  {quote.bookingCount} upcoming{" "}
                  {quote.bookingCount === 1 ? "booking stays" : "bookings stay"} on the calendar.
                </p>
              )}
              {quote.authorization && (
                <p>
                  Stripe will request authorization before the first charge.{" "}
                  {cancel
                    ? "Free membership is the fallback if authorization is incomplete."
                    : "The current plan continues if authorization is incomplete."}
                </p>
              )}
              {editing && quote.authorization && (
                <p>The client will authorize the revised terms.</p>
              )}
            </div>
          ) : (
            <>
              <label className="block space-y-1">
                <span className="font-medium">{initial.action === "cancel" ? "After cancellation" : "New plan"}</span>
                <select
                  className="h-10 w-full rounded-md border bg-background px-3"
                  value={draft.toSlug}
                  onChange={(e) => selectPlan(e.target.value)}
                >
                  {options.map((option) => (
                    <option key={option.slug} value={option.slug}>
                      {option.name}{option.family === "free" ? " · $0" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {target?.family === "free" && (
                <p className="text-muted-foreground">
                  Ends the current paid plan on the selected date. Stripe stops renewing it, and the
                  client keeps their account history and any independent services.
                </p>
              )}
              <details
                className="rounded-xl border px-3 py-2"
                open={advanced}
                onToggle={(e) => setAdvanced(e.currentTarget.open)}
              >
                <summary className="cursor-pointer py-1 font-medium">Advanced Options</summary>
                <div className="grid gap-3 pt-2">
                  <label className="space-y-1">
                    <span>Effective date</span>
                    <select
                      className="h-10 w-full rounded-md border bg-background px-3"
                      value={timing}
                      onChange={(e) => setTiming(e.target.value)}
                    >
                      <option value="period">End of current paid period</option>
                      {cancel && <option value="cycles">After additional billing cycles</option>}
                      <option value="date">Custom date</option>
                    </select>
                  </label>
                  {timing === "cycles" && (
                    <label className="space-y-1">
                      <span>Additional billing cycles</span>
                      <Input
                        type="number"
                        min="0"
                        step="1"
                        value={draft.additionalCycles ?? ""}
                        onChange={(e) =>
                          update({
                            additionalCycles: e.target.value ? Number(e.target.value) : undefined,
                          })
                        }
                      />
                    </label>
                  )}
                  {timing === "date" && (
                    <label className="space-y-1">
                      <span>Effective on</span>
                      <Input
                        type="date"
                        value={draft.startDate ?? ""}
                        onChange={(e) => update({ startDate: e.target.value || undefined })}
                      />
                    </label>
                  )}
                  {paid && (
                    <>
                      <label className="space-y-1">
                        <span>Custom monthly price</span>
                        <Input
                          inputMode="decimal"
                          value={price}
                          onChange={(e) => setPrice(e.target.value)}
                          placeholder={target ? money(target.priceCents) : "Package price"}
                        />
                      </label>
                      <label className="space-y-1">
                        <span>First new billing date</span>
                        <Input
                          type="date"
                          value={draft.billDate ?? ""}
                          onChange={(e) => update({ billDate: e.target.value || undefined })}
                        />
                      </label>
                    </>
                  )}
                </div>
              </details>
            </>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => (quote ? setQuote(null) : onClose())}
            >
              {quote ? "Back" : "Close"}
            </Button>
            <Button
              className="flex-1"
              disabled={
                busy ||
                !target ||
                (timing === "date" && !draft.startDate) ||
                (timing === "cycles" && !(draft.additionalCycles! >= 0))
              }
              onClick={run}
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : quote ? (
                cancel ? (
                  "Confirm cancellation"
                ) : (
                  "Confirm plan change"
                )
              ) : (
                "Review change"
              )}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
