import { createHash, randomUUID } from "node:crypto";
import { findOrCreatePrice } from "@/lib/auto-pay.server";
import { detectStripeKeyMode, formEncode, stripeFetch } from "@/lib/stripe.server";
import { agreementNeeded, money, type PlanOption } from "./plan-engine";
import { subProblem, subState, unixToDay } from "./plan-stripe";
import {
  applyChange,
  baseRow,
  CHANGE_COLUMNS,
  insertChange,
  deliverScheduledNotice,
  patchChange,
  PlanError,
  stripeKeyFor,
  verifyTargetPrice,
  type PlanState,
} from "./plans.server";
import {
  planScheduleDates,
  type FreePlanCancellation,
  type PlanScheduleInput,
  type PlanScheduleQuote,
} from "./scheduled-plan";

type Db = Parameters<typeof patchChange>[0];
type Change = NonNullable<Awaited<ReturnType<typeof patchChange>>>;
type StripeParams = Parameters<typeof formEncode>[0];

type StripeRef = string | { id: string } | null;
type Discount = StripeRef | { discount: StripeRef };
type StripeSubscription = {
  id: string;
  status: string;
  schedule?: StripeRef;
  cancel_at?: number | null;
  ended_at?: number | null;
  trial_end?: number | null;
  metadata?: Record<string, string>;
};
type StripePhase = {
  start_date: number;
  trial_end?: number | null;
  collection_method?: string;
  default_payment_method?: StripeRef;
  default_tax_rates?: StripeRef[];
  discounts?: Discount[];
  automatic_tax?: { enabled: boolean; liability?: { type: string; account?: StripeRef } };
  application_fee_percent?: number | null;
  on_behalf_of?: StripeRef;
  transfer_data?: { destination: StripeRef; amount_percent?: number };
  metadata?: Record<string, string>;
  add_invoice_items?: unknown[];
  items: Array<{
    price: StripeRef;
    quantity?: number;
    tax_rates?: StripeRef[];
    discounts?: Discount[];
    metadata?: Record<string, string>;
  }>;
};
type SetupCheckout = {
  id: string;
  mode: string;
  status: string;
  customer?: StripeRef;
  setup_intent?: StripeRef;
  metadata?: Record<string, string>;
};
type StripeInvoiceLine = {
  pricing?: { price_details?: { price?: StripeRef } };
  price?: StripeRef;
  period?: { start?: number };
};
type BillingSchedule = {
  input: PlanScheduleInput;
  revision: string;
  customer: string;
  mode: "test" | "live";
  currency: string;
  bill: number | null;
  originalCancelAt: number | null;
  originalPeriodEnd: number;
  scheduleId?: string;
  paymentMethod?: string;
  setupAttempt?: number;
  undo?: boolean;
  replacement?: Change;
};

const idOf = (value?: StripeRef): string | null =>
  (typeof value === "string" ? value : value?.id) ?? null;
const discountId = (value: Discount) =>
  idOf(value && typeof value === "object" && "discount" in value ? value.discount : value);
const unix = (at: string) => Math.floor(Date.parse(at) / 1000);
const stripeOperation = (row: Change) => `${row.id}:${row.billing_schedule.revision}`;
const updateScheduled = (db: Db, row: Change, patch: Change, inStatus: string[]) =>
  patchChange(db, row.id, patch, inStatus, row.billing_schedule.revision);

const now = () => Math.floor(Date.now() / 1000);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

function post(path: string, apiKey: string, idempotencyKey: string, params: StripeParams = {}) {
  return stripeFetch(path, { apiKey, idempotencyKey, method: "POST", body: formEncode(params) });
}

function apiKeyFor(row: Change) {
  return stripeKeyFor({ stripe_mode: (row.billing_schedule as BillingSchedule).mode });
}

export function canSchedulePlan(state: PlanState) {
  return (
    !!state.sale &&
    !!state.current.subscriptionId &&
    (state.current.managed === "stripe" || state.current.cancelable) &&
    (!state.otherLiveSale || state.otherLiveSale.id === state.sale.id)
  );
}

