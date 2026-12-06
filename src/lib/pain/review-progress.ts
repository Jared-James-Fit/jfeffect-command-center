import type { PainEntry } from "@/lib/pain/history";
import type { PainProgress } from "@/lib/pain/progress";

export const REVIEW_PROGRESS = [
  { status: "better", label: "Better" },
  { status: "same", label: "Same" },
  { status: "worse", label: "Worse" },
  { status: "resolved", label: "Fully recovered" },
] as const;

export type ReviewProgressStatus = (typeof REVIEW_PROGRESS)[number]["status"];

export const PROGRESS_LABEL: Record<PainProgress["status"], string> = {
  better: "Improving",
  same: "About the same",
  worse: "Worse",
  resolved: "Fully recovered",
  unsure: "Unsure",
};

/** Only the latest report for each place can be updated. Keep its resolved
 * state so that closing a series never brings back an older report. */
export function latestPainPlaces(entries: PainEntry[], today: string) {
  const recent = entries.filter((entry) => entry.date <= today);
  const continued = new Set(recent.map((entry) => entry.continuesId).filter(Boolean));
  const seen = new Set<string>();
  return recent
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    .filter((entry) => {
      const place =
        entry.region === "other"
          ? entry.id
          : [entry.region, entry.side, entry.site, entry.symptom].join(":");
      if (seen.has(place)) return false;
      seen.add(place);
      return !continued.has(entry.id);
    });
}
