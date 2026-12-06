// JF Membership billing server functions.
// Public: createJfSignupCheckout, completeJfSignup, getJfPublicSettings.
// Authed (member): cancelJfMembership, freezeJfMembership, switchToHoldPlan,
//   reactivateFullMembership, openBillingPortal, getMyJfBilling, syncMyStripeStatus.
// Authed (admin): adminSyncMemberStripe, adminUpdateJfSettings, adminGetJfSettings,
//   adminCancelMember, adminFreezeMember, adminHoldPlanMember, adminReactivateMember,
//   adminCompAccess.
import { createServerFn } from "@tanstack/react-start";
import { povTargetInput } from "@/lib/pov/pov-target";
import { requirePovTarget } from "@/lib/pov/require-pov-target.server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { stripeFetch, formEncode, getStripeKeyForMode, getStripeKeyDiagnostics, detectStripeKeyMode, type StripeMode } from "@/lib/stripe.server";
import {
  applyJfLifecycle,
  resolveLifecycle,
  recordSyncWarning,
  recordCrossAccountWarning,
  recordRestartTransition,
  recordKeepMembershipTransition,
  recordDuplicateBlocked,
  enforceGraceIfExpired,
} from "@/lib/jf-lifecycle.server";

/* ───── helpers ───── */

function nowIsoFromUnix(u?: number | null): string | null {
  if (!u) return null;
  return new Date(u * 1000).toISOString();
}

function statusFromSubscription(sub: any, holdPriceId: string | null): string {
  if (!sub) return "Cancelled";
  const stripeStatus = sub.status as string;
  const priceId = sub.items?.data?.[0]?.price?.id;
  if (holdPriceId && priceId === holdPriceId) return "Hold Plan";
  if (sub.pause_collection) return "Paused";
  switch (stripeStatus) {
    case "trialing": return "Trialing";
    case "active": return sub.cancel_at_period_end ? "Active" : "Active";
    case "past_due": return "Past Due";
    case "unpaid": return "Payment Failed";
    case "canceled": return "Cancelled";
    case "incomplete":
    case "incomplete_expired": return "Payment Failed";
    case "paused": return "Paused";
    default: return "Cancelled";
  }
}

async function loadSettings() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.from("jf_membership_settings").select("*").eq("id", true).maybeSingle();
  if (error || !data) throw new Error("JF Membership settings missing. Ask an admin to configure them.");
  return data;
}

/**
 * Resolve the Stripe secret key matching the configured mode in jf_membership_settings.
 * Throws a member-safe error and logs admin-side diagnostics if the key for that mode
 * is missing. Use the returned key with every stripeFetch call so test-mode customers /
 * subscriptions are read with sk_test_… and live ones with sk_live_….
 */
function resolveStripeKey(s: any, where: string): { apiKey: string; mode: StripeMode } {
  const mode: StripeMode = (s?.stripe_mode === "test" ? "test" : "live");
  const apiKey = getStripeKeyForMode(mode);
  if (!apiKey) {
    console.error(
      `[jf-billing:${where}] Stripe key missing for mode=${mode}. ` +
      `Diagnostics=${JSON.stringify(getStripeKeyDiagnostics())}. ` +
      (mode === "test"
        ? "Add STRIPE_SECRET_KEY_TEST (sk_test_…) in project secrets, or switch JF Membership Stripe Mode to Live."
        : "Add a live STRIPE_SECRET_KEY (sk_live_…), or switch JF Membership Stripe Mode to Test."),
    );
    throw new Error("Billing is temporarily unavailable. Please contact support.");
  }
  return { apiKey, mode };
}

async function applyStripeStateToMember(memberId: string, sub: any, holdPriceId: string | null) {
  // Delegate to the canonical lifecycle applier so every writer (webhook,
  // member self-service, admin tools) shares the same status/entitlement
  // logic, grace handling, recovery detection, and audit trail.
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: member } = await supabaseAdmin
    .from("app_members").select("*").eq("id", memberId).maybeSingle();
  if (!member) return;
  await applyJfLifecycle({ supabaseAdmin, member, sub, holdPriceId });
}