async function terms(db: Db, state: PlanState, input: PlanScheduleInput, editing?: string) {
  if (state.client.archived || ["Deactivated", "Deleted"].includes(state.client.status ?? ""))
    throw new PlanError("This account is inactive.");
  if (!canSchedulePlan(state))
    throw new PlanError("This plan needs its existing billing or access controls.");
  if (
    state.open &&
    (state.open.id !== editing ||
      !state.open.billing_schedule ||
      !["scheduled", "awaiting_payment"].includes(state.open.status))
  ) {
    throw new PlanError("Resolve the upcoming change first.");
  }
  const target = state.catalog.find((plan) => plan.slug === input.toSlug);
  if (!target || target.problem) throw new PlanError("Choose an available plan.");
  const paid = target.family !== "free";
  if (input.action === "change" && !paid)
    throw new PlanError("Use Cancel Plan to move to free membership.");
  if (
    paid &&
    target.id === state.current.option?.id &&
    (input.priceCents ?? target.priceCents) === state.current.priceCents
  ) {
    throw new PlanError("Choose another plan or a different price.");
  }
  if (!paid && (input.priceCents != null || input.billDate))
    throw new PlanError("Free membership has no billing date or price.");
  if (paid && (!state.client.user_id || !state.client.email))
    throw new PlanError("The client needs an active login and email for payment authorization.");
  const sale = state.sale!;
  const apiKey = stripeKeyFor(sale);
  const raw = await stripeFetch(`/subscriptions/${state.current.subscriptionId}`, { apiKey });
  const sub = subState(raw);
  const problem = subProblem(sub);
  const old = editing ? (state.open?.billing_schedule as BillingSchedule | undefined) : undefined;
  if (problem || !sub.periodEnd || !sub.priceId || !sub.customer)
    throw new PlanError(problem ?? "Stripe has no current paid period for this plan.");
  const liveSchedule = idOf(raw.schedule);
  if (liveSchedule && liveSchedule !== old?.scheduleId)
    throw new PlanError("This subscription already has a Stripe schedule.");
  if (
    paid &&
    (raw.status !== "active" ||
      raw.collection_method !== "charge_automatically" ||
      raw.pause_collection ||
      raw.items.data[0].quantity !== 1 ||
      raw.pending_invoice_item_interval)
  ) {
    throw new PlanError(
      "The current Stripe subscription must be active and current before choosing a paid replacement.",
    );
  }
  if (paid && !old && (sub.cancelAtPeriodEnd || raw.cancel_at)) {
    throw new PlanError("Undo the cancellation in Stripe before scheduling a paid replacement.");
  }
  if (paid && state.current.managed === "custom" && !state.current.cancelable)
    throw new PlanError("This plan needs its existing billing controls.");
  const stripePrice = raw.items.data[0].price;
  if (
    stripePrice?.recurring?.interval !== "month" ||
    Number(stripePrice.recurring.interval_count) !== 1 ||
    stripePrice.recurring.usage_type === "metered"
  )
    throw new PlanError("This action requires a monthly, fixed-price subscription.");
  if (paid && target.currency.toLowerCase() !== String(stripePrice.currency).toLowerCase())
    throw new PlanError("The new plan must use the subscription's currency.");
  const dateBase = old && old.originalPeriodEnd > now() ? old.originalPeriodEnd : sub.periodEnd;
  const dates = planScheduleDates(input, dateBase, now(), paid, raw.billing_cycle_anchor);
  const priceCents = paid ? (input.priceCents ?? target.priceCents) : 0;
  if (paid) await verifyTargetPrice(db, target, apiKey);
  const { count, error } = await db
    .from("pt_sessions")
    .select("id", { count: "exact", head: true })
    .eq("client_id", state.client.id)
    .eq("status", "Scheduled")
    .gte("starts_at", iso(dates.start));
  if (error) throw new Error(error.message);
  const { hasIndependentCoaching } = await import("@/lib/entitlements/auto-free.server");
  const otherAccess =
    state.client.service_tier === "coaching" &&
    target.family !== "coaching" &&
    (await hasIndependentCoaching(db, state.client.id, sale.id));
  const quote: Omit<PlanScheduleQuote, "token"> = {
    from: state.current.name,
    to: target.name,
    startDate: unixToDay(dates.start)!,
    billDate: unixToDay(dates.bill),
    priceCents,
    currency: target.currency,
    authorization: paid,
    additionalCycles: dates.additionalCycles,
    keepsCoaching: target.family === "coaching",
    losesCoaching: target.family !== "coaching" && state.client.service_tier === "coaching",
    beforePaidEnd: dates.start < dateBase,
    otherAccess,
    bookingCount: count ?? 0,
  };
  const token = createHash("sha256")
    .update(JSON.stringify([sub.id, sub.priceId, dates, quote, editing]))
    .digest("hex");
  return { quote: { ...quote, token }, dates, target, raw, sub, apiKey, priceCents };
}

