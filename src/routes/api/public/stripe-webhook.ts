import { subscriptionNextCharge } from "@/lib/stripe-next-charge";
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";
import { stripeFetch, getStripeKeyForMode, resolveInvoicePaymentRefs, type StripeMode } from "@/lib/stripe.server";
import {
  buildPromoRowFromSession,
  fetchExpandedCheckoutSession,
  upsertPromoRedemption,
} from "@/lib/promo-capture";
import { recordStripePayment } from "@/lib/member-payment-ledger.server";
import { sendBillingAdminEmail, buildBillingEmailBody } from "@/lib/billing-notify.server";
import {
  invoiceSubscriptionId,
  invoicePaymentIntentId,
  invoiceChargeId,
  invoiceTaxMinor,
} from "@/lib/stripe-invoice-refs";
import { matchPurchase, type MatchResult } from "@/lib/stripe-purchase-match";
import { resolveInstallmentPlan } from "@/lib/installment-plan";
import { isAiCreditsObject, recordCreditsFromSession, reverseCreditsForCharge } from "@/lib/ai-credits/stripe.server";

// Verify Stripe signature using Web Crypto (HMAC-SHA256).
// Header format: t=timestamp,v1=sig,v1=sig...
async function verifyStripeSignature(payload: string, header: string | null, secret: string, toleranceSec = 300) {
  if (!header) return { ok: false, reason: "missing signature header", ts: null, sigCount: 0 };
  const ts = header.split(",").find((p) => p.startsWith("t="))?.slice(2) ?? null;
  const sigs = header
    .split(",")
    .filter((p) => p.startsWith("v1="))
    .map((p) => p.slice(3));
  if (!ts || sigs.length === 0) return { ok: false, reason: "missing timestamp or v1", ts, sigCount: sigs.length };
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(Number(ts)) || Math.abs(now - Number(ts)) > toleranceSec) {
    return { ok: false, reason: "bad timestamp", ts, sigCount: sigs.length };
  }
  const signedPayload = `${ts}.${payload}`;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(signedPayload));
  const expected = new Uint8Array(sigBuf);
  const matches = sigs.some((s) => {
    if (!/^[a-f0-9]{64}$/i.test(s)) return false;
    const actual = new Uint8Array(s.match(/.{2}/g)!.map((byte) => Number.parseInt(byte, 16)));
    if (actual.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i += 1) diff |= expected[i] ^ actual[i];
    return diff === 0;
  });
  return { ok: matches, reason: matches ? "matched" : "signature mismatch", ts, sigCount: sigs.length };
}

