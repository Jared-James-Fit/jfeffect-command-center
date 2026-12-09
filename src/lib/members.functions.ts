import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { normalizePhoneToE164 } from "@/lib/phone-e164";
import { assertAdminView, withoutCredentials } from "@/lib/permissions.server";
import { withoutCoachingClients } from "@/lib/membership";

function genToken(len = 32) {
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  return Array.from(arr).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function assertAdmin(ctx: any) {
  const { supabase, userId } = ctx;
  const { data } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "admin")
    .maybeSingle();
  if (!data) throw new Error("Admin required");
}

/**
 * "Delete member" never deletes on the spot: the account goes to Recently
 * deleted for 30 days (account_delete_by_admin), restorable until then; the
 * purge job deletes it for good after, chat history kept
 * (account-deletion.server.ts).
 */
export const deleteAdminMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { memberId: string; reason?: string }) =>
    z.object({ memberId: z.string().uuid(), reason: z.string().max(500).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabase, userId } = context as any;
    // Every recurring charge stops first (lifecycle.server.ts); Stripe refusing stops the delete.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: member } = await supabaseAdmin.from("app_members").select("user_id").eq("id", data.memberId).maybeSingle();
    const { data: own } = member?.user_id
      ? await supabaseAdmin.from("clients").select("id").eq("user_id", member.user_id).order("created_at").limit(1).maybeSingle()
      : await supabaseAdmin.from("clients").select("id").eq("prepared_member_id", data.memberId).maybeSingle();
    const { staffDeletion } = await import("@/lib/lifecycle.server");
    const step = await staffDeletion(supabase, supabaseAdmin as any, userId, (own as any)?.id ?? null);
    const { data: res, error } = await supabase.rpc("account_delete_by_admin", {
      _client_id: null,
      _member_id: data.memberId,
      _reason: data.reason ?? null,
    });
    if (error) throw new Error(error.message);
    await step.after(res);
    return {
      success: true,
      kept: false as const,
      binned: true as const,
      purgeAfter: (res?.purge_after ?? null) as string | null,
    };
  });

/* ---------- list / read ---------- */

export const listMembers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { accountType?: string; status?: string } | undefined) => i ?? {})
  .handler(async ({ data, context }) => {
    const { viewOnly } = await assertAdminView(context as any);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let q = supabaseAdmin.from("app_members").select("*").order("created_at", { ascending: false });
    if (data.accountType) q = q.eq("account_type", data.accountType);
    if (data.status) q = q.eq("status", data.status);
    const [{ data: rows, error }, { data: clientRows, error: clientErr }, { data: binned }] = await Promise.all([
      q,
      // only coaching clients come out: a JF member's own client row (service tier
      // self_serve) is the same person as the membership, listed here
      supabaseAdmin.from("clients").select("user_id, email").eq("service_tier", "coaching"),
      // accounts in Recently deleted are listed there, not here
      (supabaseAdmin as any).from("account_deletions").select("member_id").eq("status", "pending"),
    ]);
    if (error) throw new Error(error.message);
    if (clientErr) throw new Error(clientErr.message);
    const members = withoutCoachingClients(rows ?? [], clientRows ?? []);
    const inBin = new Set(((binned ?? []) as Array<{ member_id: string | null }>).map((b) => b.member_id).filter(Boolean));
    // A member who deactivated (or whose account was) shows under Deactivated: their own record says so.
    const userIds = members.map((m: any) => m.user_id).filter(Boolean);
    const { data: own } = userIds.length
      ? await supabaseAdmin.from("clients").select("user_id, status, deactivate_at").in("user_id", userIds)
      : { data: [] as any[] };
    const off = new Map(((own ?? []) as any[]).map((c) => [c.user_id, c]));
    const listed = members
      .filter((m: any) => !inBin.has(m.id))
      .map((m: any) => {
        const c = off.get(m.user_id);
        return c?.status === "Deactivated" ? { ...m, deactivated: true } : c?.deactivate_at ? { ...m, deactivates_at: c.deactivate_at } : m;
      });
    return { members: viewOnly ? listed.map(withoutCredentials) : listed };
  });

