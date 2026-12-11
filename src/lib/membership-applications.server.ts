/**
 * Server-only pieces of free membership by application (membership-apply.ts):
 * who an email already belongs to, sending the approval / code emails, and
 * the one push the coach gets for a new application. Load inside handlers.
 */
import { firstNameFrom, goalLabelOf, memberInviteRoute } from "@/lib/membership-apply";
import { maskEmail } from "@/lib/setup-invite";

export const APPLICATION_COLUMNS =
  "id, created_at, updated_at, contact_consent_at, full_name, email, instagram, phone, goal, experience, coaching_interest, contact_method, status, flagged, contact_status, contacted_at, admin_notes, decided_at, invite_sent_at, invite_count, activated_at, client_id, existing_account, source_page, referrer, utm_source, utm_campaign, is_test, archived_at";

export async function admin(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

const SUBMISSION_COLUMNS = "id, full_name, email, instagram, phone, contact_method, goal, experience, coaching_interest, contact_consent_at";
type SubmissionRow = Record<string, unknown> & {
  email: string;
  full_name: string;
  instagram: string | null;
  phone: string | null;
  contact_method: string;
  contact_consent_at: string;
};
const RETRY_APPLICATION = "That didn't send. Your answers are saved: tap Send again.";

/** Return success only for the exact application details persisted by this request.
 * A competing insert is retried as a pending update; a concurrent decision is never overwritten. */
export async function savePendingMemberApplication(sb: any, row: SubmissionRow) {
  let sawPending = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: pending, error: lookupError } = await sb
      .from("membership_applications")
      .select(SUBMISSION_COLUMNS)
      .eq("email", row.email)
      .eq("status", "pending")
      .maybeSingle();
    if (lookupError) throw new Error(RETRY_APPLICATION);
    if (pending) {
      sawPending = true;
      const update = sb.from("membership_applications").update(row)
        .eq("id", pending.id).eq("status", "pending");
      const guarded = pending.contact_consent_at
        ? update.eq("contact_consent_at", pending.contact_consent_at)
        : update.is("contact_consent_at", null);
      const { data: saved, error } = await guarded.select(SUBMISSION_COLUMNS).maybeSingle();
      if (error) throw new Error(RETRY_APPLICATION);
      if (!saved) continue;
      if (!matchesSubmission(saved, row)) throw new Error(RETRY_APPLICATION);
      await recordMemberContactHistory(sb, saved.id, "resubmitted", pending, saved);
      return { id: saved.id as string, status: "updated" as const };
    }
    // A pending record was changed/decided while we were editing it. Let the normal
    // account and invite checks run again rather than opening a new application.
    if (sawPending) throw new Error(RETRY_APPLICATION);
    const { data: saved, error } = await sb.from("membership_applications")
      .insert(row).select(SUBMISSION_COLUMNS).single();
    if (error?.code === "23505") continue;
    if (error || !saved || !matchesSubmission(saved, row)) throw new Error(RETRY_APPLICATION);
    return { id: saved.id as string, status: "received" as const };
  }
  throw new Error(RETRY_APPLICATION);
}

function matchesSubmission(saved: any, row: SubmissionRow): boolean {
  return !!saved.id && ["full_name", "email", "instagram", "phone", "contact_method", "goal", "experience", "coaching_interest"]
    .every((key) => saved[key] === row[key]) &&
    Date.parse(saved.contact_consent_at) === Date.parse(row.contact_consent_at);
}

/** Existing admin-only audit log; no public read access or new database schema. */
export async function recordMemberContactHistory(
  sb: any, id: string, action: "resubmitted" | "admin_contact_edit",
  before: any, after: any, actorId?: string,
) {
  const snapshot = (a: any) => ({
    full_name: a.full_name, email: a.email, instagram: a.instagram, phone: a.phone,
    contact_method: a.contact_method, contact_consent_at: a.contact_consent_at,
  });
  try {
    const { error } = await sb.from("admin_audit_log").insert({
      actor_user_id: actorId ?? null,
      actor_role: actorId ? "admin" : "applicant",
      action: "membership_" + action,
      target_table: "membership_applications",
      target_id: id,
      summary: action === "resubmitted" ? "Membership application resubmitted" : "Applicant contact details corrected",
      before: snapshot(before),
      after: snapshot(after),
    });
    if (error) console.warn("[member-application] contact history failed", error.code);
  } catch {
    console.warn("[member-application] contact history failed");
  }
}

