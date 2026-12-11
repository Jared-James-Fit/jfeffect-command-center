/**
 * A client's packages at a glance: the one block the coach reads between
 * sessions. Two rows, each a few words and one bar:
 *
 *   Training   · Package 4 · 7 done · 9 booked · 0 left · next session
 *   Paying off · Package 3 · $0 of $672 paid · next payment, and how
 *
 *   Coaching   · Online Coaching — Legacy · paid in full · Jun 2, 2026 – Jun 2, 2027
 *
 * then what's left to pay against what's been trained but not paid for, and
 * anything overdue. A client on online coaching alone (a paid term, or a
 * subscription) gets only the Coaching row (coaching-plan.ts). The package being trained and the package being paid
 * are found separately (package-status.ts); the words come from one place
 * (package-view.ts), so the Summary, Sessions and Billing tabs never differ.
 * Nothing here changes anything.
 */
import { useMemo, type ReactNode } from "react";
import { ErrorState, OfflineState } from "@/components/loading";
import { queryView } from "@/lib/loading/load-state";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useClientPayments } from "@/components/billing/use-client-payments";
import { PaymentStatusText, SegmentBar, StatusText } from "@/components/billing/package-visuals";
import { formatMoney } from "@/lib/payment-display";
import { shortDay } from "@/lib/session-credit";
import { fmtWallClock } from "@/lib/schedule-time";
import { awayWords, dueWords, finalSession, packageGlance, type FinalSession, type FinalSessionSource } from "@/lib/package-view";
import { ptSessionsQuery } from "@/components/sessions/session-queries";
import type { ClientPayments } from "@/lib/payment-schedule";
import { termDate, termRange, timeLeftWords, type CoachingPlan } from "@/lib/coaching-plan";
import { billingDay } from "@/lib/date-range";
import { cn } from "@/lib/utils";
import type { FreePlanCancellation } from "@/lib/plans/scheduled-plan";

export type NextSession = { session_date: string; start_time: string } | null;