export const getMember = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { memberId: string }) => z.object({ memberId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { viewOnly } = await assertAdminView(context as any);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: member } = await supabaseAdmin.from("app_members").select("*").eq("id", data.memberId).maybeSingle();
    if (!member) throw new Error("Not found");
    const { data: access } = await supabaseAdmin.from("member_access").select("*").eq("member_id", data.memberId);
    return { member: viewOnly ? withoutCredentials(member) : member, access: access ?? [] };
  });

/* ---------- create / update ---------- */

const UpdateMemberInput = z.object({
  memberId: z.string().uuid(),
  full_name: z.string().optional(),
  status: z.enum(["Active","Trial","Past Due","Cancelled","Expired","Deactivated","Archived"]).optional(),
  account_type: z.enum(["app_member","program_only","jf_member"]).optional(),
  messaging_permission: z.enum(["none","support_only","upgrade_only"]).optional(),
  admin_notes: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  sms_opt_out: z.boolean().optional(),
  manual_access_override: z.boolean().optional(),
  manual_access_disabled: z.boolean().optional(),
  access_end_date: z.string().nullable().optional(),
  admin_access_note: z.string().nullable().optional(),
});

export const updateAppMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => UpdateMemberInput.parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { memberId, ...patch } = data;
    if (patch.phone !== undefined && patch.phone !== null && patch.phone !== "") {
      const normalized = normalizePhoneToE164(patch.phone);
      if (!normalized) {
        throw new Error("Invalid phone number. Use 10 digits for US/Canada, or include the country code with a + prefix.");
      }
      patch.phone = normalized;
    }
    const { data: prev } = await supabaseAdmin.from("app_members").select("account_type").eq("id", memberId).maybeSingle();
    const { error } = await supabaseAdmin.from("app_members").update(patch).eq("id", memberId);
    if (error) throw new Error(error.message);
    if (patch.account_type && prev?.account_type !== patch.account_type) {
      await supabaseAdmin.rpc("apply_default_member_access", { _member_id: memberId });
    }
    return { ok: true };
  });

/* ---------- defaults ---------- */

export const applyDefaultMemberAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { memberId: string }) => z.object({ memberId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: inserted, error } = await supabaseAdmin.rpc("apply_default_member_access", { _member_id: data.memberId });
    if (error) throw new Error(error.message);
    return { inserted: (inserted as number) ?? 0 };
  });

export const listMemberDefaults = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { accountType: string }) => z.object({ accountType: z.string() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdminView(context as any);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows } = await supabaseAdmin
      .from("member_access_defaults")
      .select("access_level_key, enabled")
      .eq("account_type", data.accountType);
    return { keys: (rows ?? []).filter((r: any) => r.enabled).map((r: any) => r.access_level_key) };
  });

/* ---------- setup / reset links ---------- */

function getOrigin() {
  return process.env.PUBLIC_APP_URL || process.env.SITE_URL || "";
}

export const generateSetupLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { memberId: string }) => z.object({ memberId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const setup_token = genToken();
    const setup_token_expires_at = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
    const { data: row, error } = await supabaseAdmin
      .from("app_members")
      .update({ setup_token, setup_token_expires_at })
      .eq("id", data.memberId)
      .is("onboarding", null)
      .is("user_id", null)
      .select("email")
      .single();
    if (error) throw new Error(error.message);
    const origin = getOrigin();
    const link = `${origin}/member-setup?token=${setup_token}`;
    return { link, email: row.email };
  });

export const generatePasswordResetLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { memberId: string }) => z.object({ memberId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row } = await supabaseAdmin.from("app_members").select("email").eq("id", data.memberId).maybeSingle();
    if (!row?.email) throw new Error("Member has no email");
    const origin = getOrigin();
    const { data: link, error } = await supabaseAdmin.auth.admin.generateLink({
      type: "recovery",
      email: row.email,
      options: { redirectTo: `${origin}/reset-password` },
    });
    if (error) throw new Error(error.message);
    return { link: link.properties.action_link, email: row.email };
  });

/* ---------- access grants ---------- */

