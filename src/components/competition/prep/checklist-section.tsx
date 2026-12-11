/**
 * The preparation checklist in its four stages (coach and athlete read the
 * same one): readiness first in one line, then each stage's items, what's
 * still open marked by how much it matters. A tick is one tap; an item the
 * records already show done says so and can't be unticked here.
 */
import { useMutation, useMutationState } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, Minus } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  addDays,
  PREP_GROUPS,
  prepGroup,
  isHandlingAdministration,
  readinessOf,
  type ItemState,
  type PrepItem,
  type Readiness,
} from "@/lib/competition/prep-checklist";
import { ReadinessWord, dayWords } from "./prep-ui";

export type ChecklistChange = { key: string; state: ItemState };

export function applyChecklistChanges(items: PrepItem[], changes: (ChecklistChange | undefined)[]): PrepItem[] {
  const states = new Map<string, ItemState>();
  for (const change of changes) if (change) states.set(change.key, change.state);
  if (!states.size) return items;
  return items.map((item) => !item.auto && states.has(item.key) ? { ...item, state: states.get(item.key)! } : item);
}

export function ChecklistSection({
  items: serverItems,
  readiness: serverReadiness,
  competitionId,
  today,
  onTick,
  who,
  resolve,
  formStage,
}: {
  items: PrepItem[];
  readiness: Readiness;
  competitionId: string;
  today: string;
  onTick?: (key: string, state: ItemState) => Promise<unknown>;
  who: "coach" | "athlete";
  resolve?: (item: PrepItem) => { label: string; open: () => void } | undefined;
  formStage?: (item: PrepItem) => string | undefined;
}) {
  const mutationKey = ["prep-checklist-tick", competitionId, who];
  const save = useMutation({
    mutationKey,
    scope: { id: `prep-checklist:${competitionId}` },
    mutationFn: ({ key, state }: ChecklistChange) => {
      if (!onTick) throw new Error("Checklist is read-only");
      return onTick(key, state);
    },
    onError: () => toast.error("Couldn't save that checklist change. Please try again."),
  });
  const pending = useMutationState({
    filters: { mutationKey, exact: true, status: "pending" },
    select: (mutation) => mutation.state.variables as ChecklistChange | undefined,
  });
  // Pending mutations include queued taps. Keep their newest intent visible
  // until each write and its cache reconciliation finish, even on tab changes.
  const allItems = onTick ? applyChecklistChanges(serverItems, pending) : serverItems;
  const items = allItems.filter(item => item.stage !== "meet_day" && !isHandlingAdministration(item.key));
  const administration = allItems.filter(item => isHandlingAdministration(item.key));
  const readiness = allItems === serverItems ? serverReadiness : readinessOf(items, today);
  const tick = onTick ? (key: string, state: ItemState) => save.mutate({ key, state }) : undefined;
  const due = items.filter(item => item.state === "open" && item.priority === "critical" && item.due <= addDays(today, 7));
  const upcoming = items.filter(item => item.state === "open" && item.priority === "critical" && !due.includes(item));
  const usefulSoon = items.filter(item => item.state === "open" && item.priority === "important" && item.due <= addDays(today, 7));
  const other = items.filter(item => item.state === "open" && item.priority === "important" && !usefulSoon.includes(item));
  const optional = items.filter(item => item.state === "open" && item.priority === "optional");
  const done = items.filter(item => item.state !== "open");
  const rows = (list: PrepItem[]) => PREP_GROUPS.map(([group]) => {
    const stageItems = list.filter(item => prepGroup(item.key) === group).sort((a, b) => a.due.localeCompare(b.due));
    return stageItems.length ? (
      <section key={group} data-stage={group}>
        <h4 className="border-b border-border px-2 py-1.5 text-xs font-medium text-muted-foreground">{group}</h4>
        <ul className="divide-y divide-border">
          {stageItems.map(item => <Row key={item.key} item={item} today={today} onTick={tick} who={who} action={resolve?.(item)} formStage={formStage?.(item)} />)}
        </ul>
      </section>
    ) : null;
  });
  return (
    <div className="space-y-2" data-prep-checklist>
      <p className="text-sm"><ReadinessWord verdict={readiness.verdict} /> <span className="text-muted-foreground">· {readiness.line}</span></p>
      {due.length ? rows(due) : null}
      {upcoming.length ? <details className="border-t border-border py-2" >
        <summary className="cursor-pointer text-sm font-medium">Upcoming essentials ({upcoming.length})</summary>{rows(upcoming)}
      </details> : null}
      {usefulSoon.length ? rows(usefulSoon) : null}
      {other.length ? <details className="border-t border-border py-2">
        <summary className="cursor-pointer text-sm font-medium">Recommended and conditional ({other.length})</summary>{rows(other)}
      </details> : null}
      {optional.length ? <details className="border-t border-border py-2">
        <summary className="cursor-pointer text-sm font-medium">Optional preparation ({optional.length})</summary>{rows(optional)}
      </details> : null}
      {administration.length ? <details className="border-t border-border py-2"><summary className="cursor-pointer text-sm font-medium">Handling terms and payment</summary>{rows(administration)}</details> : null}
      {done.length ? <details className="border-t border-border py-2">
        <summary className="cursor-pointer text-sm font-medium">Completed and not applicable ({done.length})</summary>{rows(done)}
      </details> : null}
    </div>
  );
}

