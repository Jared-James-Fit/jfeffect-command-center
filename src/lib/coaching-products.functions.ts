import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { toStripeRecurring } from "@/lib/billing-frequency";
import { assertAdminView } from "@/lib/permissions.server";

const STRIPE_API = "https://api.stripe.com/v1";

function getStripeKey() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("Stripe is not configured. Add STRIPE_SECRET_KEY in project secrets.");
  return key;
}

function formEncode(params: Record<string, string | number | boolean | undefined | null>) {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    usp.append(k, String(v));
  }
  return usp.toString();
}

async function stripeFetch(
  path: string,
  init: { method?: string; body?: string; idempotencyKey?: string } = {},
) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${getStripeKey()}`,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  // Stripe idempotency: safe replays of the exact same POST return the
  // original response instead of creating a duplicate. Only meaningful on
  // mutating verbs; harmless on GET.
  if (init.idempotencyKey && (init.method ?? "GET").toUpperCase() !== "GET") {
    headers["Idempotency-Key"] = init.idempotencyKey;
  }
  const res = await fetch(`${STRIPE_API}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body,
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json?.error?.message || `Stripe error (${res.status})`;
    throw new Error(msg);
  }
  return json;
}

async function assertAdmin(supabase: any, userId: string) {
  const { data } = await supabase.from("user_roles").select("role").eq("user_id", userId);
  const roles = (data ?? []).map((r: any) => r.role);
  if (!roles.includes("admin")) throw new Error("Forbidden: admin only");
}

// Product-level assignment data must use the exact price or offer identity,
// not the Stripe product alone (one Stripe product can contain many prices).
export const listCoachingProductAssignments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { db } = await assertAdminView(context as any);
    const rows: any[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await db.from("purchase_records")
        .select("id, client_id, offer_id, stripe_price_id, status, service_status, payment_status, archived_at, assigned_at")
        .order("id").range(offset, offset + 499);
      if (error) throw new Error(error.message);
      rows.push(...(data ?? []));
      if ((data ?? []).length < 500) break;
    }
    // purchase_records.client_id has no foreign-key relationship to clients.
    // PostgREST cannot embed clients here; resolve the exact IDs separately.
    const ids = [...new Set<string>(rows.map(r => r.client_id).filter(Boolean))];
    const clients = new Map<string, any>();
    for (let offset = 0; offset < ids.length; offset += 200) {
      const { data, error } = await db.from("clients")
        .select("id,full_name,first_name,last_name,email")
        .in("id", ids.slice(offset, offset + 200));
      if (error) throw new Error(error.message);
      for (const client of data ?? []) {
        clients.set(client.id, {
          id: client.id,
          full_name: client.full_name?.trim() || [client.first_name, client.last_name].filter(Boolean).join(" ") || client.email || "Unnamed client",
          email: client.email,
        });
      }
    }
    return { rows: rows.map(row => ({ ...row, clients: clients.get(row.client_id) ?? null })) };
  });

export const listCoachingProducts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context as any;
    const { db: supabase } = await assertAdminView(context as any);
    const { data, error } = await supabase
      .from("coaching_products")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    // Sign image URLs (private bucket)
    const items = await Promise.all(
      (data ?? []).map(async (p: any) => {
        let signed: string | null = null;
        if (p.image_url) {
          const { data: s } = await supabase.storage
            .from("product-images")
            .createSignedUrl(p.image_url, 60 * 60);
          signed = s?.signedUrl ?? null;
        }
        return { ...p, image_signed_url: signed };
      })
    );
    return { items };
  });

const createSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional().nullable(),
  details: z.string().trim().max(10000).optional().nullable(),
  priceCents: z.number().int().min(0).max(100_000_00),
  currency: z.string().trim().min(3).max(3).default("cad"),
  imagePath: z.string().trim().max(500).optional().nullable(),
  productType: z.string().trim().max(80).optional().nullable(),
  paymentStructure: z.string().trim().max(80).optional().nullable(),
  termLength: z.number().int().min(0).max(10000).optional().nullable(),
  termUnit: z.string().trim().max(40).optional().nullable(),
  includedFeatures: z.array(z.string().trim().min(1).max(200)).max(40).optional().default([]),
  agreementRequired: z.boolean().optional().default(false),
  agreementTemplateId: z.string().uuid().optional().nullable(),
  agreementBeforeService: z.boolean().optional().default(false),
  status: z.enum(["Active", "Draft", "Archived"]).optional().default("Active"),
  notes: z.string().trim().max(4000).optional().nullable(),
  pastedPaymentLinkUrl: z.string().url().max(2000).optional().nullable(),
  generateStripeLink: z.boolean().optional().default(false),
  // Optional client-issued UUID so a retried Create Product submit does not
  // spawn duplicate Stripe products/prices/payment_links. The modal mints
  // one per open and reuses it across retries.
  idempotencyKey: z.string().uuid().optional().nullable(),
  // Stripe Checkout Session fields
  stripePriceId: z.string().trim().max(100).optional().nullable(),
  checkoutMode: z.enum(["payment", "subscription", "auto"]).optional().default("auto"),
  // Billing interval for subscription prices (used when auto-creating Stripe price)
  billingInterval: z.enum(["month", "year", "week", "day"]).optional().nullable(),
  // Canonical cadence (preferred). When present it wins over billingInterval
  // and maps through toStripeRecurring() — bi-weekly = week x 2.
  billingFrequency: z.enum(["weekly", "biweekly", "monthly", "yearly"]).optional().nullable(),
  paymentCount: z.number().int().min(1).max(120).optional().nullable(),
  // Access level (0-5) for display purposes
  accessLevel: z.number().int().min(0).max(5).optional().nullable(),
  isMemberFacing: z.boolean().optional(),
  memberTierLabel: z.string().trim().max(60).optional().nullable(),
  // Session entitlement — feeds purchase_records.sessions_purchased at sale
  // time, which the canonical grant trigger turns into session_ledger_events.
  sessionsIncluded: z.number().int().min(0).max(500).optional().nullable(),
  sessionFulfillment: z.enum(["first_payment", "per_installment", "manual"]).optional().nullable(),
  sessionLengthMinutes: z.number().int().min(0).max(600).optional().nullable(),
  sessionExpiryDays: z.number().int().min(0).max(3650).optional().nullable(),
  // One-off custom sale created from a client profile: kept out of the
  // reusable catalogue and out of the Add Sale product picker.
  isOneOff: z.boolean().optional().default(false),
  // Default coaching/service start rule for new sales. Purely an access
  // concept — it never changes when Stripe charges the client.
  serviceStartMode: z
    .enum(["immediate", "with_first_payment", "on_date", "admin_choice"])
    .optional()
    .nullable(),
  serviceStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

