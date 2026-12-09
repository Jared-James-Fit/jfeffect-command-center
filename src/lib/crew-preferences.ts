/** Shared taxonomy for public training specialties and private content interests. */
export const CREW_TOPICS = [
  {
    "key": "powerlifting",
    "label": "Powerlifting"
  },
  {
    "key": "bodybuilding",
    "label": "Bodybuilding"
  },
  {
    "key": "crossfit",
    "label": "CrossFit"
  },
  {
    "key": "weightlifting",
    "label": "Olympic weightlifting"
  },
  {
    "key": "strength",
    "label": "Strength training"
  },
  {
    "key": "fitness",
    "label": "General fitness"
  },
  {
    "key": "hyrox",
    "label": "HYROX"
  },
  {
    "key": "strongman",
    "label": "Strongman"
  },
  {
    "key": "calisthenics",
    "label": "Calisthenics"
  },
  {
    "key": "functional",
    "label": "Functional fitness"
  },
  {
    "key": "hybrid",
    "label": "Hybrid training"
  },
  {
    "key": "running",
    "label": "Running"
  },
  {
    "key": "cycling",
    "label": "Cycling"
  },
  {
    "key": "swimming",
    "label": "Swimming"
  },
  {
    "key": "triathlon",
    "label": "Triathlon"
  },
  {
    "key": "athletic",
    "label": "Athletic performance"
  },
  {
    "key": "mobility",
    "label": "Mobility"
  },
  {
    "key": "pilates",
    "label": "Pilates"
  },
  {
    "key": "yoga",
    "label": "Yoga"
  },
  {
    "key": "glutes",
    "label": "Glute training"
  },
  {
    "key": "nutrition",
    "label": "Nutrition"
  },
  {
    "key": "fat_loss",
    "label": "Fat loss"
  },
  {
    "key": "adaptive",
    "label": "Adaptive fitness"
  },
  {
    "key": "combat",
    "label": "Combat sports"
  },
  {
    "key": "other_endurance",
    "label": "Other endurance sports"
  }
] as const;
export const CREW_CONTENT_TYPES = [
  {
    "key": "pr",
    "label": "PRs & achievements"
  },
  {
    "key": "education",
    "label": "Education"
  },
  {
    "key": "technique",
    "label": "Technique"
  },
  {
    "key": "competition",
    "label": "Competition"
  },
  {
    "key": "transformation",
    "label": "Transformations"
  },
  {
    "key": "motivation",
    "label": "Motivation"
  },
  {
    "key": "lifestyle",
    "label": "Lifestyle"
  },
  {
    "key": "nutrition_tips",
    "label": "Nutrition tips"
  }
] as const;
export const COACH_SERVICES = [
  {
    "key": "online",
    "label": "Online coaching"
  },
  {
    "key": "personal",
    "label": "Personal training"
  },
  {
    "key": "hybrid",
    "label": "Hybrid coaching"
  },
  {
    "key": "nutrition",
    "label": "Nutrition coaching"
  },
  {
    "key": "program",
    "label": "Program design"
  },
  {
    "key": "prep",
    "label": "Competition preparation"
  },
  {
    "key": "technique",
    "label": "Technique consultations"
  },
  {
    "key": "handling",
    "label": "Meet-day handling"
  }
] as const;
export const PREFERENCE_REFRESH_DAYS = 90;
export const PREFERENCE_SNOOZE_DAYS = 14;
export type Choice = { readonly key: string; readonly label: string };
export function choiceLabel(choices: readonly Choice[], key: string) {
  return choices.find((choice) => choice.key === key)?.label ?? key;
}
export function toggleChoice(current: string[], key: string, max = 30) {
  if (current.includes(key)) return current.filter((x) => x !== key);
  return current.length >= max ? current : [...current, key];
}
export type CrewPreferences = { interests: string[]; content_types: string[]; confirmed_at: string | null; remind_after: string | null; enabled: boolean };
export function preferencesDue(p: CrewPreferences | null | undefined, now = Date.now()) {
  if (!p) return false;
  if (p.remind_after && Date.parse(p.remind_after) > now) return false;
  return !p.confirmed_at || now - Date.parse(p.confirmed_at) >= PREFERENCE_REFRESH_DAYS * 86400000;
}
export const MAX_COACH_LOCATIONS = 10;
export const MAX_COACH_LOCATION_LENGTH = 80;
/** The first location is primary; preserve the coach's chosen order. */
export function cleanCoachLocations(values: readonly string[]): string[] {
  const seen = new Set<string>();
  return values.flatMap(raw => {
    const location = raw.trim().replace(/\s+/g, " ");
    const key = location.toLowerCase();
    if (!location || seen.has(key) || location.length > MAX_COACH_LOCATION_LENGTH) return [];
    seen.add(key);
    return [location];
  }).slice(0, MAX_COACH_LOCATIONS);
}
export function supportsInPersonLocation(service: string) {
  return ["personal", "hybrid", "handling"].includes(service);
}
export type CoachSnapshot = { user_id: string; name: string; avatar_url: string | null; is_me: boolean; locations: string[]; specialties: string[]; services: string[]; introduction: string; credentials: string; accepting: boolean; published: boolean; setup_completed_at: string | null; setup_remind_after: string | null };
export type CoachingInquiry = { id: string; person: string; applicant_user_id: string; group_id: string | null; client_id: string | null; service: string; location: string | null; created_at: string; pending_at: string | null; follow_up_at: string | null; status: "needs_reply" | "follow_up" | "waiting" | "closed" };

export const LEGACY_CREW_TOPICS = CREW_TOPICS.filter(x => ["powerlifting","bodybuilding","strength","glutes","fitness"].includes(x.key));
export function coachSnapshotDue(s: CoachSnapshot | null | undefined, now = Date.now()) {
  return !!s?.is_me && !s.published && !s.setup_completed_at && (!s.setup_remind_after || Date.parse(s.setup_remind_after) <= now);
}
export function crewSetupPrompt(p: CrewPreferences | null | undefined, s: CoachSnapshot | null | undefined, resolved: boolean, now = Date.now()): "coach" | "preferences" | null {
  if (!p || !resolved) return null;
  if (coachSnapshotDue(s,now)) return "coach";
  return preferencesDue(p,now) ? "preferences" : null;
}
