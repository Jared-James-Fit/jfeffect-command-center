import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Personal Training session packs — selling + booking status transitions.
 *
 * Packs are purchase_records rows with `sessions_purchased` > 0; session
 * credits live in the append-only `session_ledger_events` ledger and are
 * granted automatically by the `purchase_records_grant_sessions` trigger
 * once the purchase is paid in full. Bookings are `pt_sessions` rows; the
 * `pt_session_status_change` trigger drives the wallet state machine:
 * booking reserves a credit, cancelling/deleting releases it, completing
 * converts the reservation into a used credit, and undo restores it.
 */

const SellInput = z.object({
  clientId: z.string().uuid(),
  packageName: z.string().min(1).max(160),
  sessionCount: z.number().int().min(1).max(500),
  totalPriceMinor: z.number().int().min(0).max(100_000_00),
  currency: z.string().length(3).default("CAD"),
  paymentMode: z.enum(["paid", "partial", "pending"]),
  amountPaidMinor: z.number().int().min(0).max(100_000_00).optional(),
  paymentMethod: z.string().max(80).nullish(),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  note: z.string().max(2000).nullish(),
  showValueToClient: z.boolean().default(true),
});

export const sellSessionPack = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => SellInput.parse(i))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: roleRow } = await supabase
      .from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
    if (!roleRow) throw new Error("Only admins can sell session packs.");

    const total = data.totalPriceMinor;
    const paidMinor =
      data.paymentMode === "paid" ? total : data.paymentMode === "partial" ? Math.min(data.amountPaidMinor ?? 0, total) : 0;
    const paidInFull = paidMinor >= total;
    const paymentStatus = paidInFull ? "Paid" : paidMinor > 0 ? "Partial" : "Pending";
    const now = new Date().toISOString();
    const notesParts = [data.note?.trim(), data.paymentMethod?.trim() ? `Payment method: ${data.paymentMethod.trim()}` : null].filter(Boolean);
    const { data: purchase, error } = await supabase
      .from("purchase_records")
      .insert({
        client_id: data.clientId,
        offer_name: data.packageName,
        offer_type: "Personal Training Sessions",
        currency: data.currency,
        full_payable_amount: total / 100,
        contract_value_cents: total,
        amount_paid_cents: paidMinor,
        amount_outstanding_cents: total - paidMinor,
        payment_status: paymentStatus,
        paid_at: paidInFull ? now : null,
        sessions_purchased: data.sessionCount,
        package_tracking_enabled: true,
        package_expiry_date: data.expiryDate ?? null,
        admin_notes: notesParts.length ? notesParts.join(" · ") : null,
        show_value_to_client: data.showValueToClient,
        purchased_at: now,
        assigned_at: now,
        assigned_by: userId,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);

    // Audit trail (best-effort — never blocks the sale).
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.from("financial_audit_events").insert({
        client_id: data.clientId,
        actor_user_id: userId,
        actor_role: "admin",
        action: "session_pack_created",
        record_type: "purchase_records",
        record_id: purchase.id,
        after_state: {
          package_name: data.packageName,
          session_count: data.sessionCount,
          total_price_minor: total,
          amount_paid_minor: paidMinor,
          currency: data.currency,
          payment_status: paymentStatus,
          payment_method: data.paymentMethod ?? null,
          source: "sell_sessions_dialog",
        },
        reason: data.note ?? null,
      } as any);
    } catch { /* audit is best-effort */ }

    return { ok: true, purchaseId: purchase.id as string, paymentStatus, paidMinor };
  });

const StatusInput = z.object({
  sessionId: z.string().uuid(),
  status: z.enum(["Scheduled", "Completed", "Cancelled", "Rescheduled", "Missed"]),
  deductOnMissed: z.boolean().optional(),
});

/**
 * Change a PT session's status. RLS on pt_sessions enforces admin / assigned
 * coach writes, so an unauthorized update simply affects zero rows. The credit
 * follows the status in the database (pt_session_settle_credit): Scheduled
 * holds one, Completed and Missed (late cancel / no-show) use one, Cancelled
 * banks it. A no-show that shouldn't count is a cancel (`deductOnMissed: false`).
 */