export const createCoachingProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => createSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    await assertAdmin(supabase, userId);

    let stripe_product_id: string | null = null;
    let stripe_price_id: string | null = null;
    let stripe_payment_link_id: string | null = null;
    let payment_link_url: string | null = data.pastedPaymentLinkUrl ?? null;

    if (data.generateStripeLink && data.priceCents >= 50) {
      // Derive per-call idempotency suffixes from the shared client key so
      // each of the three Stripe POSTs is individually idempotent while
      // still sharing a single logical "create" attempt.
      const idem = data.idempotencyKey ?? null;
      const idemFor = (suffix: string) => (idem ? `${idem}:${suffix}` : undefined);
      const product = await stripeFetch("/products", {
        method: "POST",
        idempotencyKey: idemFor("product"),
        body: formEncode({
          name: data.name,
          ...(data.description ? { description: data.description } : {}),
        }),
      });
      const isSubscription =
        data.checkoutMode === "subscription" ||
        (data.checkoutMode !== "payment" && !!(data.billingFrequency || data.billingInterval));
      const priceParams: Record<string, string | number> = {
        product: product.id,
        unit_amount: data.priceCents,
        currency: data.currency.toLowerCase(),
        // Exclusive tax: price shown before tax; Stripe Tax adds GST/HST on top
        tax_behavior: "exclusive",
      };
      if (isSubscription && (data.billingFrequency || data.billingInterval)) {
        const recurring = data.billingFrequency
          ? toStripeRecurring(data.billingFrequency)
          : { interval: data.billingInterval as string, interval_count: 1 };
        priceParams["recurring[interval]"] = recurring.interval;
        priceParams["recurring[interval_count]"] = recurring.interval_count;
        if (data.paymentCount) {
          priceParams["metadata[plan_type]"] = "fixed_term";
          priceParams["metadata[payment_count]"] = data.paymentCount;
        }
      }
      const price = await stripeFetch("/prices", {
        method: "POST",
        idempotencyKey: idemFor("price"),
        body: formEncode(priceParams),
      });
      const link = await stripeFetch("/payment_links", {
        method: "POST",
        idempotencyKey: idemFor("link"),
        body: formEncode({
          "line_items[0][price]": price.id,
          "line_items[0][quantity]": 1,
          // Stripe Tax: calculate GST/HST automatically from billing address
          "automatic_tax[enabled]": "true",
          // Require billing address so Stripe Tax can determine the correct rate
          billing_address_collection: "required",
          allow_promotion_codes: "true",
          "metadata[product_id]": product.id, // Stripe product ID (Supabase UUID not yet available at this point)
        }),
      });
      stripe_product_id = product.id;
      stripe_price_id = price.id;
      stripe_payment_link_id = link.id;
      payment_link_url = link.url;
    }

    const { data: row, error } = await supabase
      .from("coaching_products")
      .insert({
        name: data.name,
        description: data.description ?? null,
        details: data.details ?? null,
        price_cents: data.priceCents,
        currency: data.currency.toLowerCase(),
        image_url: data.imagePath ?? null,
        stripe_product_id,
        stripe_price_id: data.stripePriceId ?? stripe_price_id,
        stripe_payment_link_id,
        payment_link_url,
        product_type: data.productType ?? null,
        payment_structure: data.paymentStructure ?? null,
        term_length: data.termLength ?? null,
        term_unit: data.termUnit ?? null,
        included_features: data.includedFeatures ?? [],
        agreement_required: !!data.agreementRequired,
        agreement_template_id: data.agreementTemplateId ?? null,
        agreement_before_service: !!data.agreementBeforeService,
        status: data.status ?? "Active",
        active: (data.status ?? "Active") === "Active",
        notes: data.notes ?? null,
        mode: data.checkoutMode ?? (data.generateStripeLink ? "auto" : "manual"),
        sessions_included: data.sessionsIncluded ?? 0,
        session_fulfillment: data.sessionFulfillment ?? "first_payment",
        session_length_minutes: data.sessionLengthMinutes || null,
        session_expiry_days: data.sessionExpiryDays || null,
        is_one_off: !!data.isOneOff,
        service_start_mode: data.serviceStartMode ?? "immediate",
        service_start_date:
          data.serviceStartMode === "on_date" ? (data.serviceStartDate ?? null) : null,
        created_by: userId,
      })
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return { product: row };
  });

const updateSchema = createSchema.partial().extend({ id: z.string().uuid() });