export async function previewScheduledPlan(
  db: Db,
  state: PlanState,
  input: PlanScheduleInput,
  editing?: string,
) {
  return (await terms(db, state, input, editing)).quote;
}

async function scheduledPrice(db: Db, target: PlanOption, apiKey: string, amount: number) {
  const catalogPrice = await verifyTargetPrice(db, target, apiKey);
  if (amount === target.priceCents) return catalogPrice;
  const price = await stripeFetch(`/prices/${catalogPrice}`, { apiKey });
  const product = idOf(price.product);
  if (!product) throw new PlanError("The plan needs a Stripe product.");
  const customId = await findOrCreatePrice(apiKey, product, amount, "month", target.currency);
  await verifyTargetPrice(db, { ...target, stripePriceId: customId, priceCents: amount }, apiKey);
  return customId;
}

export async function confirmScheduledPlan(
  db: Db,
  state: PlanState,
  input: PlanScheduleInput,
  previewToken: string,
  adminId: string,
  editing?: string,
) {
  const { target, priceCents, quote, raw, sub, dates, apiKey } = await terms(
    db,
    state,
    input,
    editing,
  );
  if (previewToken !== quote.token)
    throw new PlanError("The billing preview changed. Review the current dates and confirm again.");
  const paid = target.family !== "free";
  const stripePrice = paid ? await scheduledPrice(db, target, apiKey, priceCents) : null;
  const old = editing ? state.open : null;
  const schedule: BillingSchedule = {
    input,
    revision: randomUUID(),
    customer: sub.customer!,
    mode: detectStripeKeyMode(apiKey)!,
    currency: target.currency,
    bill: dates.bill,
    originalCancelAt: old
      ? old.billing_schedule.originalCancelAt
      : (raw.cancel_at ?? (raw.cancel_at_period_end ? sub.periodEnd : null)),
    originalPeriodEnd: old?.billing_schedule.originalPeriodEnd ?? sub.periodEnd!,
  };
  const kind = !paid
    ? "cancel"
    : target.rank > (state.current.option?.rank ?? 0)
      ? "upgrade"
      : "downgrade";
  const data = {
    ...baseRow(state, target, { kind }, adminId, "admin"),
    status: "processing",
    effective_at: iso(dates.start),
    sale_id: state.sale!.id,
    stripe_subscription_id: sub.id,
    stripe_from_price_id: sub.priceId,
    stripe_to_price_id: stripePrice,
    to_price_cents: priceCents,
    next_amount_cents: priceCents,
    amount_due_now_cents: 0,
    billing_schedule: schedule,
  };
  // Staging the replacement on the open change preserves the unique slot across retries.
  const row = old
    ? await updateScheduled(
        db,
        old,
        {
          status: "processing",
          billing_notice: null,
          billing_schedule: { ...old.billing_schedule, undo: true, replacement: data },
        },
        ["scheduled", "awaiting_payment"],
      )
    : await insertChange(db, data);
  if (!row) throw new PlanError("The upcoming change was just updated. Review it again.");
  try {
    await reconcileScheduledPlan(db, row);
  } catch (error) {
    // The existing tick retries the same Stripe command. Webhooks do not infer success from the request.
    console.error("[plans] could not finalize the scheduled plan yet", row.id, error);
    return { status: "processing" as const, changeId: row.id };
  }
  return {
    status: paid ? ("awaiting_payment" as const) : ("scheduled" as const),
    changeId: row.id,
  };
}

function cancellationParams(at: number | null) {
  if (!at) return { cancel_at: "", proration_behavior: "none" };
  return { cancel_at: at, proration_behavior: "none" };
}

function matchesCancellation(raw: StripeSubscription, at: number): boolean {
  if (raw.cancel_at != null) return raw.cancel_at === at;
  const sub = subState(raw);
  return sub.cancelAtPeriodEnd && sub.periodEnd === at;
}