export const setPtSessionStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => StatusInput.parse(i))
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const status = data.status === "Missed" && data.deductOnMissed === false ? "Cancelled" : data.status;
    const { data: updated, error } = await supabase
      .from("pt_sessions")
      .update({ status })
      .eq("id", data.sessionId)
      .select("id, status")
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!updated) throw new Error("Session not found or not permitted.");
    return { ok: true, status };
  });

// ---------------------------------------------------------------------------
// Edit an existing session pack (value / amount paid / sessions / expiry).
// Credits re-grant automatically via trigger once the pack is paid in full.
// ---------------------------------------------------------------------------
const UpdatePackInput = z.object({
  purchaseId: z.string().uuid(),
  packageName: z.string().min(1).max(160).optional(),
  totalValueMinor: z.number().int().min(0).max(100_000_00).optional(),
  amountPaidMinor: z.number().int().min(0).max(100_000_00).optional(),
  sessionCount: z.number().int().min(1).max(500).optional(),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  showValueToClient: z.boolean().optional(),
  reason: z.string().min(2).max(2000),
});

export const updateSessionPack = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => UpdatePackInput.parse(i))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: roleRow } = await supabase
      .from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
    if (!roleRow) throw new Error("Only admins can edit session packs.");

    const { data: before, error: bErr } = await supabase
      .from("purchase_records")
      .select("id, client_id, offer_name, currency, sessions_purchased, contract_value_cents, amount_paid_cents, amount_outstanding_cents, payment_status, package_expiry_date, show_value_to_client")
      .eq("id", data.purchaseId)
      .single();
    if (bErr || !before) throw new Error("Session pack not found.");

    // Credits already granted can't be pulled below the new session count —
    // reductions go through the ledger (Adjust Balance) instead.
    const { data: grantRows } = await supabase
      .from("session_ledger_events")
      .select("session_count")
      .eq("purchase_id", data.purchaseId)
      .in("event_type", ["granted", "transferred_in"]);
    const grantedSoFar = (grantRows ?? []).reduce((s, e) => s + Number(e.session_count ?? 0), 0);

    const sessions = data.sessionCount ?? Number(before.sessions_purchased ?? 0);
    if (sessions < grantedSoFar) {
      throw new Error(
        `${grantedSoFar} session credits were already granted from this pack. Use Adjust Balance to remove credits instead.`,
      );
    }
    const value = data.totalValueMinor ?? Number(before.contract_value_cents ?? 0);
    const paid = data.amountPaidMinor ?? Number(before.amount_paid_cents ?? 0);
    if (paid > value) throw new Error("Amount paid cannot exceed the package value.");
    const outstanding = value - paid;
    const paymentStatus = outstanding <= 0 ? "Paid" : paid > 0 ? "Partial" : "Pending";

    const patch: Record<string, any> = {
      sessions_purchased: sessions,
      contract_value_cents: value,
      full_payable_amount: value / 100,
      amount_paid_cents: paid,
      amount_outstanding_cents: outstanding,
      payment_status: paymentStatus,
      paid_at: outstanding <= 0 ? new Date().toISOString() : null,
    };
    if (data.packageName) patch.offer_name = data.packageName;
    if (data.expiryDate !== undefined) patch.package_expiry_date = data.expiryDate ?? null;
    if (data.showValueToClient !== undefined) patch.show_value_to_client = data.showValueToClient;

    const { data: updated, error } = await supabase
      .from("purchase_records")
      .update(patch as any)
      .eq("id", data.purchaseId)
      .select("id")
      .single();
    if (error) throw new Error(error.message);

    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.from("financial_audit_events").insert({
        client_id: before.client_id,
        actor_user_id: userId,
        actor_role: "admin",
        action: "session_pack_updated",
        record_type: "purchase_records",
        record_id: data.purchaseId,
        before_state: before,
        after_state: { ...patch, granted_so_far: grantedSoFar },
        reason: data.reason,
      } as any);
    } catch { /* audit is best-effort */ }

    return { ok: true, purchaseId: updated.id as string, paymentStatus, outstandingMinor: outstanding };
  });

