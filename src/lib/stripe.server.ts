// Shared Stripe REST helpers (no SDK). Used by JF Membership billing fns.
const STRIPE_API = "https://api.stripe.com/v1";

function key(): string {
  const k = process.env.STRIPE_SECRET_KEY;
  if (!k) throw new Error("Stripe is not configured. Add STRIPE_SECRET_KEY in project secrets.");
  return k;
}

export type StripeMode = "test" | "live";

export function detectStripeKeyMode(k: string | null | undefined): StripeMode | null {
  if (!k) return null;
  if (k.startsWith("sk_test_")) return "test";
  if (k.startsWith("sk_live_") || k.startsWith("rk_live_")) return "live";
  return null;
}

/** Returns the secret key for the requested mode, or null if not configured. */
export function getStripeKeyForMode(mode: StripeMode): string | null {
  if (mode === "test") {
    const k = process.env.STRIPE_SECRET_KEY_TEST;
    if (k && detectStripeKeyMode(k) === "test") return k;
    // Allow default key if it actually is a test key
    const def = process.env.STRIPE_SECRET_KEY;
    if (def && detectStripeKeyMode(def) === "test") return def;
    return null;
  }
  // live
  const def = process.env.STRIPE_SECRET_KEY;
  if (def && detectStripeKeyMode(def) === "live") return def;
  return null;
}

export function getStripeKeyDiagnostics() {
  const def = process.env.STRIPE_SECRET_KEY ?? null;
  const test = process.env.STRIPE_SECRET_KEY_TEST ?? null;
  return {
    default_mode: detectStripeKeyMode(def),
    test_key_present: !!test && detectStripeKeyMode(test) === "test",
    live_key_available: !!getStripeKeyForMode("live"),
    test_key_available: !!getStripeKeyForMode("test"),
  };
}

export function formEncode(
  params: Record<string, string | number | boolean | undefined | null | Array<any> | Record<string, any>>,
  prefix = "",
): string {
  const usp = new URLSearchParams();
  const add = (k: string, v: any) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) {
      v.forEach((item, i) => add(`${k}[${i}]`, item));
    } else if (typeof v === "object") {
      for (const [kk, vv] of Object.entries(v)) add(`${k}[${kk}]`, vv);
    } else {
      usp.append(k, String(v));
    }
  };
  for (const [k, v] of Object.entries(params)) add(prefix ? `${prefix}[${k}]` : k, v);
  return usp.toString();
}

/**
 * Test accounts never reach live billing (docs/COACHING_PLATFORM_BUILD.md): a
 * customer, checkout or payment link carrying a reserved test address (every
 * test account's: .invalid, .test, .example, .localhost) is refused before
 * Stripe is called. Pure, tested.
 */
export function testBillingRefusal(path: string, method: string | undefined, body: string | undefined): string | null {
  if ((method ?? "GET").toUpperCase() !== "POST" || !body) return null;
  if (!/^\/(customers|checkout\/sessions|payment_links|subscriptions|billing_portal\/sessions|invoices)(\/|$)/.test(path)) return null;
  const params = new URLSearchParams(body);
  for (const [k, v] of params) {
    if (/email/i.test(k) && /\.(invalid|test|example|localhost)$/i.test(v.trim())) return "Test accounts can't use live billing.";
  }
  return null;
}

export async function stripeFetch(
  path: string,
  init: { method?: string; body?: string; idempotencyKey?: string; apiKey?: string } = {},
): Promise<any> {
  const refusal = testBillingRefusal(path, init.method, init.body);
  if (refusal) throw new Error(refusal);
  const apiKey = init.apiKey ?? key();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (init.idempotencyKey) headers["Idempotency-Key"] = init.idempotencyKey;
  const res = await fetch(`${STRIPE_API}${path}`, { method: init.method ?? "GET", headers, body: init.body });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message || `Stripe error (${res.status})`);
  return json;
}

/**
 * Latest charge id for a PaymentIntent. Best-effort: returns null on any error.
 */
export async function latestChargeForPaymentIntent(
  paymentIntentId: string,
  apiKey?: string,
): Promise<string | null> {
  try {
    const pi: any = await stripeFetch(`/payment_intents/${encodeURIComponent(paymentIntentId)}`, { apiKey });
    const c = pi?.latest_charge;
    return typeof c === "string" ? c : c?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolve the PaymentIntent and charge behind a paid invoice.
 *
 * Newer Stripe API versions leave both off the Invoice object (and off
 * webhook payloads); they live in the expandable `payments` list. Without them
 * the ledger row cannot be tied back to the Stripe charge. Best-effort:
 * returns nulls on any error so callers never fail a payment over it.
 */
export async function resolveInvoicePaymentRefs(
  invoiceId: string,
  apiKey?: string,
): Promise<{ paymentIntent: string | null; charge: string | null }> {
  try {
    const inv: any = await stripeFetch(`/invoices/${encodeURIComponent(invoiceId)}?expand[]=payments`, { apiKey });
    let paymentIntent: string | null = null;
    let charge: string | null = null;
    for (const p of (inv?.payments?.data ?? []) as any[]) {
      // Skip cancelled/open attempts; only the settled payment counts.
      if (p?.status !== undefined && p.status !== "paid") continue;
      const pi = p?.payment?.payment_intent;
      const ch = p?.payment?.charge;
      paymentIntent ??= typeof pi === "string" ? pi : pi?.id ?? null;
      charge ??= typeof ch === "string" ? ch : ch?.id ?? null;
    }
    if (paymentIntent && !charge) charge = await latestChargeForPaymentIntent(paymentIntent, apiKey);
    return { paymentIntent, charge };
  } catch {
    return { paymentIntent: null, charge: null };
  }
}