/** Live read for the staff Billing tab. A scheduled app row alone proves no Stripe status. */
export async function readFreePlanCancellation(row: Change | null): Promise<FreePlanCancellation | null> {
  const cfg = row?.billing_schedule as BillingSchedule | undefined;
  if (!row || cfg?.input?.action !== "cancel" || row.to_family !== "free" || !row.sale_id || !row.stripe_subscription_id)
    return null;
  const at = unix(row.effective_at);
  const endsOn = unixToDay(at);
  if (!endsOn) return null;
  const base = { saleId: row.sale_id, endsOn };
  try {
    const raw = await stripeFetch(`/subscriptions/${encodeURIComponent(row.stripe_subscription_id)}?expand[]=latest_invoice`, {
      apiKey: apiKeyFor(row),
      signal: AbortSignal.timeout(4000),
    });
    const sub = subState(raw);
    if (sub.id !== row.stripe_subscription_id || sub.customer !== cfg.customer)
      return { ...base, status: "unavailable" };
    const invoice = raw.latest_invoice;
    const hasOpenInvoice = ["open", "draft"].includes(invoice?.status) && Number(invoice.amount_remaining ?? invoice.amount_due) > 0;
    if (sub.status === "canceled") {
      return { ...base, endsOn: unixToDay(raw.ended_at) ?? endsOn, status: "ended", nextRenewalOn: null, hasOpenInvoice };
    }
    if (!matchesCancellation(raw, at) || !["active", "trialing", "past_due"].includes(sub.status)) {
      return { ...base, status: row.status === "processing" ? "pending" : "mismatch" };
    }
    const nextRenewalOn = sub.periodEnd == null ? undefined : sub.periodEnd < at ? unixToDay(sub.periodEnd) : null;
    return { ...base, status: "confirmed", nextRenewalOn, hasOpenInvoice };
  } catch {
    return { ...base, status: "unavailable" };
  }
}

function phaseTerms(phase: StripePhase) {
  return {
    collection_method: phase.collection_method,
    default_payment_method: idOf(phase.default_payment_method),
    default_tax_rates: phase.default_tax_rates?.map(idOf),
    discounts: phase.discounts?.map((discount) => ({ discount: discountId(discount) })),
    automatic_tax: phase.automatic_tax
      ? {
          enabled: phase.automatic_tax.enabled,
          liability: phase.automatic_tax.liability
            ? {
                type: phase.automatic_tax.liability.type,
                account: idOf(phase.automatic_tax.liability.account),
              }
            : undefined,
        }
      : undefined,
    application_fee_percent: phase.application_fee_percent,
    on_behalf_of: idOf(phase.on_behalf_of),
    transfer_data: phase.transfer_data
      ? {
          destination: idOf(phase.transfer_data.destination),
          amount_percent: phase.transfer_data.amount_percent,
        }
      : undefined,
    proration_behavior: "none",
  };
}

