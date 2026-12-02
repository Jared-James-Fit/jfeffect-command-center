/** Training-specific longitudinal evidence. Reports and completed-session
 * context are not diagnoses or proof of causation. No new storage: the
 * existing pain reports and applied program edits are the historical record.
 */
import type { PainEntry, PainHistory } from "@/lib/pain/history";
import type { PainSession } from "@/lib/pain/sessions";
import type { PlanChange } from "@/lib/plan-changes";

const gap = (from: string, to: string) =>
  Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000);
const validScore = (e: PainEntry) => e.score != null && Number.isFinite(e.score);
const dayLine = (s: PainSession) =>
  s.date + " " + (s.block?.name ? "[" + s.block.name + "] " : "") +
  (s.exercises.slice(0, 8).join(", ") || "exercise list unavailable") +
  (s.sessionRpe != null ? "; session RPE " + s.sessionRpe : "") +
  (s.sleep ? "; sleep " + s.sleep : "");

export function adaptiveTrainingEvidence(history: PainHistory, sessions: PainSession[], changes: PlanChange[]): string | null {
  const areas = history.areas.filter(a => a.cls !== "general" && (!a.minor || a.entries.some(e => e.score === 0 && e.sameIssue)));
  if (!areas.length) return null;
  const lines = [
    "LONGITUDINAL TRAINING RESPONSE (recorded facts and possible associations, not causes; completed-session exercise lists are prescriptions, not proof each set was performed):",
    "First recorded report is not necessarily symptom onset. No report is not proof of symptom-free training.",
  ];
  const ordered = [...sessions].sort((a,b) => a.date.localeCompare(b.date));
  for (const a of areas.slice(0, 6)) {
    const entries = [...a.entries].sort((x,y) => x.at.localeCompare(y.at));
    const latest = entries[entries.length - 1];
    if (!latest) continue;
    const explicitZero = latest.score === 0 && latest.sameIssue === true && latest.impact !== "modified" && latest.impact !== "stopped" && latest.change !== "worse" &&
      entries.filter(e => e.id !== latest.id && e.side !== latest.side && e.score !== 0).every(e => e.date < latest.date && gap(e.date, latest.date) > 21);
    const status = explicitZero ? "linked concern explicitly rated 0/10; normal loading tolerance NOT established" :
      a.status === "quiet" ? "no recent report; resolution unknown" :
      a.trend === "better" ? "improving, not necessarily resolved" :
      a.trend === "worse" ? "worsening; reassess safety and load" : "active or uncertain";
    lines.push("- " + a.label + ": first recorded " + a.first + "; recent first " + a.recentFirst + "; latest " + a.last + "; " + status + ".");
    const reportDates = [...new Set(entries.filter(e => e.score !== 0 && e.source !== "checkin").map(e => e.date))].slice(-6);
    for (const date of reportDates) {
      const same = ordered.filter(s => s.date === date);
      const prior = ordered.filter(s => gap(s.date, date) >= 1 && gap(s.date, date) <= 3);
      if (same.length || prior.length) lines.push("  Report " + date + ": same day " + (same.map(dayLine).join(" | ") || "no completed session recorded") +
        "; preceding 1–3 days " + (prior.slice(-3).map(dayLine).join(" | ") || "none recorded") + ".");
    }
    const recentChanges = changes.filter(c => c.on <= history.today && gap(c.on, a.last) >= -21 && gap(c.on, a.recentFirst) <= 21).slice(0, 5);
    for (const c of recentChanges) {
      const before = entries.filter(e => e.date < c.on && gap(e.date, c.on) <= 21 && validScore(e));
      const after = entries.filter(e => e.date > c.on && gap(c.on, e.date) <= 21 && validScore(e));
      const mean = (es: PainEntry[]) => (es.reduce((n,e) => n + (e.score ?? 0), 0) / es.length).toFixed(1);
      const comparison = before.length && after.length
        ? "; reported scores before " + mean(before) + "/10 (" + before.length + " reports), after " + mean(after) + "/10 (" + after.length + " reports); observational only, side/other changes may differ"
        : "; insufficient rated before/after reports to assess response";
      lines.push("  Program change recorded " + c.on + ": " + c.summary + comparison + ".");
    }
    if (explicitZero) {
      const subsequent = ordered.filter(s => s.date > latest.date);
      lines.push("  Completed sessions after zero report: " + subsequent.length + "; verify exercise-specific tolerance during and the next day before increasing stress.");
    }
  }
  return lines.join("\n");
}
