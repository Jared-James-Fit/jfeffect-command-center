import { normalizePhoneToE164, isE164 } from "@/lib/phone-e164";

export type StaffIdentity = { userId: string; name: string; phone: string; avatar: string | null; coachId: string | null; needsSync: boolean };
export type IdentityText = { name: string; phone: string };
export type StaffIdentityPatch = { name?: string; phone?: string; avatar?: string | null };

export function identityTextPatch(saved: IdentityText, draft: IdentityText): StaffIdentityPatch {
  const patch: StaffIdentityPatch = {};
  const name = draft.name.trim();
  if (name !== saved.name.trim()) {
    if (!name || name.length > 150) throw new Error("Enter a display name (1–150 characters).");
    patch.name = name;
  }
  if (draft.phone.trim() !== saved.phone.trim()) {
    if (!draft.phone.trim()) patch.phone = "";
    else {
      const phone = normalizePhoneToE164(draft.phone);
      if (!isE164(phone)) throw new Error("Enter a valid phone number with its country code.");
      patch.phone = phone!;
    }
  }
  return patch;
}

/** The login ID, never an email or another linked personal account, owns the profile. */
export function staffIdentity(userId: string, profile: {full_name: string | null; phone: string | null; avatar_url: string | null}, coach: {id: string; full_name: string | null; phone: string | null; profile_picture_url: string | null} | null, fallback: string): StaffIdentity {
  const name = profile.full_name?.trim() || coach?.full_name?.trim() || fallback;
  const phone = profile.phone ?? coach?.phone ?? "";
  const avatar = profile.avatar_url ?? coach?.profile_picture_url ?? null;
  const needsSync = !!coach && (profile.full_name !== name || coach.full_name !== name || (profile.phone ?? "") !== phone || (coach.phone ?? "") !== phone || profile.avatar_url !== avatar || coach.profile_picture_url !== avatar);
  return { userId, name, phone, avatar, coachId: coach?.id ?? null, needsSync };
}

export const STAFF_IDENTITY_QUERY_KEYS = ["staff-identity", "app-shell-me", "team-access", "coaches", "coach", "coaching-roster", "admin-coaches-mini", "clients-directory", "clients-assignable", "team-account-details", "my-client-account", "clients-for-coach-workload", "staff-inbox-state"] as const;
export const STAFF_IDENTITY_REFRESH_MS = 15_000;