async function writeStripeSchedule(
  db: Db,
  row: Change,
  cfg: BillingSchedule,
  raw: StripeSubscription,
  apiKey: string,
  hold: boolean,
) {
  const start = unix(row.effective_at);
  const sub = subState(raw);
  const linked = idOf(raw.schedule);
  if (linked && cfg.scheduleId && linked !== cfg.scheduleId)
    throw new PlanError("The Stripe schedule has changed.");
  let schedule = cfg.scheduleId
    ? await stripeFetch(`/subscription_schedules/${cfg.scheduleId}`, { apiKey })
    : null;
  if (!schedule) {
    // On recovery the key returns the schedule this command created. It cannot adopt somebody else's schedule.
    schedule = await post(
      "/subscription_schedules",
      apiKey,
      `schedule-create:${stripeOperation(row)}`,
      { from_subscription: sub.id },
    );
    const updated = await updateScheduled(
      db,
      row,
      { billing_schedule: { ...cfg, scheduleId: schedule.id } },
      ["processing"],
    );
    if (!updated) throw new Error("The plan changed while Stripe was scheduling it.");
    cfg.scheduleId = schedule.id;
  }
  if (
    schedule.metadata?.jf_plan_change === row.id &&
    schedule.status === "active" &&
    schedule.end_behavior === (hold ? "cancel" : "release")
  )
    return;
  const current: StripePhase | undefined = schedule.phases?.find(
    (phase: StripePhase) => phase.start_date === schedule.current_phase?.start_date,
  );
  const item = current?.items?.[0];
  if (
    !current ||
    !item ||
    current.items.length !== 1 ||
    idOf(item?.price) !== row.stripe_from_price_id ||
    current.add_invoice_items?.length
  ) {
    throw new PlanError(
      "The original Stripe terms changed while the payment was being authorized.",
    );
  }
  const shared = phaseTerms(current);
  // Source-plan discounts, legacy rates and payment settings remain in effect until the change.
  const firstPhase = {
    ...shared,
    start_date: current.start_date,
    end_date: start,
    trial_end: current.trial_end,
    metadata: current.metadata,
    items: [
      {
        price: idOf(item.price),
        quantity: item.quantity,
        tax_rates: item.tax_rates?.map(idOf),
        discounts: item.discounts?.map((discount) => ({ discount: discountId(discount) })),
        metadata: item.metadata,
      },
    ],
  };
  if (hold) {
    await post(
      `/subscription_schedules/${schedule.id}`,
      apiKey,
      `schedule-hold:${stripeOperation(row)}`,
      {
        end_behavior: "cancel",
        proration_behavior: "none",
        metadata: { jf_plan_change: row.id },
        phases: [firstPhase],
      },
    );
    return;
  }
  const target = {
    ...shared,
    discounts: undefined,
    default_payment_method: cfg.paymentMethod,
    metadata: { jf_plan_change: row.id },
    items: [{ price: row.stripe_to_price_id, quantity: 1, tax_rates: item.tax_rates?.map(idOf) }],
  };
  const bill = cfg.bill!;
  const paidEnd = new Date(bill * 1000);
  const day = paidEnd.getUTCDate();
  paidEnd.setUTCDate(1);
  paidEnd.setUTCMonth(paidEnd.getUTCMonth() + 1);
  paidEnd.setUTCDate(
    Math.min(
      day,
      new Date(Date.UTC(paidEnd.getUTCFullYear(), paidEnd.getUTCMonth() + 1, 0)).getUTCDate(),
    ),
  );
  const phases: StripeParams[] = [firstPhase];
  if (bill > start) phases.push({ ...target, start_date: start, end_date: bill, trial_end: bill });
  phases.push({
    ...target,
    start_date: bill,
    end_date: paidEnd.getTime() / 1000,
    billing_cycle_anchor: "phase_start",
  });
  await post(
    `/subscription_schedules/${schedule.id}`,
    apiKey,
    `schedule-configure:${stripeOperation(row)}`,
    {
      end_behavior: "release",
      proration_behavior: "none",
      metadata: { jf_plan_change: row.id },
      phases,
    },
  );
}

async function cancelPendingSetup(row: Change, apiKey: string) {
  if (!row.stripe_checkout_session_id) return;
  const path = `/checkout/sessions/${row.stripe_checkout_session_id}`;
  const session = await stripeFetch(path, { apiKey });
  if (session.status !== "open") return;
  try {
    await post(`${path}/expire`, apiKey, `schedule-expire:${stripeOperation(row)}:${session.id}`);
  } catch (error) {
    if ((await stripeFetch(path, { apiKey })).status === "open") throw error;
  }
}

export async function undoScheduledPlan(db: Db, row: Change) {
  if (unix(row.effective_at) <= now())
    throw new PlanError("This change has already reached its effective date.");
  const claimed = await updateScheduled(
    db,
    row,
    {
      status: "processing",
      billing_notice: null,
      billing_schedule: { ...row.billing_schedule, undo: true },
    },
    ["scheduled", "awaiting_payment"],
  );
  if (!claimed) throw new PlanError("This change is already going through.");
  await reconcileScheduledPlan(db, claimed);
}

