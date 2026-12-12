import { clientSetupScope, requireOwnClientSetup } from "./client-setup-scope.server";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  accessContact,
  ACCOUNT_KINDS,
  adminPasswordError,
  isPlaceholderLoginEmail,
  isTeamKind,
  onboardingSummary,
  phoneLoginEmail,
  signInDisplay,
  type AccountKind,
  type AccountRef,
  type PreparedAccount,
} from "@/lib/account-onboarding";
import { cleanInviteEmail, maskEmail, SETUP_INVITE_DAYS } from "@/lib/setup-invite";
import { normalizePhoneToE164 } from "@/lib/phone-e164";
import { loginForEmail } from "@/lib/account-recovery-lookup.server";
import { appOrigin } from "@/lib/staff-invites.server";
import { linkSigningKey } from "@/lib/link-signing-key.server";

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
  assigned_coach_id?: string | null;
  service_tier?: string | null;
  archived?: boolean;
  portal_access_disabled?: boolean;
  manual_access_disabled?: boolean;
  last_signed_in_at?: string | null;
  last_login_at?: string | null;
  role?: string;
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

// The business owner's own coach record is every client's default coach.
async function defaultCoachId(): Promise<string | null> {
  const { data: owner } = await supabaseAdmin.from("business_owners").select("user_id").order("created_at", { ascending: true, nullsFirst: false }).limit(1).maybeSingle();
  if (!owner?.user_id) return null;
  const { data } = await supabaseAdmin.from("coaches").select("id").eq("user_id", owner.user_id).eq("archived", false).eq("status", "Active").limit(1).maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

async function activeCoachId(id: string) {
  const { data } = await supabaseAdmin.from("coaches").select("id").eq("id", id).eq("archived", false).eq("status", "Active").maybeSingle();
  if (!data?.id) throw new Error("That coach is not available.");
  return data.id as string;
}

export async function listAssignableCoaches(context: DbContext) {
  const scope = await clientSetupScope(context);
  const { data, error } = await supabaseAdmin.from("coaches").select("id, full_name").eq("archived", false).eq("status", "Active").order("full_name");
  if (error) throw new Error("Could not load coaches.");
  const defaultId = await defaultCoachId();
  return { coaches: (data ?? []).map(c => ({ id: c.id as string, full_name: (c.full_name as string) ?? "Coach" })), selfId: scope.admin ? null : scope.coachId, defaultId };
}

export async function prepare(
  context: DbContext,
  input: AccountRef &
    Contact & { name: string; firstName?: string; lastName?: string } & Record<string, unknown>,
) {
  const scope = await clientSetupScope(context);
  const { kind, ...fields } = input;
  if (!scope.admin && kind !== "client") throw new Error("Only an administrator can create team or membership accounts.");
  const requested = typeof fields.coachId === "string" ? fields.coachId : null;
  let coachId: string | null;
  if (scope.admin) {
    if (requested) coachId = await activeCoachId(requested);
    else coachId = await defaultCoachId();
  } else {
    coachId = requested && requested !== scope.coachId ? await activeCoachId(requested) : scope.coachId;
  }
  const handedOff = !scope.admin && coachId !== scope.coachId;
  const prepared = scope.admin ? { ...fields, coachId: coachId ?? undefined } : {
    id: input.id, name: input.name, firstName: input.firstName, lastName: input.lastName,
    coachingType: typeof fields.coachingType === "string" ? fields.coachingType : "Online Coaching",
    coachId, callAccess: false,
  };
  const { data, error } = await supabaseAdmin.rpc("prepare_account", {
    _kind: kind,
    _fields: { ...prepared, ...contactValues(input) } as never,
    _actor: context.userId,
  });
  if (error) throw new Error(scope.admin ? error.message : "Could not create this client. Review the details or ask your team admin.");
  let result = data as Match & { existing: boolean };
  // A coach or team member can be the same person as a client or member: the
  // team login is separate. Create the team record, then give it those details.
  if (scope.admin && isTeamKind(kind) && result.existing && (result.kind === "client" || result.kind === "member")) {
    const contact = contactValues(input);
    if (!(await teamDuplicate({ kind, id: input.id }, contact.email, contact.phone))) {
      const again = await supabaseAdmin.rpc("prepare_account", {
        _kind: kind, _fields: { ...prepared, email: null, phone: null } as never, _actor: context.userId,
      });
      if (again.error) throw new Error(again.error.message);
      result = again.data as Match & { existing: boolean };
      if (result.kind === kind && result.id === input.id) {
        await saveTeamContact({ kind, id: input.id }, await rowFor({ kind, id: input.id }), contact, null, null);
      }
    }
  }
  if (!scope.admin) {
    // Never disclose a duplicate login or record outside the coach's roster.
    if (result.kind !== "client") throw new Error("These details may belong to an existing account. Ask your team admin.");
    // A client handed to another coach is theirs now; only a brand-new record may be handed off.
    if (handedOff) { if (result.existing) throw new Error("These details may belong to an existing account. Ask your team admin."); }
    else {
      try { await requireOwnClientSetup(context, result.id, scope.coachId); }
      catch { throw new Error("These details may belong to an existing account. Ask your team admin."); }
    }
  }
  return result;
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

async function authorizedSetupRow(context: DbContext, ref: AccountRef) {
  const scope = await clientSetupScope(context);
  if (!scope.admin) {
    if (ref.kind !== "client") throw new Error("Admin required.");
    await requireOwnClientSetup(context, ref.id, scope.coachId);
  }
  const row = await rowFor(ref);
  if (!scope.admin && (row.assigned_coach_id !== scope.coachId || row.prepared_member_id || row.service_tier !== "coaching" || restricted(row))) {
    throw new Error("This account is not available in your roster.");
  }
  return { row, scope };
}
export async function readOnboarding(context: DbContext, ref: AccountRef) {
  const authorized = await authorizedSetupRow(context, ref);
  const { scope } = authorized;
  const anyTest = await teamTestFor(ref, authorized.row);
  // A View as preview is invisible here: access setup reads what the record had before it.
  const previewing = !!anyTest?.preview;
  const row = previewing ? behindPreview(authorized.row, anyTest!) : authorized.row;
  const test = previewing ? null : anyTest;
  const linkedLogin = login(row);
  const contactEmail = test ? test.recipientEmail : row.email;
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
  // What the person signs in with, and whether it is still a mobile-number placeholder.
  let signIn: string | null = null;
  let emailNeeded = false;
  if (linkedLogin && !test && scope.admin) {
    const { data: auth } = await supabaseAdmin.auth.admin.getUserById(linkedLogin);
    if (auth.user) {
      signIn = signInDisplay(auth.user.email);
      emailNeeded = isPlaceholderLoginEmail(auth.user.email);
    }
  }
  return {
    ...onboardingSummary({ kind: ref.kind, email: contactEmail, phone: row.phone, active, pending }),
    signIn,
    emailNeeded,
    canSetPassword: scope.admin && !test && !row.prepared_member_id && (!!linkedLogin || !restricted(row)),
    email: contactEmail,
    phone: row.phone,
    canEditContact: scope.admin,
    firstName: row.first_name,
    lastName: row.last_name,
    restricted: restricted(row),
    canTest: canStartTeamTest(ref, row),
    previewing,
    testLogin: test ? { userId: test.userId, email: test.email } : null,
    legacy: !row.onboarding && !!linkedLogin && !active,
    canRevoke:
      pending && !linkedLogin && !!(row.onboarding?.key || row.invite_sent_at || row.setup_token),
    linkAvailable: !!row.onboarding?.key && Date.parse(row.onboarding.expiresAt ?? "") > Date.now(),
  };
}

type TeamRef = { kind: "coach" | "staff"; id: string };

function canStartTeamTest(ref: AccountRef, row: Row) {
  const uninvited = !login(row) && !restricted(row) && !row.invite_sent_at &&
    !row.setup_token && !row.last_login_at && !row.onboarding?.key && !row.onboarding?.activatedAt;
  return uninvited && (
    (ref.kind === "coach" && row.status === "Active") ||
    (ref.kind === "staff" && row.status === "draft" && row.role === "finance")
  );
}

type TestLogin = NonNullable<PreparedAccount["testLogin"]>;

function verifiedTest(ref: AccountRef, id: string, meta?: Record<string, unknown>): TestLogin | null {
  if (!meta || meta.account_kind !== "staff" || meta.prepared_account !== ref.id ||
      meta.test_kind !== ref.kind || meta.test_account !== ref.id) return null;
  return { userId: id, email: `test-${id}@staff.jfeffect.invalid`,
    recipientEmail: typeof meta.test_recipient_email === "string" ? meta.test_recipient_email : null,
    ...(meta.test_preview === true ? { preview: true } : {}) };
}

/**
 * View as on a coach who has no login yet. Unlike a test, a pending setup
 * link is allowed: the preview keeps it in `restore` and steps aside the
 * moment the coach opens it, or the admin sends, copies or sets anything.
 */
function canPreviewCoach(ref: AccountRef, row: Row) {
  return ref.kind === "coach" && row.status === "Active" && !row.archived && !login(row) &&
    !restricted(row) && !row.invite_sent_at && !row.setup_token && !row.onboarding?.activatedAt &&
    !row.onboarding?.testLogin;
}

/** The record as it was before a View as preview took its login slot. */
function behindPreview(row: Row, test: TestLogin): Row {
  return { ...row, user_id: null, redeemed_user_id: null, last_login_at: null,
    email: test.recipientEmail, onboarding: test.restore ?? null } as Row;
}

/** Retire a View as preview, if one holds this team record, and return the record as it now stands. */
async function endPreview(ref: AccountRef, row: Row): Promise<Row> {
  if (!isTeamKind(ref.kind)) return row;
  const test = await teamTestFor(ref, row);
  if (!test?.preview) return row;
  await retireTeamTestIdentity(ref as TeamRef, test.userId);
  return rowFor(ref);
}

/** Opens View as for an Active coach with no login: a preview login nobody can sign in to. */
export async function startCoachPreview(context: DbContext, coachId: string) {
  await assertTeamTestAdmin(context);
  const ref = { kind: "coach" as const, id: coachId };
  const row = await rowFor(ref);
  if (login(row)) return { ready: true };
  if (!canPreviewCoach(ref, row)) throw new Error("View as is available once this coach is Active.");
  // A random password no one sees: the preview is only ever entered through View as.
  await startTeamTest(context, ref, crypto.randomUUID() + crypto.randomUUID(), true);
  return { ready: true };
}

export async function teamTestFor(ref: AccountRef, row: Row) {
  if (ref.kind !== "coach" && ref.kind !== "staff") return null;
  if (row.onboarding?.testLogin) return row.onboarding.testLogin;
  const id = login(row);
  // The activation transaction replaces onboarding with its activatedAt timestamp.
  // The marked synthetic identity also lets a retry recover after an interrupted response.
  if (!id || row.email !== `test-${id}@staff.jfeffect.invalid`) return null;
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(id);
  if (error) throw new Error("Could not read the test login. Refresh this profile.");
  return verifiedTest(ref, id, data.user?.app_metadata);
}

async function assertTeamTestAdmin(context: DbContext) {
  const { data, error } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (error || !data) throw new Error("Confirm your administrator sign-in before managing test access.");
  // A read-only finance preview can simulate admin reads, but never this grant.
  await assertAdmin(context);
}

export async function startTeamTest(context: DbContext, ref: TeamRef, password: string, preview = false) {
  await assertTeamTestAdmin(context);
  const row = await rowFor(ref);
  if (!(preview ? canPreviewCoach(ref, row) : canStartTeamTest(ref, row))) {
    throw new Error("This profile is no longer available for testing.");
  }
  const id = crypto.randomUUID();
  const email = `test-${id}@staff.jfeffect.invalid`;
  // A preview keeps the setup link it stands in front of (without a half-sent claim).
  const { sendingAt: _sending, testLogin: _old, ...restore } = row.onboarding ?? {};
  const testLogin: TestLogin = { userId: id, email, recipientEmail: row.email,
    ...(preview ? { preview: true, restore } : {}) };
  const key = crypto.randomUUID();
  // The new identity initially has no team role. Auth hashes the password, and
  // the same locked activation RPC used for invitations grants the exact role.
  const created = await supabaseAdmin.auth.admin.createUser({
    id, email, password, email_confirm: true,
    app_metadata: { account_kind: "staff", prepared_account: ref.id, test_kind: ref.kind,
      test_account: ref.id, test_creator: context.userId, test_recipient_email: row.email,
      ...(preview ? { test_preview: true } : {}) },
    user_metadata: { full_name: row.full_name || [row.first_name, row.last_name].filter(Boolean).join(" ") },
  });
  if (created.error || created.data.user?.id !== id) throw new Error("Could not create a temporary team login.");
  try {
    await write(ref, row, { onboarding: { ...row.onboarding, testLogin, key, verificationEmail: email,
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() } });
    const { error } = await supabaseAdmin.rpc("activate_prepared_account", {
      _kind: ref.kind, _id: ref.id, _invite: key, _user: id,
    });
    if (error) throw new Error(error.message);
  } catch (error) {
    const current = await rowFor(ref).catch(() => null);
    if (!current || login(current) !== id) {
      if (current?.onboarding?.testLogin?.userId === id) await retireTeamTestIdentity(ref, id);
      else await disableTeamTestIdentity(ref, id);
      throw error;
    }
  }
  // A committed activation is recoverable through app_metadata even if this
  // presentation update fails. Match its unique login, never another draft.
  const linked = await rowFor(ref);
  if (login(linked) !== id) throw new Error("Testing was ended from another session.");
  const displayState = { ...linked.onboarding, testLogin };
  if (ref.kind === "staff") {
    await supabaseAdmin.from("staff_invites").update({ email: row.email || email, onboarding: displayState })
      .eq("id", ref.id).eq("redeemed_user_id", id).eq("email", email);
  } else {
    await supabaseAdmin.from("coaches").update({ email: row.email, onboarding: displayState })
      .eq("id", ref.id).eq("user_id", id).eq("email", email);
  }
  const { applyPreparedTeamPhoto } = await import("@/lib/team-profile-photo.server");
  await applyPreparedTeamPhoto(ref.kind, ref.id, id).catch(() => {});
  // A test should never suggest the recipient’s saved phone for MFA.
  if (ref.kind === "staff" && row.phone) {
    await supabaseAdmin.from("profiles").update({ phone: null }).eq("id", id).eq("phone", row.phone);
  }
  return { email, userId: id };
}

// Server-only. The caller must already have authorized the admin action. Every
// destructive Auth operation checks an immutable server-created marker first.
async function disableTeamTestIdentity(ref: TeamRef, id: string) {
  const { data, error: readError } = await supabaseAdmin.auth.admin.getUserById(id);
  const test = verifiedTest(ref, id, data.user?.app_metadata);
  if (readError || !test) throw new Error("This login does not belong to this test.");
  const { data: owner, error: ownerError } = await supabaseAdmin.from("business_owners")
    .select("user_id").eq("user_id", id).maybeSingle();
  if (ownerError || owner) throw new Error("Could not retire a protected login.");
  const { error: banError } = await supabaseAdmin.auth.admin.updateUserById(id, {
    ban_duration: "876000h", password: crypto.randomUUID() + crypto.randomUUID(),
    app_metadata: { test_ended_at: new Date().toISOString() },
  });
  if (banError) throw new Error("Could not disable the test login. Try again.");
  // Activation locks the same auth row and refuses banned logins, so either
  // its grant completed before the ban, or it can never take place.
  const { error: rolesError } = await supabaseAdmin.from("user_roles").delete().eq("user_id", id);
  if (rolesError) throw new Error("Could not remove test permissions. Try again.");
  return test;
}

export async function retireTeamTestIdentity(ref: TeamRef, id: string) {
  const test = await disableTeamTestIdentity(ref, id);
  const row = await rowFor(ref);
  // A preview hands back the setup link it stood in front of.
  const held = row.onboarding?.testLogin;
  const restore = held?.userId === id && held.preview ? (held.restore ?? {}) : {};
  if (login(row) === id) {
    const draft = { onboarding: restore, email: test.recipientEmail };
    const result = ref.kind === "staff"
      ? await supabaseAdmin.from("staff_invites").update({ ...draft, status: "draft", redeemed_user_id: null, redeemed_at: null })
          .eq("id", ref.id).eq("redeemed_user_id", id).eq("status", "redeemed")
      : await supabaseAdmin.from("coaches").update({ ...draft, user_id: null, last_login_at: null })
          .eq("id", ref.id).eq("user_id", id);
    if (result.error) throw new Error("Test access is off. Retry to restore the team draft.");
  } else if (row.onboarding?.testLogin?.userId === id && !login(row)) {
    await write(ref, row, { onboarding: restore });
  }
  // Enrolled methods remain isolated on the permanently retired identity.
  // A teammate's own verified invitation always creates a separate identity.
}

export async function endTeamTest(context: DbContext, ref: TeamRef, invite: boolean, testUserId: string) {
  await assertTeamTestAdmin(context);
  const row = await rowFor(ref);
  const test = await teamTestFor(ref, row);
  if (!test || test.userId !== testUserId) throw new Error("This test changed. Refresh the profile.");
  if (invite && !cleanInviteEmail(test.recipientEmail)) throw new Error("Save a team email before sending an invitation.");
  await retireTeamTestIdentity(ref, testUserId);
  if (!invite) return { invited: false, warning: null };
  try {
    const result = await changeAccountInvitation(ref, "send");
    return { invited: !!result.sent, warning: result.sent ? null : "Test ended. Invitation delivery failed. Retry from access setup." };
  } catch (error) {
    return { invited: false, warning: "Test ended. " + (error instanceof Error ? error.message : "Retry the invitation from access setup.") };
  }
}

async function write(
  ref: AccountRef,
  row: Row,
  patch: { onboarding?: PreparedAccount; setup_token?: null; setup_token_expires_at?: null },
  expectedCoachId?: string,
) {
  const state = { onboarding: patch.onboarding ? { ...patch.onboarding } : undefined };
  // Use the concrete clients table for coach-authorized invitation writes.
  // The same statement checks assignment, current lifecycle, and the prior
  // contact/invitation version; a reassigned client cannot be changed.
  if (expectedCoachId) {
    if (ref.kind !== "client") throw new Error("Coach access changed.");
    let own = supabaseAdmin.from("clients").update(state)
      .eq("id", ref.id).eq("assigned_coach_id", expectedCoachId)
      .eq("archived", false).eq("service_tier", "coaching").eq("status", row.status)
      .is("user_id", null);
    own = row.onboarding ? own.eq("onboarding", JSON.stringify(row.onboarding)) : own.is("onboarding", null);
    own = row.email === null ? own.is("email", null) : own.eq("email", row.email);
    own = row.phone === null ? own.is("phone", null) : own.eq("phone", row.phone);
    const { data, error } = await own.select("id").maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error("Account setup changed. Refresh and try again.");
    return;
  }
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
  const row = await endPreview(ref, await rowFor(ref));
  if (row.onboarding?.testLogin) throw new Error("Finish testing before editing access details.");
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
  if (error) {
    // The database refuses contact details any other account uses. A team
    // login is separate from a personal one, so a coach may share them with
    // their own client or member record; only another team record blocks.
    if (!isTeamKind(ref.kind) || !error.message.includes("already in use")) throw new Error(error.message);
    if (await teamDuplicate(ref, patch.email, patch.phone)) throw new Error(error.message);
    await saveTeamContact(ref, row, patch, ref.firstName ?? null, ref.lastName || null);
  }
  return { revoked: changed && !!row.onboarding?.key };
}

function phoneVariants(phone: string | null) {
  const e164 = normalizePhoneToE164(phone ?? "");
  if (!e164) return phone ? [phone] : [];
  const digits = e164.slice(1);
  const local = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : null;
  return [...new Set([phone!, e164, digits, ...(local
    ? [local, `(${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}`, `${local.slice(0, 3)}-${local.slice(3, 6)}-${local.slice(6)}`]
    : [])])];
}

function likeEmail(email: string) {
  return email.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Another coach, pending team invitation or team login already uses these details. */
export async function teamDuplicate(ref: AccountRef, email: string | null, phone: string | null) {
  const phones = phoneVariants(phone);
  const checks: Array<PromiseLike<{ data: Array<Record<string, unknown>> | null; error: unknown }>> = [];
  for (const table of ["coaches", "staff_invites"] as const) {
    const self = (table === "coaches" ? "coach" : "staff") === ref.kind ? ref.id : null;
    const base = () => {
      let q = supabaseAdmin.from(table).select(table === "staff_invites" ? "id, email, status, onboarding" : "id, email");
      if (self) q = q.neq("id", self);
      return q;
    };
    if (email) checks.push(base().ilike("email", likeEmail(email)) as never);
    if (phones.length) checks.push(base().in("phone", phones) as never);
  }
  const results = await Promise.all(checks);
  for (const { data, error } of results) {
    if (error) throw new Error("Could not check for duplicate accounts. Try again.");
    for (const r of data ?? []) {
      if ("status" in r && !(r.status === "pending" || (r.status === "draft" && r.onboarding))) continue;
      return true;
    }
  }
  const logins = new Set<string>();
  if (email) {
    const id = await loginForEmail(supabaseAdmin as never, email);
    if (id) logins.add(id);
  }
  if (phones.length) {
    const { data, error } = await supabaseAdmin.from("profiles").select("id").in("phone", phones);
    if (error) throw new Error("Could not check for duplicate accounts. Try again.");
    for (const p of data ?? []) logins.add(p.id as string);
  }
  if (!logins.size) return false;
  const { data: roles, error } = await supabaseAdmin.from("user_roles").select("user_id")
    .in("user_id", [...logins]).neq("role", "client").limit(1);
  if (error) throw new Error("Could not check for duplicate accounts. Try again.");
  return !!roles?.length;
}

// Same checks as save_prepared_account_contact, without the cross-account match.
async function saveTeamContact(ref: AccountRef, row: Row, patch: { email: string | null; phone: string | null },
  first: string | null, last: string | null) {
  const table = ref.kind === "coach" ? "coaches" : "staff_invites";
  const names = ref.kind === "staff" && first !== null ? { first_name: first, last_name: last } : {};
  let query = supabaseAdmin.from(table).update({ email: patch.email, phone: patch.phone, ...names } as never).eq("id", ref.id)
    .is(ref.kind === "staff" ? "redeemed_user_id" : "user_id", null);
  query = row.onboarding ? query.eq("onboarding", JSON.stringify(row.onboarding)) : query.is("onboarding", null);
  query = row.email === null ? query.is("email", null) : query.eq("email", row.email);
  query = row.phone === null ? query.is("phone", null) : query.eq("phone", row.phone);
  const { data, error } = await query.select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Account setup changed. Refresh and try again.");
}

async function isBusinessOwner(userId: string) {
  const { data, error } = await supabaseAdmin.from("business_owners").select("user_id").eq("user_id", userId).maybeSingle();
  if (error) throw new Error("Could not check this login. Try again.");
  return !!data;
}

function authPasswordError(message: string) {
  return /password/i.test(message) ? message : "Could not save the password. Try again.";
}

function sideOf(kind: AccountKind) {
  return isTeamKind(kind) ? "team" : "personal";
}

/**
 * The admin sets this person's password: a new login when they have none yet,
 * otherwise a reset of the login they have. No email is needed: without one
 * they sign in with their mobile number, and the account reads "Email needed"
 * until an email is added (addLoginEmail, or the person's own Settings).
 */
export async function setPassword(context: DbContext, ref: AccountRef, password: string) {
  await assertAdmin(context);
  const problem = adminPasswordError(password);
  if (problem) throw new Error(problem);
  const row = await endPreview(ref, await rowFor(ref));
  if (row.onboarding?.testLogin) throw new Error("Finish testing before setting this person’s password.");
  if (row.prepared_member_id) throw new Error("Set the password on the linked membership.");
  const existing = login(row);
  if (existing) {
    if (existing !== context.userId && await isBusinessOwner(existing)) {
      throw new Error("Only the business owner can change the owner’s password.");
    }
    const { data: current, error: readError } = await supabaseAdmin.auth.admin.getUserById(existing);
    if (readError || !current.user) throw new Error("Could not read this login. Refresh and try again.");
    const { error } = await supabaseAdmin.auth.admin.updateUserById(existing, { password });
    if (error) throw new Error(authPasswordError(error.message));
    return { created: false, signIn: signInDisplay(current.user.email), emailNeeded: isPlaceholderLoginEmail(current.user.email) };
  }
  if (restricted(row)) throw new Error("Review this account’s access restrictions first.");

  const team = isTeamKind(ref.kind);
  // Their own email signs them in when nothing else uses it; otherwise their mobile number does.
  const contactEmail = cleanInviteEmail(row.email);
  let loginEmail: string | null = null;
  if (contactEmail && !(await loginForEmail(supabaseAdmin as never, contactEmail))) {
    const { data: match, error } = await supabaseAdmin.rpc("prepared_account_match", {
      _email: contactEmail, _phone: null, _kind: ref.kind, _id: ref.id,
    } as never);
    if (error) throw new Error(error.message);
    if (!match) loginEmail = contactEmail;
  }
  loginEmail ??= phoneLoginEmail(row.phone, sideOf(ref.kind));
  if (!loginEmail) throw new Error("Add a mobile number or email first. It’s what they sign in with.");
  if (isPlaceholderLoginEmail(loginEmail) && await loginForEmail(supabaseAdmin as never, loginEmail)) {
    throw new Error("That mobile number already signs in to another account. Add an email instead.");
  }

  await createActivatedLogin(ref, row, {
    loginEmail, password, phone: row.phone,
    appMeta: { password_set_by: context.userId },
    onboarding: { ...row.onboarding, key: crypto.randomUUID(), expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() },
  });
  return { created: true, signIn: signInDisplay(loginEmail), emailNeeded: isPlaceholderLoginEmail(loginEmail) };
}

/**
 * Makes a confirmed login for a prepared account and activates it in the same
 * locked transaction invitations use; undone if activation fails. `onboarding`
 * carries the invitation key activation checks (a fresh one, or the link's).
 */
async function createActivatedLogin(ref: AccountRef, row: Row, opts: {
  loginEmail: string;
  password: string;
  phone: string | null;
  appMeta: Record<string, unknown>;
  onboarding: PreparedAccount;
}) {
  const { loginEmail, password } = opts;
  const team = isTeamKind(ref.kind);
  const key = opts.onboarding.key!;
  const id = crypto.randomUUID();
  const created = await supabaseAdmin.auth.admin.createUser({
    id, email: loginEmail, password, email_confirm: true,
    app_metadata: { prepared_account: ref.id, ...(team ? { account_kind: "staff" } : {}), ...opts.appMeta },
    user_metadata: { full_name: row.full_name || [row.first_name, row.last_name].filter(Boolean).join(" ") },
  });
  if (created.error || created.data.user?.id !== id) {
    throw new Error(created.error ? authPasswordError(created.error.message) : "Could not create the login. Try again.");
  }
  try {
    await write(ref, row, { onboarding: { ...opts.onboarding, verificationEmail: loginEmail } });
    const { error } = await supabaseAdmin.rpc("activate_prepared_account", {
      _kind: ref.kind, _id: ref.id, _invite: key, _user: id,
    });
    if (error) throw new Error(error.message);
  } catch (error) {
    const current = await rowFor(ref).catch(() => null);
    if (!current || login(current) !== id) {
      const { error: deleteError } = await supabaseAdmin.auth.admin.deleteUser(id);
      if (deleteError) await supabaseAdmin.auth.admin.updateUserById(id, { ban_duration: "876000h" }).catch(() => {});
      if (current?.onboarding?.key === key && current.onboarding.verificationEmail === loginEmail) {
        await write(ref, current, { onboarding: row.onboarding ?? {} }).catch(() => {});
      }
      throw error;
    }
  }
  // Activation copies the login address onto the record; a placeholder must
  // never become the address JF Effect writes to.
  if (isPlaceholderLoginEmail(loginEmail)) await restoreContactEmail(ref, id, row.email);
  if (opts.phone) {
    await supabaseAdmin.from("profiles").update({ phone: opts.phone }).eq("id", id).is("phone", null);
    if (ref.kind === "coach" && !row.phone) {
      await supabaseAdmin.from("coaches").update({ phone: opts.phone }).eq("id", ref.id).eq("user_id", id).is("phone", null);
    }
  }
  if (team) {
    const { applyPreparedTeamPhoto } = await import("@/lib/team-profile-photo.server");
    await applyPreparedTeamPhoto(ref.kind as "coach" | "staff", ref.id, id).catch(() => {});
  }
  return id;
}

async function restoreContactEmail(ref: AccountRef, userId: string, email: string | null) {
  const results = ref.kind === "staff"
    ? [await supabaseAdmin.from("staff_invites").update({ email }).eq("id", ref.id).eq("redeemed_user_id", userId)]
    : ref.kind === "member"
      ? [await supabaseAdmin.from("app_members").update({ email }).eq("id", ref.id).eq("user_id", userId),
        await supabaseAdmin.from("clients").update({ email }).eq("prepared_member_id", ref.id).eq("user_id", userId)]
      : [await supabaseAdmin.from(tables[ref.kind]).update({ email }).eq("id", ref.id).eq("user_id", userId)];
  if (results.some((r) => r.error)) console.warn("Could not restore the contact email after setting a password");
}

/** Gives a login made without an email its real one, which completes its setup. */
export async function addLoginEmail(context: DbContext, ref: AccountRef, typed: string) {
  await assertAdmin(context);
  const email = cleanInviteEmail(typed);
  if (!email) throw new Error("Enter a valid email address.");
  const row = await rowFor(ref);
  const userId = login(row);
  if (!userId || row.onboarding?.testLogin) throw new Error("This account has no login yet. Set a password first.");
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
  if (error || !data.user) throw new Error("Could not read this login. Refresh and try again.");
  if (!isPlaceholderLoginEmail(data.user.email)) throw new Error("This login already has an email.");
  await finishLoginEmail(userId, email);
  return { email };
}

/** Shared by the admin and the person’s own Settings. */
export async function finishLoginEmail(userId: string, email: string) {
  const owner = await loginForEmail(supabaseAdmin as never, email);
  if (owner && owner !== userId) {
    throw new Error("That email already signs in to another JF Effect account. Each login needs its own email.");
  }
  const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { email, email_confirm: true });
  if (error) throw new Error(/already/i.test(error.message)
    ? "That email already signs in to another JF Effect account. Each login needs its own email."
    : "Could not save the email. Try again.");
  // Records with no contact email take the login's.
  await Promise.all([
    supabaseAdmin.from("profiles").update({ email }).eq("id", userId),
    supabaseAdmin.from("clients").update({ email }).eq("user_id", userId).is("email", null),
    supabaseAdmin.from("app_members").update({ email }).eq("user_id", userId).is("email", null),
    supabaseAdmin.from("coaches").update({ email }).eq("user_id", userId).is("email", null),
    supabaseAdmin.from("staff_invites").update({ email }).eq("redeemed_user_id", userId).is("email", null),
  ]);
}

function signature(payload: string) {
  const secret = process.env.SETUP_INVITE_SECRET || linkSigningKey();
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
  const authorized = await authorizedSetupRow(context, ref);
  const { scope } = authorized;
  const row = scope.admin ? await endPreview(ref, authorized.row) : authorized.row;
  return changeAccountInvitation(ref, action, row, scope.admin ? undefined : scope.coachId);
}

// A server-only operation. Non-admin entry points must authorize the specific account first.
export async function changeAccountInvitation(ref: AccountRef, action: InvitationAction, verifiedRow?: Row, expectedCoachId?: string) {
  const row = verifiedRow ?? await rowFor(ref);
  if (expectedCoachId && (ref.kind !== "client" || row.assigned_coach_id !== expectedCoachId || restricted(row))) throw new Error("Coach access changed.");
  if (row.onboarding?.testLogin) throw new Error("Finish testing before managing invitations.");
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
    }, expectedCoachId);
    return { revoked: true as const };
  }
  if (restricted(row))
    throw new Error("This account is restricted. Review its access settings before inviting.");
  const method = accessContact(ref.kind, row.email, row.phone);
  // A copied link needs no contact details: the person adds their own on the setup page.
  if (!method && action !== "copy")
    throw new Error(
      ref.kind === "coach" || ref.kind === "staff"
        ? "Enter a valid email for this team login."
        : "Enter a valid email or mobile number.",
    );
  if (action === "copy" && live(row)) return { link: setupUrl(ref, row.onboarding!.key!) };
  // Texts are off (SMS_ENABLED, Dec 2026): an account with only a phone can't be
  // sent its invitation. Say so before anything changes; copying still works.
  if (method === "sms" && action !== "copy")
    throw new Error("Texts are switched off. Add an email to send the invitation, or copy the setup link and send it yourself.");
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
  }, expectedCoachId);
  if (isCopy) return { link };

  const delivery = await (async () => {
    const { sendTemplateEmail } = await import("@/lib/transactional-email.server");
    return sendTemplateEmail(supabaseAdmin, {
      template: "account-invitation",
      to: cleanInviteEmail(row.email)!,
      data: { siteName: "JF Effect", confirmationUrl: link },
      sensitive: true,
      idempotencyKey: "account-invitation:" + key,
    });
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
    expectedCoachId,
  ).catch(() => {});
  return { sent: delivery.sent, method };
}

