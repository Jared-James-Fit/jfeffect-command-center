import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  RECOVERY_BASE_URL,
  RESET_PATH,
  PER_IDENTIFIER_PER_MINUTE,
  PER_IDENTIFIER_PER_HOUR,
  PER_IP_PER_HOUR,
  passwordIsValid,
  maskEmail,
  maskPhone,
  normalizePhoneE164,
  looksLikeEmail,
} from "./account-recovery.constants";
import { assertAdminView } from "@/lib/permissions.server";

// ─────────────────────────────── helpers (server-only) ──────────────────────

async function sha256(input: string): Promise<string> {
  const enc = new TextEncoder().encode(input);
  const buf = await crypto.subtle.digest("SHA-256", enc);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function getClientIp(): string | null {
  // Cloudflare sets cf-connecting-ip itself; the first x-forwarded-for value
  // is whatever the caller typed, so it's only a fallback off Cloudflare.
  const cf = getRequestHeader("cf-connecting-ip");
  if (cf) return cf.trim();
  const xff = getRequestHeader("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return getRequestHeader("x-real-ip") ?? null;
}

/**
 * Who a recovery request is for: the login first, exactly, and only ever a
 * phone saved on that login's own records (account-recovery-lookup.server.ts).
 * Either way the reset goes to the login's own email: texts are off (Dec
 * 2026). Never throws if not found: recovery is intentionally silent about
 * account existence.
 */
async function lookupUser(
  supabaseAdmin: any,
  identifier: string,
): Promise<{
  userId: string | null;
  email: string | null;
  phoneE164: string | null;
}> {
  const { lookupRecoveryTarget } = await import("./account-recovery-lookup.server");
  return lookupRecoveryTarget(supabaseAdmin, identifier, looksLikeEmail(identifier));
}

/** Increment + return the count for a (identifier, kind, window-bucket) combo. */
async function bumpRateLimit(
  supabaseAdmin: any,
  identifier: string,
  kind: string,
  windowMs: number,
): Promise<number> {
  const bucket = new Date(Math.floor(Date.now() / windowMs) * windowMs).toISOString();
  const { data: existing } = await supabaseAdmin
    .from("recovery_rate_limits")
    .select("id, count")
    .eq("identifier", identifier)
    .eq("kind", kind)
    .eq("window_start", bucket)
    .maybeSingle();
  if (existing) {
    await supabaseAdmin
      .from("recovery_rate_limits")
      .update({ count: existing.count + 1 })
      .eq("id", existing.id);
    return existing.count + 1;
  }
  await supabaseAdmin.from("recovery_rate_limits").insert({
    identifier,
    kind,
    window_start: bucket,
    count: 1,
  });
  return 1;
}

async function logEvent(
  supabaseAdmin: any,
  row: Record<string, unknown>,
): Promise<void> {
  try {
    await supabaseAdmin.from("password_reset_events").insert(row);
  } catch {
    /* never let audit failure break the flow */
  }
}

async function dispatchEmailReset(
  supabaseAdmin: any,
  email: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const { error } = await supabaseAdmin.auth.resetPasswordForEmail(email, {
      redirectTo: `${RECOVERY_BASE_URL}${RESET_PATH}`,
    });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}

// ──────────────────────────────── PUBLIC: request reset ─────────────────────

const RequestSchema = z.object({
  identifier: z.string().trim().min(3).max(200),
});

export const requestAccountRecovery = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => RequestSchema.parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ip = getClientIp();
    const ua = getRequestHeader("user-agent") ?? null;
    const normalized = looksLikeEmail(data.identifier)
      ? data.identifier.trim().toLowerCase()
      : normalizePhoneE164(data.identifier) ?? data.identifier;

    // IP rate limit (10/hour)
    if (ip) {
      const ipCount = await bumpRateLimit(supabaseAdmin, ip, "ip_hour", 60 * 60_000);
      if (ipCount > PER_IP_PER_HOUR) {
        await logEvent(supabaseAdmin, {
          actor_kind: "self",
          channel: "both",
          outcome: "rate_limited",
          ip,
          user_agent: ua,
          metadata: { scope: "ip_hour" },
        });
        return { ok: true } as const;
      }
    }
    // Per-identifier rate limits
    const minuteCount = await bumpRateLimit(supabaseAdmin, normalized, "id_min", 60_000);
    const hourCount = await bumpRateLimit(supabaseAdmin, normalized, "id_hour", 60 * 60_000);
    if (minuteCount > PER_IDENTIFIER_PER_MINUTE || hourCount > PER_IDENTIFIER_PER_HOUR) {
      await logEvent(supabaseAdmin, {
        actor_kind: "self",
        channel: "both",
        outcome: "rate_limited",
        ip,
        user_agent: ua,
        metadata: { scope: minuteCount > PER_IDENTIFIER_PER_MINUTE ? "id_min" : "id_hour" },
      });
      return { ok: true } as const;
    }

    const { userId, email, phoneE164 } = await lookupUser(supabaseAdmin, data.identifier);

    // Always behave the same to the caller — short-circuit cleanly when no match
    if (!userId) {
      await logEvent(supabaseAdmin, {
        actor_kind: "self",
        channel: looksLikeEmail(data.identifier) ? "email" : "sms",
        outcome: "requested",
        ip,
        user_agent: ua,
        metadata: { matched: false },
      });
      return { ok: true } as const;
    }

    // Texts are off (SMS_ENABLED, Dec 2026): the reset goes by email only, to
    // the login's own email, whether they typed it or a phone on their records.
    // A login with no email gets nothing (logged as no_email).
    const emailResult = email ? await dispatchEmailReset(supabaseAdmin, email) : null;

    await logEvent(supabaseAdmin, {
      target_user_id: userId,
      target_email_masked: maskEmail(email),
      target_phone_masked: maskPhone(phoneE164),
      actor_kind: "self",
      channel: "email",
      destination_masked: maskEmail(email),
      outcome: emailResult?.ok ? "email_sent" : "failed",
      error_code: emailResult?.error || (email ? null : "no_email"),
      ip,
      user_agent: ua,
    });

    return { ok: true } as const;
  });