async function findMemberByUser(userId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.from("app_members").select("*").eq("user_id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Stripe error matcher for "No such customer / subscription" — used to
 * trip the cross-account / stale-reference safety guard without mutating
 * IDs or revoking access.
 */
function isStripeMissingRefError(err: any): boolean {
  const msg = String(err?.message ?? "").toLowerCase();
  return /no such (customer|subscription)|resource_missing/.test(msg);
}

async function safeFetchSubscription(subId: string, apiKey: string): Promise<{ sub: any | null; missing: boolean; error?: string }> {
  try {
    const sub = await stripeFetch(`/subscriptions/${subId}`, { apiKey });
    return { sub, missing: false };
  } catch (err: any) {
    if (isStripeMissingRefError(err)) return { sub: null, missing: true, error: err?.message };
    throw err;
  }
}

async function safeFetchCustomer(customerId: string, apiKey: string): Promise<{ customer: any | null; missing: boolean; error?: string }> {
  try {
    const customer = await stripeFetch(`/customers/${customerId}`, { apiKey });
    return { customer, missing: false };
  } catch (err: any) {
    if (isStripeMissingRefError(err)) return { customer: null, missing: true, error: err?.message };
    throw err;
  }
}

async function listActiveSubscriptionsForCustomer(customerId: string, apiKey: string): Promise<any[]> {
  try {
    const all: any[] = [];
    for (const status of ["active", "trialing", "past_due", "unpaid"]) {
      const res = await stripeFetch(
        `/subscriptions?customer=${encodeURIComponent(customerId)}&status=${status}&limit=20`,
        { apiKey },
      );
      if (Array.isArray(res?.data)) all.push(...res.data);
    }
    return all;
  } catch (err: any) {
    if (isStripeMissingRefError(err)) return [];
    throw err;
  }
}

/**
 * Best-effort SMS automation fire for a JF membership lifecycle event.
 * Never throws — billing actions must succeed even if SMS is misconfigured.
 */
async function fireMemberSms(memberId: string, trigger: string, vars: Record<string, string> = {}) {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { fireAutomationTrigger } = await import("@/lib/sms-trigger.server");
    await fireAutomationTrigger(supabaseAdmin, { trigger, memberId, vars });
  } catch (e) {
    console.error(`[jf-billing] sms ${trigger} failed`, e);
  }
}

/* ───── PUBLIC ───── */

export const getJfPublicSettings = createServerFn({ method: "GET" }).handler(async () => {
  const s = await loadSettings();
  return {
    monthly_price_display: s.monthly_price_display,
    hold_price_display: s.hold_price_display,
    trial_days: s.trial_days,
    refund_policy: s.refund_policy,
    support_email: s.support_email,
    has_monthly_price: !!s.monthly_price_id,
  };
});

const SignupInput = z.object({
  first_name: z.string().trim().min(1).max(80),
  last_name: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(255),
  /**
   * Phone is REQUIRED. Accepts international formatting (digits, spaces,
   * dashes, parens, leading +). We normalize to a best-effort E.164 string
   * server-side. The original raw value is rejected if it doesn't contain
   * at least 7 digits.
   */
  phone: z.string().trim().min(7, "Phone number is required").max(40),
  password: z.string().min(8).max(200),
  sms_consent: z.boolean().optional(),
  origin: z.string().url(),
  /**
   * Server-validated legal acceptances. Each entry must match a currently
   * required + currently published membership_checkout document version,
   * or checkout is rejected. (Phase 4 launch gate.)
   */
  legal_acceptances: z.array(z.object({
    document_id: z.string().uuid(),
    version_id: z.string().uuid(),
  })).min(1),
  acknowledgement_text: z.string().trim().min(1).max(500).default("I agree to the JF Membership terms shown at checkout."),
  /**
   * UA captured client-side. Stashed on the pending row so the eventual
   * legal_acceptances rows record the device that consented.
   */
  user_agent: z.string().trim().max(500).optional().or(z.literal("")),
});

/**
 * Optional discount codes applied at checkout. Max 2 (one promotion + one
 * ambassador/client_referral). Server re-validates via validate_discount_codes
 * RPC; client-side validation is advisory only.
 */
const SignupInputWithCodes = SignupInput.extend({
  codes: z.array(z.string().trim().min(1).max(60)).max(2).optional().default([]),
});

import { normalizePhoneToE164 } from "@/lib/phone-e164";
import { assertAdminView } from "@/lib/permissions.server";

/**
 * Strict E.164 normalization. 10 digits → +1XXXXXXXXXX, '+' prefix preserved,
 * other ambiguous inputs return null. Single source of truth: phone-e164.ts.
 */
function normalizePhoneE164(raw: string): string | null {
  return normalizePhoneToE164(raw);
}

/** The paid sign-up is retired (JF Effect is free to join). Never turn it back on without fixing its login reuse and sign-in link. */
const PAID_SIGNUP_ENABLED = false;
const PAID_SIGNUP_RETIRED = "JF Effect is free to join now. Create your account at jfeffect.com/join.";

export const createJfSignupCheckout = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => SignupInputWithCodes.parse(d))
  .handler(async ({ data }) => {
    // Retired: JF Effect is free to join (/join). This reused any existing
    // login with the typed email and, once a checkout finished, handed back a
    // sign-in link for it, so it stays off (20270423090000_security_hardening.sql).
    if (!PAID_SIGNUP_ENABLED) throw new Error(PAID_SIGNUP_RETIRED);
    const s = await loadSettings();
    if (!s.monthly_price_id) throw new Error("Membership pricing isn't configured yet. Please contact support.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Phone is required and must normalize.
    const phoneE164 = normalizePhoneE164(data.phone);
    if (!phoneE164) {
      throw new Error("Please enter a valid phone number (include country code for international).");
    }
    // Reject whitespace-only names defensively (Zod .trim().min(1) covers this,
    // but we re-check after .trim() so an all-space input via odd clients fails fast).
    if (!data.first_name.trim() || !data.last_name.trim()) {
      throw new Error("First and last name are required.");
    }

    // Phase 4 — Launch Gate: refuse session creation when not launch-ready.
    const { resolveMembershipLaunchGate } = await import("@/lib/membership-launch-gate.functions");
    const gate = await resolveMembershipLaunchGate({ admin: false });
    if (!gate.ok) {
      throw new Error(gate.message ?? "Membership checkout is temporarily unavailable.");
    }

    // Phase 4 — Acceptance validation. The submitted (document_id, version_id)
    // pairs MUST match the current required published versions exactly. Stale,
    // draft, or missing acceptances are rejected server-side; browser checkbox
    // state alone is never trusted.
    const requiredByDoc = new Map(gate.required_docs.map((d) => [d.document_id, d]));
    const submittedByDoc = new Map(data.legal_acceptances.map((a) => [a.document_id, a]));
    for (const [documentId, req] of requiredByDoc) {
      const sub = submittedByDoc.get(documentId);
      if (!sub) throw new Error(`Please accept ${req.title} to continue.`);
      if (sub.version_id !== req.version_id) {
        throw new Error(`The ${req.title} has been updated. Please reload the page and accept the latest version.`);
      }
    }
    // Defensive: every gate-required version MUST be present in the submission.
    // (Catches a client that sent fewer pairs than the gate currently requires.)
    for (const [documentId] of requiredByDoc) {
      if (!submittedByDoc.has(documentId)) {
        const req = requiredByDoc.get(documentId)!;
        throw new Error(`Please accept ${req.title} to continue.`);
      }
    }

    // Best-effort IP capture from edge headers.
    let ipAddress: string | null = null;
    try {
      const { getRequestHeader } = await import("@tanstack/react-start/server");
      const xff = getRequestHeader("x-forwarded-for");
      if (xff) ipAddress = xff.split(",")[0]?.trim() || null;
    } catch { /* ignore */ }

    // Resolve Stripe mode + key
    const mode: StripeMode = (s.stripe_mode === "test" ? "test" : "live");
    const apiKey = getStripeKeyForMode(mode);
    if (!apiKey) {
      console.error(
        `[jf-checkout] Stripe key missing for mode=${mode}. ` +
        `Saved monthly_price_id=${s.monthly_price_id?.slice(0,8)}…; hold_price_id=${s.hold_price_id?.slice(0,8) ?? "(none)"}. ` +
        `Diagnostics=${JSON.stringify(getStripeKeyDiagnostics())}. ` +
        (mode === "test"
          ? "Add STRIPE_SECRET_KEY_TEST (sk_test_…) in project secrets, or switch JF Membership Stripe Mode to Live."
          : "Add a live STRIPE_SECRET_KEY (sk_live_…), or switch JF Membership Stripe Mode to Test."),
      );
      throw new Error("Checkout is temporarily unavailable. Please contact support.");
    }

    const emailLc = data.email.trim().toLowerCase();

    // Block if a user already exists with this email and is a JF member
    const { data: existing } = await supabaseAdmin.from("app_members").select("id,account_type").ilike("email", emailLc).maybeSingle();
    if (existing && existing.account_type === "jf_member") {
      throw new Error("An account with that email already exists. Please sign in instead.");
    }

    // Dual-billing safeguard: a client whose billing lives in the legacy
    // "JF Effect Trainerize" Stripe account must NEVER trigger a new
    // subscription in the JF Effect Stripe account. Refuse the checkout
    // before any Stripe customer is created. An admin must invite them
    // from /admin/billing-sources instead, which grants app access with
    // zero writes to either Stripe account.
    const { data: legacyClient } = await supabaseAdmin
      .from("clients")
      .select("id, billing_source, billing_source_locked")
      .ilike("email", emailLc)
      .eq("billing_source", "trainerize_legacy")
      .maybeSingle();
    if (legacyClient) {
      console.warn(
        `[jf-checkout] Blocked signup for legacy Trainerize client email=${emailLc} client_id=${legacyClient.id}`,
      );
      throw new Error(
        "This email is already linked to an existing coaching plan billed through our previous system. " +
        "Please contact your coach to be invited into the JF Effect app — no new payment is needed and your current billing will not change.",
      );
    }

    // Trial abuse: skip trial if email already had one in the SAME Stripe mode.
    // Scoping by mode prevents pre-launch test signups from suppressing the
    // trial for the same email's first real (live) signup.
    const { data: trialRow } = await supabaseAdmin
      .from("jf_trial_emails")
      .select("email_lc")
      .eq("email_lc", emailLc)
      .eq("stripe_mode", mode)
      .maybeSingle();
    const useTrial = !trialRow && s.trial_days > 0;

    /* ── Discount codes ──────────────────────────────────────────────────── */
    // Validate the submitted codes via the SECURITY DEFINER RPC, then resolve
    // each to its per-mode Stripe coupon id. Stripe rejects sessions that mix
    // `discounts[]` with `allow_promotion_codes`, so we drop the latter when
    // codes are applied.
    const submittedCodes = (data.codes ?? []).map((c) => c.trim()).filter(Boolean);
    let appliedDiscountRows: any[] = [];
    if (submittedCodes.length > 0) {
      const { data: vres, error: vErr } = await (supabaseAdmin as any).rpc("validate_discount_codes", {
        _codes: submittedCodes,
        _customer_id: null,
        _product_id: null,
      });
      if (vErr) throw new Error(vErr.message);
      if (!vres?.ok) {
        const first = vres?.rejected?.[0];
        throw new Error(first?.reason ?? "One of the codes you entered is not valid.");
      }
      const appliedCodes = (vres?.applied ?? []) as Array<{ id: string; code: string; category: string }>;
      if (appliedCodes.length > 0) {
        const { data: rows, error: rErr } = await supabaseAdmin
          .from("discount_codes")
          .select("id, public_code, category, stripe_test_coupon_id, stripe_live_coupon_id")
          .in("id", appliedCodes.map((c) => c.id));
        if (rErr) throw new Error(rErr.message);
        appliedDiscountRows = (rows ?? []) as any[];
        for (const r of appliedDiscountRows) {
          const couponField = mode === "test" ? r.stripe_test_coupon_id : r.stripe_live_coupon_id;
          if (!couponField) {
            console.error(`[jf-checkout] code ${r.public_code} has no ${mode}-mode Stripe coupon; admin must Sync to Stripe.`);
            throw new Error(`The code "${r.public_code}" isn't fully set up yet. Please try again shortly or remove the code.`);
          }
        }
      }
    }

    // Resolve or create the Supabase Auth user up-front so we never have to
    // store the raw password (or a hash of it) anywhere in our database.
    // If the email already has an auth user we reuse it (without touching
    // their existing password); otherwise we create the user now with the
    // password they chose at /join.
    const fullName = `${data.first_name} ${data.last_name}`.trim();
    let signupUserId: string | null = null;
    try {
      const { data: existingUsers } = await (supabaseAdmin as any).auth.admin.listUsers({
        page: 1,
        perPage: 200,
      });
      const matched = existingUsers?.users?.find(
        (u: any) => (u.email || "").toLowerCase() === emailLc,
      );
      if (matched) signupUserId = matched.id;
    } catch (e) {
      console.error("[jf-checkout] listUsers failed", e);
    }
    if (!signupUserId) {
      const { data: created, error: createErr } = await (supabaseAdmin as any).auth.admin.createUser({
        email: emailLc,
        password: data.password,
        email_confirm: true,
        user_metadata: { full_name: fullName, phone: phoneE164 },
      });
      if (createErr) {
        console.error("[jf-checkout] auth createUser failed", createErr.message);
        throw new Error("We couldn't create your account. Please try a different email or contact support.");
      }
      signupUserId = created?.user?.id ?? null;
    }
    if (!signupUserId) {
      throw new Error("We couldn't create your account. Please contact support.");
    }

    // First create the checkout session
    const sessionBody = formEncode({
      mode: "subscription",
      customer_email: emailLc,
      "line_items[0][price]": s.monthly_price_id,
      "line_items[0][quantity]": 1,
      success_url: `${data.origin}/m/welcome?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${data.origin}/membership?cancelled=1`,
      // Stripe Tax: calculate tax automatically based on customer location.
      // Tax is added on top of the price (prices stay tax-exclusive).
      "automatic_tax[enabled]": "true",
      // Required for Stripe Tax to determine the customer's jurisdiction.
      billing_address_collection: "required",
      // Optionally let the customer enter a tax ID (e.g. business GST/HST number).
      "tax_id_collection[enabled]": "true",
      "metadata[kind]": "jf_membership",
      "metadata[full_name]": fullName,
      "metadata[phone]": phoneE164,
      "metadata[sms_consent]": data.sms_consent ? "1" : "0",
      "subscription_data[metadata][kind]": "jf_membership",
      "subscription_data[metadata][email_lc]": emailLc,
      // Attach applied discount codes as Stripe discounts[]. Stripe rejects
      // mixing this with allow_promotion_codes, hence the conditional above.
      ...(appliedDiscountRows.length > 0
        ? Object.fromEntries(
            appliedDiscountRows.map((r, i) => [
              `discounts[${i}][coupon]`,
              (mode === "test" ? r.stripe_test_coupon_id : r.stripe_live_coupon_id) as string,
            ]),
          )
        : { allow_promotion_codes: "true" }),
      ...(appliedDiscountRows.length > 0
        ? {
            "metadata[applied_code_ids]": appliedDiscountRows.map((r) => r.id).join(","),
            "metadata[applied_codes]": appliedDiscountRows.map((r) => r.public_code).join(","),
            "subscription_data[metadata][applied_code_ids]": appliedDiscountRows.map((r) => r.id).join(","),
            "subscription_data[metadata][applied_codes]": appliedDiscountRows.map((r) => r.public_code).join(","),
          }
        : {}),
      ...(useTrial ? { "subscription_data[trial_period_days]": String(s.trial_days) } : {}),
    });
    let session: any;
    try {
      session = await stripeFetch("/checkout/sessions", { method: "POST", body: sessionBody, apiKey });
    } catch (err: any) {
      const msg = String(err?.message ?? "");
      console.error(`[jf-checkout] Stripe session create failed (mode=${mode}): ${msg}`);
      // Detect a price/mode mismatch
      const mismatch = /No such price|similar object exists in (live|test) mode/i.test(msg);
      if (mismatch) {
        throw new Error("Checkout is temporarily unavailable. Please contact support.");
      }
      throw new Error("Checkout is temporarily unavailable. Please contact support.");
    }

    // Stash pending signup
    await supabaseAdmin.from("jf_pending_signups").insert({
      session_id: session.id,
      email: emailLc,
      full_name: fullName,
      phone: phoneE164,
      user_id: signupUserId,
      sms_consent: !!data.sms_consent,
      // Phase 4 — remember which legal versions were accepted at /join.
      // These are turned into legal_acceptances rows in completeJfSignup once
      // we have the auth user_id to attach to.
      legal_acceptance_ids: data.legal_acceptances.map((a) => a.version_id),
      // Persist the exact bundled consent statement the user saw + best-effort
      // device evidence, so legal_acceptances rows can reproduce the moment.
      acknowledgement_text: data.acknowledgement_text,
      user_agent: data.user_agent || null,
      ip_address: ipAddress,
    });

    // Attribution row for applied codes (one row per checkout session, unique).
    // Webhook later fills in subscription_id, customer_id, and final amounts.
    if (appliedDiscountRows.length > 0) {
      const promoRow = appliedDiscountRows.find((r) => r.category === "promotion");
      const referralRow = appliedDiscountRows.find((r) => r.category === "ambassador" || r.category === "client_referral");
      try {
        await supabaseAdmin.from("discount_code_redemptions").insert({
          customer_email: emailLc,
          promo_code_id: promoRow?.id ?? null,
          referral_code_id: referralRow?.id ?? null,
          checkout_session_id: session.id,
          mode,
          subscription_status: "pending",
          stripe_sync_status: "session_created",
          raw: { applied: appliedDiscountRows.map((r) => ({ id: r.id, code: r.public_code, category: r.category })) },
        });
      } catch (e: any) {
        console.error("[jf-checkout] redemption insert failed", e?.message ?? e);
      }
    }

    return { url: session.url as string, used_trial: useTrial };
  });

// completeJfSignup: called from /m/welcome after Stripe checkout completes.
// The auth user was already created in createJfSignupCheckout, so this just
// finalizes the app_members row, applies entitlements, and issues a
// magic-link token the welcome page uses to sign the new member in.

const CompleteInput = z.object({ session_id: z.string().min(5) });

export const completeJfSignup = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => CompleteInput.parse(d))
  .handler(async ({ data }) => {
    // Retired with createJfSignupCheckout: it returned a sign-in link for the
    // checkout's email, whoever finished the checkout.
    if (!PAID_SIGNUP_ENABLED) throw new Error(PAID_SIGNUP_RETIRED);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const s = await loadSettings();

    // Resolve the Stripe key for the configured mode (test/live).
    const { apiKey, mode } = resolveStripeKey(s, "complete");

    // Re-fetch the session from Stripe in the correct mode
    let session: any;
    try {
      session = await stripeFetch(
        `/checkout/sessions/${encodeURIComponent(data.session_id)}?expand[]=subscription`,
        { apiKey },
      );
    } catch (err: any) {
      const msg = String(err?.message ?? "");
      console.error(`[jf-complete] Stripe session fetch failed (mode=${mode}) session_id=${data.session_id.slice(0,16)}…: ${msg}`);
      throw new Error("Checkout session not found.");
    }
    if (!session) throw new Error("Checkout session not found.");
    if (session.mode !== "subscription") throw new Error("Wrong checkout mode.");
    const subscription = session.subscription;
    const valid =
      session.status === "complete" &&
      (subscription?.status === "trialing" || subscription?.status === "active");
    if (!valid) throw new Error("Payment not confirmed yet. Please refresh in a moment.");

    const emailLc = (session.customer_email || session.customer_details?.email || "").toLowerCase();
    if (!emailLc) throw new Error("Checkout session has no email.");

    // Find pending signup
    const { data: pending } = await supabaseAdmin
      .from("jf_pending_signups").select("*").eq("session_id", session.id).maybeSingle();

    // Look up or create auth user
    let userId: string | null = null;
    // Check if a user with that email already exists
    const { data: existingUserList } = await (supabaseAdmin as any).auth.admin.listUsers({ page: 1, perPage: 200 });
    const existingUser = existingUserList?.users?.find((u: any) => (u.email || "").toLowerCase() === emailLc);
    if (existingUser) userId = existingUser.id;

    if (!userId) {
      if (!pending) throw new Error("Signup data missing. Please contact support with your checkout reference.");
      // The auth user is created up-front in createJfSignupCheckout and the
      // pending row carries its id. If listUsers() didn't find them above
      // (paging miss), fall back to the stashed id.
      userId = pending.user_id ?? null;
      if (!userId) {
        throw new Error("We couldn't find your account. Please contact support with your checkout reference.");
      }
    }

    // Upsert app_members row
    const { data: memberExisting } = await supabaseAdmin
      .from("app_members").select("*").ilike("email", emailLc).maybeSingle();

    let memberId: string;
    if (memberExisting) {
      memberId = memberExisting.id;
      await supabaseAdmin.from("app_members").update({
        user_id: userId,
        account_type: "jf_member",
        status: "Active",
        full_name: pending?.full_name ?? memberExisting.full_name,
      }).eq("id", memberId);
    } else {
      const { data: created, error: insErr } = await supabaseAdmin.from("app_members").insert({
        user_id: userId,
        email: emailLc,
        full_name: pending?.full_name ?? emailLc,
        account_type: "jf_member",
        status: "Active",
      }).select("id").single();
      if (insErr) throw new Error(insErr.message);
      memberId = created.id;
    }

    // Apply default access (idempotent)
    await supabaseAdmin.rpc("apply_default_member_access", { _member_id: memberId });

    // Apply Stripe state
    await applyStripeStateToMember(memberId, subscription, s.hold_price_id);

    // Phase 4 — persist legal acceptances captured at /join, now that we have
    // an auth user. Each row references the exact version that was current
    // and required at the time of /join. Best-effort: an acceptance write
    // failure must not block account activation (we audit and continue).
    try {
      const versionIds: string[] = Array.isArray(pending?.legal_acceptance_ids) ? pending!.legal_acceptance_ids : [];
      if (userId && versionIds.length) {
        const { data: versions } = await supabaseAdmin
          .from("legal_document_versions")
          .select("id, document_id, body, status")
          .in("id", versionIds);
        const bundledAck =
          (pending?.acknowledgement_text as string | null) ??
          "Accepted at JF Membership checkout";
        const ua = (pending?.user_agent as string | null) ?? null;
        const ip = (pending?.ip_address as string | null) ?? null;
        for (const v of versions ?? []) {
          if ((v as any).status !== "published") continue;
          await supabaseAdmin
            .from("legal_acceptances")
            .insert({
              user_id: userId,
              document_id: (v as any).document_id,
              version_id: (v as any).id,
              context: "signup",
              context_ref: session.id,
              signature_method: "checkbox",
              checkbox_checked: true,
              acknowledgement_text: bundledAck,
              rendered_snapshot: (v as any).body,
              user_agent: ua,
              ip_address: ip,
            })
            .then(({ error }) => {
              // Idempotent: duplicates from a retried complete are fine.
              if (error && (error as any).code !== "23505") {
                console.error("[jf-billing] legal_acceptance insert failed", error);
              }
            });
        }
      }
    } catch (e) {
      console.error("[jf-billing] legal acceptance persistence failed", e);
    }

    // Mark trial email used (only on first trial), scoped by Stripe mode so
    // a test-mode trial doesn't suppress a future live-mode trial.
    if (subscription?.trial_end) {
      await supabaseAdmin.from("jf_trial_emails").upsert(
        { email_lc: emailLc, stripe_mode: mode, stripe_customer_id: subscription.customer ?? null },
        { onConflict: "email_lc,stripe_mode", ignoreDuplicates: true } as any,
      );
    }

    // Cleanup pending
    await supabaseAdmin.from("jf_pending_signups").delete().eq("session_id", session.id);

    // Issue a one-time magic-link token so the public welcome page can
    // sign the new member in without us shipping their password to the client.
    let otp_token_hash: string | null = null;
    try {
      const { data: linkRes } = await (supabaseAdmin as any).auth.admin.generateLink({
        type: "magiclink",
        email: emailLc,
      });
      otp_token_hash = linkRes?.properties?.hashed_token ?? null;
    } catch (e) {
      console.error("[jf-billing] generateLink failed", e);
    }

    return {
      ok: true,
      member_id: memberId,
      email: emailLc,
      subscription_status: statusFromSubscription(subscription, s.hold_price_id),
      trial_end_at: nowIsoFromUnix(subscription.trial_end),
      current_period_end: nowIsoFromUnix(subscription.current_period_end),
      otp_token_hash,
    };
  });