export const updateCoachingProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => updateSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    await assertAdmin(supabase, userId);
    // Load existing row so we can detect currency changes and sync Stripe.
    const { data: existing, error: exErr } = await supabase
      .from("coaching_products").select("*").eq("id", data.id).maybeSingle();
    if (exErr) throw new Error(exErr.message);
    if (!existing) throw new Error("Product not found");
    const patch: any = { updated_at: new Date().toISOString() };
    if (data.name !== undefined) patch.name = data.name;
    if (data.description !== undefined) patch.description = data.description ?? null;
    if (data.details !== undefined) patch.details = data.details ?? null;
    if (data.priceCents !== undefined) patch.price_cents = data.priceCents;
    if (data.currency !== undefined) patch.currency = data.currency.toLowerCase();
    if (data.imagePath !== undefined) patch.image_url = data.imagePath ?? null;
    if (data.productType !== undefined) patch.product_type = data.productType ?? null;
    if (data.paymentStructure !== undefined) patch.payment_structure = data.paymentStructure ?? null;
    if (data.termLength !== undefined) patch.term_length = data.termLength ?? null;
    if (data.termUnit !== undefined) patch.term_unit = data.termUnit ?? null;
    if (data.includedFeatures !== undefined) patch.included_features = data.includedFeatures ?? [];
    if (data.agreementRequired !== undefined) patch.agreement_required = !!data.agreementRequired;
    if (data.agreementTemplateId !== undefined) patch.agreement_template_id = data.agreementTemplateId ?? null;
    if (data.agreementBeforeService !== undefined) patch.agreement_before_service = !!data.agreementBeforeService;
    if (data.status !== undefined) {
      // Explicitly returning a retired paid product to sale must not expose a
      // stale or incorrectly priced Stripe checkout.
      if (data.status === "Active" && existing.status !== "Active") {
        if (existing.is_one_off) throw new Error("Client-specific sales cannot be reactivated as reusable products.");
        if (existing.stripe_price_id && existing.price_cents > 0 && data.priceCents === undefined && data.stripePriceId === undefined) {
          const price = await stripeFetch(`/prices/${existing.stripe_price_id}`);
          if (!price.active || price.unit_amount !== existing.price_cents || price.currency !== existing.currency?.toLowerCase()) {
            throw new Error("The old Stripe price is inactive or no longer matches. Review the product before selling.");
          }
          const count = Number(String(existing.payment_structure ?? "").match(/(\d+)\s+payments?\b/i)?.[1] ?? 0);
          if (count > 1 && (!price.recurring || price.metadata?.plan_type !== "fixed_term" || Number(price.metadata?.payment_count) !== count)) {
            throw new Error("This legacy installment price needs a verified fixed-term Stripe setup before resale.");
          }
        }
      }
      patch.status = data.status;
      patch.active = data.status === "Active";
      patch.archived = data.status === "Archived";
      patch.archived_at = data.status === "Archived" ? existing.archived_at ?? new Date().toISOString() : null;
      if (data.status !== "Archived") patch.archived_by = null;
    }
    if (data.notes !== undefined) patch.notes = data.notes ?? null;
    if (data.pastedPaymentLinkUrl !== undefined) patch.payment_link_url = data.pastedPaymentLinkUrl ?? null;
    if (data.stripePriceId !== undefined) patch.stripe_price_id = data.stripePriceId ?? null;
    if (data.checkoutMode !== undefined) patch.mode = data.checkoutMode;
    if (data.isMemberFacing !== undefined) patch.is_member_facing = data.isMemberFacing;
    if (data.memberTierLabel !== undefined) patch.member_tier_label = data.memberTierLabel ?? null;
    // Catalogue edits change FUTURE sales only — purchase_records already hold
    // their own snapshot, so historical entitlements are never rewritten here.
    if (data.sessionsIncluded !== undefined) patch.sessions_included = data.sessionsIncluded ?? 0;
    if (data.sessionFulfillment !== undefined)
      patch.session_fulfillment = data.sessionFulfillment ?? "first_payment";
    if (data.sessionLengthMinutes !== undefined)
      patch.session_length_minutes = data.sessionLengthMinutes || null;
    if (data.sessionExpiryDays !== undefined)
      patch.session_expiry_days = data.sessionExpiryDays || null;
    // Start-rule edits apply to FUTURE sales only; existing purchase_records
    // keep their own snapshotted service_start_date.
    if (data.serviceStartMode !== undefined) {
      patch.service_start_mode = data.serviceStartMode ?? "immediate";
      patch.service_start_date =
        data.serviceStartMode === "on_date" ? (data.serviceStartDate ?? null) : null;
    } else if (data.serviceStartDate !== undefined) {
      patch.service_start_date = data.serviceStartDate ?? null;
    }

    // ── Stripe currency sync ───────────────────────────────────────────
    // Stripe Prices are immutable, so when the admin changes currency (or
    // amount) on a product that already has a Stripe product, we create a
    // brand-new Price in the new currency and archive the old one.
    const newCurrency = (patch.currency ?? existing.currency) as string;
    const newAmount = (patch.price_cents ?? existing.price_cents) as number;
    const oldCurrency = existing.currency as string;
    const oldAmount = existing.price_cents as number;
    const currencyChanged = newCurrency.toLowerCase() !== (oldCurrency ?? "").toLowerCase();
    const amountChanged = Number(newAmount) !== Number(oldAmount);
    const stripeProductId = existing.stripe_product_id as string | null;
    const userOverrodePriceId =
      data.stripePriceId !== undefined &&
      (data.stripePriceId ?? null) !== (existing.stripe_price_id ?? null);
    const warnings: string[] = [];
    if (stripeProductId && !userOverrodePriceId && (currencyChanged || amountChanged) && newAmount >= 50) {
      try {
        // Look up the old price to preserve recurring interval if any.
        let recurring: { interval: string; interval_count?: number } | null = null;
        if (existing.stripe_price_id) {
          try {
            const oldPrice = await stripeFetch(`/prices/${existing.stripe_price_id}`);
            if (oldPrice?.recurring) {
              recurring = {
                interval: oldPrice.recurring.interval,
                interval_count: oldPrice.recurring.interval_count,
              };
            }
          } catch (e: any) {
            warnings.push(`Lookup old price failed: ${e.message}`);
          }
        }
        const priceParams: Record<string, string | number> = {
          product: stripeProductId,
          unit_amount: newAmount,
          currency: newCurrency.toLowerCase(),
          // Exclusive tax: price shown before tax; Stripe Tax adds GST/HST on top
          tax_behavior: "exclusive",
        };
        if (recurring) {
          priceParams["recurring[interval]"] = recurring.interval;
          if (recurring.interval_count) priceParams["recurring[interval_count]"] = recurring.interval_count;
        }
        const created = await stripeFetch("/prices", {
          method: "POST",
          body: formEncode(priceParams),
        });
        patch.stripe_price_id = created.id;
        if (existing.stripe_price_id) {
          try {
            await stripeFetch(`/prices/${existing.stripe_price_id}`, {
              method: "POST",
              body: formEncode({ active: false }),
            });
          } catch (e: any) {
            warnings.push(`Archive old price failed: ${e.message}`);
          }
        }
      } catch (e: any) {
        throw new Error(`Stripe sync failed: ${e.message}`);
      }
    }

    const { error } = await supabase.from("coaching_products").update(patch).eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true, warnings, newStripePriceId: patch.stripe_price_id ?? null };
  });