export async function reconcileScheduledPlan(db: Db, row: Change, supplied?: StripeSubscription) {
  const cfg = row.billing_schedule as BillingSchedule;
  const apiKey = apiKeyFor(row);
  const path = `/subscriptions/${row.stripe_subscription_id}`;
  const raw = supplied ?? (await stripeFetch(path, { apiKey }));
  const sub = subState(raw);
  const start = unix(row.effective_at);
  const paid = row.to_family !== "free";
  if (row.status === "processing" && cfg.undo) {
    if (
      sub.status === "canceled" ||
      (row.stripe_to_price_id && sub.priceId === row.stripe_to_price_id && now() >= start)
    ) {
      throw new PlanError("This change already took effect in Stripe.");
    }
    await cancelPendingSetup(row, apiKey);
    if (cfg.scheduleId && idOf(raw.schedule) === cfg.scheduleId) {
      await post(
        `/subscription_schedules/${cfg.scheduleId}/release`,
        apiKey,
        `schedule-release:${stripeOperation(row)}`,
      );
    }
    if (cfg.input.action === "cancel" || (paid && cfg.originalCancelAt)) {
      await post(
        path,
        apiKey,
        `schedule-restore:${stripeOperation(row)}`,
        cancellationParams(cfg.originalCancelAt),
      );
    }
    if (cfg.replacement) {
      const replacement = await updateScheduled(
        db,
        row,
        {
          ...cfg.replacement,
          stripe_checkout_session_id: null,
          error: null,
          attempts: 0,
        },
        ["processing"],
      );
      if (replacement) await reconcileScheduledPlan(db, replacement);
    } else {
      const done = await updateScheduled(
        db,
        row,
        { status: "cancelled", error: null, billing_notice: "undone" },
        ["processing"],
      );
      if (done) await deliverScheduledNotice(db, done);
    }
    return;
  }

  if (sub.status === "canceled") {
    const { error } = await db
      .from("purchase_records")
      .update({
        stripe_subscription_status: "canceled",
        cancel_at_period_end: false,
        next_billing_date: null,
        payment_status: "Cancelled",
        service_status: "Cancelled",
        last_payment_update_source: "plan_change",
        last_payment_update_at: new Date().toISOString(),
      })
      .eq("id", row.sale_id)
      .eq("stripe_subscription_id", sub.id);
    if (error) throw new Error(error.message);
    if (
      cfg.input.action === "cancel" &&
      (!paid || sub.priceId === row.stripe_from_price_id) &&
      now() >= start
    ) {
      // A paid replacement was never authorized. It is still a cancellation of the original terms.
      if (paid) {
        await cancelPendingSetup(row, apiKey);
        const { data: free } = await db
          .from("coaching_packages")
          .select("id, name")
          .eq("kind", "free")
          .eq("status", "active")
          .limit(1);
        await updateScheduled(
          db,
          row,
          {
            kind: "cancel",
            to_family: "free",
            to_package_id: free?.[0]?.id ?? null,
            to_label: free?.[0]?.name ?? "Free membership",
            to_price_cents: 0,
          },
          ["processing", "awaiting_payment", "scheduled"],
        );
      }
      await applyChange(db, row.id);
    } else {
      await cancelPendingSetup(row, apiKey);
      const { error: enrollmentError } = await db
        .from("coaching_package_enrollments")
        .update({
          status: "ended",
          note: "The Stripe subscription ended before the scheduled switch.",
        })
        .eq("sale_id", row.sale_id)
        .eq("status", "active");
      if (enrollmentError) throw new Error(enrollmentError.message);
      const done = await updateScheduled(
        db,
        row,
        {
          status: "failed",
          error: "The Stripe subscription ended before the switch.",
          billing_notice: "failed",
        },
        ["processing", "awaiting_payment", "scheduled"],
      );
      if (done) {
        await deliverScheduledNotice(db, done);
        const { scheduleAutoFreeIfDue } = await import("@/lib/entitlements/auto-free.server");
        await scheduleAutoFreeIfDue(
          db,
          row.client_id,
          "Stripe subscription ended before the schedule",
        );
      }
    }
    return;
  }

  if (row.status === "processing" && now() < start) {
    // If the client chose their saved card after opening Checkout, retire the old link.
    if (cfg.paymentMethod) await cancelPendingSetup(row, apiKey);
    if (paid && (cfg.paymentMethod || cfg.input.action === "cancel")) {
      await writeStripeSchedule(db, row, cfg, raw, apiKey, !cfg.paymentMethod);
    } else if (cfg.input.action === "cancel") {
      if (idOf(raw.schedule))
        throw new PlanError("The Stripe subscription already has a schedule.");
      const updated = await post(
        path,
        apiKey,
        `schedule-cancel:${stripeOperation(row)}`,
        cancellationParams(start),
      );
      if (!matchesCancellation(updated, start))
        throw new PlanError("Stripe hasn't confirmed the cancellation date yet.");
    }
    const authorization = paid && !cfg.paymentMethod;
    const done = await updateScheduled(
      db,
      row,
      {
        status: authorization ? "awaiting_payment" : "scheduled",
        billing_notice: authorization ? "authorize" : "scheduled",
        error: null,
      },
      ["processing"],
    );
    if (done) await deliverScheduledNotice(db, done);
    return;
  }

  if (row.status === "awaiting_payment" && now() < start) {
    if (row.stripe_checkout_session_id) {
      const session = await stripeFetch(`/checkout/sessions/${row.stripe_checkout_session_id}`, {
        apiKey,
      });
      await onScheduledPlanSetup(db, session, cfg.mode);
    }
    return;
  }

  if (paid && sub.priceId === row.stripe_to_price_id && now() >= start) {
    if (cfg.bill! > now() && raw.status === "trialing" && Number(raw.trial_end) === cfg.bill) {
      await applyChange(db, row.id);
    } else if (sub.latestInvoiceId) {
      const inv = await stripeFetch(`/invoices/${sub.latestInvoiceId}`, { apiKey });
      if (
        inv.status === "paid" &&
        sub.status === "active" &&
        inv.lines?.data?.some((line: StripeInvoiceLine) => {
          const price = idOf(line.pricing?.price_details?.price ?? line.price);
          return price === row.stripe_to_price_id && Number(line.period?.start) >= start;
        })
      )
        await applyChange(db, row.id);
    }
    return;
  }

  if (
    cfg.input.action === "cancel" &&
    (matchesCancellation(raw, start) ||
      (cfg.scheduleId &&
        idOf(raw.schedule) === cfg.scheduleId &&
        row.status === "awaiting_payment"))
  )
    return;
  if (
    row.status === "scheduled" &&
    now() < start &&
    cfg.scheduleId &&
    idOf(raw.schedule) === cfg.scheduleId
  )
    return;
  // A confirmed cancellation that Stripe hasn't yet finalized stays open. An interrupted or
  // unauthorized change expires without replacing the current plan or charging a new price.
  if (now() >= start + 120 || (row.status === "scheduled" && now() < start)) {
    await cancelPendingSetup(row, apiKey);
    const done = await updateScheduled(
      db,
      row,
      {
        status: "failed",
        error: "Stripe did not confirm the change by its effective date.",
        billing_notice: "failed",
      },
      ["processing", "awaiting_payment", "scheduled"],
    );
    if (done) await deliverScheduledNotice(db, done);
  }
}