/* ───── AUTHED (member) ───── */

export const getMyJfBilling = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => povTargetInput.nullish().parse(input))
  .handler(async ({ data: pov, context }) => {
    const userId = pov ? (await requirePovTarget(context, pov)).userId : context.userId;
    let member: any = await findMemberByUser(userId);
    if (!member) return { member: null, settings: null, lifecycle: null };
    // Server-side lazy enforcement: if grace expired, restrict access now.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    member = await enforceGraceIfExpired(supabaseAdmin, member, { preview: !!pov });
    const s = await loadSettings();
    const graceDays = Number(s.grace_period_days ?? 5);
    // Resolve the canonical lifecycle so the UI gets one consistent action.
    const lifecycle = resolveLifecycle({
      member,
      sub: member.stripe_subscription_id
        ? {
            id: member.stripe_subscription_id,
            status:
              member.subscription_status === "Trialing" ? "trialing"
              : member.subscription_status === "Active" || member.subscription_status === "Active (Cancels at period end)" ? "active"
              : member.subscription_status === "Past Due" || member.subscription_status === "Past Due (Access Restricted)" ? "past_due"
              : member.subscription_status === "Paused" ? "paused"
              : member.subscription_status === "Hold Plan" ? "active"
              : "canceled",
            cancel_at_period_end: !!member.cancel_at,
            items: { data: [{ price: { id: member.stripe_price_id } }] },
            current_period_end: member.current_period_end ? Math.floor(new Date(member.current_period_end).getTime() / 1000) : null,
          }
        : null,
      holdPriceId: s.hold_price_id ?? null,
      graceDays,
    });
    return {
      member: {
        id: member.id,
        email: member.email,
        full_name: member.full_name,
        account_type: member.account_type,
        status: member.status,
        subscription_status: member.subscription_status,
        stripe_customer_id: member.stripe_customer_id,
        stripe_subscription_id: member.stripe_subscription_id,
        stripe_price_id: member.stripe_price_id,
        trial_end_at: member.trial_end_at,
        current_period_end: member.current_period_end,
        cancel_at: member.cancel_at,
        cancelled_at: member.cancelled_at,
        paused_until: member.paused_until,
        hold_plan_started_at: member.hold_plan_started_at,
        payment_failed_at: member.payment_failed_at,
        grace_period_ends_at: member.grace_period_ends_at,
        access_restricted_at: member.access_restricted_at,
        subscription_ended_at: member.subscription_ended_at,
        payment_recovered_at: member.payment_recovered_at,
        sync_warning_at: member.sync_warning_at,
        sync_warning_reason: member.sync_warning_reason,
        cross_account_locked: !!member.cross_account_locked,
      },
      settings: {
        monthly_price_display: s.monthly_price_display,
        hold_price_display: s.hold_price_display,
        is_hold: s.hold_price_id && member.stripe_price_id === s.hold_price_id,
        refund_policy: s.refund_policy,
        support_email: s.support_email,
        grace_period_days: graceDays,
      },
      lifecycle: {
        status: lifecycle.status,
        grants_access: lifecycle.grants_access,
        in_grace: lifecycle.in_grace,
        grace_ends_at: lifecycle.grace_ends_at ?? member.grace_period_ends_at ?? null,
        needs_payment_update: lifecycle.needs_payment_update,
        action: lifecycle.action,
        subscription_ended: lifecycle.subscription_ended || !!member.subscription_ended_at,
      },
    };
  });

