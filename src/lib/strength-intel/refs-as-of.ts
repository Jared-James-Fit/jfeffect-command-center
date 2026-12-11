/**
 * Planning references as of a day, for any reader (the logger and the coach's
 * quick view through card-suggestion-reads.ts, Missing program data on the
 * server): one strength read, read on that day.
 */
import { strengthIntelFrom, type StrengthReadInputs } from "./read";
import { dailyRead } from "./profile";
import { planningRefs, type StrengthRefs } from "./planning";

/**
 * The planning references for a workout's day: planned from what was known
 * BEFORE that day (so today's sets never move today's % mid-session, and a
 * finished workout keeps the reference it was planned from), with what that
 * day's own sets said against it alongside, as information only.
 */
export function strengthRefsAsOf(inputs: StrengthReadInputs | null | undefined, day: string): StrengthRefs | null {
  if (!inputs) return null;
  const before = new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const refs = planningRefs(strengthIntelFrom(inputs, before));
  const onDay = strengthIntelFrom(inputs, day);
  for (const fam of ["squat", "bench", "deadlift"] as const) {
    const ref = refs.e1rm[fam];
    const d = ref ? dailyRead(onDay.lifts[fam], day) : null;
    if (ref && d && d.word !== "normal") ref.today = { ratio: d.ratio, word: d.word };
  }
  return refs;
}