export const grantAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({
    memberId: z.string().uuid(),
    accessKey: z.string().min(1),
    source: z.enum(["subscription","one_time","admin_grant"]).default("admin_grant"),
    expiresAt: z.string().nullable().optional(),
  }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("member_access").insert({
      member_id: data.memberId,
      access_level_key: data.accessKey,
      source: data.source,
      expires_at: data.expiresAt ?? null,
      active: true,
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const revokeAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { accessId: string }) => z.object({ accessId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("member_access").update({ active: false }).eq("id", data.accessId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/* ---------- member-side: read own profile ---------- */

export const getCurrentMember = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data: member, error: memberError } = await supabase.from("app_members").select("*").eq("user_id", userId).maybeSingle();
    if (memberError) throw new Error(memberError.message);
    if (!member) return { member: null, access: [] };
    const { data: access, error: accessError } = await supabase
      .from("member_access")
      .select("*")
      .eq("member_id", member.id)
      .eq("active", true);
    // A failed read must retry. Returning empty grants redirects an active member to billing.
    if (accessError) throw new Error(accessError.message);
    // the iPhone app: a self-serve member's access is the free account's (option B, native-purchases.ts)
    const { accessForShell } = await import("@/lib/native-purchases");
    const { digitalPaidAllowedFor } = await import("@/lib/native-purchases.server");
    return { member, access: accessForShell((access ?? []) as any[], await digitalPaidAllowedFor(userId)) };
  });

/* ---------- self: update own marketing preferences ---------- */

const UpdateMyMarketingPrefsInput = z.object({
  email_marketing_opt_in: z.boolean().optional(),
  sms_marketing_on: z.boolean().optional(),
});

export const updateMyMarketingPrefs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => UpdateMyMarketingPrefsInput.parse(i))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: member } = await supabase
      .from("app_members").select("id").eq("user_id", userId).maybeSingle();
    if (!member) throw new Error("Member profile not found");
    const patch: {
      email_marketing_opt_in?: boolean;
      sms_opt_out?: boolean;
      sms_consent_at?: string;
    } = {};
    if (typeof data.email_marketing_opt_in === "boolean") {
      patch.email_marketing_opt_in = data.email_marketing_opt_in;
    }
    if (typeof data.sms_marketing_on === "boolean") {
      if (data.sms_marketing_on) {
        patch.sms_opt_out = false;
        patch.sms_consent_at = new Date().toISOString();
      } else {
        patch.sms_opt_out = true;
      }
    }
    if (Object.keys(patch).length === 0) return { ok: true };
    const { error } = await supabase
      .from("app_members").update(patch).eq("id", member.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/* ---------- public: redeem setup token ---------- */

const RedeemInput = z.object({
  token: z.string().min(20).max(128),
  password: z.string().min(8).max(72),
});

export const redeemSetupToken = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) => RedeemInput.parse(i))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: member, error } = await supabaseAdmin
      .from("app_members")
      .select("*")
      .eq("setup_token", data.token)
      .maybeSingle();
    if (error || !member?.email || member.onboarding) throw new Error("Invalid setup link");
    if (member.setup_token_expires_at) {
      const expiresAt = Date.parse(member.setup_token_expires_at);
      if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
        throw new Error("Setup link expired — ask the admin for a new one");
      }
    }

    const email = member.email;
    // Find or create auth user
    let userId = member.user_id as string | null;
    if (!userId) {
      // Look up existing user by email
      const { data: list } = await supabaseAdmin.auth.admin.listUsers();
      const existing = list.users.find((u: any) => (u.email || "").toLowerCase() === email.toLowerCase());
      if (existing) {
        // Never reset a team login's password from a member setup link.
        const { STAFF_ROLES } = await import("@/lib/account-recovery-lookup.server");
        const { data: staff } = await supabaseAdmin.from("user_roles").select("role").eq("user_id", existing.id).in("role", [...STAFF_ROLES] as any).limit(1);
        if (staff && staff.length) throw new Error("This setup link can't be used for that email. Ask the admin for a new one.");
        userId = existing.id;
        await supabaseAdmin.auth.admin.updateUserById(existing.id, { password: data.password });
      } else {
        const { data: created, error: cErr } = await supabaseAdmin.auth.admin.createUser({
          email,
          password: data.password,
          email_confirm: true,
          user_metadata: { full_name: member.full_name },
        });
        if (cErr) throw new Error(cErr.message);
        userId = created.user.id;
      }
    } else {
      await supabaseAdmin.auth.admin.updateUserById(userId, { password: data.password });
    }

    await supabaseAdmin
      .from("app_members")
      .update({ user_id: userId, setup_token: null, setup_token_expires_at: null })
      .eq("id", member.id);

    return { ok: true, email };
  });