/**
 * A View as preview may stand in front of this link. Reading the link looks
 * through it; using it (claim) retires the preview first, so the person's own
 * setup always wins over an admin's look around.
 */
async function invitation(token: string, claim = false) {
  const ref = decode(token);
  let row = await rowFor(ref);
  const held = row.onboarding?.testLogin;
  if (held?.preview && held.restore?.key === ref.key && isTeamKind(ref.kind)) {
    const test = await teamTestFor(ref, row);
    if (test?.preview) row = claim ? await endPreview(ref, row) : behindPreview(row, test);
  }
  if (row.onboarding?.testLogin || !live(row) || row.onboarding?.key !== ref.key || login(row) || restricted(row)) {
    throw new Error(unavailable);
  }
  return { ref, row };
}

export async function peekInvitation(token: string) {
  try {
    const { ref, row } = await invitation(token);
    return {
      valid: true as const,
      emailHint: maskEmail(cleanInviteEmail(row.email) ?? row.onboarding?.verificationEmail),
      codeRequested: !!row.onboarding?.verificationEmail,
      emailEditable: !cleanInviteEmail(row.email),
      team: isTeamKind(ref.kind),
      phoneAllowed: isTeamKind(ref.kind) && !cleanInviteEmail(row.email),
    };
  } catch {
    return { valid: false as const };
  }
}

