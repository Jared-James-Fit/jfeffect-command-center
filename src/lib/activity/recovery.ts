import { ACTIVITY_PROFILES, activityMuscles, type ActivityRecord } from "./external";
import type { FineMuscle } from "@/lib/analytics/training-load";

const HOUR = 3_600_000;
const RESPONSE = { low: 0.8, medium: 1, high: 1.2 };
const INTENSITY = { easy: 0.6, moderate: 0.85, hard: 1.15 };

export type ActivityContribution = { id: string; name: string; day: string; remaining: number };

export function activityRecovery(
  records: ActivityRecord[],
  now: number,
  tauHours: (muscle: FineMuscle) => number,
  workloadBefore: (muscle: FineMuscle, at: number) => number,
  responseAfter: (at: number) => number | null,
  windowDays: number,
) {
  const byMuscle = new Map<FineMuscle, ActivityContribution[]>();
  const recent: ActivityContribution[] = [];
  let systemic = 0;
  const ordered = [...new Map(records.map((record) => [record.id, record])).values()]
    .map((record) => ({ ...record, ms: Date.parse(record.at) }))
    .filter((record) => Number.isFinite(record.ms) && record.ms <= now)
    .sort((a, b) => a.ms - b.ms || a.id.localeCompare(b.id));

  for (let i = 0; i < ordered.length; i++) {
    const activity = ordered[i];
    const hours = (now - activity.ms) / HOUR;
    if (hours > windowDays * 24) continue;
    const profile = ACTIVITY_PROFILES[activity.type];
    const prior = ordered
      .slice(0, i)
      .filter((entry) => entry.type === activity.type && activity.ms - entry.ms <= 42 * 24 * HOUR);
    const familiarity = Math.max(0.88, 1 - prior.length * 0.025);
    const responses = prior.slice(-5).flatMap((entry) => {
      if (entry.perceivedFatigue) return [RESPONSE[entry.perceivedFatigue]];
      const isolated = !ordered.some(
        (other) => other.id !== entry.id && Math.abs(other.ms - entry.ms) < 36 * HOUR,
      );
      const later = isolated && activity.ms - entry.ms > 36 * HOUR ? responseAfter(entry.ms) : null;
      return later == null ? [] : [later];
    });
    const learned =
      1 + responses.reduce((sum, rating) => sum + rating - 1, 0) / (responses.length + 3);
    const effort = activity.intensity ? INTENSITY[activity.intensity] : 0.7;
    const duration = Math.min(1.35, Math.sqrt(activity.minutes / 60));
    const response = activity.perceivedFatigue ? RESPONSE[activity.perceivedFatigue] : 1;
    const dose = duration * effort * profile.impact * familiarity * learned * response;
    const remainingSystemic = Math.min(1, dose * profile.systemic) * Math.exp(-hours / 22);
    systemic += remainingSystemic;
    recent.push({
      id: activity.id,
      name: activity.activity,
      day: activity.day,
      remaining: remainingSystemic,
    });
    for (const [muscle, weight] of Object.entries(activityMuscles(activity)) as [
      FineMuscle,
      number,
    ][]) {
      const priorLocal = (byMuscle.get(muscle) ?? []).reduce(
        (sum, entry) => sum + entry.remaining,
        0,
      );
      const overlap =
        1 + Math.min(0.15, workloadBefore(muscle, activity.ms) * 0.02 + priorLocal * 0.1);
      const remaining =
        Math.min(1.35, dose * weight * 0.78 * overlap) * Math.exp(-hours / tauHours(muscle));
      const list = byMuscle.get(muscle) ?? [];
      list.push({ id: activity.id, name: activity.activity, day: activity.day, remaining });
      byMuscle.set(muscle, list);
    }
  }
  return { byMuscle, recent: recent.reverse(), systemic: Math.min(1.5, systemic) };
}
