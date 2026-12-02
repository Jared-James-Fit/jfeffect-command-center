/**
 * What happened when a Cleo card ran: when it started and finished, whether
 * the database read back what the card said (checked / didn't check out / not
 * checkable), before → after, and an undo if one was used. The chat's card and
 * the Control Center's activity share it.
 */
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { when } from "@/components/cleo/control/control-bits";
import type { CleoActionView } from "@/lib/cleo-actions";

/** Started → finished, checked or not, and before → after. Shared with the chat's card. */
export function ActionTimeline({ a }: { a: CleoActionView }) {
  const secs = a.startedAt && a.doneAt ? Math.max(0, (Date.parse(a.doneAt) - Date.parse(a.startedAt)) / 1000) : null;
  return (
    <div className="space-y-1.5">
      {a.startedAt || a.doneAt ? (
        <p className="text-[11.5px] text-muted-foreground">
          {a.startedAt ? `Started ${when(a.startedAt)}` : ""}
          {a.doneAt ? `${a.startedAt ? " · " : ""}finished ${when(a.doneAt)}` : ""}
          {secs != null ? ` (${secs < 1 ? "under a second" : `${secs.toFixed(secs < 10 ? 1 : 0)}s`})` : ""}
        </p>
      ) : null}
      {a.verification ? (
        <p className={cn("flex items-start gap-1 text-[12px]", a.verified === true ? "text-emerald-700 dark:text-emerald-400" : a.verified === false ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
          {a.verified === true ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : null}
          {a.verification}
        </p>
      ) : null}
      {a.changes?.length ? (
        <ul className="space-y-0.5 rounded-lg bg-muted/50 p-2 text-[12px]" data-cleo-changes>
          {a.changes.map((c, i) => (
            <li key={i} className="flex flex-wrap gap-x-1.5">
              <span className="font-medium">{c.label}:</span>
              {c.before !== null ? <span className="text-muted-foreground line-through">{c.before}</span> : null}
              {c.before !== null && c.after !== null ? <span className="text-muted-foreground">→</span> : null}
              {c.after !== null ? <span>{c.after}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {a.directUndo?.undoneAt ? <p className="text-[11.5px] text-muted-foreground">Undone {when(a.directUndo.undoneAt)}{a.directUndo.result ? `: ${a.directUndo.result}` : ""}</p> : null}
    </div>
  );
}