export async function emailSetupCode(token: string, typedEmail?: string) {
  const { ref, row } = await invitation(token, true);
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
  const staffSide = ref.kind === "coach" || ref.kind === "staff";
  const ownLoginNote = "Your team login needs its own: use another email, or your mobile number.";
  if (match) throw new Error(staffSide ? `That email is already used in JF Effect. ${ownLoginNote}` : "That email already belongs to an account. Contact JF Effect.");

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
      throw new Error(staffSide ? `That email already signs in to JF Effect. ${ownLoginNote}` : "That email needs a separate login for this account. Contact JF Effect.");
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
  const { ref, row } = await invitation(token, true);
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
  if (ref.kind === "staff" || ref.kind === "coach") {
    const { applyPreparedTeamPhoto } = await import("@/lib/team-profile-photo.server");
    await applyPreparedTeamPhoto(ref.kind, ref.id, data.user.id).catch(() => {
      console.warn("Could not copy prepared team photo during activation");
    });
  }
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

/**
 * A team setup link opened by someone with no email on file can finish with a
 * mobile number and a password instead. The link is the proof, as with an
 * admin-set password: texts are off, so the number isn't verified, and the
 * login reads "Email needed" until they add one in Settings. Team logins use
 * their own placeholder domain, so a coach who is also a client can use the
 * same number for both.
 */
export async function activateInvitationWithPhone(token: string, typedPhone: string, password: string) {
  const { ref, row } = await invitation(token, true);
  if (!isTeamKind(ref.kind)) throw new Error("Use your email to set up this account.");
  if (cleanInviteEmail(row.email)) throw new Error("Use the email this invitation was sent to.");
  const problem = adminPasswordError(password) ?? (password.length < 8 ? "Use at least 8 characters." : null);
  if (problem) throw new Error(problem);
  const phone = normalizePhoneToE164(typedPhone);
  const loginEmail = phoneLoginEmail(phone, "team");
  if (!phone || !loginEmail) throw new Error("Enter a valid mobile number.");
  const { callerIp, rateOk } = await import("@/lib/public-rate-limit.server");
  const ip = callerIp();
  if (
    !(await rateOk(supabaseAdmin as never, `prepared-account-phone:${ref.key}`, 6, "10 minutes")) ||
    (ip && !(await rateOk(supabaseAdmin as never, `prepared-account-ip:${ip}`, 30, "10 minutes")))
  ) {
    throw new Error("Too many attempts. Wait a few minutes before trying again.");
  }
  if (await loginForEmail(supabaseAdmin as never, loginEmail)) {
    throw new Error("That mobile number already signs in to a team account. Use your email instead.");
  }
  await createActivatedLogin(ref, row, {
    loginEmail, password, phone,
    appMeta: { set_up_with: "setup-link-phone" },
    onboarding: { ...row.onboarding },
  });
  const auth = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }).auth;
  const { data, error } = await auth.signInWithPassword({ email: loginEmail, password });
  if (error || !data.session) throw new Error("Your account is ready. Sign in with your mobile number.");
  return {
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    signIn: signInDisplay(loginEmail),
  };
}