async function assertPersonalBillingSession() {
  const { getRequestHeader } = await import("@tanstack/react-start/server");
  const { POV_SESSION_HEADER } = await import("@/lib/pov/pov-rules");
  if (getRequestHeader(POV_SESSION_HEADER)) throw new Error("Only the account holder can manage billing.");
}

async function assertMyMember(userId: string) {
  await assertPersonalBillingSession();
  const m = await findMemberByUser(userId);
  if (!m) throw new Error("No member account.");
  if (!m.stripe_subscription_id) throw new Error("No subscription on file.");
  return m;
}

const CancelInput = z.object({ reason: z.string().optional(), details: z.string().optional() });
export const cancelJfMembership = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => CancelInput.parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context as any;
    const member = await assertMyMember(userId);
    const s = await loadSettings();
    const { apiKey } = resolveStripeKey(s, "cancel");
    const sub = await stripeFetch(`/subscriptions/${member.stripe_subscription_id}`, {
      method: "POST",
      body: formEncode({ cancel_at_period_end: "true" }),
      apiKey,
    });
    await applyStripeStateToMember(member.id, sub, s.hold_price_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (data.reason || data.details) {
      await supabaseAdmin.from("jf_cancellation_feedback").insert({
        member_id: member.id, reason: data.reason ?? null, details: data.details ?? null,
      });
    }
    const cancel_at = nowIsoFromUnix(sub.cancel_at) ?? nowIsoFromUnix(sub.current_period_end);
    await fireMemberSms(member.id, "subscription_cancelled", {
      cancel_at: cancel_at ? new Date(cancel_at).toLocaleDateString() : "",
    });
    return { ok: true, cancel_at };
  });