/** "Today at 3:30 PM", "Tomorrow at 10:30 AM", "Mon Nov 16 at 5:30 PM". */
export function sessionWhen(s: { session_date: string; start_time: string }, today: string): string {
  const d = String(s.session_date).slice(0, 10);
  const t = fmtWallClock(String(s.start_time).slice(0, 5));
  const tomorrow = new Date(`${today}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const day = d === today ? "Today" : d === tomorrow.toISOString().slice(0, 10) ? "Tomorrow" : shortDay(d);
  return `${day} at ${t}`;
}

/** Loads what it needs (the shared payments read, and the next session unless it's given). */
export function ClientPackageSnapshot({ clientId, nextSession, onOpenSessions, onOpenBilling, hideWhenEmpty, money = true, coaching = true, className, cancellation }: {
  clientId: string;
  cancellation?: FreePlanCancellation | null;
  /** The Coaching row (a paid term or a subscription); off on the Sessions tab, which is training only. */
  coaching?: boolean;
  /** The money line at its foot (outstanding, unpaid training, overdue); off where the page shows the money itself. */
  money?: boolean;
  /** The next booked session, when the caller already has it (undefined: read it here). */
  nextSession?: NextSession;
  onOpenSessions?: () => void;
  onOpenBilling?: () => void;
  /** No session package at all: show nothing (the Summary tab). */
  hideWhenEmpty?: boolean;
  className?: string;
}) {
  const billingQ = useClientPayments(clientId, cancellation);
  const { payments, today } = billingQ;
  const billingState = queryView(billingQ as any).kind;
  // The Sessions tab's own read (one cache entry): the next session and the final one come from it.
  const { data: sessions } = useQuery(ptSessionsQuery(clientId));
  const fetchedNext = useMemo(() => (sessions ? nextBooked(sessions, today) : null), [sessions, today]);
  if (!payments) {
    // failed or offline: said (with Try again), never a placeholder that pulses forever
    if (billingState === "error" || billingState === "offline") {
      return billingState === "offline"
        ? <OfflineState what="their packages" size="inline" className={className} />
        : <ErrorState error={billingQ.error} what="their packages" size="inline" onRetry={() => billingQ.refetch()} retrying={billingQ.isFetching} className={className} />;
    }
    return hideWhenEmpty ? null : <div className={cn("h-40 jf-skeleton rounded-2xl bg-muted", className)} aria-busy="true" />;
  }
  if (hideWhenEmpty && payments.packages.length === 0 && payments.coaching.length === 0) return null;
  return (
    <PackageSnapshot
      p={payments}
      today={today}
      nextSession={nextSession === undefined ? fetchedNext ?? null : nextSession}
      sessions={sessions ?? null}
      onOpenSessions={onOpenSessions}
      onOpenBilling={onOpenBilling}
      showMoney={money}
      showCoaching={coaching}
      className={className}
    />
  );
}

/** The view itself: pure over the payments model, checked with fixture data. */
export function PackageSnapshot({ p, today, nextSession, sessions = null, onOpenSessions, onOpenBilling, showMoney = true, showCoaching = true, className }: {
  p: ClientPayments;
  showMoney?: boolean;
  showCoaching?: boolean;
  today: string;
  nextSession: NextSession;
  /** Every session of theirs (any status): when their sessions run out is read from it. Null: not loaded yet. */
  sessions?: FinalSessionSource[] | null;
  onOpenSessions?: () => void;
  onOpenBilling?: () => void;
  className?: string;
}) {
  const money = (c: number) => formatMoney(c / 100, p.currency);
  const g = packageGlance(p);
  const t = g.training;
  const final = sessions ? finalSession(p, sessions, today) : null;
  const pay = g.paying;
  const plans = showCoaching ? p.coaching : [];
  // On online coaching alone, the Training / Paying off rows have nothing to say.
  const sessionRows = p.packages.length > 0 || t.kind === "past" || plans.length === 0;

  return (
    <section className={cn("overflow-hidden rounded-2xl border border-border bg-card", className)} aria-label="Packages at a glance" data-package-snapshot>
      {sessionRows && (<>
      <GlanceRow
        label="Training"
        onClick={onOpenSessions}
        right={
          t.kind === "package"
            ? t.fullyBooked
              ? <StatusText tone="neutral" data-training-status="fully_booked">Fully booked</StatusText>
              : !t.now ? <StatusText tone={t.status === "expired" ? "attention" : "done"} data-training-status={t.status}>{t.status === "expired" ? "Expired" : "Training completed"}</StatusText> : null
            : t.kind === "past" ? <StatusText tone="attention">Needs renewing</StatusText> : null
        }
        data-glance="training"
      >
        {t.kind === "package" ? (
          <>
            <TitleLine
              title={t.label}
              aside={<Counts parts={[[t.completed, "done"], [t.booked, "booked"], [t.available, "left"]]} />}
            />
            <SegmentBar
              parts={[{ value: t.completed, tone: "done" }, { value: t.booked, tone: "booked" }]}
              total={t.size}
              label={`${t.completed} completed, ${t.booked} booked, ${t.available} still to book`}
            />
            <Sub>
              {nextSession
                ? <>Next session <span className="text-foreground">{sessionWhen(nextSession, today)}</span></>
                : t.now ? "Nothing booked" : final?.kind === "done" ? <>Last session <span className="text-foreground">{shortDay(final.date)}</span></> : "Every session on it is done"}
            </Sub>
            {final && final.kind !== "done" && <FinalSessionLine final={final} today={today} />}
          </>
        ) : t.kind === "past" ? (
          <>
            <TitleLine title={`${t.trained} past ${t.afterLabel ?? "their package"}`} />
            <Sub>Trained past their last package. Renew to put them on the next one.</Sub>
          </>
        ) : (
          <Sub>No session package yet.</Sub>
        )}
      </GlanceRow>

      <div className="mx-3 h-px bg-border" />

      <GlanceRow
        label={pay.kind === "plan" ? "Paying off" : "Payments"}
        onClick={onOpenBilling}
        right={pay.kind === "plan" ? <PaymentStatusText status={pay.status} auto={pay.next.auto} /> : pay.kind === "unscheduled" ? <StatusText tone="attention">No payment dates</StatusText> : null}
        data-glance="paying"
      >
        {pay.kind === "plan" ? (
          <>
            <TitleLine
              title={pay.label}
              aside={<span className="text-[13px] tabular-nums text-muted-foreground"><span className="font-semibold text-foreground">{money(pay.paidCents)}</span> of {money(pay.totalCents)} paid</span>}
            />
            <SegmentBar parts={[{ value: pay.paidCents, tone: "done" }]} total={pay.totalCents} label={`${money(pay.paidCents)} of ${money(pay.totalCents)} paid`} />
            <Sub>
              Next payment <span className="font-semibold tabular-nums text-foreground">{money(pay.next.cents)}</span>{" "}
              <span className={cn(pay.next.state === "failed" || pay.next.state === "overdue" ? "text-destructive" : "text-foreground")}>{dueWords(pay.next, shortDay)}</span>
              {pay.next.auto ? " · auto-pay" : ""}
            </Sub>
            {(pay.then.length > 0 || pay.more > 0) && (
              <Sub>
                {pay.then.length > 0 ? `Then ${pay.then.join(", then ")}` : ""}
                {pay.then.length > 0 && pay.more > 0 ? " · " : ""}
                {pay.more > 0 ? `${pay.more} more payment plan${pay.more === 1 ? "" : "s"} running` : ""}
              </Sub>
            )}
          </>
        ) : pay.kind === "unscheduled" ? (
          <>
            <TitleLine title={pay.label} aside={<span className="text-[13px] tabular-nums"><span className="font-semibold">{money(pay.leftCents)}</span> left</span>} />
            <Sub>Nothing says when it's paid. Set dates or record a payment on Billing.</Sub>
          </>
        ) : pay.kind === "paid_up" ? (
          <>
            <TitleLine title="Paid up" />
            {pay.nextCharge ? <Sub>Next charge <span className="text-foreground">{money(pay.nextCharge.cents)} {dueWords(pay.nextCharge, shortDay)}</span></Sub> : null}
          </>
        ) : (
          <Sub>Nothing billed yet.</Sub>
        )}
      </GlanceRow>
      </>)}

      {plans.map((plan, i) => (
        <div key={plan.saleId}>
          {(sessionRows || i > 0) && <div className="mx-3 h-px bg-border" />}
          <CoachingRow plan={plan} today={today} money={money} onClick={onOpenBilling} />
        </div>
      ))}

      {showMoney && (p.outstandingCents > 0 || p.unpaidDeliveredCents > 0 || p.overdueCents > 0) && (
        <dl className="grid grid-cols-3 divide-x divide-border border-t border-border" data-glance-money>
          <MoneyCell label="Outstanding" value={money(p.outstandingCents)} onClick={onOpenBilling} data-glance-outstanding={p.outstandingCents} />
          <MoneyCell label="Unpaid training" value={money(p.unpaidDeliveredCents)} dot={p.unpaidDeliveredCents > 0} onClick={onOpenBilling} data-glance-unpaid={p.unpaidDeliveredCents} />
          <MoneyCell label="Overdue" value={money(p.overdueCents)} tone={p.overdueCents > 0 ? "error" : "muted"} onClick={onOpenBilling} data-glance-overdue={p.overdueCents} />
        </dl>
      )}
    </section>
  );
}

/** Their next booked session (today's included), from a list of their sessions. */
function nextBooked(sessions: Array<{ session_date: string; start_time: string; status: string }>, today: string): NextSession {
  let best: NextSession = null;
  for (const s of sessions) {
    if (s.status !== "Scheduled" || String(s.session_date).slice(0, 10) < today) continue;
    if (!best || `${s.session_date}${s.start_time}` < `${best.session_date}${best.start_time}`) best = { session_date: s.session_date, start_time: s.start_time };
  }
  return best;
}

/**
 * When their sessions run out: "Final session Mon Jan 25 at 12:00 PM · in 9
 * weeks", or, with sessions still to book, where the last one lands on their
 * usual days. Said after the package it lands on when that package's dates
 * end sooner.
 */
function FinalSessionLine({ final, today }: { final: Exclude<FinalSession, { kind: "done" }>; today: string }) {
  const away = awayWords(final.daysAway);
  return (
    <Sub data-final-session={final.kind} data-final-date={final.date}>
      {final.kind === "booked" ? (
        <>Final session <span className="text-foreground">{sessionWhen({ session_date: final.date, start_time: final.start }, today)}</span>{final.daysAway > 1 ? ` · ${away}` : ""}</>
      ) : (
        <>Final session about <span className="text-foreground">{shortDay(final.date)}</span> ({away}) if the {final.left} left {final.left === 1 ? "goes" : "go"} on {final.days}</>
      )}
      {final.pastEnd && <> · after {final.pastEnd.label}'s {billingDay(final.pastEnd.to, { thisYear: Number(today.slice(0, 4)) })} end date</>}
    </Sub>
  );
}

/** What they're on that isn't a session package: how it's paid, and when it renews or ends. */
function CoachingRow({ plan, today, money, onClick }: { plan: CoachingPlan; today: string; money: (c: number) => string; onClick?: () => void }) {
  const left = timeLeftWords(plan, today);
  const year = Number(today.slice(0, 4));
  const range = termRange(plan.start, plan.end, year);
  const right =
    plan.state === "past_due" ? <StatusText tone="error">{plan.kind === "subscription" ? "Payment failed" : "Payment due"}</StatusText>
    : plan.kind === "subscription" ? plan.state === "cancelling" ? <StatusText tone="attention">Ending</StatusText> : null
    : plan.state === "left" ? <StatusText tone="attention">{money(plan.leftCents)} left to pay</StatusText>
    : plan.timing === "ended" ? null
    : <StatusText tone="done">Paid in full</StatusText>;
  const aside =
    plan.kind === "subscription" ? <span className="text-[13px] tabular-nums"><span className="font-semibold">{money(plan.cents)}</span> <span className="text-muted-foreground">a {plan.per ?? "period"}</span></span>
    : plan.timing === "no_dates" ? <span className="text-[13px] text-warning">No dates set</span>
    : plan.timing === "upcoming" && plan.start ? <span className="text-[13px] text-muted-foreground">Starts {termDate(plan.start, year)}</span>
    : left ? <span className={cn("text-[13px] tabular-nums", plan.timing === "ending_soon" || plan.timing === "ended" ? "text-warning" : "text-muted-foreground")} data-time-left>{left}</span>
    : null;

  return (
    <GlanceRow label="Coaching" onClick={onClick} right={right} data-glance="coaching" data-coaching-timing={plan.timing}>
      <TitleLine title={plan.name} aside={aside} />
      {plan.kind === "term" && plan.elapsed != null && plan.timing !== "upcoming" && (
        <SegmentBar
          parts={[{ value: Math.round(plan.elapsed * 1000), tone: "booked" }]}
          total={1000}
          label={`${Math.round(plan.elapsed * 100)}% of ${range ?? "the term"} gone by`}
        />
      )}
      {plan.kind === "subscription" ? (
        <Sub>
          {plan.state === "cancelling"
            ? <>Ends <span className="text-foreground">{plan.end ? shortDay(plan.end) : "at the end of this period"}</span> · no renewal charge</>
            : plan.state === "past_due"
              ? "The card didn't go through. Stripe tries again on its own."
              : plan.next
                ? <>Next charge <span className="text-foreground">{shortDay(plan.next)}</span>{plan.auto ? " · auto-pay" : ""}</>
                : "Renews every " + (plan.per ?? "period")}
        </Sub>
      ) : plan.timing === "no_dates" ? (
        <Sub>{plan.duration ? `${plan.duration.toLowerCase()} · ` : ""}{money(plan.paidCents)} paid</Sub>
      ) : (
        <>
          <Sub><span className="text-foreground">{range}</span>{plan.duration ? ` · ${plan.duration.toLowerCase()}` : ""} · {money(plan.cents)}</Sub>
          {(plan.timing === "ending_soon" || plan.timing === "ended") && (
            <Sub>{plan.timing === "ended" ? "Nothing runs after it. Sell the next one to keep them going." : "Sell the next one before it ends."}</Sub>
          )}
        </>
      )}
    </GlanceRow>
  );
}

function GlanceRow({ label, right, onClick, children, ...rest }: {
  label: string;
  right?: ReactNode;
  onClick?: () => void;
  children: ReactNode;
} & Record<`data-${string}`, unknown>) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-muted-foreground">{label}</span>
        <span className="flex min-w-0 items-center gap-1">
          {right}
          {onClick && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
        </span>
      </div>
      {children}
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className="block w-full space-y-1.5 px-3 py-3 text-left transition-colors hover:bg-muted/40" {...rest}>
      {body}
    </button>
  ) : (
    <div className="space-y-1.5 px-3 py-3" {...rest}>{body}</div>
  );
}

function TitleLine({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
      <span className="text-[17px] font-semibold leading-tight">{title}</span>
      {aside}
    </div>
  );
}

function Counts({ parts }: { parts: Array<[number, string]> }) {
  return (
    <span className="text-[13px] tabular-nums text-muted-foreground" data-counts>
      {parts.map(([n, w], i) => (
        <span key={w}>{i > 0 ? " · " : ""}<span className="font-semibold text-foreground">{n}</span> {w}</span>
      ))}
    </span>
  );
}

const Sub = ({ children, ...rest }: { children: ReactNode } & Record<`data-${string}`, unknown>) => (
  <div className="text-[13px] leading-snug text-muted-foreground" {...rest}>{children}</div>
);

function MoneyCell({ label, value, tone, dot, onClick, ...rest }: {
  label: string;
  value: string;
  tone?: "error" | "muted";
  dot?: boolean;
  onClick?: () => void;
} & Record<`data-${string}`, unknown>) {
  // The label comes first for readers; the number shows on top (flex-col-reverse), so the three line up.
  const inner = (
    <>
      <dt className="flex items-center gap-1 text-[12px] leading-tight text-muted-foreground">
        {dot && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />}
        {label}
      </dt>
      <dd className={cn("text-[15px] font-semibold tabular-nums", tone === "error" && "text-destructive", tone === "muted" && "text-muted-foreground")}>{value}</dd>
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className="flex min-w-0 flex-col-reverse justify-end px-3 py-2.5 text-left hover:bg-muted/40" {...rest}>{inner}</button>
  ) : (
    <div className="flex min-w-0 flex-col-reverse justify-end px-3 py-2.5" {...rest}>{inner}</div>
  );
}
