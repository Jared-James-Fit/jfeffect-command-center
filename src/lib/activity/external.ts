import type { FineMuscle } from "@/lib/analytics/training-load";

type Profile = {
  label: string;
  words: RegExp;
  demand: string;
  muscles: Partial<Record<FineMuscle, number>>;
  impact: number;
  systemic: number;
};

export const ACTIVITY_PROFILES = {
  soccer: {
    label: "Soccer",
    words: /\b(?:soccer|football|futsal)\b/i,
    demand: "Sprints, cutting and hard landings",
    muscles: { Calves: 1, Adductors: 0.9, Quads: 0.85, Hamstrings: 0.8, Glutes: 0.6 },
    impact: 1.15,
    systemic: 0.9,
  },
  running: {
    label: "Running",
    words: /\b(?:run(?:ning)?|ran|jog(?:ged|ging)?)\b/i,
    demand: "Repetitive strides and impact",
    muscles: { Calves: 1, Quads: 0.8, Hamstrings: 0.55, Glutes: 0.6 },
    impact: 1,
    systemic: 0.9,
  },
  hiking: {
    label: "Hiking",
    words: /\bhik(?:e[ds]?|ing)\b/i,
    demand: "Climbing and braking on descents",
    muscles: { Quads: 1, Calves: 0.8, Glutes: 0.8, Hamstrings: 0.5 },
    impact: 0.85,
    systemic: 0.65,
  },
  walking: {
    label: "Walking",
    words: /\bwalk(?:ed|ing)?\b/i,
    demand: "Repetitive low-impact steps",
    muscles: { Calves: 0.65, Quads: 0.45, Glutes: 0.35 },
    impact: 0.55,
    systemic: 0.35,
  },
  cycling: {
    label: "Cycling",
    words: /\b(?:cycl(?:ed|ing)|bik(?:ed?|ing)|spin class)\b/i,
    demand: "Repetitive low-impact pedaling",
    muscles: { Quads: 1, Glutes: 0.65, Calves: 0.45, Hamstrings: 0.4 },
    impact: 0.78,
    systemic: 0.8,
  },
  swimming: {
    label: "Swimming",
    words: /\b(?:swim(?:ming)?|swam)\b/i,
    demand: "Repetitive pulling and overhead strokes",
    muscles: { Lats: 1, "Upper back": 0.7, "Front delts": 0.7, Triceps: 0.5, Abs: 0.45 },
    impact: 0.65,
    systemic: 0.85,
  },
  court: {
    label: "Court sport",
    words: /\b(?:basketball|tennis|pickleball|volleyball|badminton|squash)\b/i,
    demand: "Changes of direction and repeated braking",
    muscles: { Quads: 0.9, Calves: 1, Glutes: 0.65, Adductors: 0.65 },
    impact: 1.1,
    systemic: 0.75,
  },
  work: {
    label: "Physical work",
    words:
      /\b(?:physical work|manual labo[u]?r|yard ?work|shovell?ing|shovell?ed|gardening|moving (?:boxes|furniture))\b/i,
    demand: "Repeated lifting, carrying and bracing",
    muscles: { Forearms: 0.65, Erectors: 0.65, "Upper back": 0.55, Glutes: 0.45, Quads: 0.45 },
    impact: 0.75,
    systemic: 0.5,
  },
  other: {
    label: "Other",
    words: /$^/,
    demand: "Movement demands unknown",
    muscles: {},
    impact: 0.65,
    systemic: 0.5,
  },
} satisfies Record<string, Profile>;

export type ActivityType = keyof typeof ACTIVITY_PROFILES;
export type Intensity = "easy" | "moderate" | "hard";
export type PerceivedFatigue = "low" | "medium" | "high";
export type ActivityDraft = {
  activity: string;
  type: ActivityType;
  day: string;
  minutes: number | null;
  intensity: Intensity | null;
  perceivedFatigue: PerceivedFatigue | null;
  areas: FineMuscle[] | null;
};

export type ActivityRecord = Omit<ActivityDraft, "minutes"> & {
  id: string;
  at: string;
  minutes: number;
  revision: string;
};

export function activityType(text: string): ActivityType {
  return (
    (Object.keys(ACTIVITY_PROFILES) as ActivityType[]).find((type) =>
      ACTIVITY_PROFILES[type].words.test(text),
    ) ?? "other"
  );
}

export function activityMuscles(
  activity: Pick<ActivityDraft, "type" | "areas">,
): Partial<Record<FineMuscle, number>> {
  const muscles: Partial<Record<FineMuscle, number>> = ACTIVITY_PROFILES[activity.type].muscles;
  if (!activity.areas) return muscles;
  return Object.fromEntries(activity.areas.map((muscle) => [muscle, muscles[muscle] ?? 0.6]));
}

export function activityDayBefore(day: string, days: number): string {
  return new Date(Date.parse(day + "T00:00:00Z") - days * 86_400_000).toISOString().slice(0, 10);
}

export function emptyActivity(day: string): ActivityDraft {
  return {
    activity: "",
    type: "other",
    day,
    minutes: null,
    intensity: null,
    perceivedFatigue: null,
    areas: null,
  };
}

export function activityFromRow(row: {
  id: string;
  activity: string;
  activity_type: ActivityType;
  performed_on: string;
  performed_at: string;
  minutes: number;
  intensity: Intensity | null;
  perceived_fatigue: PerceivedFatigue | null;
  areas: FineMuscle[] | null;
  revision: string;
}): ActivityRecord {
  return {
    id: row.id,
    activity: row.activity,
    type: row.activity_type,
    day: row.performed_on,
    at: row.performed_at,
    minutes: row.minutes,
    intensity: row.intensity,
    perceivedFatigue: row.perceived_fatigue,
    areas: row.areas,
    revision: row.revision,
  };
}
