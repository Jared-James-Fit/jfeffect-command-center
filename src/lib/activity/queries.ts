import type { QueryClient } from "@tanstack/react-query";

export const ACTIVITY_COLUMNS =
  "id, activity, activity_type, performed_on, performed_at, minutes, intensity, perceived_fatigue, areas, revision";

export function invalidateRecoveryLogs(qc: QueryClient, clientId: string) {
  for (const key of [
    "recovery-signals",
    "external-activity-history",
    "pain-report-context",
    "injury-detail",
    "injury-updates",
    "injury-archive",
    "client-pain",
  ]) {
    void qc.invalidateQueries({ queryKey: [key, clientId] });
  }
  void qc.invalidateQueries({ queryKey: ["pain-watch"] });
}
