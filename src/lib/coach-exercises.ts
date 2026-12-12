/**
 * The admin's Coach Exercises view: every coach's own exercises, one group per
 * coach (the signed-in coach first, then A–Z, then any owner without a coach
 * record), each group in name order. Pure.
 */
import type { ExerciseUsage } from "@/lib/exercise-library";

export type CoachName = { user_id: string; full_name: string; first_name?: string | null };
export type CoachExerciseGroup<T> = { ownerId: string; label: string; items: T[] };

export function groupCoachExercises<T extends { owner_user_id?: string | null; name: string }>(
  rows: readonly T[],
  coaches: readonly CoachName[],
  userId: string | null,
): CoachExerciseGroup<T>[] {
  const names = new Map(coaches.map((c) => [c.user_id, c.full_name?.trim() || c.first_name?.trim() || "Coach"]));
  const by = new Map<string, T[]>();
  for (const r of rows) {
    if (!r.owner_user_id) continue;
    by.set(r.owner_user_id, [...(by.get(r.owner_user_id) ?? []), r]);
  }
  const groups = [...by].map(([ownerId, items]) => ({
    ownerId,
    label: ownerId === userId ? "You" : names.get(ownerId) ?? "Former coach",
    items: [...items].sort((a, b) => a.name.localeCompare(b.name)),
  }));
  const rank = (g: CoachExerciseGroup<T>) => (g.ownerId === userId ? 0 : names.has(g.ownerId) ? 1 : 2);
  return groups.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

/** "Used in 3 programs · 12 sets logged", or "Not used yet". */
export function usageLine(u: ExerciseUsage | undefined | null): string {
  if (!u) return "Not used yet";
  const parts: string[] = [];
  const programs = (u.programs ?? 0) + (u.templates ?? 0);
  if (programs) parts.push(`${programs} program${programs === 1 ? "" : "s"}`);
  if (u.logged_sets) parts.push(`${u.logged_sets} set${u.logged_sets === 1 ? "" : "s"} logged`);
  return parts.length ? `Used in ${parts.join(" · ")}` : "Not used yet";
}
