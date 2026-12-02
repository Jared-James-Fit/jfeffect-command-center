/**
 * How platform features gate what a coach may do with Cleo (pure, no imports
 * beyond the catalog's types). The database decides who has what
 * (`feature_enabled`, drizzle 0018); this file says what each answer means, in
 * one set of words for the screens and the server alike.
 *
 *   Adjust a plan    A coach with the "adjust" feature asks in their own words
 *                    (and may also pick from the score). A coach with only the
 *                    "scoring" feature picks recommendations from the plan's
 *                    score and the server writes the ask itself, so the dock
 *                    can't be used as a general chat. Anyone else: neither.
 */
import type { PlatformFeature } from "@/lib/features/catalog";

/** What each feature is called (mirrors `platform_features.label`, for refusals before the catalog is read). */
export const FEATURE_LABEL: Record<PlatformFeature, string> = {
  "cleo.training_scoring": "Training program scoring",
  "cleo.nutrition_scoring": "Nutrition plan scoring",
  "cleo.cardio_scoring": "Cardio plan scoring",
  "cleo.program_adjust": "Adjust programs in your own words",
  "cleo.nutrition_adjust": "Adjust nutrition plans in your own words",
  "cleo.program_generation": "Generate programs",
  "cleo.cardio_planning": "Cardio planning",
  "cleo.chat": "Cleo chat",
  "cleo.checkin_recaps": "Check-in recaps",
  "cleo.checkin_recommendations": "Check-in recommendations",
  "cleo.autopilot": "Autopilot",
  "cleo.automation": "Coaching automation",
  "cleo.recovery_assist": "Recovery assist",
  "cleo.competition": "Competition intelligence",
  "cleo.meetings": "Meeting intelligence",
  "cleo.client_brief": "Client brief",
  "cleo.monitoring": "Monitoring",
  "coach.program_import": "Import programs",
  "coach.nutrition_import": "Import nutrition plans",
  "coach.custom_exercises": "Custom exercises",
};

/** The refusal a server function gives when a feature is off for the caller. */
export function featureOffMessage(key: PlatformFeature): string {
  return `${FEATURE_LABEL[key] ?? "That"} isn't on for your account. The admin can switch it on in Settings → Feature access.`;
}

/** The refusal when none of several features is on (the first named). */
export function anyFeatureOffMessage(keys: readonly PlatformFeature[]): string {
  return featureOffMessage(keys[0]);
}

export type AdjustDomain = "training" | "nutrition";

/** The two features behind each plan's Cleo: picking from the score, and asking in your own words. */
export const ADJUST_FEATURES: Record<AdjustDomain, { scoring: PlatformFeature; adjust: PlatformFeature }> = {
  training: { scoring: "cleo.training_scoring", adjust: "cleo.program_adjust" },
  nutrition: { scoring: "cleo.nutrition_scoring", adjust: "cleo.nutrition_adjust" },
};

/** How a coach may ask a plan's Cleo: in their own words, only from the score, or not at all. */
export type AdjustMode = "free" | "scoring" | "none";

export function adjustMode(has: (key: PlatformFeature) => boolean, domain: AdjustDomain): AdjustMode {
  const f = ADJUST_FEATURES[domain];
  if (has(f.adjust)) return "free";
  if (has(f.scoring)) return "scoring";
  return "none";
}

/** The features that let someone see, apply, undo or discard a plan's Cleo changes (either way of asking). */
export function adjustKeys(domain: AdjustDomain): PlatformFeature[] {
  const f = ADJUST_FEATURES[domain];
  return [f.scoring, f.adjust];
}

/**
 * May this ask go? `kind` is a scoring ask (picked recommendations) or a free one (their own words).
 * Null when it may; else the words to show. A coach who may ask freely may also pick from the score.
 */
export function askRefusal(mode: AdjustMode, kind: "scoring" | "free", domain: AdjustDomain): string | null {
  if (mode === "free") return null;
  if (mode === "scoring" && kind === "scoring") return null;
  if (mode === "scoring")
    return `Pick what to work on from the ${domain === "training" ? "program's" : "plan's"} score: asking in your own words isn't on for your account.`;
  return featureOffMessage(ADJUST_FEATURES[domain].scoring);
}

/** Which grant wins for a person (the database's order): their own, then their business's, then its plan. */
export type GrantScope = "user" | "organization" | "plan";
export const GRANT_SCOPE_ORDER: GrantScope[] = ["user", "organization", "plan"];

export type FeatureGrant = {
  id: string;
  feature_key: string;
  user_id: string | null;
  org_id: string | null;
  plan_key: string | null;
  enabled: boolean;
  starts_at: string;
  ends_at: string | null;
  revoked_at: string | null;
  note: string | null;
  created_at: string;
  granted_by: string | null;
};

export function grantScope(g: Pick<FeatureGrant, "user_id" | "org_id" | "plan_key">): GrantScope {
  return g.user_id ? "user" : g.org_id ? "organization" : "plan";
}

/** A grant in force now: not taken back, started, not ended. */
export function grantLive(g: Pick<FeatureGrant, "revoked_at" | "starts_at" | "ends_at">, now = Date.now()): boolean {
  if (g.revoked_at) return false;
  if (Date.parse(g.starts_at) > now) return false;
  return !g.ends_at || Date.parse(g.ends_at) > now;
}

/** A grant's state in words: on, off, ended, taken back, starts later. */
export function grantStateWords(g: Pick<FeatureGrant, "revoked_at" | "starts_at" | "ends_at" | "enabled">, now = Date.now()): string {
  if (g.revoked_at) return "Taken back";
  if (Date.parse(g.starts_at) > now) return "Starts later";
  if (g.ends_at && Date.parse(g.ends_at) <= now) return "Ended";
  return g.enabled ? "On" : "Off";
}

/** A plan key as typed: lowercase letters, digits, dashes and underscores (1–40), or null. */
export function cleanPlanKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase().replace(/\s+/g, "_");
  return /^[a-z0-9][a-z0-9_-]{0,39}$/.test(v) ? v : null;
}

/** An end date (YYYY-MM-DD) as the end of that day in Winnipeg (UTC-5 from Nov 1 2026), or null; never in the past. */
export function endOfDayIso(day: string | null | undefined, now = Date.now()): string | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const t = Date.parse(`${day}T23:59:59-05:00`);
  if (!Number.isFinite(t) || t <= now) return null;
  return new Date(t).toISOString();
}
