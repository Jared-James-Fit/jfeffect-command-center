import { Plus } from "lucide-react";

/** One quiet row for logging, also available when no analytics card is shown. */
export function RecoveryLogActions({
  onLogActivity,
  onReportSymptom,
}: {
  onLogActivity?: () => void;
  onReportSymptom?: () => void;
}) {
  if (!onLogActivity && !onReportSymptom) return null;

  const buttonClass = "inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <div className="grid grid-cols-2 gap-1" role="group" aria-label="Log activity or symptoms" data-recovery-log-actions>
      {onLogActivity && (
        <button type="button" onClick={onLogActivity} className={buttonClass}>
          <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>Log activity</span>
        </button>
      )}
      {onReportSymptom && (
        <button type="button" onClick={onReportSymptom} className={buttonClass}>
          <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>Report symptom</span>
        </button>
      )}
    </div>
  );
}