export async function publicOrigin(): Promise<string> {
  const { appOrigin } = await import("@/lib/pt-session-gcal.server");
  return appOrigin();
}

/** What an email already is in JF Effect. */
export type AccountState =
  /** nothing: an approval makes them a new login */
  | { kind: "none" }
  /** a team login: never made a member */
  | { kind: "staff"; loginId: string }
  /** already an athlete (a member or a coaching client) with a login: they just sign in */
  | { kind: "athlete"; loginId: string; clientId: string }
  /** a coach set them up and they haven't signed in: their coach's setup link is the way in */
  | { kind: "coach_record"; clientId: string }
  /** a login with no athlete record (an old sign-up): activation finishes it */
  | { kind: "orphan_login"; loginId: string };

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function accountFor(sb: any, rawEmail: string): Promise<AccountState> {
  const email = rawEmail.trim().toLowerCase();
  const { data: profiles, error } = await sb
    .from("profiles")
    .select("id, email")
    .ilike("email", escapeLike(email));
  if (error) throw new Error(error.message);
  const login =
    ((profiles ?? []) as any[]).find(
      (p) =>
        String(p.email ?? "")
          .trim()
          .toLowerCase() === email,
    ) ?? null;
  if (login) {
    const { data: roles, error: rolesError } = await sb
      .from("user_roles")
      .select("role")
      .eq("user_id", login.id)
      .in("role", ["admin", "coach", "finance"]);
    if (rolesError) throw new Error(rolesError.message);
    if ((roles ?? []).length) return { kind: "staff", loginId: login.id };
    const { data: client, error: clientError } = await sb
      .from("clients")
      .select("id")
      .eq("user_id", login.id)
      .limit(1)
      .maybeSingle();
    if (clientError) throw new Error(clientError.message);
    if (client?.id) return { kind: "athlete", loginId: login.id, clientId: client.id };
  }
  // A record a coach made (anything but a coaching application nobody took on) owns the email.
  const { data: records, error: recordsError } = await sb
    .from("clients")
    .select("id, status, assigned_coach_id, archived")
    .eq("normalized_email", email)
    .is("user_id", null)
    .limit(5);
  if (recordsError) throw new Error(recordsError.message);
  const coachMade = ((records ?? []) as any[]).find(
    (c) => !c.archived && !(c.status === "Lead" && !c.assigned_coach_id),
  );
  if (coachMade) return { kind: "coach_record", clientId: coachMade.id };
  return login ? { kind: "orphan_login", loginId: login.id } : { kind: "none" };
}

/** The link the coach can DM or text (no email proof on it: whoever opens it confirms the email with a code). */
export async function activationLink(applicationId: string): Promise<string> {
  const { signActivation } = await import("@/lib/membership-activation.server");
  return `${await publicOrigin()}/activate?a=${encodeURIComponent(signActivation(applicationId))}`;
}

/** The emailed link: the same, plus the proof that opening the email gives. */
export async function emailedActivationLink(applicationId: string, email: string): Promise<string> {
  const { emailProof } = await import("@/lib/membership-activation.server");
  return `${await activationLink(applicationId)}&k=${emailProof(applicationId, email)}`;
}

/** Look up the same setup path the recipient would see if they opened this invite. */
export async function appForMemberInvite(sb: any, id: string) {
  const { data: app, error } = await sb
    .from("membership_applications")
    .select(
      "id, full_name, email, status, invite_count, decided_at, activated_at, existing_account, client_id",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!app || app.status !== "approved") throw new Error("Approve them first.");
  const route = memberInviteRoute(app);
  if (!route) throw new Error("They already have an account.");
  const account = await accountFor(sb, app.email);
  if (account.kind === "athlete" || account.kind === "staff")
    throw new Error("They already have an account.");
  if (account.kind === "coach_record" || route === "client_setup")
    throw new Error("Send their account setup link from their client profile.");
  return app;
}

