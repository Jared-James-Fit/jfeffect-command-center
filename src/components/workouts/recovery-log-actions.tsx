import { Activity, Plus } from "lucide-react";
import { CardMenu, CardMenuItem } from "@/components/workout-day/card-menu";

/** One quiet row for logging, also available when no analytics card is shown. */
export function RecoveryLogActions({
  onLogActivity,
  onReportSymptom,
}: {
  onLogActivity?: () => void;
  onReportSymptom?: () => void;
}) {
  if (!onLogActivity && !onReportSymptom) return null;

  const buttonClass = "inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium text-foreground/85 transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <div className="flex items-center divide-x divide-border/60 rounded-lg border border-border/60 [&>button]:flex-1" role="group" aria-label="Log activity or symptoms" data-recovery-log-actions>
      {onLogActivity && (
        <button type="button" onClick={onLogActivity} className={buttonClass}>
          <Activity className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span>Log activity</span>
        </button>
      )}
      {onReportSymptom && (
        <button type="button" onClick={onReportSymptom} className={buttonClass}>
          <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span>Report symptom</span>
        </button>
      )}
    </div>
  );
}

/** The same two logs as one + in a section's header (Body analytics), so they never take a row of their own. */
export function RecoveryLogMenu({
  onLogActivity,
  onReportSymptom,
}: {
  onLogActivity?: () => void;
  onReportSymptom?: () => void;
}) {
  if (!onLogActivity && !onReportSymptom) return null;
  return (
    <CardMenu
      name="Log"
      ariaLabel="Log activity or report a symptom"
      description="Log activity outside your plan, or report a symptom"
      align="end"
      icon={Plus}
      iconClassName="h-5 w-5"
      buttonClassName="h-11 w-11 p-0 text-muted-foreground hover:text-foreground"
    >
      {onLogActivity && (
        <CardMenuItem onSelect={onLogActivity} data-log-activity>
          <Activity className="mr-2 h-4 w-4" /> Log activity
        </CardMenuItem>
      )}
      {onReportSymptom && (
        <CardMenuItem onSelect={onReportSymptom} data-report-symptom>
          <Plus className="mr-2 h-4 w-4" /> Report a symptom
        </CardMenuItem>
      )}
    </CardMenu>
  );
}