/**
 * Keep Membership — clear cancel_at_period_end on the EXISTING Stripe
 * subscription. Never creates a new subscription; preserves the same
 * billing period and price; idempotent against repeated clicks.
 */
export const keepMembership = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context as any;
    const member = await assertMyMember(userId);
    if (member.cross_account_locked) throw new Error("This membership is under manual review. Please contact support.");
    const s = await loadSettings();
    const { apiKey } = resolveStripeKey(s, "keep");

    // Cross-account / stale ref safety: read the current subscription first.
    const { sub: current, missing } = await safeFetchSubscription(member.stripe_subscription_id!, apiKey);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (missing || !current) {
      await recordSyncWarning({ supabaseAdmin, memberId: member.id, reason: "keep_membership_missing_subscription", metadata: { stripe_subscription_id: member.stripe_subscription_id } });
      throw new Error("Your subscription could not be located. Please use Restart Membership instead.");
    }
    if (!current.cancel_at_period_end) {
      // Already kept — idempotent no-op, just resync.
      await applyStripeStateToMember(member.id, current, s.hold_price_id);
      return { ok: true, already_kept: true };
    }
    const sub = await stripeFetch(`/subscriptions/${member.stripe_subscription_id}`, {
      method: "POST",
      body: formEncode({ cancel_at_period_end: "false" }),
      apiKey,
    });
    await applyStripeStateToMember(member.id, sub, s.hold_price_id);
    await recordKeepMembershipTransition({ supabaseAdmin, memberId: member.id, subscriptionId: sub.id });
    await fireMemberSms(member.id, "subscription_reactivated", {
      price: s.monthly_price_display ?? "$29/month USD",
    });
    return { ok: true };
  });

/**
 * Restart Membership — open a fresh Stripe Checkout for a member whose
 * previous subscription was fully ended (or cannot be located). Reuses the
 * existing app_members row, blocks if an active/trialing/past_due
 * subscription already exists, refuses cross-account references, and uses
 * an idempotency key so repeated clicks don't create duplicate subs.
 */
