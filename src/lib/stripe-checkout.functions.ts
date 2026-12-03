/**
 * stripe-checkout.functions.ts
 *
 * Server-side functions for:
 *   1. Creating Stripe Checkout Sessions (subscription or one-time payment)
 *   2. Creating Stripe Customer Portal sessions (for clients to self-manage billing)
 *
 * These use the same stripeFetch / requireSupabaseAuth patterns as the rest of the app.
 * No Stripe SDK is needed — we call the Stripe REST API directly via fetch.
 */
import { createServerFn } from "@tanstack/react-start";
import { stripeFirstPaymentParams, sanitizeSubscriptionParams } from "@/lib/billing-schedule";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  assertFirst50Assignment,
  assertFirst50CanonicalStripeSnapshot,
} from "@/lib/first50-policy";
import { AGREEMENT_CHECKOUT_PARAMS } from "@/lib/coaching-agreement/checkout-notice";
import { customerIdempotencyKey } from "@/lib/stripe-idempotency";

const STRIPE_API = "https://api.stripe.com/v1";

function getStripeKey(): string {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("Stripe is not configured. Add STRIPE_SECRET_KEY in project secrets.");
  return key;
}

function formEncode(params: Record<string, string | number | boolean | undefined | null>): string {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    usp.append(k, String(v));
  }
  return usp.toString();
}

async function stripeFetch(path: string, init: { method?: string; body?: string; idempotencyKey?: string } = {}): Promise<any> {
  const res = await fetch(`${STRIPE_API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${getStripeKey()}`,
      "Content-Type": "application/x-www-form-urlencoded",
      ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
    },
    body: init.body,
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json?.error?.message || `Stripe error (${res.status})`;
    throw new Error(msg);
  }
  return json;
}

/**
 * Verify a Stripe Price ID exists in the connected Stripe account/mode.
 * Throws a clear, user-facing error if not.
 */
async function assertPriceBelongsToAccount(priceId: string): Promise<void> {
  const res = await fetch(`${STRIPE_API}/prices/${encodeURIComponent(priceId)}`, {
    headers: { Authorization: `Bearer ${getStripeKey()}` },
  });
  if (res.ok) return;
  if (res.status === 404) {
    throw new Error(
      "This Stripe Price ID does not exist in the connected Stripe account. Check that the API keys and Price ID are from the same Stripe account and same mode: test or live.",
    );
  }
  const json: any = await res.json().catch(() => ({}));
  throw new Error(json?.error?.message || `Stripe error verifying price (${res.status})`);
}

/**
 * Reads the immutable Stripe Price and expanded Product for the selected
 * checkout line. Used only when FIRST50 is intentionally selected, before any
 * Stripe customer/session side effect can occur.
 */
async function assertFirst50CanonicalStripePrice(
  expectedProductId: string | null,
  expectedPriceId: string | null,
): Promise<void> {
  if (!expectedProductId || !expectedPriceId) {
    throw new Error("Canonical Online Coaching Stripe synchronization is required.");
  }
  const price = await stripeFetch(
    `/prices/${encodeURIComponent(expectedPriceId)}?expand[]=product`,
  );
  const stripeProduct = typeof price?.product === "object" ? price.product : null;
  assertFirst50CanonicalStripeSnapshot({
    expected_product_id: expectedProductId,
    expected_price_id: expectedPriceId,
    stripe_product_id: stripeProduct?.id ?? (typeof price?.product === "string" ? price.product : null),
    stripe_product_name: stripeProduct?.name ?? null,
    stripe_product_active: stripeProduct?.active ?? null,
    stripe_price_id: price?.id ?? null,
    stripe_price_active: price?.active ?? null,
    currency: price?.currency ?? null,
    unit_amount: typeof price?.unit_amount === "number" ? price.unit_amount : null,
    recurring_interval: price?.recurring?.interval ?? null,
    recurring_interval_count:
      typeof price?.recurring?.interval_count === "number"
        ? price.recurring.interval_count
        : null,
  });
}

