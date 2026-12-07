import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Archive, MoreHorizontal, RotateCcw, Trash2, UserMinus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { changeTeamLifecycle } from "@/lib/team-lifecycle.functions";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { endPovFn } from "@/lib/pov/pov-session.functions";
import { getPovSession, subscribePov } from "@/lib/pov/pov-store";

export type TeamTarget = { kind: "member" | "staff" | "coach"; id: string };
type Action = "archive" | "remove" | "restore" | "delete";
const resumeLabels: Record<Action, string> = {
  archive: "Finish archive",
  remove: "Finish removal",
  restore: "Finish restore",
  delete: "Finish deletion",
};

export function TeamLifecycleMenu({
  target,
  name,
  inactive = false,
  releaseAssignments = false,
  protectedAccount = false,
  pendingAction,
  children,
  onChanged,
}: {
  target: TeamTarget;
  name: string;
  inactive?: boolean;
  releaseAssignments?: boolean;
  protectedAccount?: boolean;
  pendingAction?: Action;
  children?: ReactNode;
  onChanged?: () => void;
}) {
  const mutate = useServerFn(changeTeamLifecycle);
  const qc = useQueryClient();
  const { client, stop } = useClientImpersonation();
  const session = useSyncExternalStore(subscribePov, getPovSession, () => null);
  const inAccountView = !!client || !!session;
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const labels = {
    archive: "Archive",
    remove: "Remove access",
    restore: "Restore",
    delete: "Delete team record",
  };
  const descriptions = {
    archive:
      "Team access and open invitations stop. Current client assignments are kept for restoration from Inactive.",
    remove:
      "Team access ends and current coaching assignments are cleared. Their record moves to Inactive. Personal accounts and client history are kept.",
    restore:
      "This record returns to the team directory. Review the restored access before sharing a login or invitation.",
    delete:
      "This permanently deletes the team record, ends its access and clears current coaching assignments. Personal accounts and client history are kept.",
  };

  function returnToAdmin() {
    // Browser back/deep links can leave client POV active without its portal banner.
    // End the view using the existing audited exit path; never enable edits or
    // bypass POV middleware. A separate confirmation is required for team changes.
    const session = getPovSession() ?? client?.pov;
    if (session) void endPovFn({ data: { sessionId: session.id, why: "exit" } }).catch(() => {});
    stop();
    toast.message("Back in your admin account. Confirm the team change to continue.");
  }

  async function confirm(requested: Action | null) {
    if (!requested || busy || protectedAccount || client || getPovSession()) return;
    setBusy(true);
    try {
      await mutate({ data: { kind: target.kind, id: target.id, action: requested } });
      const messages = {
        archive: "Archived",
        remove: "Team access removed",
        restore: "Restored",
        delete: "Team record deleted",
      };
      toast.success(messages[requested]);
      setAction(null);
      onChanged?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn’t update team access.");
    } finally {
      await Promise.all(
        [
          "team-access",
          "team-inactive",
          "coaches",
          "coach",
          "team-account-details",
          "clients-for-coach-workload",
          "clients-directory",
          "clients-assignable",
          "coach-access-record",
          "admin-coaches-mini",
        ].map((key) => qc.invalidateQueries({ queryKey: [key] })),
      );
      setBusy(false);
    }
  }

  if (pendingAction && !protectedAccount)
    return (
      <Button
        size="sm"
        variant="outline"
        className="h-10 shrink-0"
        disabled={busy}
        onClick={() => inAccountView ? returnToAdmin() : void confirm(pendingAction)}
      >
        {busy ? "Saving…" : inAccountView ? "Return to admin" : resumeLabels[pendingAction]}
      </Button>
    );
  if (protectedAccount && !children) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="icon"
            className="h-10 w-10 shrink-0"
            aria-label={`More actions for ${name}`}
          >
            <MoreHorizontal aria-hidden className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {children}
          {children && !protectedAccount && <DropdownMenuSeparator />}
          {!protectedAccount && (
            <>
              {inactive ? (
                <>
                  <DropdownMenuItem onSelect={() => setAction("restore")}>
                    <RotateCcw />
                    Restore
                  </DropdownMenuItem>
                  {releaseAssignments && (
                    <DropdownMenuItem onSelect={() => setAction("remove")}>
                      <UserMinus />
                      Remove access
                    </DropdownMenuItem>
                  )}
                </>
              ) : (
                <>
                  <DropdownMenuItem onSelect={() => setAction("archive")}>
                    <Archive />
                    Archive
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setAction("remove")}>
                    <UserMinus />
                    Remove access
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => setAction("delete")}
              >
                <Trash2 />
                Delete team record
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog
        open={!!action}
        onOpenChange={(open) => {
          if (!open && !busy) setAction(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {action === "remove"
                ? `Remove team access for ${name}?`
                : action === "delete"
                  ? `Delete the team record for ${name}?`
                  : `${action && labels[action]} ${name}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {action && descriptions[action]}
              {inAccountView && " You are still viewing another account. Return to your admin account before confirming this change."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              className={
                action === "delete" ? "bg-destructive text-destructive-foreground" : undefined
              }
              onClick={(event) => {
                event.preventDefault();
                if (inAccountView) returnToAdmin();
                else void confirm(action);
              }}
            >
              {busy ? "Saving…" : inAccountView ? "Return to admin" : action && labels[action]}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
