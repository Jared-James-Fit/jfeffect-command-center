import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { staffIdentity, type StaffIdentityPatch } from "./staff-identity";
import { normalizePhoneToE164, isE164 } from "@/lib/phone-e164";

type Context = { userId: string; supabase: SupabaseClient<Database> };
const teamRoles = ["admin", "coach", "finance", "media_manager"] as const;
async function checked<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data;
}

async function authorize(ctx: Context, requested?: string) {
  const target = requested ?? ctx.userId;
  // Always verify the real authenticated actor, never an admin-view simulation.
  const roles = await checked(ctx.supabase.from("user_roles").select("role").eq("user_id", ctx.userId));
  const role = teamRoles.find(r => roles?.some(row => row.role === r));
  if (!role || !await checked(ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: role }))) {
    throw new Error("Confirm your staff sign-in before editing this profile.");
  }
  if (target !== ctx.userId) {
    if (role !== "admin") throw new Error("Only an administrator can edit another team profile.");
    const { guardTeamTarget, assertTeamAdmin } = await import("./team-lifecycle.server");
    await assertTeamAdmin(ctx);
    await guardTeamTarget(ctx, target);
    const member = await checked(ctx.supabase.from("user_roles").select("role").eq("user_id", target));
    if (!member?.some(row => teamRoles.includes(row.role as typeof teamRoles[number]))) {
      throw new Error("This account is not an active team member.");
    }
  }
  return target;
}

async function load(ctx: Context, userId: string) {
  // Use the actor's own authenticated connection for all profile reads/writes.
  const [profile, coach] = await Promise.all([
    checked(ctx.supabase.from("profiles").select("full_name,phone,avatar_url,email").eq("id", userId).single()),
    checked(ctx.supabase.from("coaches").select("id,full_name,phone,profile_picture_url").eq("user_id", userId).eq("archived", false).eq("status", "Active").maybeSingle()),
  ]);
  if (!profile) throw new Error("Profile could not be loaded.");
  return { profile, coach, identity: staffIdentity(userId, profile, coach, profile.email ?? "") };
}
export async function readStaffIdentity(ctx: Context, target?: string) {
  return (await load(ctx, await authorize(ctx, target))).identity;
}

export async function writeStaffIdentity(ctx: Context, requested: string | undefined, patch: StaffIdentityPatch) {
  const userId = await authorize(ctx, requested);
  const current = await load(ctx, userId);
  const profilePatch: { full_name?: string; phone?: string | null; avatar_url?: string | null } = {};
  const coachPatch: { full_name?: string; phone?: string | null; profile_picture_url?: string | null } = {};
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name || name.length > 150) throw new Error("Enter a display name.");
    profilePatch.full_name = coachPatch.full_name = name;
  }
  if (patch.phone !== undefined) {
    const phone = patch.phone.trim() ? normalizePhoneToE164(patch.phone) : null;
    if (patch.phone.trim() && !isE164(phone)) throw new Error("Enter a valid phone number.");
    profilePatch.phone = coachPatch.phone = phone;
  }
  if (patch.avatar !== undefined) {
    // Uploads must belong to this exact staff login. Do not accept URLs, other
    // users' storage paths, or arbitrary protected account fields.
    if (patch.avatar !== null && !new RegExp("^" + userId + "/avatar-[0-9]+[.]jpg$").test(patch.avatar)) {
      throw new Error("Choose a photo from this profile’s editor.");
    }
    profilePatch.avatar_url = coachPatch.profile_picture_url = patch.avatar;
  }
  if (!Object.keys(profilePatch).length) return current.identity;

  // There is no new database migration in this release. These two checked
  // writes are deliberately idempotent; retry reconciles a partial failure.
  // Never show Saved unless both records are read back and match the patch.
  if (current.coach) {
    const mirrored = await checked(ctx.supabase.from("coaches").update(coachPatch).eq("id", current.coach.id)
      .eq("user_id", userId).eq("archived", false).eq("status", "Active")
      .select("full_name,phone,profile_picture_url").single());
    if (!mirrored || Object.entries(coachPatch).some(([key,value]) => (mirrored as Record<string, unknown>)[key] !== value)) {
      throw new Error("The coaching profile did not update. Retry to sync it.");
    }
  }
  const saved = await checked(ctx.supabase.from("profiles").update(profilePatch).eq("id", userId)
    .select("full_name,phone,avatar_url").single());
  if (!saved || Object.entries(profilePatch).some(([key,value]) => (saved as Record<string, unknown>)[key] !== value)) {
    throw new Error("The account profile did not update. Retry to sync it.");
  }
  const confirmed = await load(ctx, userId);
  if (Object.entries(profilePatch).some(([key,value]) => (confirmed.profile as Record<string, unknown>)[key] !== value) ||
      (current.coach && (!confirmed.coach || confirmed.coach.id !== current.coach.id ||
      Object.entries(coachPatch).some(([key,value]) => (confirmed.coach as Record<string, unknown>)[key] !== value)))) {
    throw new Error("Profile changed during saving. Retry with your latest changes.");
  }
  return confirmed.identity;
}
