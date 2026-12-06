import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  referralLink,
  type ReferralInput,
  type ReferralReceipt,
  type ReferralStatus,
} from "./membership-referrals";
import { sendTemplateEmail } from "./transactional-email.server";
import { sendSms } from "./sms-gateway.server";

// An app login alone is insufficient to send someone else's contact details to a provider.
export async function referralSender(userId: string) {
  const [profile, staff, membership, coaching, subscription] = await Promise.all([
    supabaseAdmin.from("profiles").select("full_name").eq("id", userId).maybeSingle(),
    supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .in("role", ["admin", "coach", "finance", "media_manager"])
      .limit(1),
    supabaseAdmin
      .from("legal_acceptances")
      .select("id, legal_documents!inner(slug)")
      .eq("user_id", userId)
      .is("revoked_at", null)
      .eq("legal_documents.slug", "membership-agreement")
      .limit(1),
    supabaseAdmin
      .from("coaching_agreement_signatures")
      .select("id")
      .eq("user_id", userId)
      .gte("signed_at", new Date(Date.now() - 365 * 2 * 86400000).toISOString())
      .limit(1),
    supabaseAdmin
      .from("app_members")
      .select("id")
      .eq("user_id", userId)
      .eq("subscription_status", "active")
      .not("stripe_subscription_id", "is", null)
      .limit(1),
  ]);
  const raw = profile.data?.full_name?.trim().replace(/\s+/g, " ");
  const name = raw && raw.length <= 100 && /^[\p{L}\p{M} ’'-]+$/u.test(raw) ? raw : null;
  const basis = staff.data?.length
    ? "team"
    : membership.data?.length
      ? "membership_agreement"
      : coaching.data?.length
        ? "coaching_agreement"
        : subscription.data?.length
          ? "active_subscription"
          : null;
  return { name, basis: name?.includes(" ") ? basis : null };
}

async function smsSuppressed(phone: string) {
  const candidates = [phone.replace("+", "")];
  if (/^\+1\d{10}$/.test(phone)) candidates.push(phone.slice(2));
  const [client, member, rejected] = await Promise.all([
    supabaseAdmin
      .from("clients")
      .select("id")
      .eq("sms_opt_out", true)
      .in("normalized_phone", candidates)
      .limit(1),
    supabaseAdmin.from("app_members").select("phone", { count: "exact" }).eq("sms_opt_out", true),
    supabaseAdmin
      .from("sms_log")
      .select("id")
      .eq("to_phone", phone)
      .eq("error_code", 21610)
      .limit(1),
  ]);
  if (
    client.error ||
    member.error ||
    rejected.error ||
    (member.count ?? 0) > (member.data?.length ?? 0)
  )
    return true;
  return (
    !!client.data?.length ||
    !!rejected.data?.length ||
    member.data?.some((m) => candidates.includes(String(m.phone ?? "").replace(/\D/g, "")))
  );
}

export async function createReferral(userId: string, input: ReferralInput) {
  const { name: referrer, basis } = await referralSender(userId);
  if (!basis) throw new Error("Share your invite link to invite this friend.");
  if (!referrer || !referrer.includes(" "))
    throw new Error("Add your full name to your profile or share your invite link yourself.");
  const { data: allowed, error: limitError } = await supabaseAdmin.rpc("_challenge_rate_ok", {
    p_key: `friend-invites:${userId}`,
    p_max: 5,
    p_window: "24 hours",
  });
  if (limitError || allowed !== true)
    throw new Error("App invites are unavailable right now. You can share your link yourself.");

  const { channel, contact, firstName } = input;
  const key = "friend-invite:" + createHash("sha256").update(contact).digest("hex");
  const metadata = {
    referrer,
    firstName,
    contact,
    userId,
    status: "pending",
    relationship: basis,
    attestation: "personal-relationship-request-and-contact-sharing-v1",
    attestedAt: new Date().toISOString(),
  } satisfies ReferralReceipt & Record<string, string>;
  // Claim before either provider is contacted. A timeout or retry must never issue a second invite.
  const { error } = await supabaseAdmin
    .from("notification_dedupe")
    .insert({ key, channel, metadata });
  if (error?.code === "23505") return { state: "duplicate" as const };
  if (error) throw new Error("Couldn’t save the referral. Please try again.");

  let status: ReferralStatus = "unconfirmed";
  try {
    if (channel === "email") {
      const result = await sendTemplateEmail(supabaseAdmin, {
        template: "friend-referral",
        to: contact,
        data: { firstName, referrer },
        idempotencyKey: "mail:" + key,
        requireUnsubscribeLink: true,
      });
      status = result.sent ? "queued" : result.reason === "suppressed" ? "unsent" : "unconfirmed";
    } else if (await smsSuppressed(contact)) {
      status = "unsent";
    } else {
      const result = await sendSms(supabaseAdmin, {
        category: "automation",
        to: contact,
        body: `JF Effect: ${referrer} referred you for a free account. ${referralLink(referrer)} Reply STOP to opt out. Support: support@jfeffect.com. 800 Vaughan Ave Unit 404, Selkirk MB R1A 4R4.`,
        senderUserId: userId,
        linkHeadsUp: false,
        key,
        maxAttempts: 1,
      });
      status =
        result.status === "sent" ? "sent" : result.status === "skipped" ? "unsent" : "unconfirmed";
    }
  } catch {
    // The provider may already have accepted it. Keep the original claim.
  }
  const { error: receiptError } = await supabaseAdmin
    .from("notification_dedupe")
    .update({ metadata: { ...metadata, status } })
    .eq("key", key)
    .eq("channel", channel);
  if (receiptError) console.warn("[friend-referral] Could not update delivery receipt");
  return { state: status };
}