/** Queue an invitation and record it only against the decision it belongs to. */
export async function sendApprovalEmail(
  sb: any,
  app: {
    id: string;
    email: string;
    full_name: string;
    decided_at: string | null;
    invite_count: number;
  },
  note?: string | null,
) {
  const { sendTemplateEmail } = await import("@/lib/transactional-email.server");
  const round = app.invite_count + 1;
  const sent = await sendTemplateEmail(sb, {
    template: "membership-approved",
    to: app.email,
    data: {
      first_name: firstNameFrom(app.full_name),
      activate_url: await emailedActivationLink(app.id, app.email),
      note: note?.trim() || undefined,
    },
    idempotencyKey: `membership_approved:${app.id}:${app.decided_at ?? "legacy"}:${round}`,
    sensitive: true,
  });
  if (sent.sent) {
    const update = sb
      .from("membership_applications")
      .update({ invite_sent_at: new Date().toISOString(), invite_count: round })
      .eq("id", app.id)
      .eq("status", "approved")
      .eq("invite_count", app.invite_count);
    const { error } = await (app.decided_at
      ? update.eq("decided_at", app.decided_at)
      : update.is("decided_at", null));
    if (error) throw new Error("The invite was queued, but its send time could not be saved.");
  }
  return sent;
}

const CONTACT_LINE: Record<string, string> = {
  instagram: "I might send you a quick DM on Instagram first to say hi and hear about your goals.",
  text: "I might send you a quick text first to say hi and hear about your goals.",
  email: "I might reply to this email first to say hi and hear about your goals.",
};

export async function sendReceivedEmail(
  sb: any,
  app: {
    id: string;
    email: string;
    full_name: string;
    contact_method: string;
    coaching_interest: string | null;
  },
  bookingUrl: string | null,
) {
  const { sendTemplateEmail } = await import("@/lib/transactional-email.server");
  return sendTemplateEmail(sb, {
    template: "membership-received",
    to: app.email,
    data: {
      first_name: firstNameFrom(app.full_name),
      contact_line: CONTACT_LINE[app.contact_method] ?? CONTACT_LINE.email,
      coaching: app.coaching_interest === "yes",
      booking_url: bookingUrl ?? undefined,
    },
    idempotencyKey: `membership_received:${app.id}`,
  });
}

export async function sendCodeEmail(
  sb: any,
  app: { email: string; full_name: string },
  code: string,
) {
  const { sendTemplateEmail } = await import("@/lib/transactional-email.server");
  return sendTemplateEmail(sb, {
    template: "membership-code",
    to: app.email,
    data: { first_name: firstNameFrom(app.full_name), code },
    sensitive: true,
  });
}

/**
 * One push to each admin for a new application. Content-free on the
 * lockscreen apart from who, and a burst collapses into one (30 minutes per
 * admin): the list and the badges carry the rest. Never throws.
 */
export async function pushNewApplication(
  sb: any,
  app: { id: string; full_name: string; goal: string; resubmittedAt?: string },
) {
  try {
    const { sendWebPushToUser } = await import("@/lib/push/push.server");
    const { safeDisplayName } = await import("@/lib/push/notification-payload");
    const { data: admins } = await sb.from("user_roles").select("user_id").eq("role", "admin");
    const name = safeDisplayName(app.full_name, "Someone");
    for (const a of (admins ?? []) as any[]) {
      if (!a.user_id) continue;
      await sendWebPushToUser(
        sb,
        a.user_id,
        {
          title: app.resubmittedAt ? `Updated member application: ${name}` : `New member application: ${name}`,
          body: app.resubmittedAt ? "They sent their application again. Check their latest details." : "Tap to read it, say hi, or approve them.",
          url: `/admin/leads?tab=members&app=${app.id}`,
          tag: app.resubmittedAt ? `member_application_update:${app.id}` : "member_application",
          data: { kind: "member_application", sourceId: app.id },
        },
        {
          category: "coaching_apps",
          eventKey: `member_application:${app.id}:${a.user_id}${app.resubmittedAt ? ":" + app.resubmittedAt : ""}`,
          rateKey: app.resubmittedAt ? `member_application_update:${app.id}` : "member_application",
          rateWindowMinutes: app.resubmittedAt ? 2 : 30,
          priority: "normal",
        },
      );
    }
  } catch (e) {
    console.warn("[member-application] push failed", e);
  }
}

/** "Build muscle" for an email or a push, never their words. */
export const goalWords = (goal: string) => goalLabelOf(goal).toLowerCase();

export { maskEmail };
