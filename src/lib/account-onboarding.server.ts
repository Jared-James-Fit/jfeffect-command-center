import { createHmac, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  accessContact,
  ACCOUNT_KINDS,
  onboardingSummary,
  type AccountKind,
  type AccountRef,
  type PreparedAccount,
} from "@/lib/account-onboarding";
import { cleanInviteEmail, maskEmail, SETUP_INVITE_DAYS } from "@/lib/setup-invite";
import { normalizePhoneToE164 } from "@/lib/phone-e164";
import { loginForEmail } from "@/lib/account-recovery-lookup.server";
import { appOrigin } from "@/lib/staff-invites.server";

const tables = {
  client: "clients",
  member: "app_members",
  coach: "coaches",
  staff: "staff_invites",
} as const;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const unavailable = "This invitation expired or was replaced. Ask JF Effect for a new link.";
const waitMs = 60_000;

type DbContext = { supabase: typeof supabaseAdmin; userId: string };
type Row = {
  id: string;
  email: string | null;
  phone: string | null;
  user_id?: string | null;
  redeemed_user_id?: string | null;
  onboarding: PreparedAccount | null;
  first_name?: string | null;
  last_name?: string | null;
  full_name?: string | null;
  status: string;
  source?: string | null;
  archived?: boolean;
  portal_access_disabled?: boolean;
  manual_access_disabled?: boolean;
  last_signed_in_at?: string | null;
  prepared_member_id?: string | null;
  invite_sent_at?: string | null;
  setup_token?: string | null;
};
type Contact = { email?: string; phone?: string };
type Match = { kind: AccountKind | "team"; id: string };
type InvitationAction = "send" | "resend" | "copy" | "revoke";

async function assertAdmin({ supabase, userId }: DbContext) {
  const { data, error } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "admin")
    .maybeSingle();
  if (error || !data) throw new Error("Admin required.");
}

export function contactValues(data: Contact) {
  return {
    email: cleanInviteEmail(data.email) ?? (data.email?.trim().toLowerCase() || null),
    phone: normalizePhoneToE164(data.phone ?? "") ?? (data.phone?.trim() || null),
  };
}

export async function prepare(
  context: DbContext,
  input: AccountRef &
    Contact & { name: string; firstName?: string; lastName?: string } & Record<string, unknown>,
) {
  await assertAdmin(context);
  const { kind, ...fields } = input;
  const { data, error } = await supabaseAdmin.rpc("prepare_account", {
    _kind: kind,
    _fields: { ...fields, ...contactValues(input) } as never,
    _actor: context.userId,
  });
  if (error) throw new Error(error.message);
  return data as Match & { existing: boolean };
}