export function scheduledAgreement(state: PlanState) {
  const target = state.catalog.find((plan) => plan.id === state.open?.to_package_id);
  if (!target || !state.open?.billing_schedule) return null;
  return agreementNeeded(
    {
      kind: "upgrade",
      action: "swap_later",
      timing: "period_end",
      available: true,
      blocked: null,
      configProblem: null,
    },
    target,
    state.agreement,
  );
}

export async function savedPlanCard(row: Change) {
  const cfg = row.billing_schedule as BillingSchedule;
  const apiKey = apiKeyFor(row);
  const raw = await stripeFetch(`/subscriptions/${row.stripe_subscription_id}`, { apiKey });
  if (subState(raw).customer !== cfg.customer) return null;
  let paymentMethod = idOf(raw.default_payment_method);
  if (!paymentMethod) {
    const customer = await stripeFetch(`/customers/${cfg.customer}`, { apiKey });
    paymentMethod = idOf(customer.invoice_settings?.default_payment_method);
  }
  if (!paymentMethod) return null;
  const card = await stripeFetch(`/payment_methods/${paymentMethod}`, { apiKey });
  return card.type === "card" && idOf(card.customer) === cfg.customer && card.card?.last4
    ? {
        id: paymentMethod,
        label: `${String(card.card.brand ?? "Card").toUpperCase()} •••• ${card.card.last4}`,
      }
    : null;
}

function authorizationTerms(row: Change) {
  const cfg = row.billing_schedule as BillingSchedule;
  return `Authorize ${money(row.to_price_cents, cfg.currency)} per month plus applicable tax for ${row.to_label}, starting ${unixToDay(cfg.bill)}. No charge today.`;
}

export async function authorizeSavedPlanCard(db: Db, row: Change, expectedLabel: string) {
  if (
    !row.billing_schedule ||
    row.status !== "awaiting_payment" ||
    unix(row.effective_at) <= now() + 60
  ) {
    throw new PlanError("This payment authorization is no longer available.");
  }
  const card = await savedPlanCard(row);
  if (!card || card.label !== expectedLabel)
    throw new PlanError("The card on file changed. Use Stripe to authorize payment.");
  const claimed = await updateScheduled(
    db,
    row,
    {
      status: "processing",
      billing_notice: null,
      consent_text: `${authorizationTerms(row)} Payment method: ${card.label}.`,
      consented_at: new Date().toISOString(),
      billing_schedule: { ...row.billing_schedule, paymentMethod: card.id },
    },
    ["awaiting_payment"],
  );
  if (!claimed) throw new PlanError("The upcoming change was just updated.");
  await reconcileScheduledPlan(db, claimed);
  return { url: null };
}

