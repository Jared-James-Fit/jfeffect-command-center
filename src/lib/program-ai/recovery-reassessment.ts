/** Only meaningful, explicitly linked athlete feedback can open a new review.
 * A zero rating is a report, not clearance. This function never changes training.
 */
import { hasRedFlag, type PainEntry } from "@/lib/pain/history";

export function recoveryReassessmentCandidates(focus: PainEntry[], history: PainEntry[], appliedAt: string | null): PainEntry[] {
  if (!appliedAt || !Number.isFinite(Date.parse(appliedAt))) return [];
  return focus.filter(e => {
    if (!e.stored || e.symptom || e.region === "other" || !e.sameIssue || !e.continuesId ||
        !["better", "worse"].includes(e.change ?? "") || hasRedFlag(e)) return false;
    if (e.change === "better" && (e.impact === "stopped" || e.impact === "modified")) return false;
    const previous = history.find(p => p.id === e.continuesId && p.region === e.region && p.side === e.side && p.site === e.site);
    if (!previous || previous.at >= appliedAt || appliedAt >= e.at || previous.at >= e.at) return false;
    // A newer report for the same place makes this one stale. Never escalate
    // loads from a linked improvement if a fresh report contradicts it.
    if (history.some(p => p.region === e.region && p.side === e.side && p.at > e.at)) return false;
    if (e.change === "worse") return true;
    return e.score === 0 || (e.score != null && previous.score != null && previous.score - e.score >= 2) ||
      (e.score == null && previous.impact === "modified" && e.impact === "none");
  });
}