const RestartInput = z.object({ origin: z.string().url() });
export const restartMembership = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => RestartInput.parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context as any;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await assertPersonalBillingSession();
    const member = await findMemberByUser(userId);
    if (!member) throw new Error("No member account found.");
    if (member.cross_account_locked) {
      await recordCrossAccountWarning({ supabaseAdmin, memberId: member.id, reason: "restart_blocked_cross_account_locked" });
      throw new Error("This membership is under manual review. Please contact support.");
    }
    const s = await loadSettings();
    if (!s.monthly_price_id) throw new Error("Membership pricing isn't configured. Please contact support.");
    const { apiKey, mode } = resolveStripeKey(s, "restart");

    // Validate any existing Stripe customer in the CURRENT mode. If the
    // saved id doesn't exist in this mode it could be a cross-account /
    // wrong-mode reference — never overwrite, fall back to email signup.
    let reuseCustomerId: string | null = null;
    if (member.stripe_customer_id) {
      const { customer, missing } = await safeFetchCustomer(member.stripe_customer_id, apiKey);
      if (missing) {
        await recordSyncWarning({ supabaseAdmin, memberId: member.id, reason: "restart_customer_not_found", metadata: { mode, stripe_customer_id: member.stripe_customer_id } });
      } else if (customer && !customer.deleted) {
        // Duplicate-subscription prevention: block restart if the customer
        // already has an active / trialing / past_due / unpaid subscription.
        const active = await listActiveSubscriptionsForCustomer(member.stripe_customer_id, apiKey);
        if (active.length > 0) {
          await recordDuplicateBlocked({ supabaseAdmin, memberId: member.id, reason: "active_stripe_subscription_exists", metadata: { count: active.length, ids: active.map((s: any) => s.id) } });
          // Resync state so the UI catches up.
          await applyStripeStateToMember(member.id, active[0], s.hold_price_id);
          throw new Error("You already have an active subscription. Refresh this page to see your current plan.");
        }
        reuseCustomerId = member.stripe_customer_id;
      }
    }

    // Local guard against repeated clicks creating two checkouts in flight.
    const lastAttempt = member.last_restart_attempt_at ? new Date(member.last_restart_attempt_at).getTime() : 0;
    const recent = Date.now() - lastAttempt < 30_000;
    await supabaseAdmin.from("app_members").update({ last_restart_attempt_at: new Date().toISOString() }).eq("id", member.id);

    const body: Record<string, string> = {
      mode: "subscription",
      "line_items[0][price]": s.monthly_price_id!,
      "line_items[0][quantity]": "1",
      success_url: `${data.origin}/portal/membership?restarted=1`,
      cancel_url: `${data.origin}/portal/membership?restart_cancelled=1`,
      allow_promotion_codes: "true",
      "automatic_tax[enabled]": "true",
      billing_address_collection: "required",
      // Explicitly disable tax ID collection on restart: when enabled it
      // requires customer_update[name]=auto on the existing customer, and
      // any drift in the Stripe account default would block the session
      // with "Tax ID collection requires updating business name on the
      // customer." Restart doesn't need a tax ID — disable to be safe.
      "tax_id_collection[enabled]": "false",
      "metadata[kind]": "jf_membership",
      "metadata[restart_member_id]": member.id,
      "subscription_data[metadata][kind]": "jf_membership",
      "subscription_data[metadata][email_lc]": (member.email ?? "").toLowerCase(),
      "subscription_data[metadata][restart_member_id]": member.id,
    };
    if (reuseCustomerId) {
      body.customer = reuseCustomerId;
      // Tax ID collection on an existing customer requires Stripe to be
      // allowed to update the customer's business name/address from the
      // checkout form. Without these, Stripe rejects the session with
      // "Tax ID collection requires updating business name on the customer."
      body["customer_update[name]"] = "auto";
      body["customer_update[address]"] = "auto";
      body["customer_update[shipping]"] = "auto";
    } else {
      body.customer_email = member.email!;
    }

    // Idempotency key: same member + same minute = same checkout session.
    // Defeats double-clicks but allows a genuine retry after a minute.
    const idempotencyKey = `jf-restart-${member.id}-${Math.floor(Date.now() / 60_000)}`;
    const session = await stripeFetch("/checkout/sessions", {
      method: "POST",
      body: formEncode(body),
      apiKey,
      idempotencyKey,
    });
    await recordRestartTransition({ supabaseAdmin, memberId: member.id, reason: recent ? "rapid_repeat" : undefined, metadata: { session_id: session.id, mode } });
    return { url: session.url as string, session_id: session.id };
  });

/* ───── ADMIN: cross-account lock ───── */

const LockInput = z.object({ member_id: z.string().uuid(), locked: z.boolean(), reason: z.string().max(500).optional() });
export const adminSetCrossAccountLock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => LockInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("app_members").update({
      cross_account_locked: data.locked,
      sync_warning_reason: data.locked ? (data.reason ?? "admin_cross_account_lock") : null,
      sync_warning_at: data.locked ? new Date().toISOString() : null,
    }).eq("id", data.member_id);
    return { ok: true };
  });

export const freezeJfMembership = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context as any;
    const member = await assertMyMember(userId);
    const s = await loadSettings();
    const { apiKey } = resolveStripeKey(s, "freeze");
    const resumesAt = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
    const sub = await stripeFetch(`/subscriptions/${member.stripe_subscription_id}`, {
      method: "POST",
      body: formEncode({
        "pause_collection[behavior]": "void",
        "pause_collection[resumes_at]": String(resumesAt),
      }),
      apiKey,
    });
    await applyStripeStateToMember(member.id, sub, s.hold_price_id);
    await fireMemberSms(member.id, "subscription_frozen", {
      resumes_on: new Date(resumesAt * 1000).toLocaleDateString(),
    });
    return { ok: true, paused_until: nowIsoFromUnix(resumesAt) };
  });

export const switchToHoldPlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context as any;
    const member = await assertMyMember(userId);
    const s = await loadSettings();
    if (!s.hold_price_id) throw new Error("Hold Plan price isn't configured yet.");
    const { apiKey } = resolveStripeKey(s, "hold");
    // Get current sub to find item id
    const current = await stripeFetch(`/subscriptions/${member.stripe_subscription_id}`, { apiKey });
    const itemId = current.items?.data?.[0]?.id;
    if (!itemId) throw new Error("Subscription has no item.");
    const sub = await stripeFetch(`/subscriptions/${member.stripe_subscription_id}`, {
      method: "POST",
      body: formEncode({
        [`items[0][id]`]: itemId,
        [`items[0][price]`]: s.hold_price_id,
        proration_behavior: "none",
        cancel_at_period_end: "false",
        "pause_collection": "",
      }),
      apiKey,
    });
    await applyStripeStateToMember(member.id, sub, s.hold_price_id);
    await fireMemberSms(member.id, "subscription_hold_plan", {
      hold_price: s.hold_price_display ?? "$9/month USD",
    });
    return { ok: true };
  });

export const reactivateFullMembership = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context as any;
    const member = await assertMyMember(userId);
    const s = await loadSettings();
    if (!s.monthly_price_id) throw new Error("Membership price isn't configured.");
    const { apiKey } = resolveStripeKey(s, "reactivate");
    const current = await stripeFetch(`/subscriptions/${member.stripe_subscription_id}`, { apiKey });
    const itemId = current.items?.data?.[0]?.id;
    if (!itemId) throw new Error("Subscription has no item.");
    const sub = await stripeFetch(`/subscriptions/${member.stripe_subscription_id}`, {
      method: "POST",
      body: formEncode({
        [`items[0][id]`]: itemId,
        [`items[0][price]`]: s.monthly_price_id,
        proration_behavior: "create_prorations",
        cancel_at_period_end: "false",
        "pause_collection": "",
      }),
      apiKey,
    });
    await applyStripeStateToMember(member.id, sub, s.hold_price_id);
    await fireMemberSms(member.id, "subscription_reactivated", {
      price: s.monthly_price_display ?? "$29/month USD",
    });
    return { ok: true };
  });

const PortalInput = z.object({ return_url: z.string().url() });
export const openBillingPortal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => PortalInput.parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context as any;
    await assertPersonalBillingSession();
    const member = await findMemberByUser(userId);
    if (!member?.stripe_customer_id) throw new Error("No billing account found.");
    const s = await loadSettings();
    const { apiKey } = resolveStripeKey(s, "portal");
    const portal = await stripeFetch("/billing_portal/sessions", {
      method: "POST",
      body: formEncode({ customer: member.stripe_customer_id, return_url: data.return_url }),
      apiKey,
    });
    return { url: portal.url as string };
  });

export const syncMyStripeStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context as any;
    const member = await assertMyMember(userId);
    const s = await loadSettings();
    const { apiKey } = resolveStripeKey(s, "sync");
    const sub = await stripeFetch(`/subscriptions/${member.stripe_subscription_id}`, { apiKey });
    await applyStripeStateToMember(member.id, sub, s.hold_price_id);
    return { ok: true, subscription_status: statusFromSubscription(sub, s.hold_price_id) };
  });

/* ───── ADMIN ───── */