// ──────────────────────────────── PUBLIC: validate token ────────────────────

export const validateRecoveryToken = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ token: z.string().min(10).max(200) }).parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const hash = await sha256(data.token);
    const { data: row } = await supabaseAdmin
      .from("password_recovery_tokens")
      .select("id, expires_at, consumed_at, attempts_remaining")
      .eq("token_hash", hash)
      .maybeSingle();
    if (!row) return { valid: false, reason: "invalid" } as const;
    if (row.consumed_at) return { valid: false, reason: "consumed" } as const;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      return { valid: false, reason: "expired" } as const;
    }
    if ((row.attempts_remaining ?? 0) <= 0) {
      return { valid: false, reason: "attempts" } as const;
    }
    return { valid: true } as const;
  });

// ──────────────────────────────── PUBLIC: consume token ─────────────────────

export const consumeRecoveryToken = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        token: z.string().min(10).max(200),
        newPassword: z.string().min(10).max(256),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    if (!passwordIsValid(data.newPassword)) {
      throw new Error("Password does not meet the requirements.");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ip = getClientIp();
    const ua = getRequestHeader("user-agent") ?? null;
    const hash = await sha256(data.token);

    const { data: row } = await supabaseAdmin
      .from("password_recovery_tokens")
      .select("id, user_id, expires_at, consumed_at, attempts_remaining")
      .eq("token_hash", hash)
      .maybeSingle();
    if (!row) {
      await logEvent(supabaseAdmin, {
        actor_kind: "self",
        channel: "sms",
        outcome: "token_invalid",
        ip,
        user_agent: ua,
      });
      throw new Error("This recovery link is no longer valid.");
    }
    if (row.consumed_at) throw new Error("This recovery link has already been used.");
    if (new Date(row.expires_at).getTime() < Date.now()) {
      throw new Error("This recovery link has expired.");
    }
    if ((row.attempts_remaining ?? 0) <= 0) {
      throw new Error("Too many attempts on this recovery link.");
    }

    // Atomically decrement attempts first
    await supabaseAdmin
      .from("password_recovery_tokens")
      .update({ attempts_remaining: row.attempts_remaining - 1 })
      .eq("id", row.id);

    const { error: pwErr } = await supabaseAdmin.auth.admin.updateUserById(row.user_id, {
      password: data.newPassword,
    });
    if (pwErr) {
      await logEvent(supabaseAdmin, {
        target_user_id: row.user_id,
        actor_kind: "self",
        channel: "sms",
        outcome: "failed",
        error_code: pwErr.message,
        ip,
        user_agent: ua,
      });
      throw new Error(pwErr.message);
    }

    // Mark token consumed
    await supabaseAdmin
      .from("password_recovery_tokens")
      .update({ consumed_at: new Date().toISOString() })
      .eq("id", row.id);

    // Revoke other sessions. (auth.admin.signOut takes a session's access
    // token, not a user id, so the old call here never signed anyone out.)
    try {
      const { error: revokeErr } = await (supabaseAdmin as any).rpc("revoke_user_sessions", { _uid: row.user_id });
      if (revokeErr) console.warn("[account-recovery] session revoke failed", revokeErr.message);
    } catch {
      /* non-fatal */
    }

    // No "your password was changed" text any more: texts are off (Dec 2026).
    // These links were only ever texted, so none are made now; one sent before
    // still works until it expires.

    await logEvent(supabaseAdmin, {
      target_user_id: row.user_id,
      actor_kind: "self",
      channel: "sms",
      outcome: "reset_success",
      ip,
      user_agent: ua,
    });

    return { ok: true } as const;
  });

