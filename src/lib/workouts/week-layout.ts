/**
 * The Workouts week is always the horizontal Monday–Sunday calendar, for
 * every account (Dec 12 2026: the vertical list option was removed).
 */
import { addWeeks, isSameWeek } from "date-fns";

/**
 * ‹ / ›: the same weekday a week over, except that landing on the current
 * week picks today (that's the day anyone wants when they come back to it).
 * `today` is the start of today, so the picked day compares by date.
 */
export function stepWeek(selected: Date, dir: 1 | -1, today: Date): Date {
  const next = addWeeks(selected, dir);
  return isSameWeek(next, today, { weekStartsOn: 1 }) ? today : next;
}