// ---------------------------------------------------------------------------
// Apply session credit toward a new package / upgrade.
// Converts AVAILABLE (unreserved) sessions on the selected packs into dollar
// credit at their paid value per session, moves them out via transferred_out
// ledger events, and creates the new pack with the credit applied as payment.
// ---------------------------------------------------------------------------
const UpgradeInput = z.object({
  clientId: z.string().uuid(),
  sourcePurchaseIds: z.array(z.string().uuid()).min(1).max(20),
  newPackageName: z.string().min(1).max(160),
  newSessionCount: z.number().int().min(1).max(500),
  newPriceMinor: z.number().int().min(0).max(100_000_00),
  currency: z.string().length(3).default("CAD"),
  differencePaid: z.boolean().default(false),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  note: z.string().min(2).max(2000),
});

export const applySessionCreditUpgrade = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => UpgradeInput.parse(i))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: roleRow } = await supabase
      .from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
    if (!roleRow) throw new Error("Only admins can apply session credit.");

    const { data: balanceRows } = await supabase.rpc("session_balance", { _client_id: data.clientId });
    const balance = (balanceRows ?? []) as any[];

    const { data: purchases } = await supabase
      .from("purchase_records")
      .select("id, client_id, offer_name, currency, sessions_purchased, amount_paid_cents")
      .in("id", data.sourcePurchaseIds)
      .eq("client_id", data.clientId);
    if (!purchases || purchases.length !== data.sourcePurchaseIds.length) {
      throw new Error("One or more source packages were not found for this client.");
    }

    // Remaining credit = available sessions × paid value per session.
    const transfers: Array<{ purchaseId: string; name: string; avail: number; paidUnit: number }> = [];
    let creditMinor = 0;
    for (const p of purchases as any[]) {
      const row = balance.find((b) => b.purchase_id === p.id);
      const avail = Math.max(Number(row?.remaining ?? 0), 0);
      if (avail <= 0) continue;
      const sessions = Math.max(Number(p.sessions_purchased ?? 0), 1);
      const paidUnit = Math.round(Number(p.amount_paid_cents ?? 0) / sessions);
      transfers.push({ purchaseId: p.id, name: p.offer_name, avail, paidUnit });
      creditMinor += avail * paidUnit;
    }
    if (transfers.length === 0) throw new Error("No available (unscheduled) sessions to convert on the selected packages.");

    const differenceMinor = Math.max(data.newPriceMinor - creditMinor, 0);
    const paidMinor = Math.min(creditMinor + (data.differencePaid ? differenceMinor : 0), data.newPriceMinor);
    const outstandingMinor = data.newPriceMinor - paidMinor;
    const paymentStatus = outstandingMinor <= 0 ? "Paid" : paidMinor > 0 ? "Partial" : "Pending";
    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    // 1) Move the converted sessions out of the old packs (auditable events).
    for (const t of transfers) {
      const { error } = await supabase.from("session_ledger_events").insert({
        client_id: data.clientId,
        purchase_id: t.purchaseId,
        event_type: "transferred_out",
        session_count: -t.avail,
        unit_value_minor: t.paidUnit,
        currency: data.currency,
        effective_date: today,
        source: "upgrade_transfer",
        note: `Applied ${t.avail} session${t.avail === 1 ? "" : "s"} ($${((t.avail * t.paidUnit) / 100).toFixed(2)} credit) → ${data.newPackageName}`,
        created_by: userId,
      } as any);
      if (error) throw new Error(error.message);
    }

    // 2) Create the new pack with the credit applied as payment.
    const { data: purchase, error } = await supabase
      .from("purchase_records")
      .insert({
        client_id: data.clientId,
        offer_name: data.newPackageName,
        offer_type: "Personal Training Sessions",
        currency: data.currency,
        full_payable_amount: data.newPriceMinor / 100,
        contract_value_cents: data.newPriceMinor,
        amount_paid_cents: paidMinor,
        amount_outstanding_cents: outstandingMinor,
        payment_status: paymentStatus,
        paid_at: outstandingMinor <= 0 ? now : null,
        sessions_purchased: data.newSessionCount,
        package_tracking_enabled: true,
        package_expiry_date: data.expiryDate ?? null,
        admin_notes: `Upgrade: $${(creditMinor / 100).toFixed(2)} credit applied from ${transfers.map((t) => t.name).join(", ")}. ${data.note}`,
        show_value_to_client: true,
        purchased_at: now,
        assigned_at: now,
        assigned_by: userId,
      } as any)
      .select("id")
      .single();
    if (error) throw new Error(error.message);

    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.from("financial_audit_events").insert({
        client_id: data.clientId,
        actor_user_id: userId,
        actor_role: "admin",
        action: "session_credit_upgrade",
        record_type: "purchase_records",
        record_id: purchase.id,
        after_state: {
          new_package: data.newPackageName,
          new_session_count: data.newSessionCount,
          new_price_minor: data.newPriceMinor,
          credit_applied_minor: creditMinor,
          difference_minor: differenceMinor,
          difference_paid: data.differencePaid,
          payment_status: paymentStatus,
          sessions_converted: transfers.reduce((s, t) => s + t.avail, 0),
          sources: transfers,
        },
        reason: data.note,
      } as any);
    } catch { /* audit is best-effort */ }

    return {
      ok: true,
      purchaseId: purchase.id as string,
      creditMinor,
      differenceMinor,
      outstandingMinor,
      paymentStatus,
      sessionsConverted: transfers.reduce((s, t) => s + t.avail, 0),
    };
  });