/* ---------- membership → coaching (one athlete record) ---------- */

/** A member's client row and tier, plus the coaches an admin can hand them to. */
export const getMemberCoachingState = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { memberId: string }) => z.object({ memberId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdminView(context as any);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: member } = await supabaseAdmin.from("app_members").select("id, user_id").eq("id", data.memberId).maybeSingle();
    const { data: client } = member?.user_id
      ? await supabaseAdmin.from("clients").select("id, service_tier, status, assigned_coach_id").eq("user_id", member.user_id).maybeSingle()
      : { data: null };
    const { data: coaches } = await supabaseAdmin.from("coaches").select("id, full_name, first_name, last_name").eq("archived", false).order("full_name");
    return {
      clientId: (client as any)?.id ?? null,
      tier: ((client as any)?.service_tier ?? null) as "coaching" | "self_serve" | null,
      assignedCoachId: (client as any)?.assigned_coach_id ?? null,
      coaches: ((coaches ?? []) as any[]).map((c) => ({ id: c.id as string, name: (c.full_name || [c.first_name, c.last_name].filter(Boolean).join(" ") || "Coach") as string })),
    };
  });

/**
 * Upgrade a JF member to coaching: same client row (so every workout, PR and
 * photo they logged comes with them), tier flipped to coaching, a coach
 * assigned, and they start as a New Client (coaching onboarding forms, the
 * agreement and check-ins switch on). Billing for coaching is set up
 * separately, as for any client: this never touches Stripe.
 */
export const moveMemberToCoaching = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ memberId: z.string().uuid(), coachId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: member } = await supabaseAdmin.from("app_members").select("id, user_id, account_type").eq("id", data.memberId).maybeSingle();
    if (!member?.user_id) throw new Error("This member hasn't signed in yet, so there's no account to move.");
    let { data: client } = await supabaseAdmin.from("clients").select("id, service_tier").eq("user_id", member.user_id).maybeSingle();
    if (!client) {
      await (supabaseAdmin as any).rpc("ensure_member_client", { _member_id: member.id });
      ({ data: client } = await supabaseAdmin.from("clients").select("id, service_tier").eq("user_id", member.user_id).maybeSingle());
    }
    if (!client) throw new Error("Couldn't find this member's account.");
    const { data: coach } = await supabaseAdmin.from("coaches").select("id").eq("id", data.coachId).eq("archived", false).maybeSingle();
    if (!coach) throw new Error("Pick an active coach.");
    const { error } = await supabaseAdmin
      .from("clients")
      .update({ service_tier: "coaching", status: "New Client", assigned_coach_id: data.coachId } as any)
      .eq("id", (client as any).id);
    if (error) throw new Error(error.message);
    // the plan change is part of the account's history (never fails the move)
    await (supabaseAdmin as any)
      .from("account_lifecycle_events")
      .insert({
        client_id: (client as any).id,
        user_id: member.user_id,
        event: "moved_to_coaching",
        actor_user_id: (context as any).userId,
        actor_role: "admin",
        details: {},
      })
      .then(() => null, () => null);
    return { clientId: (client as any).id as string };
  });

/** Resolve the athlete by its prepared membership or linked login. */
export const resolveMemberClientFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ memberId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { db } = await assertAdminView(context as any);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const member = await supabaseAdmin.from("app_members").select("user_id").eq("id", data.memberId).maybeSingle();
    if (member.error || !member.data) throw new Error("Could not find this member.");
    const q = db.from("clients").select("id");
    const client = await (member.data.user_id
      ? q.eq("user_id", member.data.user_id)
      : q.eq("prepared_member_id", data.memberId)).maybeSingle();
    if (client.error) throw new Error("Could not verify the linked client profile.");
    return { clientId: client.data?.id ?? null };
  });