export const duplicateCoachingProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    await assertAdmin(supabase, userId);
    const { data: src, error: e1 } = await supabase.from("coaching_products").select("*").eq("id", data.id).single();
    if (e1 || !src) throw new Error(e1?.message ?? "Not found");
    const { id, created_at, updated_at, ...rest } = src as any;
    rest.name = `${src.name} (copy)`;
    rest.status = "Draft";
    rest.active = false;
    rest.created_by = userId;
    // Don't reuse Stripe IDs
    rest.stripe_product_id = null;
    rest.stripe_price_id = null;
    rest.stripe_payment_link_id = null;
    const { error } = await supabase.from("coaching_products").insert(rest);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const deleteCoachingProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    await assertAdmin(supabase, userId);

    const { data: existing, error: selErr } = await supabase
      .from("coaching_products").select("*").eq("id", data.id).maybeSingle();
    if (selErr) throw new Error(selErr.message);
    if (!existing) return { ok: true };

    // Never deactivate a shared Stripe product or remove historical purchase
    // identity. Stripe-linked catalogue entries should be archived instead.
    if (existing.stripe_product_id || existing.stripe_price_id || existing.stripe_payment_link_id || existing.payment_link_url || existing.offer_id) {
      throw new Error("This product has external or offer links. Archive it to preserve billing and history.");
    }
    const { count, error: historyError } = await supabase.from("purchase_records")
      .select("id", { count: "exact", head: true }).eq("offer_id", data.id);
    if (historyError) throw new Error(historyError.message);
    if (count === null || count > 0) throw new Error("This product has purchase history. Archive it instead.");
    const { count: packageCount, error: packageError } = await supabase.from("coaching_packages")
      .select("id", { count: "exact", head: true }).eq("product_id", data.id);
    if (packageError) throw new Error(packageError.message);
    if (packageCount === null || packageCount > 0) throw new Error("This product is linked to a coaching package. Unlink it before deleting.");
    // Delete the catalogue row first; don't remove shared image assets.
    const { error: delErr } = await supabase.from("coaching_products").delete().eq("id", data.id);
    if (delErr) throw new Error(delErr.message);
    return { ok: true };
  });

