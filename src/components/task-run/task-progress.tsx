/**
 * The app's one way of showing work in progress and what it did (task-model.ts):
 * the step it's on with "Step 2 of 4", a time left only when it's measured,
 * the steps themselves on a tap, what changed before → after, and what
 * reading it back found. Used by Cleo's task cards and by generation runs.
 */
import { useEffect, useState } from "react";
import { Check, ChevronDown, CircleAlert, Loader2, ShieldCheck, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { etaFor, etaWords, stepProgress, verificationWord, type TaskChange, type TaskStep, type TaskVerification } from "@/lib/tasks/task-model";

/** Ticks once a second while `on`, so a time left counts down without a refetch. */
export function useNow(on: boolean, every = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(t);
  }, [on, every]);
  return now;
}

export function TaskProgress({
  steps,
  startedAt,
  typicalMs,
  running,
  className,
}: {
  steps: TaskStep[] | null | undefined;
  startedAt?: string | null;
  typicalMs?: number | null;
  running: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const now = useNow(running);
  const p = stepProgress(steps);
  if (!p.total) {
    return running ? (
      <p className={cn("flex items-center gap-1.5 text-xs text-muted-foreground", className)} data-task-progress>
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Working on it
      </p>
    ) : null;
  }
  const eta = running ? etaWords(etaFor({ startedAt, typicalMs: typicalMs ?? null, now })) : null;
  const failed = p.current?.state === "failed";
  return (
    <div className={cn("space-y-1.5", className)} data-task-progress>
      <button
        type="button"
        className="flex w-full items-center gap-2 text-left text-xs text-muted-foreground"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        {running ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : failed ? <X className="h-3.5 w-3.5 shrink-0 text-destructive" /> : <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />}
        <span className="min-w-0 flex-1 truncate">
          {running || failed ? (
            <>
              <span className="text-foreground">{p.current?.label ?? "Working"}</span>
              <span> · Step {p.position} of {p.total}</span>
              {eta && <span> · {eta}</span>}
            </>
          ) : (
            <span>{p.total} steps done</span>
          )}
        </span>
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {running && (
        <div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div className="h-full rounded-full bg-foreground/60 transition-[width] duration-500" style={{ width: `${Math.round((p.done / p.total) * 100)}%` }} />
        </div>
      )}
      {open && (
        <ol className="space-y-1 pl-0.5 text-xs" data-task-steps>
          {(steps ?? []).filter((s) => s.state !== "skipped").map((s) => (
            <li key={s.key} className="flex items-center gap-1.5">
              {s.state === "done" ? (
                <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : s.state === "working" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              ) : s.state === "failed" ? (
                <X className="h-3.5 w-3.5 text-destructive" />
              ) : (
                <span className="inline-block h-3.5 w-3.5 rounded-full border border-muted-foreground/40" />
              )}
              <span className={cn(s.state === "pending" ? "text-muted-foreground" : "text-foreground")}>{s.label}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** What changed, before → after: the first few, the rest a tap away. */
export function TaskChangeList({ changes, initial = 4 }: { changes: TaskChange[] | null | undefined; initial?: number }) {
  const [all, setAll] = useState(false);
  const list = changes ?? [];
  if (!list.length) return null;
  const shown = all ? list : list.slice(0, initial);
  return (
    <div className="space-y-1" data-task-changes>
      <ul className="space-y-1 text-xs">
        {shown.map((c, i) => (
          <li key={i} className="flex flex-wrap items-baseline gap-x-1.5">
            <span className={cn("font-medium", c.kind === "removed" && "line-through text-muted-foreground")}>{c.label}</span>
            {c.kind === "added" && <span className="text-emerald-700 dark:text-emerald-400">added{c.after ? `: ${c.after}` : ""}</span>}
            {c.kind === "removed" && <span className="text-muted-foreground">removed{c.before ? ` (${c.before})` : ""}</span>}
            {(c.kind === "changed" || !c.kind) && (c.before != null || c.after != null) && (
              <span className="text-muted-foreground">
                {c.before != null && <span className="line-through decoration-muted-foreground/60">{c.before}</span>}
                {c.before != null && c.after != null && " → "}
                {c.after != null && <span className="text-foreground">{c.after}</span>}
              </span>
            )}
          </li>
        ))}
      </ul>
      {list.length > initial && (
        <button type="button" className="text-xs font-medium text-primary" onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `Show all ${list.length} changes`}
        </button>
      )}
    </div>
  );
}

/** One line on what reading it back found, the checks a tap away. */
export function VerificationLine({ verification }: { verification: TaskVerification | null | undefined }) {
  const [open, setOpen] = useState(false);
  const word = verificationWord(verification);
  if (!verification || !word) return null;
  const tone =
    verification.status === "verified" ? "text-emerald-700 dark:text-emerald-400" : verification.status === "unverifiable" ? "text-muted-foreground" : verification.status === "partial" ? "text-amber-700 dark:text-amber-400" : "text-destructive";
  return (
    <div data-task-verification={verification.status}>
      <button type="button" className={cn("flex items-center gap-1 text-xs", tone)} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {verification.status === "verified" ? <ShieldCheck className="h-3.5 w-3.5" /> : <CircleAlert className="h-3.5 w-3.5" />}
        {word}
        {verification.checks.length > 0 && <ChevronDown className={cn("h-3 w-3 transition-transform", open && "rotate-180")} />}
      </button>
      {open && verification.checks.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-xs">
          {verification.checks.map((c, i) => (
            <li key={i} className="flex items-start gap-1.5">
              {c.ok ? <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" /> : <X className="mt-0.5 h-3 w-3 shrink-0 text-destructive" />}
              <span>
                {c.label}
                {c.detail ? <span className="text-muted-foreground"> · {c.detail}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** "Completed 2:41 PM" in the person's own clock. */
export function finishedAt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString(undefined, today ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
