/** Compact evidence for editing an existing program, not for designing a new
 * one. Keep deterministic full-history summaries and a bounded set of complete
 * workout records. The editor separately receives the exact writable program.
 */
import { exerciseSummaryFromDays } from "@/lib/program-intel/brief";
import { trainingLogMarkdown } from "@/lib/program-intel/export";
import type { IntelReport } from "@/lib/program-intel/types";

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000);

export function editorHistory(report: IntelReport, today: string, painDates: string[], budgetChars: number) {
  const days = report.days.filter(d => d.status !== "upcoming" && (d.date == null || d.date <= today));
  const summary = exerciseSummaryFromDays(days, report.client.unit);
  const dates = [...new Set([...painDates, ...days.filter(d => d.feedback?.pain).map(d => d.date ?? "")])]
    .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today && daysBetween(d, today) <= 84);
  const prioritized = days.map((d, index) => ({
    d, index, priority: d.date && dates.some(date => daysBetween(d.date!, date) >= 0 && daysBetween(d.date!, date) <= 3) ? 2 :
      d.date && daysBetween(d.date, today) <= 28 ? 1 : 0,
  })).filter(x => x.priority > 0).sort((a, b) => b.priority - a.priority ||
    String(b.d.date ?? "").localeCompare(String(a.d.date ?? "")) || b.index - a.index);
  const heading = "## Historical training: measured exercise summary (all past records)\n";
  const intro = "\n\n## Selected workout evidence (not the entire history)\n";
  const selected: { index: number; text: string }[] = [];
  // Leave room for the coverage notice. Never cut a workout in the middle.
  let remaining = Math.max(0, Math.min(45_000, budgetChars - heading.length - summary.length - intro.length - 250));
  for (const { d, index } of prioritized) {
    const text = trainingLogMarkdown({ ...report, days: [d] });
    if (text.length + 2 > remaining) continue;
    selected.push({ index, text });
    remaining -= text.length + 2;
  }
  const notice = `Detailed evidence: ${selected.length} of ${days.length} past workout records; prioritized reports and their preceding three days, then recent training. Other records are represented by computed summaries; do not infer tolerance from missing details.`;
  return {
    text: heading + (summary || "- No completed sets") + intro + notice + "\n\n" +
      selected.sort((a,b) => a.index - b.index).map(x => x.text).join("\n\n"),
    notice,
    selectedCount: selected.length,
  };
}
