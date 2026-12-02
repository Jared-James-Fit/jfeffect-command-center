/**
 * Platform features: the one switchboard for what each person may use beyond
 * their role (docs/COACHING_PLATFORM_BUILD.md). The database decides
 * (`feature_enabled` / `my_features`, drizzle 0018); this file only names the
 * keys and says what a coach gets by default, so screens and server code agree
 * on the words. Pure, no imports.
 */
export const FEATURE_KEYS = [
  "cleo.training_scoring",
  "cleo.nutrition_scoring",
  "cleo.cardio_scoring",
  "cleo.program_adjust",
  "cleo.nutrition_adjust",
  "cleo.program_generation",
  "cleo.cardio_planning",
  "cleo.chat",
  "cleo.checkin_recaps",
  "cleo.checkin_recommendations",
  "cleo.autopilot",
  "cleo.automation",
  "cleo.recovery_assist",
  "cleo.competition",
  "cleo.meetings",
  "cleo.client_brief",
  "cleo.monitoring",
  "coach.program_import",
  "coach.nutrition_import",
  "coach.custom_exercises",
] as const;

export type PlatformFeature = (typeof FEATURE_KEYS)[number];

/** What a coach gets with no grant (mirrors `platform_features.default_roles`). */
export const COACH_DEFAULT_FEATURES: readonly PlatformFeature[] = [
  "cleo.training_scoring",
  "cleo.nutrition_scoring",
  "coach.program_import",
  "coach.nutrition_import",
  "coach.custom_exercises",
];

export function isPlatformFeature(key: unknown): key is PlatformFeature {
  return typeof key === "string" && (FEATURE_KEYS as readonly string[]).includes(key);
}

/** Read `my_features()`'s answer (a list of keys) into a set, dropping anything unknown. */
export function readFeatures(raw: unknown): Set<PlatformFeature> {
  const out = new Set<PlatformFeature>();
  const list = Array.isArray(raw) ? raw : [];
  for (const item of list) {
    const key = typeof item === "string" ? item : (item as any)?.my_features ?? (item as any)?.key;
    if (isPlatformFeature(key)) out.add(key);
  }
  return out;
}

/** Before the database has the feature tables: the admin has everything, a coach the defaults, anyone else nothing. */
export function fallbackFeatures(who: { admin: boolean; coach: boolean }): Set<PlatformFeature> {
  if (who.admin) return new Set(FEATURE_KEYS);
  if (who.coach) return new Set(COACH_DEFAULT_FEATURES);
  return new Set();
}
