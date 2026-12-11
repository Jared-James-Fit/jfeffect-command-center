import { ACTIVITY_COLUMNS } from "./queries";
import { ACTIVITY_PROFILES, activityDayBefore, activityFromRow, activityMuscles } from "./external";
import { entriesFromReports } from "@/lib/pain/history";
import { placeLabel } from "@/lib/pain/report";

export async function externalRecoveryContext(db: any, clientId: string, today: string, days = 21) {
  const from = activityDayBefore(today, days);
  const [activity, symptoms] = await Promise.all([
    db
      .from("external_activities")
      .select(ACTIVITY_COLUMNS)
      .eq("client_id", clientId)
      .is("deleted_at", null)
      .gte("performed_on", from)
      .lte("performed_on", today)
      .order("performed_on", { ascending: false })
      .limit(20),
    db
      .from("pain_reports")
      .select("*, pain_report_updates(created_at,status,score)")
      .eq("client_id", clientId)
      .in("source", ["standalone", "activity"])
      .gte("reported_on", from)
      .lte("reported_on", today)
      .order("reported_at", { ascending: false })
      .limit(24),
  ]);
  const activities = (activity.data ?? []).map(activityFromRow) as ReturnType<
    typeof activityFromRow
  >[];
  const entries = entriesFromReports(symptoms.data ?? []);
  if (!activities.length && !entries.length) return "";
  const names = new Map(activities.map((entry) => [entry.id, entry.activity]));
  const activityByReport = new Map<string, string>(
    (symptoms.data ?? []).map((entry: any) => [entry.id, entry.activity_id]),
  );
  return [
    "External recovery context. Treat activity demand as an estimate and symptom descriptions as reports. Compare dates with workout performance and recovery before suggesting changes. An association does not establish the cause. Use the existing approval flow for any change.",
    ...activities.map((entry) =>
      [
        entry.day,
        JSON.stringify(entry.activity),
        entry.minutes + " min",
        entry.intensity ? "reported intensity " + entry.intensity : "intensity unspecified",
        "estimated demands " + ACTIVITY_PROFILES[entry.type].demand,
        "estimated muscle areas " + (Object.keys(activityMuscles(entry)).join(", ") || "unknown"),
        entry.perceivedFatigue ? "reported fatigue " + entry.perceivedFatigue : null,
      ]
        .filter(Boolean)
        .join(" | "),
    ),
    ...entries.map((entry) => {
      const name = names.get(activityByReport.get(entry.id) ?? "");
      const score = entry.progress?.score ?? entry.score;
      return [
        entry.date,
        name ? "Activity-linked to " + JSON.stringify(name) : "Symptom report",
        placeLabel(entry),
        entry.feel.join(", "),
        score == null ? null : score + "/10 reported",
        entry.progress
          ? "latest progress " +
            entry.progress.status +
            " " +
            entry.progress.created_at.slice(0, 10)
          : null,
      ]
        .filter(Boolean)
        .join(" | ");
    }),
  ].join("\n");
}

/** Staff Cleo tools may read accounts whose athletes have opted out of external AI. */
export async function consentedExternalRecoveryContext(
  db: Parameters<typeof externalRecoveryContext>[0],
  clientId: string,
  today: string,
  days?: number,
) {
  const { clientAllowsAi } = await import("@/lib/ai-consent/consent.server");
  const consent = await clientAllowsAi(clientId);
  return consent.ok ? externalRecoveryContext(db, clientId, today, days) : "";
}