async function assertAdmin(ctx: any) {
  const { supabase, userId } = ctx;
  const { data } = await supabase.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
  if (!data) throw new Error("Admin required");
}

export const adminGetJfSettings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdminView(context as any);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin.from("jf_membership_settings").select("*").eq("id", true).maybeSingle();
    const diagnostics = getStripeKeyDiagnostics();
    const mode: StripeMode = ((data as any)?.stripe_mode === "test" ? "test" : "live");
    const key_available_for_mode = !!getStripeKeyForMode(mode);
    return {
      settings: data,
      stripe: {
        ...diagnostics,
        configured_mode: mode,
        key_available_for_mode,
        mismatch: !key_available_for_mode,
      },
    };
  });

const SettingsInput = z.object({
  monthly_price_id: z.string().optional().nullable(),
  monthly_price_display: z.string().optional(),
  hold_price_id: z.string().optional().nullable(),
  hold_price_display: z.string().optional(),
  trial_days: z.number().int().min(0).max(60).optional(),
  upgrade_coaching_url: z.string().url().optional().nullable().or(z.literal("")),
  support_email: z.string().email().optional().nullable().or(z.literal("")),
  refund_policy: z.string().optional(),
  stripe_mode: z.enum(["test", "live"]).optional(),
  public_checkout_enabled: z.boolean().optional(),
});
export const adminUpdateJfSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SettingsInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const patch: any = { ...data, updated_at: new Date().toISOString() };
    if (patch.upgrade_coaching_url === "") patch.upgrade_coaching_url = null;
    if (patch.support_email === "") patch.support_email = null;
    const { error } = await supabaseAdmin.from("jf_membership_settings").update(patch).eq("id", true);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

const MemberIdInput = z.object({ member_id: z.string().uuid() });

async function loadMemberOrThrow(memberId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin.from("app_members").select("*").eq("id", memberId).maybeSingle();
  if (!data) throw new Error("Member not found.");
  return data;
}

export const adminSyncMemberStripe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => MemberIdInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const m = await loadMemberOrThrow(data.member_id);
    if (!m.stripe_subscription_id) return { ok: false, reason: "No subscription on file." };
    const s = await loadSettings();
    const { apiKey } = resolveStripeKey(s, "adminSync");
    const sub = await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, { apiKey });
    await applyStripeStateToMember(m.id, sub, s.hold_price_id);
    return { ok: true, subscription_status: statusFromSubscription(sub, s.hold_price_id) };
  });

export const adminCancelMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => MemberIdInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const m = await loadMemberOrThrow(data.member_id);
    if (!m.stripe_subscription_id) throw new Error("No subscription.");
    const s = await loadSettings();
    const { apiKey } = resolveStripeKey(s, "adminCancel");
    const sub = await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, {
      method: "POST",
      body: formEncode({ cancel_at_period_end: "true" }),
      apiKey,
    });
    await applyStripeStateToMember(m.id, sub, s.hold_price_id);
    await fireMemberSms(m.id, "subscription_cancelled");
    await writeBillingAudit(context, m.id, "subscription_cancel_at_period_end", {
      subscription_id: m.stripe_subscription_id,
      cancel_at: nowIsoFromUnix(sub.cancel_at) ?? nowIsoFromUnix(sub.current_period_end),
    });
    return { ok: true };
  });

/**
 * Cancel the Stripe subscription immediately. Access ends now
 * (no automatic refund). Local state is only mutated after Stripe confirms.
 */
export const adminCancelMemberImmediately = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => MemberIdInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const m = await loadMemberOrThrow(data.member_id);
    if (!m.stripe_subscription_id) throw new Error("No subscription.");
    const s = await loadSettings();
    const { apiKey } = resolveStripeKey(s, "adminCancelNow");
    const sub = await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, {
      method: "DELETE",
      apiKey,
    });
    await applyStripeStateToMember(m.id, sub, s.hold_price_id);
    await fireMemberSms(m.id, "subscription_cancelled");
    await writeBillingAudit(context, m.id, "subscription_cancel_immediately", {
      subscription_id: m.stripe_subscription_id,
      canceled_at: nowIsoFromUnix(sub.canceled_at),
    });
    return { ok: true };
  });

/**
 * Undo a scheduled cancellation — clears cancel_at_period_end. Only works
 * while Stripe still shows the subscription as active/trialing with the
 * flag set; a fully canceled subscription cannot be revived here.
 */
export const adminUndoScheduledCancel = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => MemberIdInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const m = await loadMemberOrThrow(data.member_id);
    if (!m.stripe_subscription_id) throw new Error("No subscription.");
    const s = await loadSettings();
    const { apiKey } = resolveStripeKey(s, "adminUndoCancel");
    const current = await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, { apiKey });
    if (!current.cancel_at_period_end) {
      return { ok: true, noop: true };
    }
    if (current.status === "canceled") {
      throw new Error("This subscription is already fully cancelled and cannot be resumed.");
    }
    const sub = await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, {
      method: "POST",
      body: formEncode({ cancel_at_period_end: "false" }),
      apiKey,
    });
    await applyStripeStateToMember(m.id, sub, s.hold_price_id);
    await writeBillingAudit(context, m.id, "subscription_cancel_undone", {
      subscription_id: m.stripe_subscription_id,
    });
    return { ok: true };
  });

/**
 * Fetch the live Stripe subscription so the admin UI can render an
 * authoritative "Manage Subscription" panel (plan, amount, interval,
 * next payment, scheduled cancel date) without waiting for a webhook.
 */
export const adminGetMemberSubscription = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => MemberIdInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const m = await loadMemberOrThrow(data.member_id);
    if (!m.stripe_subscription_id) {
      return { has_subscription: false as const };
    }
    const s = await loadSettings();
    const { apiKey, mode } = resolveStripeKey(s, "adminGetSubscription");
    const { sub, missing } = await safeFetchSubscription(m.stripe_subscription_id, apiKey);
    if (missing || !sub) {
      return { has_subscription: false as const, missing: true, stripe_mode: mode };
    }
    const item = sub.items?.data?.[0];
    const price = item?.price;
    const product = price?.product;
    const amount_cents = typeof price?.unit_amount === "number" ? price.unit_amount : null;
    const currency = price?.currency ?? "usd";
    const interval = price?.recurring?.interval ?? null;
    const interval_count = price?.recurring?.interval_count ?? 1;
    return {
      has_subscription: true as const,
      stripe_mode: mode,
      subscription_id: sub.id,
      status: sub.status as string,
      display_status: statusFromSubscription(sub, s.hold_price_id),
      cancel_at_period_end: !!sub.cancel_at_period_end,
      cancel_at: nowIsoFromUnix(sub.cancel_at),
      canceled_at: nowIsoFromUnix(sub.canceled_at),
      current_period_end: nowIsoFromUnix(sub.current_period_end),
      trial_end: nowIsoFromUnix(sub.trial_end),
      plan: {
        price_id: price?.id ?? null,
        product_id: typeof product === "string" ? product : product?.id ?? null,
        nickname: price?.nickname ?? null,
        amount_cents,
        currency,
        interval,
        interval_count,
      },
    };
  });

/**
 * Best-effort audit trail for billing actions. Never throws — a failure
 * to log must not block the Stripe mutation from succeeding.
 */
async function writeBillingAudit(
  ctx: any,
  memberId: string,
  action: string,
  details: Record<string, unknown>,
) {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("admin_audit_log").insert({
      action,
      actor_user_id: ctx?.userId ?? null,
      target_table: "app_members",
      target_id: memberId,
      details: details as any,
    } as any);
  } catch (e) {
    console.error("[jf-billing] audit log failed", e);
  }
}