function Row({
  item,
  today,
  onTick,
  who,
  action,
  formStage,
}: {
  item: PrepItem;
  today: string;
  onTick?: (key: string, state: ItemState) => void;
  action?: { label: string; open: () => void };
  formStage?: string;
  who: "coach" | "athlete";
}) {
  const late = item.state === "open" && item.priority === "critical" && item.due < today;
  const canTick = !!onTick && !item.auto && (who === "coach" || item.owner !== "coach");
  const done = item.state === "done";
  const na = item.state === "na";
  return (
    <li className="flex items-start gap-3 px-2 py-2" data-item={item.key} data-state={item.state}>
      <button
        type="button"
        disabled={!canTick}
        aria-label={done || na ? `Reopen ${item.label}` : `Confirm ${item.label}`}
        onClick={() => onTick?.(item.key, done || na ? "open" : "done")}
        className={cn(
          "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border",
          done ? "border-success bg-success text-white" : na ? "border-border bg-muted text-muted-foreground" : "border-muted-foreground/50",
          !canTick && "cursor-default opacity-80",
        )}
      >
        {done ? <Check className="h-4 w-4" /> : na ? <Minus className="h-4 w-4" /> : null}
      </button>
      <div className="min-w-0 flex-1">
        <p className={cn("text-[14.5px] leading-snug", (done || na) && "text-muted-foreground line-through decoration-muted-foreground/40")}>
          {item.label}
        </p>
        <p className="text-[12px] text-muted-foreground">
          {item.priority === "critical" ? <span className="font-medium text-foreground">Must-have · </span> : item.priority === "optional" ? "Optional · " : "Recommended · "}
          {done ? (item.auto ? "Confirmed on file" : "Marked complete") : na ? "Not applicable" : late ? <span className="text-destructive">Overdue · was due {dayWords(item.due)}</span> : item.priority === "optional" ? "When useful" : item.due < today ? "Still open" : `By ${dayWords(item.due)}`}
          {item.state === "open" && item.evidence ? ` · ${item.evidence[0].toUpperCase()}${item.evidence.slice(1)}` : ""}
          {item.state === "open" && formStage ? ` · ${formStage}` : ""}
          {item.state === "open" && item.priority !== "optional" && item.due > today ? " · Not yet due" : ""}
          {item.owner === "coach" ? " · Coach" : item.owner === "both" ? " · Athlete and coach" : " · Athlete"}
        </p>
        {item.help && !done ? <p className="text-[12px] text-muted-foreground">{item.help}</p> : null}
      </div>
      {action && item.state === "open" ? <button type="button" onClick={action.open} className="min-h-8 text-xs text-primary underline-offset-2 hover:underline">{action.label}</button> : null}
      {canTick && item.state === "open" && item.priority !== "critical" ? (
        <button
          type="button"
          className="min-h-8 text-[12px] text-muted-foreground underline-offset-2 hover:underline"
          onClick={() => onTick?.(item.key, "na")}
        >
          Not applicable
        </button>
      ) : null}
    </li>
  );
}