async function secretFingerprint(secret: string | null) {
  if (!secret) return null;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return Array.from(new Uint8Array(hash)).slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function admin() {
  return createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

async function rowsBy(supabase: any, col: string, val: string | null | undefined) {
  if (!val) return [];
  const { data } = await supabase.from("purchase_records").select("*").eq(col, val).limit(5);
  return (data ?? []) as any[];
}

/**
 * Resolve the purchase record for a Stripe event.
 *
 * Primary: metadata.purchase_record_id — stamped on the Checkout Session AND
 * on subscription_data by createCheckoutSessionForAssignment, so every future
 * invoice/subscription event carries it too.
 * Fallback: Stripe ids we ourselves stamped onto the row, then the customer.
 *
 * Matching rules live in `@/lib/stripe-purchase-match` (pure + unit tested).
 * Ambiguous matches are NEVER guessed — they return null with a reason so the
 * caller can flag the event for admin reconciliation.
 */
async function resolvePurchaseDetailed(
  supabase: any,
  obj: any,
  fallback: Record<string, string | null | undefined>,
): Promise<MatchResult> {
  const metaId: string | undefined =
    obj?.metadata?.purchase_record_id ||
    obj?.subscription_details?.metadata?.purchase_record_id ||
    obj?.lines?.data?.[0]?.metadata?.purchase_record_id;
  let metaRow: any = null;
  if (metaId) {
    const { data } = await supabase
      .from("purchase_records").select("*").eq("id", metaId).maybeSingle();
    metaRow = data ?? null;
  }
  return matchPurchase({
    metaRow,
    bySubscription: await rowsBy(supabase, "stripe_subscription_id", fallback.stripe_subscription_id),
    byCheckoutSession: await rowsBy(supabase, "stripe_checkout_session_id", fallback.stripe_checkout_session_id),
    byPaymentIntent: await rowsBy(supabase, "stripe_payment_intent_id", fallback.stripe_payment_intent_id),
    byCustomer: await rowsBy(supabase, "stripe_customer_id", fallback.stripe_customer_id),
  });
}

async function resolvePurchase(
  supabase: any,
  obj: any,
  fallback: Record<string, string | null | undefined>,
) {
  const res = await resolvePurchaseDetailed(supabase, obj, fallback);
  return (res.matched ?? null) as any;
}

/**
 * Record a Stripe object we could not confidently attach to a sale so an admin
 * can reconcile it, instead of silently dropping it or guessing.
 */
async function flagUnlinked(
  supabase: any,
  event: any,
  obj: any,
  reason: string,
  candidates: string[] = [],
) {
  try {
    await supabase.from("stripe_unlinked_events").upsert({
      stripe_event_id: event.id,
      event_type: event.type,
      reason,
      stripe_customer_id: typeof obj?.customer === "string" ? obj.customer : null,
      stripe_subscription_id: typeof obj?.subscription === "string" ? obj.subscription : (event.type?.startsWith("customer.subscription") ? obj?.id ?? null : null),
      stripe_invoice_id: event.type?.startsWith("invoice") ? obj?.id ?? null : null,
      stripe_checkout_session_id: event.type?.startsWith("checkout.session") ? obj?.id ?? null : null,
      stripe_payment_intent_id: typeof obj?.payment_intent === "string" ? obj.payment_intent : null,
      amount_minor: obj?.amount_total ?? obj?.amount_paid ?? obj?.amount ?? null,
      currency: obj?.currency ? String(obj.currency).toUpperCase() : null,
      customer_email: obj?.customer_details?.email ?? obj?.customer_email ?? null,
      candidate_purchase_ids: candidates,
      payload: obj ?? null,
    }, { onConflict: "stripe_event_id" });
  } catch (e) {
    console.error("[stripe-webhook] failed to flag unlinked event", e);
  }
  console.error(`[stripe-webhook] UNLINKED ${event.type} (${event.id}): ${reason}`);
}


/**
 * Cancelled is a terminal state. Once a purchase_record is Cancelled we
 * refuse to flip it back to Active/Active Subscription from a stale
 * `customer.subscription.updated` event (Stripe can deliver events out of
 * order, and the same subscription id may briefly report `active` after
 * `deleted` has already been processed).
 *
 * The only legitimate way to reactivate a Cancelled record is to assign
 * a NEW purchase / NEW subscription — which gets a new purchase_records row.
 */
function isTerminalCancelled(purchase: any): boolean {
  return purchase?.payment_status === "Cancelled" || purchase?.service_status === "Cancelled";
}

/**
 * Capture Stripe promo / discount usage at checkout completion and persist it
 * to the shared promo_code_redemptions table. Promo codes are managed entirely
 * in the Stripe Dashboard — the app just records what was used, regardless of
 * product (JF Membership, coaching, one-time, future products).
 */
async function captureCheckoutPromo(supabase: any, obj: any, eventId: string) {
  try {
    let full: any = obj;
    try {
      full = await fetchExpandedCheckoutSession(obj.id);
    } catch (e) {
      console.warn("[stripe-webhook] session expand fetch failed", (e as any)?.message || e);
    }
    const row = await buildPromoRowFromSession(full, eventId);
    if (!row) return;
    await upsertPromoRedemption(supabase, row);
  } catch (e) {
    console.error("[stripe-webhook] captureCheckoutPromo error", e);
  }
}

/**
 * Sync stripe_customer_id onto the clients row so the Customer Portal
 * can be opened without scanning purchase_records every time.
 */
async function syncClientStripeCustomerId(supabase: any, stripeCustomerId: string | null, clientId: string | null) {
  if (!stripeCustomerId || !clientId) return;
  // Dual-billing guard: never auto-link a new JF Effect Stripe customer onto
  // a client whose billing source is locked to Trainerize Legacy. Doing so
  // would create the appearance of dual billing and could lead to duplicate
  // charges during a future authorized migration.
  const { data: c } = await supabase
    .from("clients")
    .select("billing_source, billing_source_locked")
    .eq("id", clientId)
    .maybeSingle();
  if (c && c.billing_source === "trainerize_legacy") {
    await supabase.from("billing_audit_log").insert({
      client_id: clientId,
      event_type: "webhook_link_blocked_trainerize_legacy",
      new_value: { stripe_customer_id: stripeCustomerId },
      reason: "Stripe webhook attempted to auto-link a new Stripe customer to a Trainerize Legacy client.",
    });
    return;
  }
  // Update if null OR if the customer ID has changed (handles repeat purchases
  // where Stripe creates a new customer for the same client email).
  // We always prefer the most recent Stripe customer ID.
  await supabase
    .from("clients")
    .update({ stripe_customer_id: stripeCustomerId })
    .eq("id", clientId)
    .neq("stripe_customer_id", stripeCustomerId); // update if different or null
}

/**
 * Provision App Member / Program-Only access from a purchase_records row.
 * Only runs if the offer has a product_access_grants entry mapping to a
 * non-coaching account type.
 */
async function provisionMemberFromPurchase(supabase: any, purchase: any) {
  if (!purchase?.offer_id) return;
  const { data: grant } = await supabase
    .from("product_access_grants").select("*").eq("offer_id", purchase.offer_id).maybeSingle();
  if (!grant) return;
  if (grant.account_type_granted === "coaching_client") return; // coaching path unchanged

  // Resolve email: prefer the terms_accepted email, else look up the linked client.
  let email: string | null = purchase.terms_accepted_client_email ?? null;
  let fullName: string | null = purchase.terms_accepted_client_name ?? null;
  if (!email && purchase.client_id) {
    const { data: cli } = await supabase
      .from("clients").select("email, full_name").eq("id", purchase.client_id).maybeSingle();
    email = cli?.email ?? null;
    fullName = fullName ?? cli?.full_name ?? null;
  }
  if (!email) return;

  // Upsert app_members row by email
  const { data: existing } = await supabase
    .from("app_members").select("*").ilike("email", email).maybeSingle();

  let memberId: string;
  if (existing) {
    memberId = existing.id;
    const patch: any = {
      status: "Active",
      account_type: existing.account_type === "app_member" ? "app_member" : grant.account_type_granted,
      stripe_customer_id: purchase.stripe_customer_id ?? existing.stripe_customer_id,
    };
    if (!existing.setup_token && !existing.user_id) {
      patch.setup_token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
      patch.setup_token_expires_at = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    }
    await supabase.from("app_members").update(patch).eq("id", memberId);
  } else {
    const { data: created } = await supabase.from("app_members").insert({
      email,
      full_name: fullName,
      account_type: grant.account_type_granted,
      status: "Active",
      stripe_customer_id: purchase.stripe_customer_id ?? null,
      setup_token: crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, ""),
      setup_token_expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
    }).select("id").single();
    memberId = created!.id;
  }

  // Grant each access_level_key (idempotent — skip ones already active for this offer)
  const keys: string[] = grant.access_level_keys ?? [];
  for (const key of keys) {
    const { data: ex } = await supabase
      .from("member_access").select("id")
      .eq("member_id", memberId).eq("access_level_key", key)
      .eq("offer_id", purchase.offer_id).maybeSingle();
    if (ex) {
      await supabase.from("member_access").update({ active: true, expires_at: null }).eq("id", ex.id);
    } else {
      await supabase.from("member_access").insert({
        member_id: memberId,
        access_level_key: key,
        source: grant.is_subscription ? "subscription" : "one_time",
        offer_id: purchase.offer_id,
        active: true,
      });
    }
  }
}

async function revokeMemberFromPurchase(supabase: any, purchase: any) {
  if (!purchase?.offer_id) return;
  const { data: grant } = await supabase
    .from("product_access_grants").select("*").eq("offer_id", purchase.offer_id).maybeSingle();
  if (!grant || grant.account_type_granted === "coaching_client") return;
  let email: string | null = purchase.terms_accepted_client_email ?? null;
  if (!email && purchase.client_id) {
    const { data: cli } = await supabase.from("clients").select("email").eq("id", purchase.client_id).maybeSingle();
    email = cli?.email ?? null;
  }
  if (!email) return;
  const { data: member } = await supabase.from("app_members").select("id").ilike("email", email).maybeSingle();
  if (!member) return;
  await supabase
    .from("member_access")
    .update({ active: false })
    .eq("member_id", member.id)
    .eq("offer_id", purchase.offer_id);
  // Optional: mark member Cancelled if no remaining active access
  const { data: remaining } = await supabase
    .from("member_access").select("id").eq("member_id", member.id).eq("active", true).limit(1);
  if (!remaining || remaining.length === 0) {
    await supabase.from("app_members").update({ status: "Cancelled" }).eq("id", member.id);
  }
}

/* ───────── JF Membership webhook helpers ───────── */

function jfStatusFromSub(sub: any, holdPriceId: string | null): string {
  if (!sub) return "Cancelled";
  const priceId = sub.items?.data?.[0]?.price?.id;
  if (holdPriceId && priceId === holdPriceId) return "Hold Plan";
  if (sub.pause_collection) return "Paused";
  switch (sub.status) {
    case "trialing": return "Trialing";
    case "active": return "Active";
    case "past_due": return "Past Due";
    case "unpaid": return "Payment Failed";
    case "canceled": return "Cancelled";
    case "incomplete":
    case "incomplete_expired": return "Payment Failed";
    case "paused": return "Paused";
    default: return "Cancelled";
  }
}
const fromUnix = (u?: number | null) => (u ? new Date(u * 1000).toISOString() : null);

async function jfSettings(supabase: any) {
  const { data } = await supabase.from("jf_membership_settings").select("*").eq("id", true).maybeSingle();
  return data;
}

/**
 * Stripe's subscription as it is now (the event's snapshot can be older than the last write:
 * events arrive out of order). Falls back to the snapshot when Stripe can't be read.
 */
export async function currentSubscription(snapshot: any, apiKey: string | null | undefined): Promise<any> {
  if (!snapshot?.id || !apiKey) return snapshot;
  try {
    const fresh: any = await stripeFetch(`/subscriptions/${snapshot.id}`, { apiKey });
    return fresh?.id === snapshot.id ? fresh : snapshot;
  } catch (e: any) {
    console.warn("[stripe-webhook] couldn't read the subscription; using the event's copy", { sub: snapshot.id, message: e?.message });
    return snapshot;
  }
}

/**
 * Does this refund end the sale? Only a charge refunded in full on a one-time purchase. A partial
 * refund (a goodwill credit, a tax correction) is recorded and nothing else changes, and a
 * subscription sale ends through its own cancellation (customer.subscription.deleted), never
 * because one of its monthly charges was refunded.
 */
export function refundEndsSale(
  charge: { refunded?: boolean | null; amount?: number | null; amount_refunded?: number | null },
  purchase: { is_recurring?: boolean | null; stripe_subscription_id?: string | null },
): boolean {
  const amount = Number(charge?.amount ?? 0);
  const refunded = Number(charge?.amount_refunded ?? 0);
  const full = charge?.refunded === true || (amount > 0 && refunded >= amount);
  return full && !purchase?.is_recurring && !purchase?.stripe_subscription_id;
}

/** Is this invoice paid or void by now (a late payment_failed after a successful retry)? */
export async function invoiceSettled(invoice: any, apiKey: string | null | undefined): Promise<boolean> {
  if (!invoice?.id || !apiKey) return false;
  try {
    const fresh: any = await stripeFetch(`/invoices/${invoice.id}`, { apiKey });
    return fresh?.status === "paid" || fresh?.status === "void";
  } catch {
    return false;
  }
}

async function isJfMembershipSubscription(supabase: any, sub: any): Promise<boolean> {
  if (!sub) return false;
  if (sub.metadata?.kind === "jf_membership") return true;
  const s = await jfSettings(supabase);
  const priceId = sub.items?.data?.[0]?.price?.id;
  return !!(s && priceId && (priceId === s.monthly_price_id || priceId === s.hold_price_id));
}

async function findJfMemberBySub(supabase: any, sub: any) {
  // 1) by stripe_subscription_id
  let { data } = await supabase.from("app_members").select("*").eq("stripe_subscription_id", sub.id).maybeSingle();
  if (data) return data;
  // 2) by customer
  if (sub.customer) {
    const r = await supabase.from("app_members").select("*").eq("stripe_customer_id", sub.customer).maybeSingle();
    if (r.data) return r.data;
  }
  // 3) by metadata email (fallback for trialing where checkout->member just landed)
  const emailLc = sub.metadata?.email_lc;
  if (emailLc) {
    const r = await supabase.from("app_members").select("*").ilike("email", emailLc).maybeSingle();
    if (r.data) return r.data;
  }
  return null;
}

async function applyJfSubToMember(supabase: any, member: any, sub: any) {
  // Phase 3: delegate to the canonical lifecycle resolver/applier so the
  // webhook, member billing fns, and admin sync all share one source of
  // truth for status, entitlements, grace period, recovery, and audit.
  const s = await jfSettings(supabase);
  const { applyJfLifecycle } = await import("@/lib/jf-lifecycle.server");
  await applyJfLifecycle({
    supabaseAdmin: supabase,
    member,
    sub,
    holdPriceId: s?.hold_price_id ?? null,
  });
}

/** Fire a JF SMS automation; swallow errors so the webhook still returns 200. */
async function fireJfSms(memberId: string, trigger: string, vars: Record<string, string> = {}) {
  try {
    const { fireAutomationTrigger } = await import("@/lib/sms-trigger.server");
    const supabase = admin();
    await fireAutomationTrigger(supabase, { trigger, memberId, vars });
  } catch (e) {
    console.error(`[stripe-webhook] sms ${trigger} failed`, e);
  }
}

export const Route = createFileRoute("/api/public/stripe-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // Accept both test and live webhook secrets so test-mode events from
        // the auto-created test endpoint and live-mode events from the live
        // endpoint both verify against their own signing secret.
        const liveSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim() || null;
        const testSecret = process.env.STRIPE_WEBHOOK_SECRET_TEST?.trim() || null;
        if (!liveSecret && !testSecret) {
          console.warn("[stripe-webhook] verification failed", { reason: "missing secret", testConfigured: false, liveConfigured: false });
          return new Response("Webhook secret not configured", { status: 503 });
        }

        const sig = request.headers.get("stripe-signature");
        const raw = await request.text();
        const rawByteLength = new TextEncoder().encode(raw).length;

        let parsedPreview: any = null;
        try { parsedPreview = JSON.parse(raw); } catch { /* parse fully after verification or return Bad JSON */ }
        const livemode = parsedPreview?.livemode === true ? true : parsedPreview?.livemode === false ? false : null;
        const candidates = livemode === true
          ? [{ name: "LIVE", secret: liveSecret }, { name: "TEST", secret: testSecret }]
          : [{ name: "TEST", secret: testSecret }, { name: "LIVE", secret: liveSecret }];

        let ok = false;
        let matchedSecret: "TEST" | "LIVE" | null = null;
        const attempts: Array<{ name: string; configured: boolean; length: number; startsWithWhsec: boolean; fingerprint: string | null; result: string }> = [];
        for (const c of candidates) {
          const configured = !!c.secret;
          const base = {
            name: c.name,
            configured,
            length: c.secret?.length ?? 0,
            startsWithWhsec: c.secret?.startsWith("whsec_") ?? false,
            fingerprint: await secretFingerprint(c.secret),
          };
          if (!c.secret) {
            attempts.push({ ...base, result: "missing secret" });
            continue;
          }
          const result = await verifyStripeSignature(raw, sig, c.secret);
          attempts.push({ ...base, result: result.reason });
          if (result.ok) {
            ok = true;
            matchedSecret = c.name as "TEST" | "LIVE";
            break;
          }
        }
        if (!ok) {
          console.warn("[stripe-webhook] verification failed", {
            reason: attempts.find((a) => a.result !== "missing secret")?.result ?? "missing secret",
            eventId: parsedPreview?.id ?? null,
            eventType: parsedPreview?.type ?? null,
            livemode,
            headerExists: !!sig,
            rawByteLength,
            attempts,
          });
          return new Response("Invalid signature", { status: 401 });
        }
        console.info("[stripe-webhook] verification passed", {
          eventId: parsedPreview?.id ?? null,
          eventType: parsedPreview?.type ?? null,
          livemode,
          matchedSecret,
          rawByteLength,
        });

        let event: any;
        try { event = parsedPreview ?? JSON.parse(raw); } catch { return new Response("Bad JSON", { status: 400 }); }

        const supabase = admin();
        const obj = event?.data?.object ?? {};
        const now = new Date().toISOString();

        // ── Mode-correct Stripe API key for any /v1 lookups in this event ──
        // The webhook signature was already verified against either the LIVE
        // or TEST secret (matchedSecret). That is the authoritative signal of
        // which Stripe mode this event came from. NEVER fall back to the
        // default key for a test event or vice-versa: a test-mode subscription
        // ID does not exist in live and a live-mode subscription ID does not
        // exist in test, so the lookup would silently 404 and we'd skip the
        // member update entirely.
        const eventMode: StripeMode =
          matchedSecret === "TEST" ? "test"
          : matchedSecret === "LIVE" ? "live"
          : (event?.livemode === false ? "test" : "live");
        const eventApiKey = getStripeKeyForMode(eventMode);
        console.info("[stripe-webhook] mode resolved", {
          eventId: event?.id ?? null,
          eventType: event?.type ?? null,
          eventMode,
          keyAvailable: !!eventApiKey,
        });

        // ── Duplicate-event protection ──────────────────────────────────────
        // Stripe retries delivery on any non-2xx or timeout. We dedupe by
        // event.id so repeated retries can't double-process the same event.
        // The claim is a lease: 'processing' until the handler finishes, and one a cut-off
        // worker left behind (older than 10 minutes) is taken again by Stripe's retry
        // (stripe_event_reclaim), so an event is never lost to a worker that died mid-handler.
        if (event?.id) {
          const { error: dupErr } = await supabase
            .from("processed_stripe_events")
            .insert({ event_id: event.id, event_type: event.type ?? "unknown", status: "processing" } as any);
          if (dupErr) {
            // 23505 = unique_violation → already done, or still being handled by another worker.
            if ((dupErr as any).code === "23505") {
              const { data: reclaimed } = await (supabase as any).rpc("stripe_event_reclaim", { _event_id: event.id });
              if (reclaimed !== true) return Response.json({ received: true, duplicate: true });
              console.warn("[stripe-webhook] took back a stale claim", { eventId: event.id });
            } else {
              console.error("[stripe-webhook] dedupe insert failed", dupErr);
              // Fail closed so Stripe retries rather than silently skipping.
              return new Response("Dedupe store error", { status: 500 });
            }
          }
        }

        try {
          switch (event.type) {

            // ── One-time & subscription checkout completion ─────────────────
            // `async_payment_succeeded` is the delayed-settlement twin of
            // `completed` (ACH / bank debits). Same payload shape, same
            // handling, same idempotency guard.
            case "checkout.session.async_payment_succeeded":
            case "checkout.session.completed": {
              if (obj.mode === "setup" && obj.metadata?.kind === "scheduled_plan_setup") {
                const { onScheduledPlanSetup } = await import("@/lib/plans/scheduled-plan.server");
                await onScheduledPlanSetup(supabase, obj, eventMode);
                break;
              }
              // An AI credit pack is its own sale (ai_credit_purchases), never
              // a payment on a coaching sale: add its credits once and stop.
              if (isAiCreditsObject(obj)) {
                const r = await recordCreditsFromSession(obj);
                console.info("[stripe-webhook] AI credits", { session: obj.id, added: r?.added ?? 0, pending: r?.pending ?? false, duplicate: r?.duplicate ?? false });
                break;
              }
              // Capture promo/discount usage for EVERY completed checkout
              // (JF Membership, coaching, one-time, member upgrade, future).
              await captureCheckoutPromo(supabase, obj, event.id);

              if (obj?.metadata?.kind === "jf_membership") {
                await supabase.from("jf_billing_events").insert({
                  stripe_event_id: event.id, type: event.type,
                  customer_id: obj.customer ?? null, subscription_id: obj.subscription ?? null, payload: obj,
                }).then(() => {}, () => {});
                break;
              }
              // For guest checkouts (no Stripe customer ID), also try to match
              // by customer email from customer_details.
              const guestEmail = obj.customer_details?.email ?? obj.customer_email ?? null;
              let purchase = await resolvePurchase(supabase, obj, {
                stripe_checkout_session_id: obj.id,
                stripe_customer_id: obj.customer ?? undefined,
              });
              // Email fallback: if no match yet and we have an email, find the
              // most recent unpaid purchase_record for a client with that email.
              if (!purchase && guestEmail) {
                const { data: clientByEmail } = await supabase
                  .from("clients")
                  .select("id")
                  .ilike("email", guestEmail)
                  .maybeSingle();
                if (clientByEmail) {
                  const { data: prByEmail } = await supabase
                    .from("purchase_records")
                    .select("*")
                    .eq("client_id", clientByEmail.id)
                    .in("payment_status", ["Unpaid", "Pending Payment"])
                    .order("purchased_at", { ascending: false })
                    .limit(1)
                    .maybeSingle();
                  if (prByEmail) {
                    purchase = prByEmail;
                    console.log(`[stripe-webhook] guest checkout matched by email ${guestEmail} → purchase ${prByEmail.id}`);
                  }
                }
              }
              if (!purchase && obj?.metadata?.preview !== "true") {
                await flagUnlinked(
                  supabase,
                  event,
                  obj,
                  "Completed checkout could not be matched to a JF Effect sale (no metadata, no stored session id, no single open sale for this customer).",
                );
              }
              if (purchase) {
                await supabase.from("purchase_records").update({
                  payment_status: obj.payment_status === "paid"
                    ? (obj.mode === "subscription" ? "Active Subscription" : "Paid")
                    : "Pending Payment",
                  paid_at: obj.payment_status === "paid" ? now : purchase.paid_at,
                  amount_paid: obj.amount_total ? obj.amount_total / 100 : purchase.amount_paid,
                  stripe_checkout_session_id: obj.id,
                  stripe_payment_intent_id: obj.payment_intent ?? null,
                  stripe_subscription_id: obj.subscription ?? null,
                  stripe_customer_id: obj.customer ?? null,
                  service_status: obj.payment_status === "paid" ? "Active" : purchase.service_status,
                  last_payment_update_source: "stripe_webhook",
                  last_payment_update_at: now,
                }).eq("id", purchase.id);

                // Sync stripe_customer_id to clients table for portal access
                await syncClientStripeCustomerId(supabase, obj.customer ?? null, purchase.client_id ?? null);

                // A new auto-pay the coach sent (auto-pay.functions.ts): the package takes its
                // schedule and the auto-pay it replaces is cancelled, so it's never charged twice.
                if (obj.mode === "subscription" && obj.metadata?.auto_pay_change_id) {
                  const { completeAutoPayChange } = await import("@/lib/auto-pay.server");
                  const done = await completeAutoPayChange(supabase, {
                    changeId: String(obj.metadata.auto_pay_change_id),
                    saleId: purchase.id,
                    subscriptionId: typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id ?? null,
                    sessionId: obj.id,
                  });
                  console.info("[stripe-webhook] auto-pay change", { session: obj.id, purchase: purchase.id, ...(done ?? {}) });
                }

                if (obj.payment_status === "paid") {
                  await provisionMemberFromPurchase(supabase, { ...purchase, stripe_customer_id: obj.customer ?? purchase.stripe_customer_id });
                  // Create payment_ledger row for this payment (idempotent via external_reference)
                  if (obj.amount_total && obj.amount_total > 0) {
                    const { error: ledgerErr } = await supabase.from("payment_ledger").upsert({
                      client_id: purchase.client_id,
                      purchase_id: purchase.id,
                      txn_type: "payment",
                      method: "stripe",
                      amount_minor: obj.amount_total,
                      tax_minor: obj.total_details?.amount_tax ?? 0,
                      currency: (obj.currency ?? "cad").toUpperCase(),
                      transaction_date: new Date(event.created * 1000).toISOString().slice(0, 10),
                      received_at: new Date(event.created * 1000).toISOString(),
                      external_reference: obj.invoice ?? obj.id,
                      stripe_event_id: event.id,
                      stripe_payment_intent_id: obj.payment_intent ?? null,
                      stripe_invoice_id: obj.invoice ?? null,
                      stripe_customer_id: obj.customer ?? null,
                      stripe_subscription_id: obj.subscription ?? null,
                      stripe_checkout_session_id: obj.id,
                      stripe_mode: eventMode ?? null,
                      source: "stripe_checkout",
                      internal_note: `Stripe checkout.session.completed — session ${obj.id}`,
                    }, { onConflict: "external_reference", ignoreDuplicates: true });
                    if (ledgerErr) {
                      console.error("[stripe-webhook] payment_ledger upsert failed (checkout)", {
                        sessionId: obj.id, purchaseId: purchase.id, message: ledgerErr.message,
                      });
                    }
                  }

                }
              }

              // A plan bought from Manage plan (plans.server.ts): once it's paid, the plan applies
              // (the package, the tier, the notices). Idempotent; a throw gives the event back to Stripe.
              if (obj?.metadata?.plan_change_id) {
                const { onPlanCheckoutCompleted } = await import("@/lib/plans/plans.server");
                await onPlanCheckoutCompleted(supabase, obj);
              }

              // Fixed-term checkout: migrate first, then set the finite phase.
              // Stripe rejects phase fields in a create request using from_subscription.
              if (obj.mode === "subscription" && obj.subscription && obj.payment_status === "paid") {
                let fixedTerm = false;
                try {
                  if (!eventApiKey) throw new Error("Stripe key unavailable for checkout mode");
                  const apiKey = eventApiKey;
                  const lineItems = await stripeFetch(
                    `/checkout/sessions/${obj.id}/line_items?limit=2`, { apiKey },
                  );
                  const priceId = lineItems?.data?.[0]?.price?.id;
                  if (priceId && lineItems?.data?.length === 1) {
                    const price = await stripeFetch(`/prices/${priceId}`, { apiKey });
                    const paymentCount = Number(price?.metadata?.payment_count);
                    if (price?.metadata?.plan_type === "fixed_term" && Number.isInteger(paymentCount) && paymentCount > 0) {
                      fixedTerm = true;
                      const subId = typeof obj.subscription === "string" ? obj.subscription : obj.subscription.id;
                      const subscription = await stripeFetch(`/subscriptions/${subId}`, { apiKey });
                      // Do not override a schedule established by another billing workflow.
                      const existingId = typeof subscription.schedule === "string" ? subscription.schedule : subscription.schedule?.id;
                      const existing = existingId ? await stripeFetch(`/subscription_schedules/${existingId}`, { apiKey }) : null;
                      // A retry reuses the original migration idempotency key. An unrelated
                      // existing schedule cannot be silently replaced by this handler.
                      const schedule = existing?.end_behavior === "cancel" ? existing
                        : await stripeFetch("/subscription_schedules", {
                            apiKey, method: "POST",
                            idempotencyKey: `fixedterm_migrate_${subId}_${paymentCount}`,
                            body: new URLSearchParams({ from_subscription: subId }).toString(),
                          });
                      if (existingId && schedule.end_behavior === "cancel") {
                        console.info("[stripe-webhook] existing finite schedule retained", schedule.id);
                      } else {
                        const phase = schedule.phases?.[0];
                        const item = phase?.items?.[0];
                        const itemPrice = typeof item?.price === "string" ? item.price : item?.price?.id;
                        if (schedule.phases?.length !== 1 || phase?.items?.length !== 1 || itemPrice !== priceId || !phase.start_date) {
                          throw new Error("Unexpected fixed-term schedule configuration; manual review required");
                        }
                        const interval = price.recurring?.interval;
                        const periods = Number(price.recurring?.interval_count ?? 1) * paymentCount;
                        const end = new Date(phase.start_date * 1000);
                        if (interval === "week" || interval === "day") {
                          end.setUTCDate(end.getUTCDate() + periods * (interval === "week" ? 7 : 1));
                        } else if (interval === "month" || interval === "year") {
                          const day = end.getUTCDate();
                          end.setUTCDate(1);
                          end.setUTCMonth(end.getUTCMonth() + periods * (interval === "year" ? 12 : 1));
                          const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
                          end.setUTCDate(Math.min(day, lastDay));
                        } else {
                          throw new Error("Unsupported fixed-term billing interval");
                        }
                        const endDate = Math.floor(end.getTime() / 1000);
                        if (!Number.isFinite(endDate) || endDate <= Math.floor(Date.now() / 1000)) {
                          throw new Error("Fixed-term end date is in the past; manual review required");
                        }
                        const params = new URLSearchParams({
                          end_behavior: "cancel",
                          proration_behavior: "none",
                          "phases[0][start_date]": String(phase.start_date),
                          "phases[0][end_date]": String(endDate),
                          "phases[0][items][0][price]": priceId,
                          "phases[0][items][0][quantity]": String(item.quantity ?? 1),
                          "phases[0][proration_behavior]": "none",
                          "metadata[plan_type]": "fixed_term",
                          "metadata[payment_count]": String(paymentCount),
                        });
                        // Preserve inherited discounts and tax settings rather than re-price the sale.
                        for (const [prefix, discounts] of [["phases[0]", phase.discounts], ["phases[0][items][0]", item.discounts]] as const) {
                          for (const [i, discount] of (discounts ?? []).entries()) {
                            const id = typeof discount === "string" ? discount : (typeof discount.discount === "string" ? discount.discount : discount.discount?.id ?? discount.id);
                            if (id) params.set(`${prefix}[discounts][${i}][discount]`, id);
                          }
                        }
                        if (typeof phase.automatic_tax?.enabled === "boolean") {
                          params.set("phases[0][automatic_tax][enabled]", String(phase.automatic_tax.enabled));
                        }
                        await stripeFetch(`/subscription_schedules/${schedule.id}`, {
                          apiKey, method: "POST",
                          idempotencyKey: `fixedterm_configure_${subId}_${paymentCount}`,
                          body: params.toString(),
                        });
                        console.info(`[stripe-webhook] Fixed-term schedule set for ${subId} — ${paymentCount} payments`);
                      }
                    }
                  }
                } catch (scheduleErr) {
                  // Known fixed-term plans must retry rather than silently renew forever.
                  // The outer handler releases the event claim and Stripe retries delivery.
                  console.error("[stripe-webhook] subscription schedule configuration failed", scheduleErr);
                  if (fixedTerm) throw scheduleErr;
                }
              }
              break;
            }

            // ── Subscription created (new subscriber) ───────────────────────
            case "customer.subscription.created": {
              if (await isJfMembershipSubscription(supabase, obj)) {
                const member = await findJfMemberBySub(supabase, obj);
                if (member) await applyJfSubToMember(supabase, member, obj);
                await supabase.from("jf_billing_events").insert({
                  stripe_event_id: event.id, type: event.type,
                  customer_id: obj.customer ?? null, subscription_id: obj.id,
                  member_id: member?.id ?? null, payload: obj,
                }).then(() => {}, () => {});
                // Fire "subscription_purchased" SMS automations for new JF subs.
                if (member) {
                  try {
                    const { fireAutomationTrigger } = await import("@/lib/sms-trigger.server");
                    const origin = process.env.PUBLIC_APP_URL || process.env.SITE_URL || "";
                    const setupLink = member.setup_token && !member.user_id
                      ? `${origin}/member-setup?token=${member.setup_token}`
                      : `${origin}/auth`;
                    // SMS — atomically claim dedupe slot; on conflict skip.
                    const smsKey = `membership_onboarding:${member.id}:sms`;
                    const { data: smsClaimed, error: smsClaimErr } = await supabase
                      .from("notification_dedupe")
                      .insert({
                        key: smsKey,
                        channel: "sms",
                        member_id: member.id,
                        metadata: { trigger: "subscription_purchased" },
                      })
                      .select("key");
                    if (!smsClaimErr && smsClaimed && smsClaimed.length > 0) {
                      await fireAutomationTrigger(supabase, {
                        trigger: "subscription_purchased",
                        memberId: member.id,
                        vars: { setup_link: setupLink },
                      });
                    }
                    // Email — onboarding email (handles its own dedupe internally).
                    try {
                      const { sendMembershipOnboardingEmail } = await import("@/lib/membership-onboarding-email.server");
                      // Reload to capture trial_end_at / current_period_end stamped by applyJfSubToMember.
                      const { data: fresh } = await supabase
                        .from("app_members")
                        .select("id,email,full_name,setup_token,user_id,trial_end_at,current_period_end")
                        .eq("id", member.id).maybeSingle();
                      await sendMembershipOnboardingEmail(supabase, fresh ?? member, origin);
                    } catch (e) {
                      console.error("[stripe-webhook] onboarding email failed", e);
                    }
                  } catch (e) { console.error("[stripe-webhook] sms trigger failed", e); }
                }
                break;
              }
              const purchase = await resolvePurchase(supabase, obj, {
                stripe_subscription_id: obj.id,
                stripe_customer_id: obj.customer,
              });
              if (!purchase) {
                await flagUnlinked(supabase, event, obj, "New subscription could not be matched to a JF Effect sale.");
              }
              if (purchase) {
                await supabase.from("purchase_records").update({
                  payment_status: obj.status === "active" ? "Active Subscription"
                    : obj.status === "trialing" ? "Active Subscription"
                    : "Pending Payment",
                  stripe_subscription_id: obj.id,
                  stripe_customer_id: obj.customer ?? null,
                  service_status: obj.status === "active" || obj.status === "trialing" ? "Active" : purchase.service_status,
                  // Stamp term_end_date immediately so the admin dashboard
                  // shows the next billing date without waiting for the
                  // first customer.subscription.updated event.
                  ...(obj.current_period_end
                    ? { term_end_date: new Date(obj.current_period_end * 1000).toISOString().split("T")[0] }
                    : {}),
                  // Persist Stripe-derived billing state so downstream
                  // client/admin surfaces don't re-query Stripe.
                  stripe_subscription_status: obj.status ?? null,
                  cancel_at_period_end: !!obj.cancel_at_period_end,
                  // Stripe's next charge (the period sits on the item since API 2025-03-31; a renewal
                  // invoiced but not yet charged keeps today's date): subscriptionNextCharge.
                  next_billing_date: subscriptionNextCharge(obj, purchase.next_billing_date),
                  last_payment_update_source: "stripe_webhook",
                  last_payment_update_at: now,
                }).eq("id", purchase.id);

                await syncClientStripeCustomerId(supabase, obj.customer ?? null, purchase.client_id ?? null);

                if (obj.status === "active" || obj.status === "trialing") {
                  await provisionMemberFromPurchase(supabase, { ...purchase, stripe_customer_id: obj.customer ?? purchase.stripe_customer_id });
                }
              }
              break;
            }

            // ── Subscription updated (renewal, cancellation, past_due) ──────
            case "customer.subscription.updated": {
              // Events can arrive out of order (an older .updated after a newer one, or after
              // .deleted). Stripe's subscription as it is now is the truth, so every write below
              // uses it, never the event's snapshot; an ended subscription is left to .deleted.
              const obj = await currentSubscription(event.data?.object ?? {}, eventApiKey);
              if (obj.status === "canceled") {
                console.info("[stripe-webhook] subscription already ended; .deleted handles it", { sub: obj.id, eventId: event.id });
                break;
              }
              if (await isJfMembershipSubscription(supabase, obj)) {
                const member = await findJfMemberBySub(supabase, obj);
                if (member) await applyJfSubToMember(supabase, member, obj);
                await supabase.from("jf_billing_events").insert({
                  stripe_event_id: event.id, type: event.type,
                  customer_id: obj.customer ?? null, subscription_id: obj.id,
                  member_id: member?.id ?? null, payload: obj,
                }).then(() => {}, () => {});
                break;
              }
              const purchase = await resolvePurchase(supabase, obj, {
                stripe_subscription_id: obj.id,
                stripe_customer_id: obj.customer,
              });
              if (purchase) {
                // Cancelled is terminal — refuse to flip back to Active
                // from a stale .updated arriving after .deleted. The matched
                // row must also be tied to the SAME subscription id; a new
                // subscription gets a new purchase_records row.
                if (
                  isTerminalCancelled(purchase) &&
                  purchase.stripe_subscription_id === obj.id
                ) {
                  break;
                }
                // Map Stripe subscription status to app payment_status
                const statusMap: Record<string, string> = {
                  active: "Active Subscription",
                  trialing: "Active Subscription",
                  past_due: "Overdue",
                  unpaid: "Overdue",
                  canceled: "Cancelled",
                  incomplete: "Pending Payment",
                  incomplete_expired: "Failed",
                  paused: "Paused",
                };
                const newPaymentStatus = statusMap[obj.status] ?? purchase.payment_status;
                const newServiceStatus =
                  obj.status === "active" || obj.status === "trialing" ? "Active"
                  // Fix 2: cancel_at_period_end=true → keep access until subscription.deleted fires
                  : obj.status === "canceled" && !obj.cancel_at_period_end ? "Cancelled"
                  : purchase.service_status;

                await supabase.from("purchase_records").update({
                  payment_status: newPaymentStatus,
                  service_status: newServiceStatus,
                  // Update term_end_date from current_period_end if available
                  ...(obj.current_period_end
                    ? { term_end_date: new Date(obj.current_period_end * 1000).toISOString().split("T")[0] }
                    : {}),
                  stripe_subscription_status: obj.status ?? null,
                  cancel_at_period_end: !!obj.cancel_at_period_end,
                  // Stripe's next charge (the period sits on the item since API 2025-03-31; a renewal
                  // invoiced but not yet charged keeps today's date): subscriptionNextCharge.
                  next_billing_date: subscriptionNextCharge(obj, purchase.next_billing_date),
                  last_payment_update_source: "stripe_webhook",
                  last_payment_update_at: now,
                }).eq("id", purchase.id);

                await syncClientStripeCustomerId(supabase, obj.customer ?? null, purchase.client_id ?? null);

                if (obj.status === "active" || obj.status === "trialing") {
                  await provisionMemberFromPurchase(supabase, { ...purchase, stripe_customer_id: obj.customer ?? purchase.stripe_customer_id });
                } else if (obj.status === "canceled" || obj.status === "unpaid") {
                  await revokeMemberFromPurchase(supabase, purchase);
                }
              }
              // A plan change waiting on this subscription (an upgrade's charge went through, a
              // scheduled change kept or changed in Stripe, a plan set to end in the portal).
              {
                const { onPlanSubscriptionUpdated } = await import("@/lib/plans/plans.server");
                await onPlanSubscriptionUpdated(supabase, obj, eventMode);
              }
              break;
            }

            // ── Subscription deleted (hard cancel) ──────────────────────────
            case "customer.subscription.deleted": {
              if (await isJfMembershipSubscription(supabase, obj)) {
                const member = await findJfMemberBySub(supabase, obj);
                if (member) await applyJfSubToMember(supabase, member, { ...obj, status: "canceled" });
                await supabase.from("jf_billing_events").insert({
                  stripe_event_id: event.id, type: event.type,
                  customer_id: obj.customer ?? null, subscription_id: obj.id,
                  member_id: member?.id ?? null, payload: obj,
                }).then(() => {}, () => {});
                break;
              }
              const purchase = await resolvePurchase(supabase, obj, { stripe_subscription_id: obj.id });
              if (!purchase) {
                await flagUnlinked(supabase, event, obj, "Cancelled subscription could not be matched to a JF Effect sale.");
              }
              if (purchase) {
                // A set number of payments that has been paid in full ends because
                // it's done, not because it was cancelled.
                const { data: plan } = await supabase
                  .from("purchase_records")
                  .select("contract_value_cents, full_payable_amount, installment_amount, number_of_payments, amount_paid, amount_paid_cents, amount_tax_paid_cents")
                  .eq("id", purchase.id)
                  .maybeSingle();
                const paidPlan = plan ? resolveInstallmentPlan(plan) : null;
                const completed = !!paidPlan && paidPlan.amountPaid > 0 && paidPlan.amountRemaining <= 0;
                await supabase.from("purchase_records").update({
                  ...(completed
                    ? { payment_status: "Paid", is_recurring: false }
                    : { payment_status: "Cancelled", service_status: "Cancelled" }),
                  stripe_subscription_status: "canceled",
                  cancel_at_period_end: false,
                  next_billing_date: null,
                  last_payment_update_source: "stripe_webhook",
                  last_payment_update_at: now,
                }).eq("id", purchase.id);
                await revokeMemberFromPurchase(supabase, purchase);
              }
              // A plan's subscription is over: a scheduled move to free applies now; an end
              // nobody scheduled here ends the package and tells the coach (plans.server.ts).
              {
                const { onPlanSubscriptionDeleted } = await import("@/lib/plans/plans.server");
                await onPlanSubscriptionDeleted(supabase, obj, eventMode);
              }
              // Admin notification for subscription cancellation — best-effort
              try {
                const { data: clientRow } = purchase?.client_id
                  ? await supabase.from("clients").select("first_name,last_name,email").eq("id", purchase.client_id).maybeSingle()
                  : { data: null };
                const clientName = clientRow ? `${clientRow.first_name ?? ""} ${clientRow.last_name ?? ""}`.trim() : null;
                const clientEmail = clientRow?.email ?? null;
                await sendBillingAdminEmail(supabase, {
                  stripeEventId: event.id,
                  subject: `Subscription cancelled — ${clientName ?? clientEmail ?? "Client"} — ${purchase?.product_name ?? "Coaching"}`,
                  body: buildBillingEmailBody({
                    eventType: event.type,
                    clientName,
                    clientEmail,
                    productName: purchase?.product_name ?? null,
                    subscriptionStatus: "Cancelled",
                    stripeCustomerId: obj.customer ?? null,
                    eventId: event.id,
                    eventTime: event.created,
                  }),
                });
              } catch { /* best-effort */ }
              break;
            }

            // ── Trial ending soon (Stripe fires ~3 days before trial_end) ───
            case "customer.subscription.trial_will_end": {
              if (await isJfMembershipSubscription(supabase, obj)) {
                const member = await findJfMemberBySub(supabase, obj);
                if (member) {
                  await fireJfSms(member.id, "subscription_trial_ending", {
                    trial_end: obj.trial_end
                      ? new Date(obj.trial_end * 1000).toLocaleDateString()
                      : "",
                  });
                  await supabase.from("jf_billing_events").insert({
                    stripe_event_id: event.id, type: event.type,
                    customer_id: obj.customer ?? null, subscription_id: obj.id,
                    member_id: member.id, payload: obj,
                  }).then(() => {}, () => {});
                }
              }
              break;
            }

            // ── Invoice paid (subscription renewal) ─────────────────────────
            // `invoice.paid` and `invoice.payment_succeeded` fire for the same
            // settlement; dedupe by event.id already prevents double work.
            case "invoice.paid":
            case "invoice.payment_succeeded": {
              // Newer Stripe API versions nest these refs under `parent`/`payments`.
              const invSubId = invoiceSubscriptionId(obj);
              let invPiId = invoicePaymentIntentId(obj);
              let invChargeId = invoiceChargeId(obj);
              // Webhook invoices omit `payments`, so the PaymentIntent/charge are
              // missing; without them the ledger row can't be tied to the Stripe
              // charge. Resolve them (best-effort) for paid invoices.
              if ((obj.amount_paid ?? 0) > 0 && obj.id && (!invPiId || !invChargeId)) {
                const refs = await resolveInvoicePaymentRefs(obj.id, eventApiKey ?? undefined);
                invPiId ??= refs.paymentIntent;
                invChargeId ??= refs.charge;
              }
              let paidSubscription: any;
              if (invSubId) {
                let sub: any;
                try {
                  sub = await stripeFetch(`/subscriptions/${invSubId}`, { apiKey: eventApiKey ?? undefined });
                } catch (err: any) {
                  console.error("[stripe-webhook] subscription.lookup.failed", {
                    eventId: event?.id ?? null,
                    eventType: event?.type ?? null,
                    eventMode,
                    subscriptionId: invSubId,
                    keyAvailable: !!eventApiKey,
                    message: err?.message ?? String(err),
                  });
                  throw err;
                }
                paidSubscription = sub;
                if (await isJfMembershipSubscription(supabase, sub)) {
                  const member = await findJfMemberBySub(supabase, sub);
                  if (member) {
                    await applyJfSubToMember(supabase, member, sub);
                    await supabase.from("app_members").update({ last_invoice_status: "paid" }).eq("id", member.id);
                    // Fire payment-succeeded SMS only on actual paid renewals
                    // (skip the $0 trial-start invoice).
                    if ((obj.amount_paid ?? 0) > 0) {
                      try {
                        await recordStripePayment(supabase, member.id, {
                          stripeInvoiceId: obj.id,
                          stripePaymentId: invChargeId,
                          stripePaymentIntentId: invPiId,
                          stripeCustomerId: obj.customer ?? null,
                          stripeSubscriptionId: invSubId,
                          stripeMode: eventMode ?? null,
                          receiptUrl: obj.hosted_invoice_url ?? null,
                          amountCents: obj.amount_paid,
                          currency: obj.currency ?? "usd",
                          paidAt: new Date((obj.status_transitions?.paid_at ?? event.created) * 1000).toISOString(),
                        });
                      } catch (e: any) {
                        console.error("[stripe-webhook] member ledger record failed", { invoiceId: obj.id, message: e?.message });
                      }
                      await fireJfSms(member.id, "subscription_payment_succeeded", {
                        amount: obj.amount_paid ? `$${(obj.amount_paid / 100).toFixed(2)}` : "",
                      });
                    }
                  }
                  break;
                }
                // an upgrade's prorated charge was paid: the new plan applies (plans.server.ts)
                const { onPlanSubscriptionUpdated } = await import("@/lib/plans/plans.server");
                await onPlanSubscriptionUpdated(supabase, sub);
              }
              let purchase = await resolvePurchase(supabase, obj, {
                stripe_subscription_id: invSubId,
                stripe_customer_id: obj.customer,
                stripe_payment_intent_id: invPiId,
              });
              // Last-resort match: an active coaching purchase for the client
              // that owns this Stripe customer / billing email. Without this a
              // dashboard-created payment link (no metadata) never records a
              // transaction.
              if (!purchase) {
                const billingEmail = obj.customer_email ?? obj.customer_details?.email ?? null;
                let clientId: string | null = null;
                if (obj.customer) {
                  const { data: c } = await supabase
                    .from("clients").select("id").eq("stripe_customer_id", obj.customer).maybeSingle();
                  clientId = c?.id ?? null;
                }
                if (!clientId && billingEmail) {
                  const { data: c } = await supabase
                    .from("clients").select("id").ilike("email", billingEmail).maybeSingle();
                  clientId = c?.id ?? null;
                }
                if (clientId) {
                  const { data: pr } = await supabase
                    .from("purchase_records").select("*")
                    .eq("client_id", clientId)
                    // a one-time invoice never lands on a live subscription's sale
                    .in("payment_status", invSubId
                      ? ["Active Subscription", "Pending Payment", "Payment Link Sent", "Unpaid"]
                      : ["Pending Payment", "Payment Link Sent", "Unpaid"])
                    .order("purchased_at", { ascending: false })
                    .limit(1).maybeSingle();
                  purchase = pr ?? null;
                }
              }
              if (!purchase && (obj.amount_paid ?? 0) > 0) {
                await flagUnlinked(
                  supabase,
                  event,
                  obj,
                  "Paid invoice could not be matched to a JF Effect sale — no metadata, no stored subscription/payment-intent id, and no single open sale for this customer.",
                );
              }
              if (purchase) {
                const { saleHasEnded } = await import("@/lib/stripe-account-sync.server");
                // A sale that ended (cancelled, refunded, voided) keeps its state; the payment is
                // still recorded below. A one-time invoice is "Paid", never a subscription, and
                // never moves a next billing date.
                const endedSale = saleHasEnded(purchase);
                await supabase.from("purchase_records").update({
                  ...(endedSale
                    ? {}
                    : {
                        payment_status: invSubId ? "Active Subscription" : "Paid",
                        // Fix 3: reactivate service_status on successful renewal (handles Overdue recovery)
                        service_status: "Active",
                      }),
                  paid_at: now,
                  stripe_receipt_url: obj.hosted_invoice_url ?? purchase.stripe_receipt_url,
                  ...(invSubId ? { stripe_subscription_id: invSubId } : {}),
                  ...(obj.customer ? { stripe_customer_id: obj.customer } : {}),
                  // Roll next_billing_date forward from the invoice line period end (subscriptions only).
                  ...(invSubId && !endedSale && obj.lines?.data?.[0]?.period?.end
                    ? { next_billing_date: new Date(obj.lines.data[0].period.end * 1000).toISOString().split("T")[0] }
                    : {}),
                  last_payment_update_source: "stripe_webhook",
                  last_payment_update_at: now,
                }).eq("id", purchase.id);
                if (!endedSale) {
                  await provisionMemberFromPurchase(supabase, { ...purchase, stripe_customer_id: obj.customer ?? purchase.stripe_customer_id });
                }
                // A session package's auto-pay pays the client's packages in order: this
                // payment goes to the oldest one still owed (its own, then the pay-later
                // renewals after it), never onto a package that's already paid.
                const { planPaymentTarget, planStillOwed, carriedNote } = await import("@/lib/stripe-plan-payments.server");
                const payTo = invSubId ? await planPaymentTarget(supabase, purchase) : purchase;
                // Create payment_ledger row for subscription renewal (idempotent via invoice id)
                if ((obj.amount_paid ?? 0) > 0) {
                  const { error: ledgerErr } = await supabase.from("payment_ledger").upsert({
                    client_id: payTo.client_id,
                    purchase_id: payTo.id,
                    txn_type: "payment",
                    method: "stripe",
                    amount_minor: obj.amount_paid,
                    tax_minor: invoiceTaxMinor(obj),
                    currency: (obj.currency ?? "cad").toUpperCase(),
                    transaction_date: new Date(event.created * 1000).toISOString().slice(0, 10),
                    received_at: new Date(event.created * 1000).toISOString(),
                    external_reference: obj.id,
                    stripe_event_id: event.id,
                    stripe_payment_intent_id: invPiId,
                    stripe_charge_id: invChargeId,
                    stripe_invoice_id: obj.id,
                    stripe_customer_id: obj.customer ?? null,
                    stripe_subscription_id: invSubId,
                    stripe_mode: eventMode ?? null,
                    receipt_url: obj.hosted_invoice_url ?? null,
                    hosted_invoice_url: obj.hosted_invoice_url ?? null,
                    invoice_pdf_url: obj.invoice_pdf ?? null,
                    source: "stripe_subscription",
                    internal_note: `Stripe invoice.payment_succeeded — invoice ${obj.id}${carriedNote(purchase, payTo)}`,
                  }, { onConflict: "external_reference", ignoreDuplicates: true });
                  if (ledgerErr) {
                    console.error("[stripe-webhook] payment_ledger upsert failed (invoice)", {
                      invoiceId: obj.id, purchaseId: purchase.id, message: ledgerErr.message,
                    });
                  }
                }

                // ── Fixed-term safety net ────────────────────────────────
                // Payment links created directly in Stripe carry no
                // `payment_count` price metadata, so no Subscription Schedule
                // exists to end the plan. Once the contracted number of
                // installments has been paid, stop future billing.
                // A session package's auto-pay carries on while any package on its plan is
                // still owed (the pay-later renewals after it), and ends only once all are paid.
                const contractedPayments = Number(purchase.number_of_payments ?? 0);
                const stillOwed = invSubId ? await planStillOwed(supabase, purchase) : null;
                if (invSubId && (stillOwed === false || (stillOwed === null && contractedPayments > 0))) {
                  let done = stillOwed === false;
                  if (!done) {
                    const { count: paidCount } = await supabase
                      .from("payment_ledger")
                      .select("id", { count: "exact", head: true })
                      .eq("purchase_id", purchase.id)
                      .eq("txn_type", "payment")
                      .eq("voided", false);
                    done = (paidCount ?? 0) >= contractedPayments;
                  }
                  if (done) {
                    try {
                      await stripeFetch(`/subscriptions/${invSubId}`, {
                        apiKey: eventApiKey ?? undefined,
                        method: "POST",
                        body: "cancel_at_period_end=true",
                        idempotencyKey: stillOwed === false ? `plan_paid_end_${invSubId}_${obj.id}` : `fixedterm_end_${invSubId}_${contractedPayments}`,
                      });
                      await supabase.from("purchase_records").update({
                        cancel_at_period_end: true,
                        payment_status: "Paid",
                        last_payment_update_source: "stripe_webhook_fixed_term",
                        last_payment_update_at: now,
                      }).eq("id", purchase.id);
                      console.log(`[stripe-webhook] fixed-term complete — ${invSubId} set to end after ${contractedPayments} payments`);
                    } catch (e: any) {
                      console.error("[stripe-webhook] fixed-term cancel_at_period_end failed", e?.message);
                    }
                  }
                }
              } else {
                console.error("[stripe-webhook] invoice paid but no purchase matched", {
                  invoiceId: obj.id, customer: obj.customer ?? null, subscription: invSubId,
                });
              }

              // Admin billing notification — best-effort, never fails the webhook
              if ((obj.amount_paid ?? 0) > 0) {
                try {
                  const { data: clientRow } = purchase?.client_id
                    ? await supabase.from("clients").select("first_name,last_name,email").eq("id", purchase.client_id).maybeSingle()
                    : { data: null };
                  const clientName = clientRow ? `${clientRow.first_name ?? ""} ${clientRow.last_name ?? ""}`.trim() : (obj.customer_name ?? null);
                  const clientEmail = clientRow?.email ?? obj.customer_email ?? null;
                  await sendBillingAdminEmail(supabase, {
                    stripeEventId: event.id,
                    subject: `Payment received — ${clientName ?? clientEmail ?? "Client"} — ${purchase?.product_name ?? "Coaching"}`,
                    body: buildBillingEmailBody({
                      eventType: event.type,
                      clientName,
                      clientEmail,
                      productName: purchase?.product_name ?? null,
                      amountPaid: obj.amount_paid,
                      taxAmount: obj.tax ?? null,
                      currency: obj.currency,
                      subscriptionStatus: "Active",
                      invoiceStatus: obj.status,
                      nextRenewalAt: obj.lines?.data?.[0]?.period?.end ?? null,
                      stripeInvoiceUrl: obj.hosted_invoice_url ?? null,
                      stripeCustomerId: obj.customer ?? null,
                      eventId: event.id,
                      eventTime: event.created,
                    }),
                  });
                } catch { /* best-effort */ }
              }
              // Admin billing notification — best-effort, never fails the webhook
              if ((obj.amount_paid ?? 0) > 0) {
                try {
                  const { data: clientRow } = purchase?.client_id
                    ? await supabase.from("clients").select("first_name,last_name,email").eq("id", purchase.client_id).maybeSingle()
                    : { data: null };
                  const clientName = clientRow ? `${clientRow.first_name ?? ""} ${clientRow.last_name ?? ""}`.trim() : (obj.customer_name ?? null);
                  const clientEmail = clientRow?.email ?? obj.customer_email ?? null;
                  await sendBillingAdminEmail(supabase, {
                    stripeEventId: event.id,
                    subject: `Payment received — ${clientName ?? clientEmail ?? "Client"} — ${purchase?.product_name ?? "Coaching"}`,
                    body: buildBillingEmailBody({
                      eventType: event.type,
                      clientName,
                      clientEmail,
                      productName: purchase?.product_name ?? null,
                      amountPaid: obj.amount_paid,
                      taxAmount: obj.tax ?? null,
                      currency: obj.currency,
                      subscriptionStatus: "Active",
                      invoiceStatus: obj.status,
                      nextRenewalAt: obj.lines?.data?.[0]?.period?.end ?? null,
                      stripeInvoiceUrl: obj.hosted_invoice_url ?? null,
                      stripeCustomerId: obj.customer ?? null,
                      eventId: event.id,
                      eventTime: event.created,
                    }),
                  });
                } catch { /* best-effort */ }
              }
              if (paidSubscription) {
                const { reconcilePaidPlanInvoice } = await import("@/lib/plans/scheduled-plan.server");
                await reconcilePaidPlanInvoice(supabase, paidSubscription, eventMode);
              }
              break;
            }
            // ── Invoice failed (payment issue) ──────────────────────────────
            case "invoice.payment_failed": {
              const failedSubId = invoiceSubscriptionId(obj);
              if (failedSubId) {
                let sub: any;
                try {
                  sub = await stripeFetch(`/subscriptions/${failedSubId}`, { apiKey: eventApiKey ?? undefined });
                } catch (err: any) {
                  console.error("[stripe-webhook] subscription.lookup.failed", {
                    eventId: event?.id ?? null,
                    eventType: event?.type ?? null,
                    eventMode,
                    subscriptionId: failedSubId,
                    keyAvailable: !!eventApiKey,
                    message: err?.message ?? String(err),
                  });
                  throw err;
                }
                if (await isJfMembershipSubscription(supabase, sub)) {
                  const member = await findJfMemberBySub(supabase, sub);
                  if (member) {
                    await applyJfSubToMember(supabase, member, sub);
                    await supabase.from("app_members").update({ last_invoice_status: "failed" }).eq("id", member.id);
                    await fireJfSms(member.id, "subscription_payment_failed", {
                      amount: obj.amount_due ? `$${(obj.amount_due / 100).toFixed(2)}` : "",
                    });
                  }
                  break;
                }
              }
              // An upgrade's prorated charge that didn't go through: the plan just didn't change
              // (pending_if_incomplete), their subscription is fine, so the sale isn't overdue.
              {
                const { isPlanChangeInvoice } = await import("@/lib/plans/plans.server");
                if (await isPlanChangeInvoice(supabase, obj)) {
                  console.info("[stripe-webhook] plan change charge failed; plan unchanged", { invoice: obj.id });
                  break;
                }
              }
              // A retry may already have paid this invoice (events can arrive late): read it now,
              // and never mark a sale overdue for an invoice that's paid or void.
              if (await invoiceSettled(obj, eventApiKey)) {
                console.info("[stripe-webhook] failed invoice is already settled; nothing to mark", { invoice: obj.id, eventId: event.id });
                break;
              }
              const purchase = await resolvePurchase(supabase, obj, {
                stripe_subscription_id: failedSubId,
                stripe_customer_id: obj.customer,
              });
              if (purchase) {
                await supabase.from("purchase_records").update({
                  payment_status: "Overdue",
                  last_payment_update_source: "stripe_webhook",
                  last_payment_update_at: now,
                }).eq("id", purchase.id);
              }
              // Admin billing notification for payment failure — best-effort
              try {
                const { data: clientRow } = purchase?.client_id
                  ? await supabase.from("clients").select("first_name,last_name,email").eq("id", purchase.client_id).maybeSingle()
                  : { data: null };
                const clientName = clientRow ? `${clientRow.first_name ?? ""} ${clientRow.last_name ?? ""}`.trim() : (obj.customer_name ?? null);
                const clientEmail = clientRow?.email ?? obj.customer_email ?? null;
                await sendBillingAdminEmail(supabase, {
                  stripeEventId: event.id,
                  subject: `PAYMENT FAILED — ${clientName ?? clientEmail ?? "Client"} — Action required`,
                  body: buildBillingEmailBody({
                    eventType: event.type,
                    clientName,
                    clientEmail,
                    productName: purchase?.product_name ?? null,
                    amountDue: obj.amount_due,
                    taxAmount: obj.tax ?? null,
                    currency: obj.currency,
                    subscriptionStatus: "Past Due",
                    invoiceStatus: obj.status,
                    failureReason: obj.last_payment_error?.message ?? null,
                    nextRetryAt: obj.next_payment_attempt ?? null,
                    stripeInvoiceUrl: obj.hosted_invoice_url ?? null,
                    stripeCustomerId: obj.customer ?? null,
                    eventId: event.id,
                    eventTime: event.created,
                  }),
                });
              } catch { /* best-effort */ }
              break;
            }

            // ── One-time payment intent succeeded ───────────────────────────
            case "payment_intent.succeeded": {
              // A credit pack's payment: its checkout session adds the credits.
              if (isAiCreditsObject(obj)) break;
              const purchase = await resolvePurchase(supabase, obj, { stripe_payment_intent_id: obj.id });
              if (purchase) {
                const charge =
                  typeof obj.latest_charge === "object" ? obj.latest_charge
                  : obj.charges?.data?.[0] ?? null;
                const chargeId =
                  typeof obj.latest_charge === "string" ? obj.latest_charge
                  : charge?.id ?? null;
                const receiptUrl = charge?.receipt_url ?? purchase.stripe_receipt_url ?? null;
                await supabase.from("purchase_records").update({
                  payment_status: "Paid",
                  service_status: "Active",
                  paid_at: now,
                  amount_paid: obj.amount_received ? obj.amount_received / 100 : purchase.amount_paid,
                  stripe_payment_intent_id: obj.id,
                  ...(obj.customer ? { stripe_customer_id: obj.customer } : {}),
                  stripe_receipt_url: receiptUrl,
                  last_payment_update_source: "stripe_webhook",
                  last_payment_update_at: now,
                }).eq("id", purchase.id);

                // Some payment methods complete Checkout before funds actually
                // settle. In that flow checkout.session.completed may not write
                // a ledger row, so PaymentIntent success must be able to do it.
                // Dedupe by any existing PI/charge before inserting.
                const { data: existingLedger } = await supabase
                  .from("payment_ledger")
                  .select("id")
                  .or([
                    `stripe_payment_intent_id.eq.${obj.id}`,
                    chargeId ? `stripe_charge_id.eq.${chargeId}` : null,
                  ].filter(Boolean).join(","))
                  .limit(1);
                if (!(existingLedger ?? []).length && (obj.amount_received ?? 0) > 0) {
                  const occurredAt = new Date((obj.created ?? event.created) * 1000).toISOString();
                  const { error: ledgerErr } = await supabase.from("payment_ledger").insert({
                    client_id: purchase.client_id,
                    purchase_id: purchase.id,
                    txn_type: "payment",
                    method: "stripe",
                    amount_minor: obj.amount_received,
                    tax_minor: 0,
                    currency: (obj.currency ?? "cad").toUpperCase(),
                    transaction_date: occurredAt.slice(0, 10),
                    received_at: occurredAt,
                    external_reference: obj.id,
                    stripe_event_id: event.id,
                    stripe_payment_intent_id: obj.id,
                    stripe_charge_id: chargeId,
                    stripe_customer_id: typeof obj.customer === "string" ? obj.customer : null,
                    stripe_mode: eventMode,
                    receipt_url: receiptUrl,
                    source: "stripe_payment_intent",
                    internal_note: `Stripe payment_intent.succeeded — ${obj.id}`,
                  });
                  if (ledgerErr) {
                    console.error("[stripe-webhook] payment_ledger insert failed (payment intent)", {
                      paymentIntentId: obj.id, purchaseId: purchase.id, message: ledgerErr.message,
                    });
                  }
                }

                await syncClientStripeCustomerId(
                  supabase,
                  typeof obj.customer === "string" ? obj.customer : null,
                  purchase.client_id ?? null,
                );
                await provisionMemberFromPurchase(supabase, purchase);
              } else {
                await flagUnlinked(
                  supabase,
                  event,
                  obj,
                  "Successful PaymentIntent could not be matched to a JF Effect sale.",
                );
              }
              break;
            }

            // ── Payment intent failed ────────────────────────────────────────
            // Delayed-settlement checkout failure (ACH return, etc.)
            case "checkout.session.async_payment_failed": {
              if (isAiCreditsObject(obj)) break;
              const purchase = await resolvePurchase(supabase, obj, {
                stripe_checkout_session_id: obj.id,
                stripe_customer_id: obj.customer ?? undefined,
              });
              if (purchase) {
                await supabase.from("purchase_records").update({
                  payment_status: "Failed",
                  last_payment_update_source: "stripe_webhook",
                  last_payment_update_at: now,
                }).eq("id", purchase.id);
              }
              break;
            }

            case "payment_intent.payment_failed": {
              if (isAiCreditsObject(obj)) break;
              const purchase = await resolvePurchase(supabase, obj, { stripe_payment_intent_id: obj.id });
              if (purchase) {
                await supabase.from("purchase_records").update({
                  payment_status: "Failed",
                  last_payment_update_source: "stripe_webhook",
                  last_payment_update_at: now,
                }).eq("id", purchase.id);
              }
              break;
            }

            // ── Refund ───────────────────────────────────────────────────────
            case "charge.refunded": {
              // A refunded credit pack takes back the credits it paid for that are still unused.
              if (await reverseCreditsForCharge(obj)) break;
              const purchase = await resolvePurchase(supabase, obj, { stripe_payment_intent_id: obj.payment_intent });
              if (purchase) {
                const endsSale = refundEndsSale(obj, purchase);
                if (endsSale) {
                  await supabase.from("purchase_records").update({
                    payment_status: "Refunded",
                    // A one-time purchase refunded in full: access ends with it.
                    service_status: "Cancelled",
                    last_payment_update_source: "stripe_webhook",
                    last_payment_update_at: now,
                  }).eq("id", purchase.id);
                } else {
                  console.info("[stripe-webhook] refund recorded; the sale stays as it is", {
                    charge: obj.id, purchaseId: purchase.id, amount: obj.amount, refunded: obj.amount_refunded,
                  });
                }

                // Persist each Stripe refund as its own transaction. A charge
                // can emit charge.refunded more than once as partial refunds
                // accumulate, so the refund id — not the event id — is the
                // stable idempotency key.
                const refunds = obj.refunds?.data ?? [];
                const { data: originalRows } = await supabase
                  .from("payment_ledger")
                  .select("id")
                  .eq("stripe_charge_id", obj.id)
                  .eq("voided", false)
                  .order("received_at", { ascending: false })
                  .limit(1);
                const reversalOf = originalRows?.[0]?.id ?? null;
                for (const refund of refunds) {
                  if (!(refund?.amount > 0) || !refund?.id) continue;
                  const occurredAt = new Date((refund.created ?? event.created) * 1000).toISOString();
                  const { error: ledgerErr } = await supabase.from("payment_ledger").upsert({
                    client_id: purchase.client_id,
                    purchase_id: purchase.id,
                    txn_type: "refund",
                    method: "stripe",
                    amount_minor: refund.amount,
                    tax_minor: 0,
                    currency: (refund.currency ?? obj.currency ?? "cad").toUpperCase(),
                    transaction_date: occurredAt.slice(0, 10),
                    received_at: occurredAt,
                    external_reference: refund.id,
                    reversal_of: reversalOf,
                    stripe_event_id: event.id,
                    stripe_payment_intent_id: obj.payment_intent ?? null,
                    stripe_charge_id: obj.id,
                    stripe_customer_id: typeof obj.customer === "string" ? obj.customer : null,
                    stripe_mode: eventMode,
                    source: "stripe_refund",
                    internal_note: `Stripe refund ${refund.id} on charge ${obj.id}`,
                  }, { onConflict: "external_reference", ignoreDuplicates: true });
                  if (ledgerErr) {
                    console.error("[stripe-webhook] payment_ledger upsert failed (refund)", {
                      refundId: refund.id, purchaseId: purchase.id, message: ledgerErr.message,
                    });
                  }
                }
                if (endsSale) await revokeMemberFromPurchase(supabase, purchase);
              } else {
                await flagUnlinked(
                  supabase,
                  event,
                  obj,
                  "Refunded charge could not be matched to a JF Effect sale.",
                );
              }
              break;
            }

            default:
              break;
          }
        } catch (e: any) {
          console.error("[stripe-webhook] error", e?.message ?? e);
          // The event id was claimed above before handling. A failure must give
          // the claim back, or Stripe's retry is read as a duplicate and the
          // event is lost for good. Every handler dedupes its own writes
          // (ledger by external_reference, credits by session), so the retry
          // is safe to run again.
          if (event?.id) {
            const { error: releaseErr } = await supabase
              .from("processed_stripe_events")
              .delete()
              .eq("event_id", event.id);
            if (releaseErr) console.error("[stripe-webhook] could not release the dedupe claim", releaseErr);
          }
          return new Response("Internal error", { status: 500 });
        }

        if (event?.id) {
          const { error: doneErr } = await supabase
            .from("processed_stripe_events")
            .update({ status: "done" } as any)
            .eq("event_id", event.id);
          if (doneErr) console.error("[stripe-webhook] could not mark the event done", doneErr);
        }
        return Response.json({ received: true });
      },
    },
  },
});
