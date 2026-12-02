/**
 * Cleo's action cards: what Cleo offered to do, under the reply that offered
 * it, and (for the owner) the requests waiting on their OK. Nothing runs
 * until someone taps here.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ArrowUpRight, Check, Clock, Loader2, ShieldQuestion, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { decideCleoAction, getCleoActions, undoCleoChange } from "@/lib/business-books.functions";
import { statusLabel, type CleoActionView } from "@/lib/cleo-actions";
import { MEETING_QUERY_PREFIXES, isMeetingKind } from "@/lib/cleo-meetings";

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
      return open && d && (d.approvals.length || d.actions.some((a) => a.status === "awaiting_approval" || a.status === "running")) ? 30_000 : false;
    },
  });
  return {
    data: query.data,
    refresh: () => qc.invalidateQueries({ queryKey: KEY }),
    forMessage: (id: string) => (query.data?.actions ?? []).filter((a) => a.messageId === id).reverse(),
  };
}

const TONE: Record<CleoActionView["status"], string> = {
  proposed: "text-primary",
  awaiting_approval: "text-amber-600 dark:text-amber-400",
  running: "text-muted-foreground",
  done: "text-emerald-600 dark:text-emerald-400",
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
  const undoFn = useServerFn(undoCleoChange);
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  // Undo asks once ("Undo this?") so a stray tap can't roll a program back.
  const [confirmUndo, setConfirmUndo] = useState(false);

  const undo = async () => {
    if (!action.undo) return;
    setBusy("undo");
    try {
      const r: any = await undoFn({ data: { versionId: action.undo.versionId } });
      toast.success(r?.result ?? "Undone");
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't undo that");
    } finally {
      setBusy(null);
      setConfirmUndo(false);
      await qc.invalidateQueries({ queryKey: KEY });
    }
  };

  const act = async (decision: "confirm" | "cancel" | "approve" | "decline") => {
    setBusy(decision);
    try {
      const r: any = await decide({ data: { id: action.id, decision } });
      if (r?.status === "done") {
        if (action.kind === "update_client_identity") {
          await Promise.all([
            qc.invalidateQueries({ queryKey: ["client"] }),
            qc.invalidateQueries({ queryKey: ["clients"] }),
          ]);
        }
        if (action.kind === "approve_goal_target" || action.kind === "recover_meeting_goals") {
          await Promise.all([qc.invalidateQueries({ queryKey: ["client-goals"] }), qc.invalidateQueries({ queryKey: ["coaching-meetings"] }), qc.invalidateQueries({ queryKey: ["competition-workspace"] })]);
        }
        // a meeting prepared or booked, a form sent for one: every screen that shows meetings reads again
        if (isMeetingKind(action.kind)) await Promise.all(MEETING_QUERY_PREFIXES.map((queryKey) => qc.invalidateQueries({ queryKey: [...queryKey] })));
        // the work it made (the meeting) once it's done, else where the card pointed
        const link: { href: string } | null = r.link?.href ? r.link : action.link;
        toast.success(r.result ?? "Done", link && onOpen ? { action: { label: "Open", onClick: () => onOpen(link.href) } } : undefined);
      }
      else if (r?.status === "failed") toast.error(r.error ?? "That didn't work");
      else if (r?.status === "awaiting_approval") toast.success(`Sent to ${ownerName} for approval`);
      else if (r?.status === "declined") toast.success("Declined");
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't do that");
    } finally {
      setBusy(null);
      await qc.invalidateQueries({ queryKey: KEY });
    }
  };

  const open = action.status === "proposed";
  const asking = open && action.route === "ask_owner";
  // An older card for something this person's role can't do (money for a coach): nothing to confirm.
  const blocked = open && action.route === "not_allowed";
  return (
    <div className="w-full rounded-2xl border bg-card p-3 text-left shadow-sm">
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="text-xs font-semibold">
          {mode === "approval" ? `${action.requesterName ?? "Someone"} asks: ${action.title.toLowerCase()}` : action.title}
        </p>
        {mode === "mine" && <span className={cn("shrink-0 text-[11px] font-medium", TONE[action.status])}>{statusLabel(action.status, ownerName)}</span>}
      </div>
      {action.status === "done" ? (
        <div className="space-y-1 text-sm text-muted-foreground">
          {action.summary.split("\n").filter(Boolean).map((line, i) => <div key={i} className="flex items-start gap-1.5"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" /><span className="line-through">{line}</span></div>)}
        </div>
      ) : <p className="whitespace-pre-wrap text-sm text-foreground/90">{action.summary}</p>}
      {action.status === "done" && action.result && <p className="mt-1.5 flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400"><Check className="h-3.5 w-3.5" /> {action.result}</p>}
      {action.status === "done" && ((action.link && onOpen) || action.undo) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {action.link && onOpen && (
            <Button size="sm" variant="outline" className="h-8 border-primary/30 text-primary hover:bg-primary/10" onClick={() => onOpen(action.link!.href)}>
              {action.link.label} <ArrowUpRight className="ml-1 h-3.5 w-3.5" />
            </Button>
          )}
          {action.undo && (action.undo.undone ? (
            <span className="flex items-center gap-1 text-xs text-muted-foreground"><Undo2 className="h-3.5 w-3.5" /> Undone</span>
          ) : confirmUndo ? (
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
      {action.status === "failed" && action.error && <p className="mt-1.5 text-xs text-destructive">{action.error}</p>}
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
      {(open || (mode === "mine" && action.status === "awaiting_approval") || (mode === "approval" && action.status === "awaiting_approval")) && (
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
                <Button size="sm" className="h-8" disabled={!!busy} onClick={() => void act("confirm")}>
                  {busy === "confirm" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : asking ? <ShieldQuestion className="mr-1 h-3.5 w-3.5" /> : <Check className="mr-1 h-3.5 w-3.5" />}
                  {asking ? `Ask ${ownerName}` : "Confirm"}
                </Button>
              )}
              <Button size="sm" variant="ghost" className="h-8 text-muted-foreground" disabled={!!busy} onClick={() => void act("cancel")}>
                {busy === "cancel" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null} {open ? "Cancel" : "Cancel request"}
              </Button>
            </>
          )}
        </div>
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
