/**
 * Server checks for platform features (server only). `featureOn` asks with the
 * caller's own session (`feature_on`: their two-step sign-in counts);
 * `featureEnabledFor` asks the service role about anyone (background jobs).
 * Before the migration is in a database, `fallbackFeatures` decides.
 */
import { fallbackFeatures, readFeatures, type PlatformFeature } from "@/lib/features/catalog";

const isMissing = (e: any) =>
  e?.code === "PGRST202" || e?.code === "42883" || e?.code === "42P01" ||
  /could not find the function|function .* does not exist|relation .* does not exist/i.test(e?.message ?? "");

async function roles(sb: any, userId: string): Promise<{ admin: boolean; coach: boolean }> {
  const [a, c] = await Promise.all([
    sb.rpc("has_role", { _user_id: userId, _role: "admin" }),
    sb.rpc("has_role", { _user_id: userId, _role: "coach" }),
  ]);
  return { admin: a.data === true, coach: c.data === true };
}

/** Is this feature on for the signed-in caller? */
export async function featureOn(sb: any, userId: string, key: PlatformFeature): Promise<boolean> {
  const { data, error } = await sb.rpc("feature_on", { _key: key });
  if (!error) return data === true;
  if (!isMissing(error)) throw new Error(`Couldn't check what you can use: ${error.message}`);
  return fallbackFeatures(await roles(sb, userId)).has(key);
}

/** Throws unless the feature is on for the signed-in caller. */
export async function assertFeature(
  sb: any,
  userId: string,
  key: PlatformFeature,
  message = "That isn't available on your account.",
): Promise<void> {
  if (!(await featureOn(sb, userId, key))) throw new Error(message);
}

/** Every feature on for the signed-in caller. */
export async function myFeatures(sb: any, userId: string): Promise<Set<PlatformFeature>> {
  const { data, error } = await sb.rpc("my_features");
  if (!error) return readFeatures(data);
  if (!isMissing(error)) throw new Error(`Couldn't check what you can use: ${error.message}`);
  return fallbackFeatures(await roles(sb, userId));
}

/** The server's question about anyone (service role; background jobs). */
export async function featureEnabledFor(admin: any, userId: string | null | undefined, key: PlatformFeature): Promise<boolean> {
  if (!userId) return false;
  const { data, error } = await admin.rpc("feature_enabled", { _uid: userId, _key: key });
  if (!error) return data === true;
  if (!isMissing(error)) throw new Error(`Couldn't check features: ${error.message}`);
  return fallbackFeatures(await roles(admin, userId)).has(key);
}

/**
 * Is this feature on for the coaching behind a client (their primary coach)?
 * Background AI for a client (check-in recaps, autopilot, automation…) runs
 * only when the client's coach has it. A client with no coach is JF Effect's:
 * the admin's features apply, so `true` for JF Effect clients with no coach.
 */
export async function featureEnabledForClient(admin: any, clientId: string, key: PlatformFeature): Promise<boolean> {
  // read on its own: clients.assigned_coach_id has no foreign key to coaches (AGENTS.md), so no embed
  let { data, error } = await admin.from("clients").select("assigned_coach_id, org_id").eq("id", clientId).maybeSingle();
  // before 0018 adds clients.org_id
  if (error && /org_id/.test(error.message ?? "")) ({ data, error } = await admin.from("clients").select("assigned_coach_id").eq("id", clientId).maybeSingle());
  if (error && !isMissing(error)) throw new Error(error.message);
  const coachId = (data as any)?.assigned_coach_id as string | undefined;
  if (coachId) {
    const { data: coach, error: ce } = await admin.from("coaches").select("user_id").eq("id", coachId).maybeSingle();
    if (ce && !isMissing(ce)) throw new Error(ce.message);
    const coachUser = (coach as any)?.user_id as string | undefined;
    if (coachUser) return featureEnabledFor(admin, coachUser, key);
  }
  const org = (data as any)?.org_id as string | undefined;
  return !org || org === JF_ORG_ID;
}

/** JF Effect's own business (`jf_org_id()`). */
export const JF_ORG_ID = "f0f0f0f0-0000-4000-8000-000000000001";