// Sell an actual session package through the existing purchase/ledger/checkout
// pipeline. Client-issued request ID makes retries of the same sale safe.
const SessionPackageSaleInput = z.object({
  requestId: z.string().uuid(),
  clientId: z.string().uuid(),
  productId: z.string().uuid().nullable(),
  channel: z.enum(["stripe", "etransfer", "cash"]),
  customSessions: z.number().int().min(1).max(200),
  customRateCents: z.number().int().min(50).max(1000000),
  expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  note: z.string().max(2000).nullable(),
});

export const createSessionPackageSale = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => SessionPackageSaleInput.parse(i))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: role } = await supabase.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
    if (!role) throw new Error("Only admins can sell session packs.");
    const { data: client, error: clientError } = await supabase.from("clients").select("id").eq("id", data.clientId).single();
    if (clientError || !client) throw new Error("Client not found.");
    const db: any = supabase;
    const existing = await db.from("purchase_records").select("id,client_id,offer_id,offer_name,offer_snapshot,full_payable_amount,currency,sessions_purchased,number_of_payments,installment_amount").eq("id", data.requestId).maybeSingle();
    if (existing.error) throw new Error(existing.error.message);
    if (existing.data) {
      const sale = existing.data;
      if (sale.client_id !== data.clientId || sale.offer_snapshot?.source !== "session_package_sale" || sale.offer_snapshot?.channel !== data.channel || (sale.offer_id ?? null) !== data.productId || (data.productId === null && (sale.sessions_purchased !== data.customSessions || Number(sale.full_payable_amount) * 100 !== data.customSessions * data.customRateCents))) throw new Error("This sale was already created with different details. Open Billing to review it.");
      return { purchaseId: sale.id as string, name: sale.offer_name as string, totalCents: Math.round(Number(sale.full_payable_amount) * 100), currency: sale.currency as string };
    }
    let name = `Personal Training · ${data.customSessions} session${data.customSessions === 1 ? "" : "s"}`;
    let sessions = data.customSessions;
    let cents = data.customRateCents * sessions;
    let count = 1;
    let frequency: string | null = null;
    let currency = "CAD";
    let priceId: string | null = null;
    let stripeProductId: string | null = null;
    let structure = "One-time payment";
    let product: any = null;
    if (data.productId) {
      const { data: p, error } = await db.from("coaching_products").select("*").eq("id", data.productId).single();
      if (error || !p || p.archived || p.is_one_off || !p.active || p.status !== "Active" || !p.sessions_included) throw new Error("This session product is not available for sale.");
      product = p;
      name = p.name; sessions = Number(p.sessions_included);
      currency = String(p.currency).toUpperCase();
      structure = p.payment_structure || "One-time payment";
      if (p.mode === "subscription") {
        count = Number(structure.match(/(\d+)\s+payments?\b/i)?.[1] ?? 0);
        if (!Number.isInteger(count) || count < 2 || data.channel !== "stripe") throw new Error("Choose a fixed installment Stripe package, or a paid-in-full package for manual payment.");
        frequency = /bi-?weekly|every 2 week/i.test(structure) ? "biweekly" : /weekly/i.test(structure) ? "weekly" : /monthly/i.test(structure) ? "monthly" : null;
        if (!frequency) throw new Error("Unsupported payment frequency.");
      }
      cents = Number(p.price_cents) * count;
      if (data.channel === "stripe") { priceId = p.stripe_price_id; stripeProductId = p.stripe_product_id; }
    }
    if (!Number.isSafeInteger(cents) || cents < 50 || cents > 10000000) throw new Error("Invalid package price.");
    if (data.channel === "stripe") {
      const { stripeFetch, formEncode } = await import("@/lib/stripe.server");
      if (!product) {
        // Reuse the canonical single-session Stripe product and immutable
        // tax-exclusive prices for custom quantities. No subscriptions here.
        const { data: base } = await db.from("coaching_products").select("stripe_product_id").eq("id", "1b4d0792-70f7-4a7f-86c3-f7009dfddbf9").eq("status", "Active").eq("active", true).eq("archived", false).maybeSingle();
        stripeProductId = base?.stripe_product_id ?? null;
        if (!stripeProductId) throw new Error("Activate the standard Personal Training product first.");
        const list = await stripeFetch(`/prices?product=${encodeURIComponent(stripeProductId)}&active=true&type=one_time&currency=cad&limit=100`);
        const match = (list?.data ?? []).find((p: any) => p.unit_amount === cents && p.tax_behavior === "exclusive" && !p.recurring);
        const price = match ?? await stripeFetch("/prices", { method: "POST", idempotencyKey: `jf-session-pack:${stripeProductId}:cad:${cents}`, body: formEncode({ product: stripeProductId, unit_amount: cents, currency: "cad", tax_behavior: "exclusive" }) });
        priceId = price.id;
      }
      if (!priceId) throw new Error("This product has no Stripe price.");
      const price = await stripeFetch(`/prices/${priceId}`);
      const expectedInterval = frequency === "monthly" ? "month" : "week";
      const expectedIntervalCount = frequency === "biweekly" ? 2 : 1;
      if (!price.active || price.unit_amount !== cents / count || price.currency !== currency.toLowerCase() || price.tax_behavior !== "exclusive" || (count > 1 ? price.recurring?.interval !== expectedInterval || price.recurring?.interval_count !== expectedIntervalCount || price.metadata?.plan_type !== "fixed_term" || Number(price.metadata?.payment_count) !== count : !!price.recurring)) throw new Error("Stripe price or installment schedule does not match this package. No sale created.");
    }
    const now = new Date().toISOString();
    const row = {
      id: data.requestId, client_id: data.clientId, offer_id: data.productId,
      offer_name: name, offer_type: "Personal Training Sessions",
      offer_snapshot: { source: "session_package_sale", channel: data.channel },
      currency, full_payable_amount: cents / 100, contract_value_cents: cents,
      amount_paid_cents: 0, amount_outstanding_cents: cents,
      number_of_payments: count > 1 ? count : null, installment_amount: count > 1 ? cents / count / 100 : null,
      payment_structure: structure, payment_frequency: frequency, is_recurring: count > 1, is_fixed_term_commitment: count > 1,
      stripe_product_id: stripeProductId, stripe_price_id: priceId,
      payment_status: "Pending", service_status: "Not Started",
      sessions_purchased: sessions, package_tracking_enabled: true,
      session_fulfillment: count > 1 || data.channel !== "stripe" ? "per_installment" : "first_payment",
      package_expiry_date: data.expiry, show_value_to_client: true,
      admin_notes: [data.channel === "stripe" ? "Stripe checkout" : data.channel === "etransfer" ? "Payment via e-transfer" : "Payment via cash", data.note].filter(Boolean).join(" · "),
      purchased_at: now, assigned_at: now, assigned_by: userId,
      last_payment_update_source: "session_package_sale", last_payment_update_at: now,
    };
    const { error } = await db.from("purchase_records").insert(row);
    if (error) {
      if (error.code !== "23505") throw new Error(error.message);
      const { data: duplicate } = await db.from("purchase_records").select("id,client_id,offer_snapshot,offer_id,full_payable_amount,sessions_purchased,currency").eq("id", data.requestId).maybeSingle();
      if (!duplicate || duplicate.client_id !== data.clientId || duplicate.offer_snapshot?.source !== "session_package_sale" || duplicate.offer_snapshot?.channel !== data.channel || (duplicate.offer_id ?? null) !== data.productId || Number(duplicate.full_payable_amount) !== cents / 100 || duplicate.sessions_purchased !== sessions || duplicate.currency !== currency) throw new Error("Sale request already exists with different details.");
    }
    return { purchaseId: data.requestId, name, totalCents: cents, currency };
  });
