import { createServerOnlyFn } from "@tanstack/react-start";
import { addDaysISO, localDateISO, wallTimeToUtc } from "@/lib/schedule-time";
import { coachingWeek, yourWeekInsights } from "./your-week";
import type { WeekWorkout } from "@/lib/premium/weekly-recap";

export async function loadYourWeek(
  db: any,
  row: { client_id: string; occurrence_id: string | null; created_at: string },
  now = new Date(),
) {
  const [{ data: occurrence }, { data: client }] = await Promise.all([
    row.occurrence_id
      ? db.from("client_task_occurrences").select("due_local_date,client_tz").eq("id", row.occurrence_id).eq("client_id", row.client_id).maybeSingle()
      : Promise.resolve({ data: null }),
    db.from("clients").select("timezone").eq("id", row.client_id).maybeSingle(),
  ]);
  const tz = occurrence?.client_tz || client?.timezone;
  const today = localDateISO(now, tz);
  const week = coachingWeek(occurrence?.due_local_date ?? localDateISO(new Date(row.created_at), tz), today);
  const from = wallTimeToUtc(week.start, "00:00", tz);
  const until = wallTimeToUtc(addDaysISO(week.end, 1), "00:00", tz);
  const after = week.inProgress ? from : wallTimeToUtc(addDaysISO(week.start, -7), "00:00", tz);
  const to = new Date(Math.min(now.getTime(), until.getTime()));
  const [{ data: workouts }, { data: meets }] = await Promise.all([
    db.from("pl_day_completions")
      .select("completed_at,actual_duration_min,logged_sets_count,session_weight_total,session_weight_unit")
      .eq("client_id", row.client_id).gte("completed_at", after.toISOString()).lt("completed_at", to.toISOString()).limit(200),
    week.inProgress ? db.from("pl_preps").select("event_date,status").eq("client_id", row.client_id)
      .eq("archived", false).gte("event_date", today).lte("event_date", addDaysISO(today, 28)).order("event_date").limit(5)
      : Promise.resolve({ data: null }),
  ]);
  const rows: WeekWorkout[] = workouts ?? [];
  const meet = meets?.find((m: { status?: string }) => !/cancel|complet/i.test(m.status ?? ""));
  const meetDays = meet ? (Date.parse(meet.event_date) - Date.parse(today)) / 86_400_000 : null;
  return {
    ...week,
    ...yourWeekInsights(
      rows.filter((r) => Date.parse(r.completed_at) >= from.getTime()),
      rows.filter((r) => Date.parse(r.completed_at) < from.getTime()),
      !week.inProgress,
      meetDays,
    ),
  };
}

export const hasWeeklyCoaching = createServerOnlyFn(async (db: any, clientId: string) => {
  // Reuse the service directory's effective assignments, including overrides.
  const { loadServiceOrganizations } = await import("@/lib/client-service-organization.server");
  try {
    const services = (await loadServiceOrganizations(db, [clientId])).get(clientId)?.organization.services;
    return services ? services.some((service) => service !== "handling") : true;
  } catch {
    // Older databases don't have service organization yet. The caller still
    // applies the existing tier, account-status and schedule checks.
    return true;
  }
});

export async function onCheckinVacation(db: any, clientId: string, today: string) {
  const { data } = await db.from("important_dates").select("id").eq("client_id", clientId)
    .eq("date_type", "Vacation").not("status", "in", "(Archived,Completed,archived,completed)")
    .or(`start_date.lte.${today},and(start_date.is.null,target_date.eq.${today})`)
    .gte("target_date", today).limit(1);
  return !!data?.length;
}
