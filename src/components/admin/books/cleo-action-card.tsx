/**
 * Cleo's action cards: what Cleo offered to do, under the reply that offered
 * it, and (for the owner) the requests waiting on their OK. Nothing runs
 * until someone taps here.
 */
import { useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ArrowUpRight, Check, Clock, ListChecks, Loader2, ShieldAlert, ShieldQuestion, Undo2, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { decideCleoAction, getCleoActions, undoCleoAction } from "@/lib/business-books.functions";
import { runCleoActionsFn } from "@/lib/cleo-control.functions";
import { statusLabel, type CleoActionView } from "@/lib/cleo-actions";
import { MEETING_QUERY_PREFIXES, isMeetingKind } from "@/lib/cleo-meetings";
import { sensitiveReason, strongConfirmLabel } from "@/lib/cleo-risk";
import { TaskChangeList, TaskProgress, VerificationLine, finishedAt } from "@/components/task-run/task-progress";

type CleoActionsData = { actions: CleoActionView[]; approvals: CleoActionView[]; ownerName: string };

const KEY = ["cleo-actions"];

export function useCleoActions(open: boolean) {
  const load = useServerFn(getCleoActions);
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: KEY,
    queryFn: () => load() as Promise<CleoActionsData>,
    enabled: open,
    staleTime: 15_000,
    // Someone waiting on the owner (or an owner with requests) sees changes without reopening.
    refetchInterval: (q) => {
      const d = q.state.data as CleoActionsData | undefined;
      if (!open || !d) return false;
      // a task running: its steps as the server records them; waiting on someone: now and then
      if (d.actions.some((a) => a.status === "running")) return 1_500;
      return d.approvals.length || d.actions.some((a) => a.status === "awaiting_approval") ? 30_000 : false;
    },
  });
  return {
    data: query.data,
    refresh: () => qc.invalidateQueries({ queryKey: KEY }),
    forMessage: (id: string) => (query.data?.actions ?? []).filter((a) => a.messageId === id).reverse(),
  };
}

/**
 * The cards of a "Run all" plan that's running right now, so each card holds
 * still (no Confirm or Cancel) until its turn, whatever a refetch says: a
 * step tapped on its own mid-plan would run out of order.
 */
const planIds = new Set<string>();
const planListeners = new Set<() => void>();
let planVersion = 0;
function setPlan(ids: string[], on: boolean) {
  for (const id of ids) (on ? planIds.add(id) : planIds.delete(id));
  planVersion++;
  for (const l of planListeners) l();
}
function useInPlan(id: string): boolean {
  useSyncExternalStore(
    (l) => {
      planListeners.add(l);
      return () => planListeners.delete(l);
    },
    () => planVersion,
    () => 0,
  );
  return planIds.has(id);
}

/** A card that changed Cleo's own settings or memory: the Control Center and the briefing read them again. */
async function refreshCleoSelf(qc: ReturnType<typeof useQueryClient>, kinds: string[]) {
  if (kinds.some((k) => k === "update_cleo_settings" || k === "remember" || k === "forget_memory")) {
    await Promise.all([qc.invalidateQueries({ queryKey: ["cleo-control"] }), qc.invalidateQueries({ queryKey: ["cleo-briefing"] })]);
  }
}

const TONE: Record<CleoActionView["status"], string> = {
  proposed: "text-primary",
  awaiting_approval: "text-amber-600 dark:text-amber-400",
  running: "text-muted-foreground",
  done: "text-emerald-600 dark:text-emerald-400",
  partial: "text-amber-600 dark:text-amber-400",
  failed: "text-destructive",
  declined: "text-destructive",
  cancelled: "text-muted-foreground",
};