// The person adds their own email from Settings. Auth's own email change
// would also need the placeholder address confirmed, which can never receive
// mail, so a code sent to the new address proves it instead.
const LOGIN_EMAIL_CODE_MINUTES = 15;
const LOGIN_EMAIL_TRIES = 5;

function loginEmailCodeHash(userId: string, email: string, code: string) {
  return signature(`login-email:${userId}:${email}:${code}`);
}

async function placeholderLogin(userId: string) {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
  if (error || !data.user) throw new Error("Sign in again, then retry.");
  if (!isPlaceholderLoginEmail(data.user.email)) throw new Error("Your login already has an email. Use Change email instead.");
  return data.user;
}

export async function requestOwnLoginEmail(userId: string, typed: string) {
  const email = cleanInviteEmail(typed);
  if (!email) throw new Error("Enter a valid email address.");
  const user = await placeholderLogin(userId);
  const sentAt = user.app_metadata?.login_email_sent_at;
  if (typeof sentAt === "string" && Date.now() - Date.parse(sentAt) < waitMs) {
    throw new Error("A code was just sent. Check your inbox or try again in a minute.");
  }
  const owner = await loginForEmail(supabaseAdmin as never, email);
  if (owner && owner !== userId) {
    throw new Error("That email already signs in to another JF Effect account. Each login needs its own email.");
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, {
    app_metadata: { login_email: email, login_email_code: loginEmailCodeHash(userId, email, code),
      login_email_sent_at: new Date().toISOString(), login_email_tries: 0 },
  });
  if (error) throw new Error("Could not send a code. Try again.");
  const { sendTemplateEmail } = await import("@/lib/transactional-email.server");
  const sent = await sendTemplateEmail(supabaseAdmin, {
    template: "account-setup-code",
    to: email,
    data: { siteName: "JF Effect", token: code },
    sensitive: true,
  });
  if (!sent.sent) throw new Error("The code email could not be sent. Try again in a minute.");
  return { emailHint: maskEmail(email) };
}

