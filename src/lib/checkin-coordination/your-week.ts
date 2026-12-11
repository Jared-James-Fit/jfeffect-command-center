import { weeklyRecap, weekStart, weekTotals, type RecapCard, type WeekWorkout } from "@/lib/premium/weekly-recap";
import { addDaysISO } from "@/lib/schedule-time";

export const DEFAULT_WEEK_HOOK = "Your weekly results are in";

export function coachingWeek(due: string, today: string) {
  const start = weekStart(due);
  const end = addDaysISO(start, 6);
  return { start, end, inProgress: today <= end };
}

export function yourWeekInsights(workouts: WeekWorkout[], previous: WeekWorkout[], complete: boolean, meetDays: number | null) {
  const totals = weekTotals(workouts);
  // A Friday-to-Sunday preview has no comparable full previous week.
  const recap = weeklyRecap(workouts, complete ? previous : null);
  const cards: RecapCard[] = recap?.cards ?? (totals.workouts ? [{
    key: "workouts", label: totals.workouts === 1 ? "workout logged" : "workouts logged",
    value: String(totals.workouts), sub: null,
  }] : []);
  if (meetDays != null && meetDays >= 0 && meetDays <= 28) {
    return { hook: meetDays ? `${meetDays} days to your competition` : "It’s competition day", kind: "competition" as const, cards };
  }
  if (complete && previous.length > 0 && totals.workouts > weekTotals(previous).workouts) {
    return { hook: "You logged more training this week", kind: "training_growth" as const, cards };
  }
  if (totals.workouts >= 3) {
    return { hook: `${totals.workouts} workouts in the books`, kind: "training" as const, cards };
  }
  return { hook: DEFAULT_WEEK_HOOK, kind: "weekly" as const, cards };
}

export function requestWindow(due: string, today: string, hour: number) {
  return hour >= 7 && today >= addDaysISO(due, -2) && today <= due;
}