export const adminFreezeMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => MemberIdInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const m = await loadMemberOrThrow(data.member_id);
    if (!m.stripe_subscription_id) throw new Error("No subscription.");
    const s = await loadSettings();
    const { apiKey } = resolveStripeKey(s, "adminFreeze");
    const resumesAt = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
    const sub = await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, {
      method: "POST",
      body: formEncode({ "pause_collection[behavior]": "void", "pause_collection[resumes_at]": String(resumesAt) }),
      apiKey,
    });
    await applyStripeStateToMember(m.id, sub, s.hold_price_id);
    await fireMemberSms(m.id, "subscription_frozen", {
      resumes_on: new Date(resumesAt * 1000).toLocaleDateString(),
    });
    return { ok: true };
  });

export const adminHoldPlanMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => MemberIdInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const m = await loadMemberOrThrow(data.member_id);
    if (!m.stripe_subscription_id) throw new Error("No subscription.");
    const s = await loadSettings();
    if (!s.hold_price_id) throw new Error("Hold Plan price not configured.");
    const { apiKey } = resolveStripeKey(s, "adminHold");
    const current = await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, { apiKey });
    const itemId = current.items?.data?.[0]?.id;
    const sub = await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, {
      method: "POST",
      body: formEncode({ [`items[0][id]`]: itemId, [`items[0][price]`]: s.hold_price_id, proration_behavior: "none", "pause_collection": "" }),
      apiKey,
    });
    await applyStripeStateToMember(m.id, sub, s.hold_price_id);
    await fireMemberSms(m.id, "subscription_hold_plan", {
      hold_price: s.hold_price_display ?? "$9/month USD",
    });
    return { ok: true };
  });

export const adminReactivateMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => MemberIdInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const m = await loadMemberOrThrow(data.member_id);
    if (!m.stripe_subscription_id) throw new Error("No subscription.");
    const s = await loadSettings();
    if (!s.monthly_price_id) throw new Error("Monthly price not configured.");
    const { apiKey } = resolveStripeKey(s, "adminReactivate");
    const current = await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, { apiKey });
    const itemId = current.items?.data?.[0]?.id;
    const sub = await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, {
      method: "POST",
      body: formEncode({ [`items[0][id]`]: itemId, [`items[0][price]`]: s.monthly_price_id, proration_behavior: "create_prorations", cancel_at_period_end: "false", "pause_collection": "" }),
      apiKey,
    });
    await applyStripeStateToMember(m.id, sub, s.hold_price_id);
    await fireMemberSms(m.id, "subscription_reactivated", {
      price: s.monthly_price_display ?? "$29/month USD",
    });
    return { ok: true };
  });

export const adminCompAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ member_id: z.string().uuid(), months: z.number().int().min(1).max(36).default(1) }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const expiresAt = new Date(Date.now() + data.months * 30 * 24 * 3600 * 1000).toISOString();
    await supabaseAdmin.from("app_members").update({
      subscription_status: "Active",
      status: "Active",
      current_period_end: expiresAt,
    }).eq("id", data.member_id);
    await supabaseAdmin.rpc("apply_default_member_access", { _member_id: data.member_id });
    await supabaseAdmin.from("member_access").update({ active: true, expires_at: expiresAt }).eq("member_id", data.member_id);
    return { ok: true };
  });

/* ─────────────────────────────────────────────────────────────────────
   Admin: Grant temporary access (manual override with expiry date)
   ───────────────────────────────────────────────────────────────────── */

const GrantTempAccessInput = z.object({
  member_id: z.string().uuid(),
  days: z.number().int().min(1).max(3650),
  note: z.string().optional(),
});

export const adminGrantTemporaryAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => GrantTempAccessInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const expiresAt = new Date(Date.now() + data.days * 86_400_000).toISOString();
    await supabaseAdmin
      .from("app_members")
      .update({
        manual_access_override: true,
        manual_access_disabled: false,
        access_end_date: expiresAt,
        admin_access_note: data.note ?? null,
        status: "Active",
      })
      .eq("id", data.member_id);
    // Ensure member_access rows are active for the grant period
    await supabaseAdmin
      .from("member_access")
      .update({ active: true, expires_at: expiresAt })
      .eq("member_id", data.member_id);
    // Record transition
    try {
      await (supabaseAdmin as any).from("member_access_transitions").insert({
        member_id: data.member_id,
        transition_type: "admin_grant_temporary",
        new_status: "Active",
        note: data.note ?? `Temporary access granted for ${data.days} day(s)`,
        triggered_by: "admin",
      });
    } catch {
      // non-fatal if table doesn't exist yet
    }
    return { ok: true, access_end_date: expiresAt };
  });

/* ─────────────────────────────────────────────────────────────────────
   Admin: Extend trial by N days
   ───────────────────────────────────────────────────────────────────── */

const ExtendTrialInput = z.object({
  member_id: z.string().uuid(),
  days: z.number().int().min(1).max(365),
});

export const adminExtendTrial = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => ExtendTrialInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const m = await loadMemberOrThrow(data.member_id);
    const currentTrialEnd = m.trial_end_at ? new Date(m.trial_end_at) : new Date();
    const newTrialEnd = new Date(
      Math.max(currentTrialEnd.getTime(), Date.now()) + data.days * 86_400_000,
    ).toISOString();
    await supabaseAdmin
      .from("app_members")
      .update({ trial_end_at: newTrialEnd, status: "Trialing" })
      .eq("id", data.member_id);
    if (m.stripe_subscription_id) {
      const s = await loadSettings();
      const { apiKey } = resolveStripeKey(s, "adminExtendTrial");
      await stripeFetch(`/subscriptions/${m.stripe_subscription_id}`, {
        method: "POST",
        body: formEncode({ trial_end: String(Math.floor(new Date(newTrialEnd).getTime() / 1000)) }),
        apiKey,
      }).catch(() => {}); // best-effort Stripe update
    }
    return { ok: true, trial_end_at: newTrialEnd };
  });

/* ─────────────────────────────────────────────────────────────────────
   Admin: Set hard access end date
   ───────────────────────────────────────────────────────────────────── */

const SetAccessEndDateInput = z.object({
  member_id: z.string().uuid(),
  access_end_date: z.string().nullable(),
  note: z.string().optional(),
});

export const adminSetAccessEndDate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => SetAccessEndDateInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin
      .from("app_members")
      .update({
        access_end_date: data.access_end_date,
        admin_access_note: data.note ?? null,
      })
      .eq("id", data.member_id);
    return { ok: true };
  });

/* ─────────────────────────────────────────────────────────────────────
   Admin: Revoke access (kill switch)
   ───────────────────────────────────────────────────────────────────── */

const RevokeAccessInput = z.object({
  member_id: z.string().uuid(),
  note: z.string().optional(),
});

export const adminRevokeAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => RevokeAccessInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin
      .from("app_members")
      .update({
        manual_access_disabled: true,
        manual_access_override: false,
        admin_access_note: data.note ?? "Access revoked by admin",
      })
      .eq("id", data.member_id);
    await supabaseAdmin
      .from("member_access")
      .update({ active: false })
      .eq("member_id", data.member_id);
    try {
      await (supabaseAdmin as any).from("member_access_transitions").insert({
        member_id: data.member_id,
        transition_type: "admin_revoke",
        new_status: "Deactivated",
        note: data.note ?? "Access revoked by admin",
        triggered_by: "admin",
      });
    } catch {
      // non-fatal
    }
    return { ok: true };
  });