export async function openPlanAuthorization(db: Db, row: Change, origin: string) {
  if (
    row.status !== "awaiting_payment" ||
    !row.billing_schedule ||
    unix(row.effective_at) <= now() + 60
  ) {
    throw new PlanError("This payment authorization is no longer available.");
  }
  const cfg = row.billing_schedule as BillingSchedule;
  const apiKey = apiKeyFor(row);
  let attempt = cfg.setupAttempt ?? 0;
  if (row.stripe_checkout_session_id) {
    const previous = await stripeFetch(`/checkout/sessions/${row.stripe_checkout_session_id}`, {
      apiKey,
    });
    if (previous.status === "open" && previous.url) return { url: previous.url as string };
    if (previous.status === "complete") {
      await onScheduledPlanSetup(db, previous, cfg.mode);
      return { url: null };
    }
    attempt += 1;
  }
  const session = await post(
    "/checkout/sessions",
    apiKey,
    `schedule-setup:${stripeOperation(row)}:${attempt}`,
    {
      mode: "setup",
      currency: cfg.currency.toLowerCase(),
      customer: cfg.customer,
      payment_method_types: ["card"],
      success_url: `${origin}/portal/plan`,
      cancel_url: `${origin}/portal/plan`,
      custom_text: { submit: { message: authorizationTerms(row) } },
      metadata: { kind: "scheduled_plan_setup", change_id: row.id },
      setup_intent_data: { metadata: { kind: "scheduled_plan_setup", change_id: row.id } },
    },
  );
  const saved = await updateScheduled(
    db,
    row,
    {
      stripe_checkout_session_id: session.id,
      billing_schedule: { ...cfg, setupAttempt: attempt },
    },
    ["awaiting_payment"],
  );
  if (!saved) throw new PlanError("These billing terms have changed. Refresh your plan.");
  return { url: session.url as string };
}

export async function onScheduledPlanSetup(db: Db, session: SetupCheckout, mode: "test" | "live") {
  if (
    session.mode !== "setup" ||
    session.status !== "complete" ||
    session.metadata?.kind !== "scheduled_plan_setup"
  )
    return;
  const changeId = session.metadata.change_id;
  if (typeof changeId !== "string" || !changeId) return;
  const { data: row, error } = await db
    .from("plan_changes")
    .select(CHANGE_COLUMNS)
    .eq("id", changeId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const cfg: BillingSchedule | undefined = row?.billing_schedule;
  if (
    !cfg ||
    cfg.mode !== mode ||
    cfg.customer !== idOf(session.customer) ||
    row.stripe_checkout_session_id !== session.id ||
    row.status !== "awaiting_payment" ||
    unix(row.effective_at) <= now()
  )
    return;
  const intentId = idOf(session.setup_intent);
  if (!intentId) return;
  const intent = await stripeFetch(`/setup_intents/${intentId}`, { apiKey: apiKeyFor(row) });
  const paymentMethod = idOf(intent.payment_method);
  if (
    intent.status !== "succeeded" ||
    intent.usage !== "off_session" ||
    idOf(intent.customer) !== cfg.customer ||
    intent.metadata?.change_id !== row.id ||
    !paymentMethod
  )
    return;
  const next = await updateScheduled(
    db,
    row,
    {
      status: "processing",
      billing_notice: null,
      consent_text: authorizationTerms(row),
      consented_at: new Date().toISOString(),
      billing_schedule: { ...cfg, paymentMethod },
    },
    ["awaiting_payment"],
  );
  if (next) await reconcileScheduledPlan(db, next);
}

export async function reconcilePaidPlanInvoice(
  db: Db,
  subscription: StripeSubscription,
  mode: "test" | "live",
) {
  if (!subscription.metadata?.jf_plan_change) return;
  const { data: row, error } = await db
    .from("plan_changes")
    .select(CHANGE_COLUMNS)
    .eq("id", subscription.metadata.jf_plan_change)
    .eq("stripe_subscription_id", subscription.id)
    .eq("status", "scheduled")
    .not("billing_schedule", "is", null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (row?.billing_schedule.mode === mode) await reconcileScheduledPlan(db, row, subscription);
}
