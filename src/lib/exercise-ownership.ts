/**
 * Global library vs My exercises (0059). An exercise with no owner is global:
 * admin-managed and offered everywhere. One with an owner belongs to that
 * coach: offered in their pickers and to their own clients, never added to the
 * global library until an admin promotes it. Staff can still read every coach's
 * exercise by id, so a shared program never shows a blank row; pickers just
 * don't offer other coaches' exercises.
 */
export type OwnedExercise = { owner_user_id?: string | null };

export type ExerciseScope = "global" | "mine" | "coach";

export function exerciseScope(e: OwnedExercise, userId: string | null | undefined): ExerciseScope {
  if (!e.owner_user_id) return "global";
  return userId && e.owner_user_id === userId ? "mine" : "coach";
}

/**
 * What a picker offers. Staff (coaches, admins): global + their own.
 * Everyone else already reads only what the database lets them (global, their
 * coach's, and any exercise in their own program), so all of it is offered.
 */
export function pickableExercises<T extends OwnedExercise>(pool: readonly T[], userId: string | null | undefined, staff: boolean): readonly T[] {
  if (!staff) return pool;
  if (!pool.some((e) => e.owner_user_id && e.owner_user_id !== userId)) return pool;
  return pool.filter((e) => exerciseScope(e, userId) !== "coach");
}