export async function confirmOwnLoginEmail(userId: string, code: string) {
  const user = await placeholderLogin(userId);
  const meta = user.app_metadata ?? {};
  const email = typeof meta.login_email === "string" ? meta.login_email : null;
  const hash = typeof meta.login_email_code === "string" ? meta.login_email_code : null;
  const sentAt = typeof meta.login_email_sent_at === "string" ? Date.parse(meta.login_email_sent_at) : NaN;
  const tries = typeof meta.login_email_tries === "number" ? meta.login_email_tries : 0;
  if (!email || !hash || !(Date.now() - sentAt < LOGIN_EMAIL_CODE_MINUTES * 60_000)) {
    throw new Error("That code expired. Send a new one.");
  }
  if (tries >= LOGIN_EMAIL_TRIES) throw new Error("Too many attempts. Send a new code.");
  const expected = Buffer.from(hash);
  const actual = Buffer.from(loginEmailCodeHash(userId, email, code.trim()));
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    await supabaseAdmin.auth.admin.updateUserById(userId, { app_metadata: { login_email_tries: tries + 1 } });
    throw new Error("That code isn’t right. Check the email and try again.");
  }
  await finishLoginEmail(userId, email);
  await supabaseAdmin.auth.admin.updateUserById(userId, {
    app_metadata: { login_email: null, login_email_code: null, login_email_sent_at: null, login_email_tries: null },
  });
  return { email };
}