export function CleoActionCard({
  action, ownerName, mode = "mine", onOpen,
}: {
  action: CleoActionView;
  ownerName: string;
  mode?: "mine" | "approval";
  /** Opens an in-app path (the chat's link handler). */
  onOpen?: (href: string) => void;
}) {
  const decide = useServerFn(decideCleoAction);
  const undoFn = useServerFn(undoCleoAction);
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  // Undo asks once ("Undo this?") so a stray tap can't roll a program back.
  const [confirmUndo, setConfirmUndo] = useState(false);
  // A sensitive card asks twice: the first tap only opens the second, explicit confirmation.
  const [strongStep, setStrongStep] = useState(false);

  const refreshRecords = async () => {
    if (action.kind === "update_client_identity") {
      await Promise.all([qc.invalidateQueries({ queryKey: ["client"] }), qc.invalidateQueries({ queryKey: ["clients"] })]);
    }
    if (action.kind === "approve_goal_target" || action.kind === "recover_meeting_goals") {
      await Promise.all([qc.invalidateQueries({ queryKey: ["client-goals"] }), qc.invalidateQueries({ queryKey: ["coaching-meetings"] }), qc.invalidateQueries({ queryKey: ["competition-workspace"] })]);
    }
    // a meeting prepared or booked, a form sent for one: every screen that shows meetings reads again
    if (isMeetingKind(action.kind)) await Promise.all(MEETING_QUERY_PREFIXES.map((queryKey) => qc.invalidateQueries({ queryKey: [...queryKey] })));
    await refreshCleoSelf(qc, [action.kind]);
    await qc.invalidateQueries({ queryKey: ["activity-feed"] });
  };

  const undo = async () => {
    setBusy("undo");
    try {
      const r: any = await undoFn({ data: { id: action.id } });
      toast.success(r?.result ?? "Undone");
      await refreshRecords();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't undo that");
    } finally {
      setBusy(null);
      setConfirmUndo(false);
      await qc.invalidateQueries({ queryKey: KEY });
    }
  };

  const act = async (decision: "confirm" | "cancel" | "approve" | "decline", strong = false) => {
    setBusy(decision);
    // The card shows its steps while it runs (the list refreshes as the server records them).
    if (decision === "confirm" || decision === "approve") {
      qc.setQueryData(KEY, (old: CleoActionsData | undefined) =>
        old ? { ...old, actions: old.actions.map((a) => (a.id === action.id && decision === "confirm" && action.route === "run" ? { ...a, status: "running" as const } : a)) } : old,
      );
      void qc.invalidateQueries({ queryKey: KEY });
    }
    try {
      const r: any = await decide({ data: { id: action.id, decision, ...(strong ? { strong: true } : {}) } });
      if (r?.status === "done") {
        await refreshRecords();
        // the work it made (the meeting) once it's done, else where the card pointed
        const link: { href: string } | null = r.link?.href ? r.link : action.link;
        toast.success(r.result ?? "Done", link && onOpen ? { action: { label: "Open", onClick: () => onOpen(link.href) } } : undefined);
      } else if (r?.status === "partial") toast.warning(r.error ?? "Only part of it saved");
      else if (r?.status === "failed") toast.error(r.error ?? "That didn't work");
      else if (r?.status === "awaiting_approval") toast.success(`Sent to ${ownerName} for approval`);
      else if (r?.status === "declined") toast.success("Declined");
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't do that");
    } finally {
      setBusy(null);
      setStrongStep(false);
      await qc.invalidateQueries({ queryKey: KEY });
    }
  };

  const inPlan = useInPlan(action.id);
  const open = action.status === "proposed" && !inPlan;
  const asking = open && action.route === "ask_owner";
  // An older card for something this person's role can't do (money for a coach): nothing to confirm.
  const blocked = open && action.route === "not_allowed";
  const finished = action.status === "done" || action.status === "partial";
  const undone = !!action.undo?.undone || !!action.undoneAt;
  const canUndo = finished && !undone && (!!action.undo || action.canUndo);
  const sensitive = action.risk === "sensitive";
  const when = finishedAt(action.doneAt);
  return (
    <div className="w-full rounded-2xl border bg-card p-3 text-left" data-cleo-task={action.status} data-cleo-risk={action.risk}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="flex min-w-0 items-center gap-1.5 text-xs font-semibold">
          {sensitive && open && <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-label="Sensitive" />}
          <span className="truncate">{mode === "approval" ? `${action.requesterName ?? "Someone"} asks: ${action.title.toLowerCase()}` : action.title}</span>
        </p>
        {mode === "mine" && <span className={cn("shrink-0 text-[11px] font-medium", TONE[action.status])}>{undone ? "Undone" : statusLabel(action.status, ownerName)}</span>}
      </div>
      {finished ? (
        <div className="space-y-1 text-sm text-muted-foreground">
          {action.summary.split("\n").filter(Boolean).slice(0, 3).map((line, i) => <div key={i} className="flex items-start gap-1.5"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" /><span className={cn(!undone && action.status === "done" && "line-through")}>{line}</span></div>)}
        </div>
      ) : <p className="whitespace-pre-wrap text-sm text-foreground/90">{action.summary}</p>}

      {action.status === "running" && <TaskProgress className="mt-2" steps={action.steps} startedAt={action.startedAt} typicalMs={action.typicalMs} running />}

      {(finished || action.status === "failed") && (
        <div className="mt-2 space-y-1.5">
          {finished && action.result && (
            <p className={cn("flex items-start gap-1 text-xs", action.status === "done" ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")}>
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {action.result}
                {when && <span className="text-muted-foreground"> · {action.autoRun ? "done for you" : "completed"} {when}</span>}
              </span>
            </p>
          )}
          {action.status !== "done" && action.error && <p className="text-xs text-destructive">{action.error}</p>}
          <VerificationLine verification={action.verification} />
          <TaskChangeList changes={action.changes} />
          {action.status === "failed" && action.steps?.length ? <TaskProgress steps={action.steps} running={false} /> : null}
        </div>
      )}

      {finished && ((action.link && onOpen) || canUndo || undone) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {action.link && onOpen && (
            <Button size="sm" variant="outline" className="h-8" onClick={() => onOpen(action.link!.href)}>
              {action.link.label} <ArrowUpRight className="ml-1 h-3.5 w-3.5" />
            </Button>
          )}
          {undone ? (
            <span className="flex items-center gap-1 text-xs text-muted-foreground"><Undo2 className="h-3.5 w-3.5" /> Undone</span>
          ) : canUndo && (confirmUndo ? (
            <span className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Undo this?</span>
              <Button size="sm" variant="destructive" className="h-8" disabled={!!busy} onClick={() => void undo()}>
                {busy === "undo" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null} Yes, undo
              </Button>
              <Button size="sm" variant="ghost" className="h-8 text-muted-foreground" disabled={!!busy} onClick={() => setConfirmUndo(false)}>No</Button>
            </span>
          ) : (
            <Button size="sm" variant="ghost" className="h-8 text-muted-foreground" onClick={() => setConfirmUndo(true)}>
              <Undo2 className="mr-1 h-3.5 w-3.5" /> Undo
            </Button>
          ))}
        </div>
      )}
      {asking && (
        <p className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground">
          <ShieldQuestion className="h-3.5 w-3.5" /> {ownerName} has to approve it. Once they do, it's done as you.
        </p>
      )}
      {blocked && (
        <p className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground">
          <ShieldQuestion className="h-3.5 w-3.5" /> This isn't something your role does, so it can't run.
        </p>
      )}
      {mode === "mine" && action.status === "awaiting_approval" && (
        <p className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground"><Clock className="h-3.5 w-3.5" /> Sent to {ownerName}. You'll get a notification when they decide.</p>
      )}
      {open && !blocked && mode === "mine" && strongStep && (
        <div className="mt-2.5 rounded-xl border border-amber-500/40 bg-amber-500/5 p-2.5" data-strong-confirm>
          <p className="text-xs text-foreground">{sensitiveReason(action.kind)} Check the details above before you go on.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="destructive" className="h-8" disabled={!!busy} onClick={() => void act("confirm", true)}>
              {busy === "confirm" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
              {asking ? `Yes, ask ${ownerName}` : strongConfirmLabel(action.kind)}
            </Button>
            <Button size="sm" variant="ghost" className="h-8 text-muted-foreground" disabled={!!busy} onClick={() => setStrongStep(false)}>Back</Button>
            {action.link && onOpen && (
              <Button size="sm" variant="outline" className="h-8" onClick={() => onOpen(action.link!.href)}>
                Do it yourself <ArrowUpRight className="ml-1 h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </div>
      )}
      {(open || (mode === "mine" && action.status === "awaiting_approval") || (mode === "approval" && action.status === "awaiting_approval")) && !strongStep && (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {mode === "approval" ? (
            <>
              <Button size="sm" className="h-8" disabled={!!busy} onClick={() => void act("approve")}>
                {busy === "approve" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1 h-3.5 w-3.5" />} Approve
              </Button>
              <Button size="sm" variant="outline" className="h-8" disabled={!!busy} onClick={() => void act("decline")}>
                {busy === "decline" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <X className="mr-1 h-3.5 w-3.5" />} Decline
              </Button>
            </>
          ) : (
            <>
              {open && !blocked && (
                <Button size="sm" className="h-8" disabled={!!busy} onClick={() => (sensitive ? setStrongStep(true) : void act("confirm"))}>
                  {busy === "confirm" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : asking ? <ShieldQuestion className="mr-1 h-3.5 w-3.5" /> : sensitive ? <ShieldAlert className="mr-1 h-3.5 w-3.5" /> : <Check className="mr-1 h-3.5 w-3.5" />}
                  {sensitive ? "Review and confirm" : asking ? `Ask ${ownerName}` : "Confirm"}
                </Button>
              )}
              <Button size="sm" variant="ghost" className="h-8 text-muted-foreground" disabled={!!busy} onClick={() => void act("cancel")}>
                {busy === "cancel" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null} {open ? "Cancel" : "Cancel request"}
              </Button>
            </>
          )}
        </div>
      )}
      {inPlan && action.status === "proposed" && <p className="mt-1.5 text-[12px] text-muted-foreground" data-cleo-plan-waiting>Waiting its turn in the plan…</p>}
      {mode === "mine" && action.autoRun && finished && (
        <p className="mt-1.5 flex items-center gap-1 text-[11px] text-muted-foreground"><Zap className="h-3 w-3" /> A routine change you asked for, so Cleo did it right away.</p>
      )}
    </div>
  );
}

/** The owner's "waiting for your OK" list, pinned above the chat. */
export function CleoApprovals({ approvals, ownerName, onOpen }: { approvals: CleoActionView[]; ownerName: string; onOpen?: (href: string) => void }) {
  if (!approvals.length) return null;
  return (
    <div className="space-y-2 rounded-2xl border border-amber-500/40 bg-amber-500/5 p-3">
      <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">Waiting for your OK ({approvals.length})</p>
      {approvals.map((a) => (
        <CleoActionCard key={a.id} action={a} ownerName={ownerName} mode="approval" onOpen={onOpen} />
      ))}
    </div>
  );
}


/**
 * "Run all": when one answer lines up two or more steps the person can run
 * themselves, one tap runs them in order as a plan, each checked like its own
 * Confirm, stopping at the first that doesn't finish. Sensitive steps keep
 * their own double confirmation and are never part of it.
 */
export function CleoPlanBar({ actions }: { actions: CleoActionView[] }) {
  const run = useServerFn(runCleoActionsFn);
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const steps = actions.filter((a) => a.status === "proposed" && a.route === "run" && a.risk !== "sensitive");
  if (steps.length < 2) return null;
  const go = async () => {
    if (busy) return;
    setBusy(true);
    // every step of the plan shows as running at once (its own Confirm gone), and the list polls the server's progress
    const ids = new Set(steps.map((a) => a.id));
    setPlan([...ids], true);
    qc.setQueryData(KEY, (old: CleoActionsData | undefined) => (old ? { ...old, actions: old.actions.map((a) => (ids.has(a.id) ? { ...a, status: "running" as const } : a)) } : old));
    void qc.invalidateQueries({ queryKey: KEY });
    try {
      const r: any = await run({ data: { ids: steps.map((a) => a.id) } });
      if (r.done === r.total) toast.success(`All ${r.total} done`);
      else toast.error(`${r.done} of ${r.total} done. Stopped: ${r.stopped?.error ?? "a step didn't finish"}`);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't run the plan");
    } finally {
      setBusy(false);
      setPlan([...ids], false);
      await Promise.all([qc.invalidateQueries({ queryKey: KEY }), qc.invalidateQueries({ queryKey: ["activity-feed"] }), refreshCleoSelf(qc, steps.map((a) => a.kind))]);
    }
  };
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl border border-border px-3 py-2" data-cleo-plan>
      <span className="text-[12.5px] text-muted-foreground">{steps.length} steps, in order. Stops if one doesn't finish.</span>
      <Button size="sm" variant="outline" className="h-9" onClick={() => void go()} disabled={busy}>
        {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <ListChecks className="mr-1 h-3.5 w-3.5" />} Run all {steps.length}
      </Button>
    </div>
  );
}
