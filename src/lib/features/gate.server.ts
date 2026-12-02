/**
 * Platform feature checks for server functions and background jobs (server
 * only). Every Cleo path a coach can reach asks one of these before it reads
 * or writes anything with the service role; the platform admin passes every
 * check (`feature_enabled`). Background AI for a client runs only while the
 * client's coach has the feature (`featureEnabledForClient`), and a check that
 * can't be answered counts as off: a recap missed is better than one written
 * for a coach who isn't allowed it.
 */
import { assertFeature, featureEnabledForClient, featureOn } from "@/lib/features/features.server";
import type { PlatformFeature } from "@/lib/features/catalog";
import { adjustKeys, adjustMode, anyFeatureOffMessage, askRefusal, featureOffMessage, type AdjustDomain, type AdjustMode } from "@/lib/features/gating";

type Ctx = { supabase: unknown; userId: string };

/** Throws (in the feature's own words) unless it's on for the signed-in caller. */
export async function requireFeature(ctx: Ctx, key: PlatformFeature): Promise<void> {
  await assertFeature(ctx.supabase as any, ctx.userId, key, featureOffMessage(key));
}

/** Throws unless at least one of these is on for the caller. */
export async function requireAnyFeature(ctx: Ctx, keys: readonly PlatformFeature[]): Promise<void> {
  for (const k of keys) if (await featureOn(ctx.supabase as any, ctx.userId, k)) return;
  throw new Error(anyFeatureOffMessage(keys));
}

/** Whether a feature is on for the caller (never throws: a failed check is off). */
export async function hasFeature(ctx: Ctx, key: PlatformFeature): Promise<boolean> {
  try {
    return await featureOn(ctx.supabase as any, ctx.userId, key);
  } catch {
    return false;
  }
}

/** How the caller may ask a plan's Cleo (in their own words, only from the score, or not at all). */
export async function callerAdjustMode(ctx: Ctx, domain: AdjustDomain): Promise<AdjustMode> {
  const [scoring, adjust] = adjustKeys(domain);
  const [s, a] = await Promise.all([hasFeature(ctx, scoring), hasFeature(ctx, adjust)]);
  return adjustMode((k) => (k === scoring ? s : k === adjust ? a : false), domain);
}

/** Throws unless the caller may send this kind of ask; returns their mode. */
export async function requireAdjustAsk(ctx: Ctx, domain: AdjustDomain, kind: "scoring" | "free"): Promise<AdjustMode> {
  const mode = await callerAdjustMode(ctx, domain);
  const refusal = askRefusal(mode, kind, domain);
  if (refusal) throw new Error(refusal);
  return mode;
}

/** Background AI for a client: on only while the client's coach has the feature (the admin's clients: always). */
export async function clientHasFeature(admin: any, clientId: string, key: PlatformFeature): Promise<boolean> {
  try {
    return await featureEnabledForClient(admin, clientId, key);
  } catch (e: any) {
    console.warn(`[features] couldn't check ${key} for a client`, e?.message);
    return false;
  }
}
