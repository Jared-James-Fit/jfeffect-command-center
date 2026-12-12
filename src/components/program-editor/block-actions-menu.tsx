import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Copy, Loader2, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { todayISO } from "@/lib/block-schedule-model";
import { deleteProgramCopy } from "@/lib/program-delete";
import {
  blockDeleteFacts, deleteProgramOp, duplicateBlockOp, moveBlockOp, renameBlockOp, restoreBlockOp, startBlockNow,
} from "@/lib/block-ops";

const sb = supabase as any;

/** What happened, so the editor can refresh and go where it should. */
export type BlockChange =
  | { kind: "renamed"; blockId: string; name: string }
  | { kind: "moved" }
  | { kind: "duplicated"; blockId: string }
  | { kind: "deleted"; blockId: string; next: string | null }
  | { kind: "restored"; blockId: string };

/**
 * The ⋯ on a block in the editor's block navigation (Dec 2026): rename,
 * duplicate, move, delete. Same operations as Cleo's (block-ops.ts).
 */
export function BlockActionsMenu({
  block, index, count, clientId, siblings, onChanged, className,
}: {
  block: { id: string; name: string };
  index: number;
  count: number;
  clientId: string;
  /** the client's blocks in order, to pick where to land after a delete */
  siblings: Array<{ id: string }>;
  onChanged: (c: BlockChange) => void;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const run = async (what: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      toast.error(e?.message ?? `Couldn't ${what}`);
    } finally {
      setBusy(false);
    }
  };

  const move = (to: number) => run("move the block", async () => {
    await moveBlockOp(sb, block.id, to);
    onChanged({ kind: "moved" });
  });

  const duplicate = () => run("duplicate the block", async () => {
    const { data: auth } = await supabase.auth.getUser();
    const copy = await duplicateBlockOp(sb, block.id, { userId: auth.user?.id ?? null });
    toast.success(`Duplicated as "${copy.name}"`, { description: "Hidden draft with no dates until you schedule it." });
    onChanged({ kind: "duplicated", blockId: copy.id });
  });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={busy}
            className={cn("inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary max-md:h-9 max-md:w-8", className)}
            aria-label={`Block ${index + 1} options`}
            title="Block options"
            data-block-actions
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <MoreHorizontal className="h-4 w-4" aria-hidden />}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48">
          <DropdownMenuItem onSelect={() => setRenameOpen(true)}><Pencil className="mr-2 h-4 w-4" /> Rename</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void duplicate()}><Copy className="mr-2 h-4 w-4" /> Duplicate</DropdownMenuItem>
          <DropdownMenuItem disabled={index <= 0} onSelect={() => void move(index - 1)}><ArrowLeft className="mr-2 h-4 w-4" /> Move earlier</DropdownMenuItem>
          <DropdownMenuItem disabled={index >= count - 1} onSelect={() => void move(index + 1)}><ArrowRight className="mr-2 h-4 w-4" /> Move later</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteOpen(true)} data-block-delete>
            <Trash2 className="mr-2 h-4 w-4" /> Delete block
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {renameOpen && <RenameBlockDialog block={block} onOpenChange={setRenameOpen} onDone={(name) => onChanged({ kind: "renamed", blockId: block.id, name })} />}
      {deleteOpen && <DeleteBlockDialog block={block} clientId={clientId} siblings={siblings} onOpenChange={setDeleteOpen} onChanged={onChanged} />}
    </>
  );
}

function RenameBlockDialog({ block, onOpenChange, onDone }: { block: { id: string; name: string }; onOpenChange: (v: boolean) => void; onDone: (name: string) => void }) {
  const [name, setName] = useState(block.name);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const saved = await renameBlockOp(sb, block.id, name);
      onOpenChange(false);
      onDone(saved.name);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't rename the block");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Rename block</DialogTitle></DialogHeader>
        <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-label="Block name" data-block-rename-input />
          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim() || name.trim() === block.name}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const LEAVE = "__none__";