export const toggleCoachingProductActive = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ id: z.string().uuid(), active: z.boolean() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    await assertAdmin(supabase, userId);

    const { data: existing, error: selErr } = await supabase
      .from("coaching_products").select("*").eq("id", data.id).maybeSingle();
    if (selErr) throw new Error(selErr.message);
    if (!existing) throw new Error("Product not found");

    if (existing.stripe_payment_link_id) {
      try {
        await stripeFetch(`/payment_links/${existing.stripe_payment_link_id}`, {
          method: "POST",
          body: formEncode({ active: data.active }),
        });
      } catch (e: any) {
        throw new Error(`Stripe: ${e.message}`);
      }
    }

    const { error } = await supabase
      .from("coaching_products")
      .update({ active: data.active })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// ─── Generate / refresh a shareable Stripe Payment Link for a product ─────
// Uses Stripe's /payment_links endpoint to produce a reusable URL that admin
// can copy and paste into texts, DMs, email, etc. Persists the URL + id back
// onto the coaching_products row.
export const generatePaymentLinkForProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        id: z.string().uuid(),
        // Optional per-attempt UUID from the admin UI. Reused across retries
        // so Stripe returns the original payment_link on replays instead of
        // duplicating it.
        idempotencyKey: z.string().uuid().optional().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    await assertAdmin(supabase, userId);

    const { data: product, error } = await supabase
      .from("coaching_products")
      .select("id, name, stripe_price_id, stripe_payment_link_id, payment_link_url, mode, payment_structure")
      .eq("id", data.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!product) throw new Error("Product not found");
    if (!product.stripe_price_id) {
      throw new Error("Add a Stripe Price ID to this product before generating a payment link.");
    }

    // Deactivate the old payment link (if any) so we always return one current URL.
    if (product.stripe_payment_link_id) {
      try {
        await stripeFetch(`/payment_links/${product.stripe_payment_link_id}`, {
          method: "POST",
          body: formEncode({ active: false }),
        });
      } catch {
        // best-effort; keep going
      }
    }

    const link = await stripeFetch("/payment_links", {
      method: "POST",
      idempotencyKey: data.idempotencyKey ? `${data.idempotencyKey}:link` : undefined,
      body: formEncode({
        "line_items[0][price]": product.stripe_price_id,
        "line_items[0][quantity]": 1,
        allow_promotion_codes: true,
        "metadata[product_id]": product.id,
        // Stripe Tax: calculate GST/HST automatically from billing address
        "automatic_tax[enabled]": "true",
        // Require billing address so Stripe Tax can determine the correct rate
        billing_address_collection: "required",
      }),
    });

    const { error: upErr } = await supabase
      .from("coaching_products")
      .update({
        stripe_payment_link_id: link.id,
        payment_link_url: link.url,
        updated_at: new Date().toISOString(),
      })
      .eq("id", data.id);
    if (upErr) throw new Error(upErr.message);

    return { url: link.url as string, id: link.id as string };
  });

