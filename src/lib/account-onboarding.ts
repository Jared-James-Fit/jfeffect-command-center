import { normalizePhoneToE164 } from "@/lib/phone-e164";
import { cleanInviteEmail } from "@/lib/setup-invite";

export const ACCOUNT_KINDS = ["client", "member", "coach", "staff"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];
export type AccountRef = { kind: AccountKind; id: string };
export type PreparedAccount = {
  key?: string;
  expiresAt?: string;
  sentAt?: string;
  sendingAt?: string;
  verificationAt?: string;
  verificationEmail?: string;
  activatedAt?: string;
  testLogin?: { userId: string; email: string; recipientEmail: string | null };
};

export function accessContact(kind: AccountKind, email?: string | null, phone?: string | null) {
  if (cleanInviteEmail(email)) return "email";
  if ((kind === "client" || kind === "member") && normalizePhoneToE164(phone ?? "")) return "sms";
  return null;
}

export function onboardingSummary({
  kind,
  email,
  phone,
  active,
  pending,
}: {
  kind: AccountKind;
  email?: string | null;
  phone?: string | null;
  active: boolean;
  pending: boolean;
}) {
  if (active) return { status: "Active", action: "Manage account" } as const;
  const status = pending ? "Invite pending" : "Not invited";
  if (!accessContact(kind, email, phone)) return { status, action: "Set up access" } as const;
  return { status, action: pending ? "Resend invitation" : "Send invitation" } as const;
}

export const CREATE_ACCOUNT_LABEL = "Create account";
export const CREATE_AND_INVITE_LABEL = "Create & invite";