function DeleteBlockDialog({
  block, clientId, siblings, onOpenChange, onChanged,
}: {
  block: { id: string; name: string };
  clientId: string;
  siblings: Array<{ id: string }>;
  onOpenChange: (v: boolean) => void;
  onChanged: (c: BlockChange) => void;
}) {
  const today = todayISO();
  const [busy, setBusy] = useState(false);
  const [replacement, setReplacement] = useState<string>(LEAVE);
  const facts = useQuery({ queryKey: ["block-delete-facts", block.id], queryFn: () => blockDeleteFacts(sb, block.id, today), staleTime: 0 });
  const who = useQuery({
    queryKey: ["block-delete-client", clientId],
    queryFn: async () => {
      const { data } = await sb.from("clients").select("preferred_name, first_name, full_name").eq("id", clientId).maybeSingle();
      return data as { preferred_name?: string | null; first_name?: string | null; full_name?: string | null } | null;
    },
    staleTime: 60_000,
  });
  const firstName = who.data?.preferred_name || who.data?.first_name || who.data?.full_name?.split(" ")[0] || null;
  const f = facts.data;
  const copy = f
    ? deleteProgramCopy({ name: f.name, firstName, weeks: f.weeks, workouts: f.workouts, logged: f.logged, archived: f.status === "Archived", start: f.start, end: f.end, today })
    : null;

  const confirm = async () => {
    if (!f) return;
    setBusy(true);
    try {
      const { data: auth } = await supabase.auth.getUser();
      const out = await deleteProgramOp(sb, block.id, { userId: auth.user?.id ?? null });
      let started: string | null = null;
      if (f.isActive && replacement !== LEAVE) {
        try {
          await startBlockNow(replacement, today);
          started = f.replacements.find((r) => r.id === replacement)?.name ?? "the next block";
        } catch (e: any) {
          toast.error(`Deleted, but couldn't start the replacement: ${e?.message ?? "try Start program on it"}`);
        }
      }
      const next = replacement !== LEAVE ? replacement : siblings.filter((s) => s.id !== block.id)[Math.max(0, siblings.findIndex((s) => s.id === block.id) - 1)]?.id ?? null;
      const undo = async () => {
        try {
          await restoreBlockOp(sb, out.snapshot);
          toast.success(`"${f.name}" is back`);
          onChanged({ kind: "restored", blockId: block.id });
        } catch (e: any) {
          toast.error(e?.message ?? "Couldn't undo the delete");
        }
      };
      toast.success(out.outcome === "archived" ? `Archived "${f.name}"` : `Deleted "${f.name}"`, {
        description: [out.outcome === "archived" ? "It has logged workouts, so their history stays." : null, started ? `Started "${started}" as the active block.` : null].filter(Boolean).join(" ") || undefined,
        action: { label: "Undo", onClick: () => void undo() },
        duration: 10_000,
      });
      onOpenChange(false);
      onChanged({ kind: "deleted", blockId: block.id, next });
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't delete the block");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open onOpenChange={(v) => !busy && onOpenChange(v)}>
      <AlertDialogContent data-delete-block>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy?.outcome === "archive" ? `Delete "${f?.name ?? block.name}" and keep its history?` : copy?.title ?? `Delete "${block.name}"?`}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm text-muted-foreground">
              {who.data?.full_name && <p className="font-medium text-foreground">{who.data.full_name} · {f?.status ?? "…"} block</p>}
              {facts.isLoading ? (
                <div className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Checking what's in it…</div>
              ) : facts.error ? (
                <p>{(facts.error as Error).message}</p>
              ) : (
                // Undo is offered right after (block-ops snapshot), so never "can't be undone"
                copy?.lines.map((l) => (l === "This can't be undone." ? "You can undo it right after." : l)).map((l) => <p key={l}>{l}</p>)
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {f?.isActive && (
          <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm" data-active-block-impact>
            <p className="font-medium">This is {firstName ? `${firstName}'s` : "their"} current block. What should they train now?</p>
            <RadioGroup value={replacement} onValueChange={setReplacement} className="gap-1.5">
              {f.replacements.map((r) => (
                <div key={r.id} className="flex items-center gap-2">
                  <RadioGroupItem value={r.id} id={`rep-${r.id}`} />
                  <Label htmlFor={`rep-${r.id}`} className="font-normal">Start "{r.name}" today instead</Label>
                </div>
              ))}
              <div className="flex items-center gap-2">
                <RadioGroupItem value={LEAVE} id="rep-none" />
                <Label htmlFor="rep-none" className="font-normal">Leave them without an active block</Label>
              </div>
            </RadioGroup>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy} className="min-h-[44px]">{copy?.outcome === "none" ? "Close" : "Cancel"}</AlertDialogCancel>
          {copy?.outcome !== "none" && (
            <Button variant="destructive" className="min-h-[44px]" disabled={busy || !f} onClick={() => void confirm()} data-confirm-delete-block>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {copy?.outcome === "archive" ? "Delete (keep history)" : "Delete block"}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