// ─── Create Checkout Session ──────────────────────────────────────────────────

const CreateCheckoutInput = z.object({
  /** ID of the coaching_products row */
  productId: z.string().uuid(),
  /** Absolute origin URL so success/cancel URLs work in any environment */
  origin: z.string().url(),
});

export const createCheckoutSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CreateCheckoutInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;

    // 1. Fetch the coaching product
    const { data: product, error: pErr } = await supabase
      .from("coaching_products")
      .select("id, name, stripe_price_id, mode, price_cents, currency, payment_structure")
      .eq("id", data.productId)
      .single();
    if (pErr || !product) throw new Error("Product not found");
    if (!product.stripe_price_id) {
      throw new Error(
        `"${product.name}" has no Stripe Price ID. Open Admin → Stripe Payment Links, edit this product, and add a Stripe Price ID before clients can check out.`
      );
    }

    // 2. Look up the client record for this auth user
    const { data: client } = await supabase
      .from("clients")
      .select("id, full_name, email, stripe_customer_id")
      .eq("user_id", userId)
      .maybeSingle();

    // 3. Determine or create Stripe Customer
    let stripeCustomerId: string | null = client?.stripe_customer_id ?? null;

    if (!stripeCustomerId && client?.email) {
      // Search for existing Stripe customer by email first
      const existing = await stripeFetch(
        `/customers/search?query=${encodeURIComponent(`email:"${client.email}"`)}`,
      );
      if (existing?.data?.[0]?.id) {
        stripeCustomerId = existing.data[0].id;
      } else {
        // Create a new Stripe customer
        const customerBody = formEncode({
          email: client.email,
          name: client.full_name ?? undefined,
          "metadata[client_id]": client.id,
          "metadata[user_id]": userId,
        });
        const newCustomer = await stripeFetch("/customers", {
          method: "POST",
          body: customerBody,
          // a double tap (or two tabs) makes one customer, never two
          idempotencyKey: customerIdempotencyKey("client", client.id, customerBody),
        });
        stripeCustomerId = newCustomer.id;
      }
      // Persist stripe_customer_id on the clients row
      if (stripeCustomerId && client?.id) {
        await supabase
          .from("clients")
          .update({ stripe_customer_id: stripeCustomerId })
          .eq("id", client.id);
      }
    }

    // 4. Determine checkout mode
    // coaching_products.mode is 'auto' (legacy) or 'payment' or 'subscription'
    // We also infer from payment_structure if mode is 'auto'
    const isSubscription =
      product.mode === "subscription" ||
      (product.mode === "auto" &&
        !!product.payment_structure &&
        /monthly|weekly|bi-weekly|quarterly|annual|recurring/i.test(product.payment_structure));
    const checkoutMode = isSubscription ? "subscription" : "payment";

    // 5. Build Checkout Session params
    const sessionParams: Record<string, string> = {
      "line_items[0][price]": product.stripe_price_id,
      "line_items[0][quantity]": "1",
      mode: checkoutMode,
      success_url: `${data.origin}/portal/purchases?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${data.origin}/portal/purchases`,
      allow_promotion_codes: "true",
      // Stripe Tax: calculate GST/HST automatically from billing address
      "automatic_tax[enabled]": "true",
      // Require billing address so Stripe Tax can determine the correct rate
      billing_address_collection: "required",
      // The in-app Coaching Agreement covers every purchase; point at it here.
      ...AGREEMENT_CHECKOUT_PARAMS,
    };

    // Enable invoice creation for one-time payments so customers receive a tax receipt
    if (checkoutMode === "payment") {
      sessionParams["invoice_creation[enabled]"] = "true";
    }

    if (stripeCustomerId) {
      sessionParams["customer"] = stripeCustomerId;
      // Auto-update customer address from checkout so future sessions use it
      sessionParams["customer_update[address]"] = "auto";
    } else if (client?.email) {
      sessionParams["customer_email"] = client.email;
    }

    // Embed metadata so the webhook can match back to the client
    sessionParams["metadata[client_id]"] = client?.id ?? "";
    sessionParams["metadata[user_id]"] = userId;
    sessionParams["metadata[product_id]"] = data.productId;

    // Validate price belongs to the connected Stripe account/mode
    await assertPriceBelongsToAccount(product.stripe_price_id);

    // 6. Create the Checkout Session
    const session = await stripeFetch("/checkout/sessions", {
      method: "POST",
      body: formEncode(sanitizeSubscriptionParams(sessionParams)),
    });

    return { url: session.url as string, sessionId: session.id as string };
  });

