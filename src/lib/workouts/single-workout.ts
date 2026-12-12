/**
 * A program that is one workout (a pasted or uploaded single session, or one
 * built with one day). Its main action is "put it on a day", not "start a
 * program" (Dec 12 2026). Reads the stored plan as saved: blocks → weeks → days.
 */
export type SingleWorkout = { title: string; exercises: number };

export function singleWorkout(plan: unknown, programTitle = ""): SingleWorkout | null {
  const blocks = (plan as any)?.blocks;
  if (!Array.isArray(blocks)) return null;
  const days: any[] = [];
  for (const b of blocks) {
    for (const w of Array.isArray(b?.weeks) ? b.weeks : []) {
      for (const d of Array.isArray(w?.days) ? w.days : []) days.push(d);
    }
  }
  if (days.length !== 1) return null;
  const exercises = Array.isArray(days[0]?.exercises) ? days[0].exercises.length : 0;
  if (!exercises) return null;
  const own = typeof days[0]?.title === "string" ? days[0].title.trim() : "";
  // "Day 1" says nothing on a calendar: the program's name does
  const generic = !own || /^(day|workout|session)\s*\d*$/i.test(own);
  return { title: (generic ? programTitle.trim() : own) || own || programTitle.trim(), exercises };
}