// ──────────────────────────────── ADMIN: initiate reset ─────────────────────

const AdminSchema = z.object({
  target_user_id: z.string().uuid(),
  channel: z.enum(["email", "sms", "both"]),
});

export const adminSendPasswordReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => AdminSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as any;
    const { data: isAdmin } = await supabase.rpc("has_role", {
      _user_id: userId,
      _role: "admin",
    });
    if (!isAdmin) throw new Error("Forbidden");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ip = getClientIp();
    const ua = getRequestHeader("user-agent") ?? null;

    // Resolve target email + phone
    const { data: u } = await supabaseAdmin.auth.admin.getUserById(data.target_user_id);
    const email = u?.user?.email?.toLowerCase() ?? null;
    let phone: string | null = null;
    const { data: m } = await supabaseAdmin
      .from("app_members")
      .select("phone")
      .eq("user_id", data.target_user_id)
      .maybeSingle();
    if (m?.phone) phone = normalizePhoneE164(m.phone);
    if (!phone) {
      const { data: c } = await supabaseAdmin
        .from("clients")
        .select("phone")
        .eq("user_id", data.target_user_id)
        .maybeSingle();
      if (c?.phone) phone = normalizePhoneE164(c.phone);
    }
    if (!phone) {
      const { data: co } = await supabaseAdmin
        .from("coaches")
        .select("phone")
        .eq("user_id", data.target_user_id)
        .maybeSingle();
      if (co?.phone) phone = normalizePhoneE164(co.phone);
    }

    // Texts are off (SMS_ENABLED, Dec 2026): whichever channel was asked for,
    // the reset goes to the login's own email only.
    const emailResult = email ? await dispatchEmailReset(supabaseAdmin, email) : null;
    // The reply keeps its old shape (sms_sent / partial no longer happen).
    const outcome = (emailResult?.ok ? "email_sent" : "failed") as "email_sent" | "sms_sent" | "partial" | "failed";

    await logEvent(supabaseAdmin, {
      target_user_id: data.target_user_id,
      target_email_masked: maskEmail(email),
      target_phone_masked: maskPhone(phone),
      initiated_by: userId,
      actor_kind: "admin",
      channel: "email",
      destination_masked: maskEmail(email),
      outcome,
      error_code: emailResult?.error || (email ? null : "no_email"),
      ip,
      user_agent: ua,
    });

    return {
      ok: true,
      outcome,
      emailSent: !!emailResult?.ok,
      smsSent: false,
      emailMasked: maskEmail(email),
      phoneMasked: maskPhone(phone),
    } as const;
  });

// ──────────────────────────────── ADMIN: list events ────────────────────────

export const listPasswordResetEvents = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ target_user_id: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { db: supabase } = await assertAdminView(context as any);
    const { data: rows } = await supabase
      .from("password_reset_events")
      .select("*")
      .eq("target_user_id", data.target_user_id)
      .order("created_at", { ascending: false })
      .limit(50);
    return { events: rows ?? [] };
  });