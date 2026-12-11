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
  /**
   * A temporary team login. A preview (View as before the person has set up)
   * is made without a password anyone knows and keeps the invitation state it
   * replaced in `restore`, so it can step aside when the real setup starts.
   */
  testLogin?: {
    userId: string;
    email: string;
    recipientEmail: string | null;
    preview?: boolean;
    restore?: Omit<PreparedAccount, "testLogin">;
  };
};

/** The invitation state a coach record really has, under any View as preview login. */
export function setupBehindPreview(setup: PreparedAccount | null | undefined) {
  return setup?.testLogin?.preview ? (setup.testLogin.restore ?? {}) : (setup ?? null);
}

export function accessContact(kind: AccountKind, email?: string | null, phone?: string | null) {
  if (cleanInviteEmail(email)) return "email";
  if ((kind === "client" || kind === "member") && normalizePhoneToE164(phone ?? "")) return "sms";
  return null;
}

export function isTeamKind(kind: AccountKind): kind is "coach" | "staff" {
  return kind === "coach" || kind === "staff";
}

// An admin-set password has no character rules. Auth's own floor is 6
// characters and bcrypt reads at most 72 bytes.
export const ADMIN_PASSWORD_MIN = 6;
export function adminPasswordError(password: string): string | null {
  if (password.length < ADMIN_PASSWORD_MIN) return `Use at least ${ADMIN_PASSWORD_MIN} characters.`;
  if (new TextEncoder().encode(password).length > 72) return "Use a shorter password (72 bytes at most).";
  return null;
}

// A login made before the person has an email signs in with their mobile
// number. Auth needs an email, so the number becomes a placeholder address
// that can never receive mail. Team and personal logins stay separate.
const PHONE_LOGIN_DOMAIN = { personal: "phone.jfeffect.invalid", team: "team-phone.jfeffect.invalid" } as const;
type LoginSide = keyof typeof PHONE_LOGIN_DOMAIN;

export function phoneLoginEmail(phone: string | null | undefined, side: LoginSide): string | null {
  const e164 = normalizePhoneToE164(phone ?? "");
  return e164 ? `${e164.slice(1)}@${PHONE_LOGIN_DOMAIN[side]}` : null;
}

/** True for any address JF Effect made up because the person had no email yet. */
export function isPlaceholderLoginEmail(email: string | null | undefined): boolean {
  return /@([a-z0-9-]+\.)*jfeffect\.invalid$/i.test(email?.trim() ?? "");
}

/** What a person types to sign in: their email, or the mobile number of a login with no email. */
export function signInDisplay(email: string | null | undefined): string {
  const value = email?.trim().toLowerCase() ?? "";
  const phone = value.match(/^(\d{8,15})@(phone|team-phone)\.jfeffect\.invalid$/);
  if (!phone) return value;
  const digits = phone[1];
  return digits.length === 11 && digits.startsWith("1")
    ? `(${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`
    : `+${digits}`;
}

/** The addresses to try for what was typed on the sign-in form, most likely first. */
export function signInEmails(typed: string, kind?: "personal" | "team" | null): string[] {
  const value = typed.trim().toLowerCase();
  if (!value) return [];
  if (value.includes("@")) return [value];
  const sides: LoginSide[] = kind === "team" ? ["team"] : kind === "personal" ? ["personal"] : ["personal", "team"];
  const emails = sides.map((side) => phoneLoginEmail(value, side)).filter((e): e is string => !!e);
  return emails.length ? emails : [value];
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