async function rowFor(ref: AccountRef): Promise<Row> {
  const { data, error } = await supabaseAdmin
    .from(tables[ref.kind])
    .select("*")
    .eq("id", ref.id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Account could not be found.");
  return data as unknown as Row;
}

function login(row: Row) {
  return row.user_id ?? row.redeemed_user_id;
}

function restricted(row: Row) {
  return !!(
    row.archived ||
    row.portal_access_disabled ||
    row.manual_access_disabled ||
    [
      "Archived",
      "Deleted",
      "revoked",
      "Deactivated",
      "Suspended",
      "Inactive",
      "Cancelled",
      "Paused",
    ].includes(row.status)
  );
}

export async function readOnboarding(context: DbContext, ref: AccountRef) {
  await assertAdmin(context);
  const row = await rowFor(ref);
  const linkedLogin = login(row);
  const active = !!(
    row.onboarding?.activatedAt ||
    row.last_signed_in_at ||
    (linkedLogin &&
      (ref.kind === "member" ||
        ref.kind === "staff" ||
        (ref.kind === "coach" && row.status !== "Pending Invite")))
  );
  const pending =
    !active &&
    !!(
      row.onboarding?.key ||
      (!row.onboarding &&
        (row.invite_sent_at || row.setup_token || row.status === "Pending Invite"))
    );
  return {
    ...onboardingSummary({ kind: ref.kind, email: row.email, phone: row.phone, active, pending }),
    email: row.email,
    phone: row.phone,
    firstName: row.first_name,
    lastName: row.last_name,
    restricted: restricted(row),
    legacy: !row.onboarding && !!linkedLogin && !active,
    canRevoke:
      pending && !linkedLogin && !!(row.onboarding?.key || row.invite_sent_at || row.setup_token),
    linkAvailable: !!row.onboarding?.key && Date.parse(row.onboarding.expiresAt ?? "") > Date.now(),
  };
}

async function write(
  ref: AccountRef,
  row: Row,
  patch: { onboarding?: PreparedAccount; setup_token?: null; setup_token_expires_at?: null },
) {
  const state = { onboarding: patch.onboarding ? { ...patch.onboarding } : undefined };
  let query = (
    ref.kind === "member" || ref.kind === "staff"
      ? supabaseAdmin
          .from(tables[ref.kind])
          .update({
            ...state,
            setup_token: patch.setup_token,
            setup_token_expires_at: patch.setup_token_expires_at,
          })
      : supabaseAdmin.from(tables[ref.kind]).update(state)
  ).eq("id", ref.id);
  query = row.onboarding
    ? query.eq("onboarding", JSON.stringify(row.onboarding))
    : query.is("onboarding", null);
  query = row.email === null ? query.is("email", null) : query.eq("email", row.email);
  query = row.phone === null ? query.is("phone", null) : query.eq("phone", row.phone);
  const loginColumn = ref.kind === "staff" ? "redeemed_user_id" : "user_id";
  query = query.is(loginColumn, null);
  const { data, error } = await query.select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Account setup changed. Refresh and try again.");
}

export async function saveContact(
  context: DbContext,
  ref: AccountRef & Contact & { firstName?: string; lastName?: string },
) {
  await assertAdmin(context);
  const row = await rowFor(ref);
  if (login(row)) throw new Error("This account already has a login. Update its account details.");
  if (row.prepared_member_id) throw new Error("Update the linked membership’s access details.");
  const patch = contactValues(ref);
  const changed = row.email !== patch.email || row.phone !== patch.phone;
  const { error } = await supabaseAdmin.rpc("save_prepared_account_contact", {
    _kind: ref.kind,
    _id: ref.id,
    _expected: row.onboarding ? { ...row.onboarding } : null,
    _email: patch.email,
    _phone: patch.phone,
    _first: ref.firstName ?? null,
    _last: ref.lastName || null,
  } as never);
  if (error) throw new Error(error.message);
  return { revoked: changed && !!row.onboarding?.key };
}

function signature(payload: string) {
  const secret = process.env.SETUP_INVITE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("Setup links are unavailable.");
  return createHmac("sha256", secret)
    .update("account-onboarding:" + payload)
    .digest("hex");
}

function setupUrl(ref: AccountRef, key: string) {
  const payload = [ref.kind, ref.id, key].join(".");
  const url = new URL("/setup", appOrigin());
  url.searchParams.set("access", payload + "." + signature(payload));
  return url.toString();
}

function decode(token: string) {
  const [rawKind, id, key, mac, extra] = token.split(".");
  const kind = ACCOUNT_KINDS.find((value) => value === rawKind);
  if (
    !kind ||
    !uuidPattern.test(id ?? "") ||
    !uuidPattern.test(key ?? "") ||
    !/^[a-f0-9]{64}$/.test(mac ?? "") ||
    extra !== undefined
  ) {
    throw new Error(unavailable);
  }
  const expected = signature([kind, id, key].join("."));
  if (!timingSafeEqual(Buffer.from(mac, "hex"), Buffer.from(expected, "hex")))
    throw new Error(unavailable);
  return { kind, id, key };
}

function live(row: Row) {
  return !!row.onboarding?.key && Date.parse(row.onboarding.expiresAt ?? "") > Date.now();
}

export async function manageInvitation(
  context: DbContext,
  ref: AccountRef,
  action: InvitationAction,
) {
  await assertAdmin(context);
  return changeAccountInvitation(ref, action);
}

// A server-only operation. Non-admin entry points must authorize the specific account first.
export async function changeAccountInvitation(ref: AccountRef, action: InvitationAction) {
  const row = await rowFor(ref);
  if (login(row)) throw new Error("This account already has a login.");
  if (row.prepared_member_id)
    throw new Error("Manage the invitation from the linked membership’s access setup.");
  if (action === "revoke") {
    if (!(row.onboarding?.key || row.setup_token || row.invite_sent_at))
      throw new Error("This invitation is no longer pending.");
    await write(ref, row, {
      onboarding: {},
      ...(ref.kind === "member" || ref.kind === "staff"
        ? { setup_token: null, setup_token_expires_at: null }
        : {}),
    });
    return { revoked: true as const };
  }
  if (restricted(row))
    throw new Error("This account is restricted. Review its access settings before inviting.");
  const method = accessContact(ref.kind, row.email, row.phone);
  if (!method)
    throw new Error(
      ref.kind === "coach" || ref.kind === "staff"
        ? "Enter a valid email for this team login."
        : "Enter a valid email or mobile number.",
    );
  if (action === "copy" && live(row)) return { link: setupUrl(ref, row.onboarding!.key!) };
  const now = Date.now();
  if (row.onboarding?.sendingAt && now - Date.parse(row.onboarding.sendingAt) < waitMs) {
    throw new Error("An invitation is being sent. Try again in a minute.");
  }
  if (action === "send" && live(row) && row.onboarding?.sentAt)
    throw new Error("An invitation is already pending.");
  if (
    action === "resend" &&
    row.onboarding?.sentAt &&
    now - Date.parse(row.onboarding.sentAt) < waitMs
  ) {
    throw new Error("The invitation was just sent. Wait a minute before resending.");
  }
  const isCopy = action === "copy";
  const useCurrent = action === "send" && live(row) && !row.onboarding?.sentAt;
  const key = useCurrent ? row.onboarding!.key! : crypto.randomUUID();
  const newState: PreparedAccount = {
    ...(useCurrent ? row.onboarding : {}),
    key,
    expiresAt: useCurrent
      ? row.onboarding!.expiresAt
      : new Date(now + SETUP_INVITE_DAYS * 86_400_000).toISOString(),
    ...(isCopy ? {} : { sendingAt: new Date(now).toISOString() }),
  };
  const link = setupUrl(ref, key);
  await write(ref, row, {
    onboarding: newState,
    ...(ref.kind === "member" || ref.kind === "staff"
      ? { setup_token: null, setup_token_expires_at: null }
      : {}),
  });
  if (isCopy) return { link };

  const delivery = await (async () => {
    if (method === "email") {
      const { sendTemplateEmail } = await import("@/lib/transactional-email.server");
      return sendTemplateEmail(supabaseAdmin, {
        template: "account-invitation",
        to: cleanInviteEmail(row.email)!,
        data: { siteName: "JF Effect", confirmationUrl: link },
        sensitive: true,
        idempotencyKey: "account-invitation:" + key,
      });
    }
    const { sendSms } = await import("@/lib/sms-gateway.server");
    const sms = await sendSms(supabaseAdmin, {
      category: "security",
      to: normalizePhoneToE164(row.phone ?? "")!,
      key: "account-invitation:" + key,
      clientId: ref.kind === "client" ? ref.id : null,
      memberId: ref.kind === "member" ? ref.id : null,
      body: "Your JF Effect account is ready. Open this link to set up access: " + link,
    });
    return { sent: sms.status === "sent" };
  })().catch(() => ({ sent: false as const }));

  // Record delivery only on the same version. Revocation, a contact edit, or
  // activation may have won while the provider was accepting the message.
  const { sendingAt: _claim, ...rest } = newState;
  await write(
    ref,
    { ...row, onboarding: newState },
    {
      onboarding: delivery.sent ? { ...rest, sentAt: new Date().toISOString() } : rest,
    },
  ).catch(() => {});
  return { sent: delivery.sent, method };
}

async function invitation(token: string) {
  const ref = decode(token);
  const row = await rowFor(ref);
  if (!live(row) || row.onboarding?.key !== ref.key || login(row) || restricted(row)) {
    throw new Error(unavailable);
  }
  return { ref, row };
}

export async function peekInvitation(token: string) {
  try {
    const { row } = await invitation(token);
    return {
      valid: true as const,
      emailHint: maskEmail(cleanInviteEmail(row.email) ?? row.onboarding?.verificationEmail),
      codeRequested: !!row.onboarding?.verificationEmail,
      emailEditable: !cleanInviteEmail(row.email),
    };
  } catch {
    return { valid: false as const };
  }
}

export async function emailSetupCode(token: string, typedEmail?: string) {
  const { ref, row } = await invitation(token);
  const email =
    cleanInviteEmail(row.email) ??
    cleanInviteEmail(typedEmail) ??
    row.onboarding?.verificationEmail;
  if (!email) throw new Error("Enter a valid email address.");
  if (
    row.onboarding?.verificationAt &&
    Date.now() - Date.parse(row.onboarding.verificationAt) < waitMs
  ) {
    throw new Error("A code was just requested. Check your inbox or try again in a minute.");
  }
  const { data: match, error: matchError } = await supabaseAdmin.rpc("prepared_account_match", {
    _email: email,
    _phone: null,
    _kind: ref.kind,
    _id: ref.id,
  } as never);
  if (matchError) throw new Error(matchError.message);
  if (match) throw new Error("That email already belongs to an account. Contact JF Effect.");

  const state: PreparedAccount = {
    ...row.onboarding,
    verificationAt: new Date().toISOString(),
    verificationEmail: email,
  };
  await write(ref, row, { onboarding: state });

  const staff = ref.kind === "coach" || ref.kind === "staff";
  const existing = await loginForEmail(supabaseAdmin as never, email);
  if (existing) {
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(existing);
    if (error || !data.user) throw new Error("Could not verify this email. Try again.");
    const meta = data.user.app_metadata;
    if (
      (staff && (meta.account_kind !== "staff" || meta.prepared_account !== ref.id)) ||
      (!staff && meta.account_kind === "staff")
    ) {
      throw new Error("That email needs a separate login for this account. Contact JF Effect.");
    }
  } else {
    const { error } = await supabaseAdmin.auth.admin.createUser({
      email,
      email_confirm: false,
      app_metadata: { prepared_account: ref.id, ...(staff ? { account_kind: "staff" } : {}) },
      user_metadata: {
        full_name: row.full_name || [row.first_name, row.last_name].filter(Boolean).join(" "),
      },
    });
    if (error) throw new Error("Could not start email verification. Try again.");
  }

  const { data, error } = await supabaseAdmin.auth.admin.generateLink({ type: "magiclink", email });
  if (error || !data.properties.email_otp) throw new Error("Could not create a code. Try again.");
  const { sendTemplateEmail } = await import("@/lib/transactional-email.server");
  const sent = await sendTemplateEmail(supabaseAdmin, {
    template: "account-setup-code",
    to: email,
    data: { siteName: "JF Effect", token: data.properties.email_otp },
    sensitive: true,
  });
  if (!sent.sent)
    throw new Error("The verification email could not be queued. Try again in a minute.");
  return { emailHint: maskEmail(email) };
}

export async function activateInvitation(token: string, code: string) {
  const { ref, row } = await invitation(token);
  const email = row.onboarding?.verificationEmail;
  if (!email) throw new Error("Request a verification code first.");
  const auth = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }).auth;
  const { callerIp, rateOk } = await import("@/lib/public-rate-limit.server");
  const ip = callerIp();
  if (
    !(await rateOk(supabaseAdmin as never, `prepared-account-code:${ref.key}`, 12, "10 minutes")) ||
    (ip && !(await rateOk(supabaseAdmin as never, `prepared-account-ip:${ip}`, 30, "10 minutes")))
  ) {
    throw new Error("Too many attempts. Wait a few minutes before trying again.");
  }
  const { data, error } = await auth.verifyOtp({ email, token: code, type: "email" });
  if (error || !data.user || !data.session)
    throw new Error("That code is invalid or expired. Request a new code.");
  const { error: activationError } = await supabaseAdmin.rpc("activate_prepared_account", {
    _kind: ref.kind,
    _id: ref.id,
    _invite: ref.key,
    _user: data.user.id,
  });
  if (activationError) throw new Error(activationError.message);
  let competitionId: string | null = null;
  if (ref.kind === "client" && row.source === "competition_handling") {
    const { data: handling } = await supabaseAdmin
      .from("competition_handling")
      .select("competition_id")
      .eq("client_id", ref.id)
      .neq("status", "cancelled")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    competitionId = handling?.competition_id ?? null;
  }
  return {
    competitionId,
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    email,
    newLogin: data.user.app_metadata.prepared_account === ref.id,
    staff: ref.kind === "coach" || ref.kind === "staff",
  };
}