/** Read membership metadata only after checking both staff membership access and client access. */
export const getClientMemberLinkFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ clientId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { db } = await assertAdminView(context as any);
    const client = await db.from("clients").select("user_id, prepared_member_id").eq("id", data.clientId).maybeSingle();
    if (client.error || !client.data) throw new Error("Could not verify this client.");
    if (!client.data.user_id && !client.data.prepared_member_id) return null;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const memberQuery = supabaseAdmin.from("app_members")
      .select("id, account_type, status, subscription_status, stripe_subscription_id, avatar_url, phone, sms_opt_out, sms_consent_at, date_of_birth, address_line1, emergency_contact_name, emergency_contact_phone, goals, goals_tags, experience_level, training_background, committed_training_days, is_admin_sandbox, manual_access_override, manual_access_disabled, access_end_date, in_grace, cancel_at, current_period_end");
    const member = await (client.data.user_id
      ? memberQuery.eq("user_id", client.data.user_id)
      : memberQuery.eq("id", client.data.prepared_member_id!)).maybeSingle();
    if (member.error) throw new Error("Could not read membership.");
    if (!member.data) return null;
    const { setupMissing } = await import("@/lib/member-setup-steps");
    const { isMemberAccessActive } = await import("@/lib/memberAccess");
    return { id: member.data.id, type: member.data.account_type, status: member.data.status, subscription: member.data.subscription_status, accessActive: isMemberAccessActive(member.data), missing: member.data.is_admin_sandbox || member.data.account_type !== "jf_member" ? [] : setupMissing(member.data), applies: member.data.account_type === "jf_member" && !member.data.is_admin_sandbox };
  });

/** Coaching-relevant setup only, and only for a verified staff/client relationship.
 * No credentials, raw onboarding blobs, payment details or unlinked member records.
 */
export const getStaffClientIntakeFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ clientId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context: actorContext }) => {
    const { coachPovReadContext } = await import("@/lib/pov/coach-pov-read-context.server");
    const { context, grant } = await coachPovReadContext(actorContext);
    const db = context.supabase;
    if (!grant) {
      const { data: roles, error } = await db.from("user_roles").select("role").eq("user_id", context.userId);
      if (error) throw error;
      if (!roles?.some(r => r.role === "admin")) {
        if (!roles?.some(r => r.role === "coach")) throw new Error("Staff access required.");
        const { data: ids, error: scopeError } = await db.rpc("coached_client_ids");
        if (scopeError || !Array.isArray(ids) || !ids.includes(data.clientId)) throw new Error("This client is not on your roster.");
      }
    }
    // The caller's RLS / POV scope must authorize the exact client on every read.
    const { data: client, error } = await db.from("clients")
      .select("id,user_id,prepared_member_id,profile_picture_url").eq("id", data.clientId).maybeSingle();
    if (error || !client) throw new Error("Could not verify this client.");
    let avatarUrl = client.profile_picture_url;
    if (!client.user_id && !client.prepared_member_id) return { avatarUrl, answers: null, setup: null };
    const fields = "id,full_name,account_type,is_admin_sandbox,subscription_status,stripe_subscription_id,avatar_url,phone,sms_opt_out,sms_consent_at,date_of_birth,address_line1,address_city,address_state,address_zip,address_country,emergency_contact_name,emergency_contact_phone,goals,goals_tags,experience_level,training_background,committed_training_days,committed_training_frequency,height_cm,biological_sex,activity_level,dietary_preferences,food_restrictions,units_preference,setup_completed_at";
    // A normal staff login has already passed role + roster + client RLS checks.
    // POV never uses the service role: retain the grant-bound database proof.
    const memberDb = grant ? db : (await import("@/integrations/supabase/client.server")).supabaseAdmin;
    const query = memberDb.from("app_members").select(fields);
    const { data: member, error: memberError } = await (client.user_id
      ? query.eq("user_id", client.user_id)
      : query.eq("id", client.prepared_member_id!)).maybeSingle();
    if (memberError) throw new Error("Could not load saved intake.");
    const { fillStaffAvatars } = await import("@/lib/staff-avatar-fallback.server");
    const [identity] = await fillStaffAvatars(db, [{ client_id: client.id, user_id: client.user_id, member_id: client.prepared_member_id, avatar_url: avatarUrl || member?.avatar_url || null }]);
    avatarUrl = identity.avatar_url;
    if (!member) return { avatarUrl, answers: null, setup: null };
    const { memberSetupSummary } = await import("@/lib/member-setup-steps");
    const setup = memberSetupSummary(member);
    // Explicit projection: the Stripe subscription ID is used only for the
    // existing free/paid setup rule and is never returned to the coach.
    const { id, account_type, is_admin_sandbox, subscription_status, stripe_subscription_id, avatar_url, ...answers } = member;
    return { avatarUrl, answers, setup };
  });