// ─── Create Customer Portal Session ──────────────────────────────────────────

const CreatePortalInput = z.object({
  /** Absolute origin URL for the return_url */
  origin: z.string().url(),
  /** Where Stripe sends them back (an app page; defaults to Your plan). */
  returnPath: z.string().regex(/^\/portal\/[a-z0-9/_-]*$/i).max(80).optional(),
});

/**
 * Stripe's billing page for the signed-in client: their card, billing details,
 * invoices and receipts. Opened with the app's own portal configuration
 * (billing-portal.ts), so plans are never changed or cancelled there.
 */
export const createCustomerPortalSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CreatePortalInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;

    const { data: client } = await supabase
      .from("clients")
      .select("id, stripe_customer_id")
      .eq("user_id", userId)
      .maybeSingle();

    // The customer on their newest Stripe sale (with its mode), else the one on their profile.
    let stripeCustomerId: string | null = null;
    let mode: "test" | "live" | null = null;
    if (client?.id) {
      const { data: pr } = await supabase
        .from("purchase_records")
        .select("stripe_customer_id, stripe_mode")
        .eq("client_id", client.id)
        .not("stripe_customer_id", "is", null)
        .order("purchased_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      stripeCustomerId = pr?.stripe_customer_id ?? null;
      mode = pr?.stripe_mode === "test" ? "test" : pr?.stripe_mode === "live" ? "live" : null;
    }
    stripeCustomerId = stripeCustomerId ?? client?.stripe_customer_id ?? null;

    if (!stripeCustomerId) {
      throw new Error(
        "No Stripe billing account found. You need to complete a purchase first before managing billing."
      );
    }

    const { getStripeKeyForMode, detectStripeKeyMode, stripeFetch: stripeFetchFor } = await import("@/lib/stripe.server");
    const useMode = mode ?? detectStripeKeyMode(process.env.STRIPE_SECRET_KEY) ?? "live";
    const apiKey = getStripeKeyForMode(useMode);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { portalConfigId } = await import("@/lib/plans/billing-portal.server");
    const configuration = await portalConfigId(supabaseAdmin as any, useMode).catch(() => null);

    const origin = data.origin.replace(/\/+$/, "");
    const portalSession = await stripeFetchFor("/billing_portal/sessions", {
      method: "POST",
      apiKey: apiKey ?? undefined,
      body: formEncode({
        customer: stripeCustomerId,
        return_url: `${origin}${data.returnPath ?? "/portal/plan"}`,
        ...(configuration ? { configuration } : {}),
      }),
    });

    return { url: portalSession.url as string };
  });

// ─── Create Checkout Session for an Admin-Assigned Purchase ──────────────────

const CreateAssignmentCheckoutInput = z.object({
  purchaseRecordId: z.string().uuid(),
  /** Existing admin-selected discount record; browser-entered code strings are never trusted. */
  discountCodeId: z.string().uuid().nullable().optional(),
  origin: z.string().url(),
});

/**
 * Generates a client-specific Stripe Checkout Session tied to an existing
 * purchase_records row. Stamps metadata[purchase_record_id] so the webhook
 * can match the exact assignment without fuzzy lookups.
 *
 * Saves stripe_payment_link + stripe_checkout_session_id back onto the row.
 */
export const createCheckoutSessionForAssignment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CreateAssignmentCheckoutInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;

    // Admin / coach gate
    const { data: roleRows } = await supabase
      .from("user_roles").select("role").eq("user_id", userId);
    const roles = (roleRows ?? []).map((r: any) => r.role);
    if (!roles.includes("admin") && !roles.includes("coach")) {
      throw new Error("Only admins or coaches can generate assignment checkout links.");
    }

    return createAssignmentCheckout(supabase, userId, data);
  });