// Provision the four standard PT catalogue drafts through the authenticated
// admin billing flow. No client subscriptions or charges are created here.
export const activateStandardPtProducts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context as any;
    await assertAdmin(supabase, userId);
    const specs = [
      { id: "1b4d0792-70f7-4a7f-86c3-f7009dfddbf9", cents: 4000, sessions: 1, count: 1, weeks: 0 },
      { id: "c0c88ad9-74b6-4b58-810d-245429f789df", cents: 64000, sessions: 16, count: 1, weeks: 0 },
      { id: "eecd0231-f3c8-4cf5-9dd8-2494f1e2c6e5", cents: 32000, sessions: 16, count: 2, weeks: 2 },
      { id: "f2ea0707-2ab3-4500-bcc3-ded01b403d8f", cents: 16000, sessions: 16, count: 4, weeks: 1 },
    ];
    let activated = 0;
    const errors: string[] = [];
    for (const spec of specs) {
      try {
        const { data: p, error } = await supabase.from("coaching_products").select("*").eq("id", spec.id).single();
        if (error || !p) throw new Error(error?.message ?? "Draft missing");
        if (p.status === "Active" && p.stripe_price_id && p.payment_link_url) continue;
        if (p.status !== "Draft" || p.archived || p.price_cents !== spec.cents || p.sessions_included !== spec.sessions || p.currency !== "cad" || p.mode !== (spec.weeks ? "subscription" : "payment")) throw new Error("Draft configuration changed; review manually.");
        const base = `standard_pt_v1_${spec.id}`;
        const save = async (patch: Record<string, any>) => {
          const { error } = await supabase.from("coaching_products").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", spec.id).eq("status", "Draft");
          if (error) throw new Error(error.message);
        };
        let productId = p.stripe_product_id;
        if (!productId) {
          const prod = await stripeFetch("/products", { method: "POST", idempotencyKey: base + "_product", body: formEncode({ name: p.name, description: p.description, "metadata[jfeffect_product_id]": spec.id }) });
          productId = prod.id;
          await save({ stripe_product_id: productId });
        }
        let priceId = p.stripe_price_id;
        if (!priceId) {
          const price = await stripeFetch("/prices", { method: "POST", idempotencyKey: base + "_price", body: formEncode({
            product: productId, unit_amount: spec.cents, currency: "cad", tax_behavior: "exclusive",
            ...(spec.weeks ? { "recurring[interval]": "week", "recurring[interval_count]": spec.weeks, "metadata[plan_type]": "fixed_term", "metadata[payment_count]": spec.count } : {}),
          }) });
          priceId = price.id;
          await save({ stripe_price_id: priceId });
        }
        const price = await stripeFetch(`/prices/${priceId}`);
        if (price.unit_amount !== spec.cents || price.currency !== "cad" || price.tax_behavior !== "exclusive" || !price.active || (spec.weeks ? price.recurring?.interval !== "week" || price.recurring?.interval_count !== spec.weeks || Number(price.metadata?.payment_count) !== spec.count || price.metadata?.plan_type !== "fixed_term" : !!price.recurring)) throw new Error("Stripe price verification failed");
        const link = p.stripe_payment_link_id
          ? await stripeFetch(`/payment_links/${p.stripe_payment_link_id}`)
          : await stripeFetch("/payment_links", { method: "POST", idempotencyKey: base + "_link", body: formEncode({
              "line_items[0][price]": priceId, "line_items[0][quantity]": 1, "automatic_tax[enabled]": true,
              billing_address_collection: "required", "metadata[product_id]": spec.id,
            }) });
        if (!link.active || !link.url) throw new Error("Stripe checkout link unavailable");
        await save({ stripe_payment_link_id: link.id, payment_link_url: link.url, status: "Active", active: true });
        activated++;
      } catch (e: any) {
        errors.push(`${spec.sessions} session(s), ${spec.count} payment(s): ${e?.message ?? "Setup failed"}`);
      }
    }
    return { activated, errors };
  });