/**
 * Core of the assignment checkout: loads the purchase, validates the price and
 * any selected discount, creates the Stripe Checkout Session and persists the
 * session id + URL on the purchase row.
 *
 * Callers are responsible for authorisation. The admin/coach server function
 * above gates on role; the public /pay/<token> link calls this with the
 * service-role client to mint a fresh session once the previous one expired,
 * which is what keeps a shared payment link alive until it is paid.
 */
export async function createAssignmentCheckout(
  supabase: any,
  userId: string | null,
  data: z.infer<typeof CreateAssignmentCheckoutInput>,
  opts: {
    updateSource?: string;
    /** Where Stripe sends them back (plan changes land on Manage plan, not My Purchases). */
    successUrl?: string;
    cancelUrl?: string;
    /** Extra metadata on the session AND the subscription (e.g. plan_change_id). */
    metadata?: Record<string, string>;
    /** The Coaching Agreement notice above Pay (default on; off for a membership). */
    agreementNotice?: boolean;
  } = {},
) {
  // Load the purchase record
  const { data: purchase, error: pErr } = await supabase
    .from("purchase_records")
    .select(
      "id, client_id, offer_id, stripe_price_id, stripe_product_id, payment_structure, full_payable_amount, currency, offer_name, first_payment_date, offer_snapshot",
    )
    .eq("id", data.purchaseRecordId)
    .single();
  if (pErr || !purchase) throw new Error("Purchase record not found");
  if (purchase.offer_snapshot?.source === "session_package_sale" && purchase.offer_snapshot?.channel !== "stripe") throw new Error("This package uses manual payment. Record money received in Billing.");

  // Resolve price id + checkout mode (snapshot row may not include them)
  let priceId: string | null = purchase.stripe_price_id ?? null;
  let productMode: string | null = null;
  let paymentStructure: string | null = purchase.payment_structure ?? null;
  let product: any = null;
  if (purchase.offer_id) {
    const { data: prod } = await supabase
      .from("coaching_products")
      .select("id, name, stripe_product_id, stripe_price_id, mode, payment_structure, price_cents, currency")
      .eq("id", purchase.offer_id)
      .maybeSingle();
    product = prod;
    if (prod) {
      priceId = priceId || prod.stripe_price_id;
      productMode = prod.mode ?? null;
      paymentStructure = paymentStructure || prod.payment_structure;
    }
  }
  if (!priceId) {
    throw new Error(
      `"${purchase.offer_name}" has no Stripe Price ID. Open Admin → Stripe Payment Links, edit this product, and add a Stripe Price ID before generating a checkout link.`,
    );
  }

  // FIRST50 can only be attached by a coach/admin through this existing
  // assignment flow. Validate a server-read discount record before any
  // Stripe customer/session write, then attach exactly one per-mode coupon.
  let appliedDiscount: { id: string; publicCode: string; promotionCodeId: string } | null = null;
  if (data.discountCodeId) {
    const { data: discount, error: discountError } = await supabase
      .from("discount_codes")
      .select("id, public_code, category, discount_type, discount_value, subscription_duration, status, eligible_product_ids, applies_to_all_products, pairing_allowed, stripe_test_mode_synced, stripe_live_mode_synced, stripe_test_promotion_code_id, stripe_live_promotion_code_id")
      .eq("id", data.discountCodeId)
      .single();
    if (discountError || !discount) throw new Error("Selected discount code was not found.");

    const stripeMode = getStripeKey().includes("_test_") ? "test" : "live";
    if (!product?.id || !product.stripe_product_id || !product.stripe_price_id) {
      throw new Error("Canonical Online Coaching Stripe synchronization is required. Checkout was not created.");
    }
    if (purchase.stripe_price_id && purchase.stripe_price_id !== product.stripe_price_id) {
      throw new Error("Purchase record Stripe Price does not match canonical Online Coaching. Checkout was not created.");
    }
    if (priceId !== product.stripe_price_id) {
      throw new Error("Canonical Online Coaching Stripe Price is required. Checkout was not created.");
    }
    assertFirst50Assignment(discount, {
      offer_id: product.id,
      currency: product.currency ?? null,
      price_cents: product.price_cents ?? null,
      payment_structure: paymentStructure,
    });
    const promotionCodeId =
      stripeMode === "test"
        ? discount.stripe_test_promotion_code_id
        : discount.stripe_live_promotion_code_id;
    const modeSynced =
      stripeMode === "test" ? discount.stripe_test_mode_synced : discount.stripe_live_mode_synced;
    if (!modeSynced || !promotionCodeId) {
      throw new Error("FIRST50 is not synchronized for the current Stripe mode. Checkout was not created.");
    }
    await assertFirst50CanonicalStripePrice(product.stripe_product_id, product.stripe_price_id);
    appliedDiscount = { id: discount.id, publicCode: discount.public_code, promotionCodeId };
  }

  // Load client
  const { data: client, error: cErr } = await supabase
    .from("clients")
    .select("id, full_name, email, stripe_customer_id")
    .eq("id", purchase.client_id)
    .single();
  if (cErr || !client) throw new Error("Client not found");

  // Resolve / create Stripe customer
  let stripeCustomerId: string | null = client.stripe_customer_id ?? null;
  if (!stripeCustomerId && client.email) {
    const existing = await stripeFetch(
      `/customers/search?query=${encodeURIComponent(`email:"${client.email}"`)}`,
    );
    if (existing?.data?.[0]?.id) {
      stripeCustomerId = existing.data[0].id;
    } else {
      const customerBody = formEncode({
        email: client.email,
        name: client.full_name ?? undefined,
        "metadata[client_id]": client.id,
      });
      const newCustomer = await stripeFetch("/customers", {
        method: "POST",
        body: customerBody,
        idempotencyKey: customerIdempotencyKey("client", client.id, customerBody),
      });
      stripeCustomerId = newCustomer.id;
    }
    if (stripeCustomerId) {
      await supabase
        .from("clients")
        .update({ stripe_customer_id: stripeCustomerId })
        .eq("id", client.id);
    }
  }

  const isSubscription =
    productMode === "subscription" ||
    ((productMode === "auto" || !productMode) &&
      !!paymentStructure &&
      /monthly|weekly|bi-weekly|quarterly|annual|recurring/i.test(paymentStructure));
  const checkoutMode = isSubscription ? "subscription" : "payment";

  const sessionParams: Record<string, string> = {
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": "1",
    mode: checkoutMode,
    success_url: opts.successUrl ?? `${data.origin}/portal/purchases?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: opts.cancelUrl ?? `${data.origin}/portal/purchases`,
    ...(appliedDiscount
      ? {
          "discounts[0][promotion_code]": appliedDiscount.promotionCodeId,
          "metadata[applied_code_id]": appliedDiscount.id,
          "metadata[applied_code]": appliedDiscount.publicCode,
          "subscription_data[metadata][applied_code_id]": appliedDiscount.id,
          "subscription_data[metadata][applied_code]": appliedDiscount.publicCode,
        }
      : { allow_promotion_codes: "true" }),
    "metadata[purchase_record_id]": purchase.id,
    "metadata[client_id]": client.id,
    "metadata[offer_id]": purchase.offer_id ?? "",
    "metadata[assigned_by]": userId ?? "",
    // Mapping metadata — lets the webhook and the Stripe backfill resolve
    // this payment back to the exact app record without fuzzy matching.
    // Deliberately excludes health data and coaching notes.
    "metadata[product_id]": purchase.offer_id ?? "",
    "metadata[payment_request_id]": purchase.id,
    "metadata[workspace]": "jfeffect",
    "metadata[environment]": priceId.startsWith("price_") && getStripeKey().includes("_test_") ? "test" : "live",
    // Stripe Tax: calculate GST/HST automatically from billing address
    "automatic_tax[enabled]": "true",
    // Require billing address so Stripe Tax can determine the correct rate
    billing_address_collection: "required",
    // The in-app Coaching Agreement covers every purchase; point at it here.
    ...AGREEMENT_CHECKOUT_PARAMS,
  };
  // A membership (a paid self-serve plan) isn't sold under the Coaching Agreement: plans.server.ts
  // passes agreementNotice: false for it, and only for it. Every coaching checkout keeps the notice.
  if (opts.agreementNotice === false) delete sessionParams["custom_text[submit][message]"];
  for (const [k, v] of Object.entries(opts.metadata ?? {})) sessionParams[`metadata[${k}]`] = v;
  // Link the client's auth user when one exists (never required).
  const { data: clientUser } = await supabase
    .from("clients").select("user_id").eq("id", client.id).maybeSingle();
  if (clientUser?.user_id) sessionParams["metadata[user_id]"] = clientUser.user_id;
  // Enable invoice creation for one-time payments so customers receive a tax receipt
  if (checkoutMode === "payment") {
    sessionParams["invoice_creation[enabled]"] = "true";
  }
  // Recurring: copy the mapping metadata onto the SUBSCRIPTION itself.
  // Without this, every future invoice / subscription event arrives with no
  // purchase_record_id and the webhook has to guess which sale it belongs to
  // (which breaks for repeat buyers). Stripe copies subscription metadata
  // onto its invoices, so renewals stay linked forever.
  if (checkoutMode === "subscription") {
    sessionParams["subscription_data[metadata][purchase_record_id]"] = purchase.id;
    sessionParams["subscription_data[metadata][client_id]"] = client.id;
    sessionParams["subscription_data[metadata][offer_id]"] = purchase.offer_id ?? "";
    sessionParams["subscription_data[metadata][workspace]"] = "jfeffect";
    for (const [k, v] of Object.entries(opts.metadata ?? {})) sessionParams[`subscription_data[metadata][${k}]`] = v;

    // Agreed future first payment: Stripe collects the payment method now and
    // charges NOTHING until this date (trial_end), then anchors every later
    // invoice to it. A bare future billing_cycle_anchor is deliberately NOT
    // used — it can bill a prorated amount immediately.
    Object.assign(
      sessionParams,
      stripeFirstPaymentParams((purchase as any).first_payment_date ?? null),
    );
  }
  if (stripeCustomerId) {
    sessionParams["customer"] = stripeCustomerId;
    // Auto-update customer address from checkout so future sessions use it
    sessionParams["customer_update[address]"] = "auto";
  } else if (client.email) {
    sessionParams["customer_email"] = client.email;
  }

  await assertPriceBelongsToAccount(priceId);

  const session = await stripeFetch("/checkout/sessions", {
    method: "POST",
    // Canonical guard: proration_behavior may only travel with a billing
    // cycle anchor, otherwise Stripe rejects the whole session.
    body: formEncode(sanitizeSubscriptionParams(sessionParams)),
  });

  const checkoutPatch = {
    stripe_payment_link: session.url,
    stripe_checkout_session_id: session.id,
    stripe_price_id: priceId,
    stripe_customer_id: stripeCustomerId ?? null,
    stripe_mode: getStripeKey().includes("_test_") ? "test" : "live",
    payment_status: "Pending Payment",
    last_payment_update_source: opts.updateSource ?? "admin_assignment",
    last_payment_update_at: new Date().toISOString(),
  };

  // A Stripe Checkout Session is not useful unless THIS purchase row keeps
  // the session id + URL. The old path ignored PostgREST update errors, so
  // Stripe could successfully create checkout while the app immediately
  // resolved the sale as "needsFreshCheckout" again. That is the exact
  // half-linked state that makes Copy/Share fail after Stripe succeeds.
  //
  // First use the authenticated admin/coach client. If the write is blocked
  // or returns no row, fall back to the server-only service client. This
  // function has already passed the admin/coach gate and loaded the exact
  // purchase before any Stripe side effect, so the fallback cannot target an
  // arbitrary client sale.
  let { data: linkedPurchase, error: linkError } = await supabase
    .from("purchase_records")
    .update(checkoutPatch)
    .eq("id", purchase.id)
    .select("id, stripe_checkout_session_id, stripe_payment_link")
    .maybeSingle();

  if (
    linkError ||
    !linkedPurchase ||
    linkedPurchase.stripe_checkout_session_id !== session.id ||
    linkedPurchase.stripe_payment_link !== session.url
  ) {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const adminResult = await supabaseAdmin
      .from("purchase_records")
      .update(checkoutPatch)
      .eq("id", purchase.id)
      .select("id, stripe_checkout_session_id, stripe_payment_link")
      .maybeSingle();

    linkedPurchase = adminResult.data;
    linkError = adminResult.error;
  }

  if (
    linkError ||
    !linkedPurchase ||
    linkedPurchase.stripe_checkout_session_id !== session.id ||
    linkedPurchase.stripe_payment_link !== session.url
  ) {
    // Do not leave a newly-created, untracked checkout live. Expiration is
    // best-effort; the original persistence error remains the useful error.
    try {
      await stripeFetch(`/checkout/sessions/${encodeURIComponent(session.id)}/expire`, {
        method: "POST",
      });
    } catch { /* best effort only */ }
    throw new Error(
      "Stripe created checkout, but the app could not save it to this sale. No payment link was shared. Retry once.",
    );
  }

  return { url: session.url as string, sessionId: session.id as string, mode: checkoutMode };
}

// ─── Admin Preview Checkout Session ──────────────────────────────────────────

const PreviewCheckoutInput = z.object({
  productId: z.string().uuid(),
  origin: z.string().url(),
});

/**
 * Generates a throwaway Stripe Checkout Session for a coaching product so an
 * admin/coach can preview the exact hosted page clients will see. No client
 * is attached; metadata marks the session as a preview so the webhook ignores it.
 */
export const createPreviewCheckoutSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => PreviewCheckoutInput.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;

    const { data: roleRows } = await supabase
      .from("user_roles").select("role").eq("user_id", userId);
    const roles = (roleRows ?? []).map((r: any) => r.role);
    if (!roles.includes("admin") && !roles.includes("coach")) {
      throw new Error("Only admins or coaches can preview checkout pages.");
    }

    const { data: product, error: pErr } = await supabase
      .from("coaching_products")
      .select("id, name, stripe_price_id, mode, payment_structure")
      .eq("id", data.productId)
      .single();
    if (pErr || !product) throw new Error("Product not found");
    if (!product.stripe_price_id) {
      throw new Error(
        `"${product.name}" has no Stripe Price ID. Add one before previewing checkout.`,
      );
    }

    const isSubscription =
      product.mode === "subscription" ||
      ((product.mode === "auto" || !product.mode) &&
        !!product.payment_structure &&
        /monthly|weekly|bi-weekly|quarterly|annual|recurring/i.test(product.payment_structure));
    const checkoutMode = isSubscription ? "subscription" : "payment";

    await assertPriceBelongsToAccount(product.stripe_price_id);

    const session = await stripeFetch("/checkout/sessions", {
      method: "POST",
      body: formEncode({
        "line_items[0][price]": product.stripe_price_id,
        "line_items[0][quantity]": "1",
        mode: checkoutMode,
        success_url: `${data.origin}/admin/payment-links?preview=success`,
        cancel_url: `${data.origin}/admin/payment-links?preview=cancel`,
        allow_promotion_codes: "true",
        "metadata[preview]": "true",
        "metadata[previewed_by]": userId,
        "metadata[product_id]": data.productId,
        // Stripe Tax: calculate GST/HST automatically from billing address
        "automatic_tax[enabled]": "true",
        // Require billing address so Stripe Tax can determine the correct rate
        billing_address_collection: "required",
      }),
    });

    return { url: session.url as string, sessionId: session.id as string, mode: checkoutMode };
  });
