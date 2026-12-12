import { useAuth } from "@/lib/auth";
import { useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Check, ChevronDown, Layers, Plus } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { listClientBlocks, getBlockTree, listClientPreps } from "@/lib/pl-programs";
import { type CanonicalBlockStatus } from "@/lib/block-status";
import { cn } from "@/lib/utils";
import { NewBlockDialog } from "@/components/new-client-block-dialog";
import { BlockActionsMenu, type BlockChange } from "@/components/program-editor/block-actions-menu";
import { colorClass, resolveBlockType, type ResolvedBlockType } from "@/lib/block-types";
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

/**
 * Compact one-click switcher for jumping between every training block
 * that belongs to the same client. Drops into the block editor's sticky
 * toolbar so a coach can flip between "Block 1 — Accumulation",
 * "Block 2 — Intensification", etc. without going back to the client
 * program list first.
 *
 * Order matches listClientBlocks (sort_order, then created_at), so pills
 * appear in the same order as the client-programs page.
 */
export function BlockSwitcher({
  clientId,
  currentBlockId,
  onBeforeNavigate,
  hasUnsavedChanges = false,
  currentBlockName,
  onDiscardUnsaved,
  statusMap,
  resolvedTypes,
  variant = "pills",
  allowAdd = false,
  manage = false,
  onCurrentRenamed,
}: {
  /** The ⋯ menu on each block: rename, duplicate, move, delete (block-actions-menu.tsx). */
  manage?: boolean;
  /** The block open in the editor was renamed from its menu: the editor takes the new name. */
  onCurrentRenamed?: (name: string) => void;
  /** "menu": one compact "Block 2 of 4 ▾" in the editor's navigator row (Nov 23 2026). */
  variant?: "pills" | "menu";
  allowAdd?: boolean;
  clientId: string;
  currentBlockId: string;
  /** Called before navigating away — use to save unsaved changes. */
  onBeforeNavigate?: () => Promise<void>;
  /** True when the current block editor has unsaved edits. */
  hasUnsavedChanges?: boolean;
  /** Display name of the current block, used in the confirm prompt. */
  currentBlockName?: string;
  /** Called when the coach chooses "Discard and switch" — must drop the
   *  local unsaved edits without touching the database. */
  onDiscardUnsaved?: () => void;
  /** Canonical per-block display statuses (deriveBlockStatuses). When
   *  omitted, falls back to the raw DB status. */
  statusMap?: Map<string, CanonicalBlockStatus>;
  /** The editor’s resolved types, including custom colours and current local edits. */
  resolvedTypes?: ReadonlyMap<string, ResolvedBlockType>;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [switching, setSwitching] = useState<string | null>(null);
  const [pendingBlockId, setPendingBlockId] = useState<string | null>(null);

  const { data: allBlocks = [] } = useQuery({
    queryKey: ["pl-blocks", clientId],
    queryFn: () => listClientBlocks(clientId),
    staleTime: 30_000,
  });
  // An archived block (deleted, history kept) isn't part of the program any more; it stays reachable from Workout archive.
  const blocks = (allBlocks as any[]).filter((b) => b.id === currentBlockId || !(b.archived || b.status === "Archived"));
  // Read-only views (finance, a team preview, a coach view with Edit off) get no menu.
  const { viewOnly } = useAuth();
  const canManage = manage && !viewOnly;

  const onBlockChanged = async (c: BlockChange) => {
    await qc.invalidateQueries({ queryKey: ["pl-blocks", clientId] });
    void qc.invalidateQueries({ queryKey: ["client-assigned-programs"] });
    void qc.invalidateQueries({ queryKey: ["pl-template-assignments"] });
    void qc.invalidateQueries({ queryKey: ["admin-finder-assignments"] });
    if (c.kind === "renamed" && c.blockId === currentBlockId) onCurrentRenamed?.(c.name);
    if (c.kind === "renamed" || c.kind === "restored") void qc.invalidateQueries({ queryKey: ["pl-block-tree", c.blockId] });
    if (c.kind === "deleted" && c.blockId === currentBlockId) {
      // nothing unsaved may be written back into a block that's gone
      onDiscardUnsaved?.();
      if (c.next) await navigate({ to: "/admin/blocks/$blockId", params: { blockId: c.next }, replace: true });
      else await navigate({ to: "/admin/client-programs/$clientId", params: { clientId }, replace: true });
    }
  };

  const tabsRef = useRef<HTMLDivElement>(null);
  const [addOpen, setAddOpen] = useState(false);
  const { data: preps = [] } = useQuery({ queryKey: ["pl-preps", clientId], queryFn: () => listClientPreps(clientId), enabled: allowAdd && addOpen });
  useLayoutEffect(() => {
    // the pill together with its ⋯ menu
    const el = tabsRef.current, tab = el?.querySelector<HTMLElement>('[aria-selected="true"]')?.parentElement;
    if (!el || !tab) return;
    const a = el.getBoundingClientRect(), b = tab.getBoundingClientRect();
    if (b.left < a.left) el.scrollLeft += b.left - a.left;
    else if (b.right > a.right) el.scrollLeft += b.right - a.right;
  }, [currentBlockId, blocks.length, variant]);
  if (!blocks.length || (!allowAdd && !canManage && blocks.length < 2)) return null;

  const doNavigate = async (blockId: string) => {
    setSwitching(blockId);
    try {
      // replaces this editor in history: ← still goes back to where the coach came from
      await navigate({ to: "/admin/blocks/$blockId", params: { blockId }, replace: true });
    } finally {
      setSwitching(null);
    }
  };

  const handleClick = async (e: { preventDefault: () => void } | null, blockId: string) => {
    if (blockId === currentBlockId || switching) return;
    e?.preventDefault();
    // Unsaved-change protection: prompt before navigating so the coach
    // can save, discard, or cancel. Silent auto-save was hiding the
    // decision — coaches asked to see the choice explicitly.
    if (hasUnsavedChanges) {
      setPendingBlockId(blockId);
      return;
    }
    await doNavigate(blockId);
  };

  const handleMouseEnter = (blockId: string) => {
    if (blockId === currentBlockId) return;
    qc.prefetchQuery({
      queryKey: ["pl-block-tree", blockId],
      queryFn: () => getBlockTree(blockId),
      staleTime: 30_000,
    });
  };

  const list = blocks as any[];
  const at = list.findIndex((b) => b.id === currentBlockId);
  const statusOf = (b: any): string | null => statusMap?.get(b.id) ?? b.status ?? null;
  const shortName = (n: string) => n.replace(/^block\s*\d+\s*[—–:-]\s*/i, "").trim() || n;
  const tintFor = (b: any) => colorClass((resolvedTypes?.get(b.id) ?? resolveBlockType(b)).type);
  const selectedTint = at >= 0 ? tintFor(list[at]) : colorClass(null);
  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn("inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium ring-1 ring-inset transition-colors hover:opacity-90 focus-visible:outline-2 focus-visible:outline-primary max-md:h-10", selectedTint.chip, selectedTint.ring)}
          aria-label={`Block ${at + 1} of ${list.length}: switch block`}
          title="Switch training block"
          data-block-switcher-menu
        >
          <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="tabular-nums">Block {at >= 0 ? at + 1 : "–"}<span className="opacity-70">/{list.length}</span></span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">This client's blocks</DropdownMenuLabel>
        {list.map((b, i) => {
          const active = b.id === currentBlockId;
          const status = statusOf(b);
          const tint = tintFor(b);
          const missingDates = !b.start_date && (status === "Upcoming" || status === "Draft");
          return (
            <DropdownMenuItem
              key={b.id}
              disabled={!!switching}
              onSelect={() => { void handleClick(null, b.id); }}
              onMouseEnter={() => handleMouseEnter(b.id)}
              className={cn("gap-2", active && "bg-muted/60 ring-1 ring-inset", active && tint.ring)}
              aria-current={active ? "true" : undefined}
            >
              <span className={cn("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-semibold tabular-nums", tint.chip)}>{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className={cn("block truncate", active && "font-semibold")}>{shortName(b.name)}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {status ?? "No status"}{b.start_date ? ` · ${b.start_date}` : " · no dates"}
                </span>
              </span>
              {missingDates ? <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-label="No dates scheduled" /> : null}
              {active ? <Check className={cn("h-4 w-4 shrink-0", tint.text)} aria-label="Current block" /> : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <>
    {variant === "menu" ? menu : <div className="flex min-w-0 items-center gap-1 px-2 py-1">
      <span className="flex shrink-0 items-center gap-1 px-1 text-xs font-medium text-muted-foreground"><Layers className="h-4 w-4" aria-hidden /> Blocks</span>
      <div ref={tabsRef} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain" role="tablist" aria-label="This client's blocks">
      {(blocks as any[]).map((b, i) => {
        const active = b.id === currentBlockId;
        const isSwitching = switching === b.id;
        const tint = tintFor(b);
        const status: string | null = statusMap?.get(b.id) ?? b.status ?? null;
        const missingDates = !b.start_date && (status === "Upcoming" || status === "Draft");
        const dateRange = b.start_date
          ? `${b.start_date}${b.end_date ? ` → ${b.end_date}` : ""}`
          : "No dates scheduled";
        return (
          <span key={b.id} className={cn("inline-flex shrink-0 items-center rounded-lg", active && "bg-secondary")}>
          <button
            type="button"
            disabled={!!switching}
            title={`${b.name} · ${status ?? "—"} · ${dateRange}`}
            role="tab"
            aria-selected={active}
            onClick={(e) => handleClick(e, b.id)}
            onMouseEnter={() => handleMouseEnter(b.id)}
            className={cn(
              "relative inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] transition-colors max-md:h-10",
              active
                ? "bg-secondary font-semibold text-foreground"
                : isSwitching
                  ? "cursor-wait text-muted-foreground opacity-70"
                  : "cursor-pointer text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {active && <span aria-hidden className={cn("absolute inset-x-2 bottom-0 h-0.5 rounded-full", tint.bar)} />}
            {isSwitching ? (
              <>
                <svg className="h-3 w-3 animate-spin shrink-0" viewBox="0 0 24 24" fill="none">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                <span className={cn("h-2 w-2 shrink-0 rounded-full", tint.dot)} aria-hidden /><span className="max-w-[220px] truncate">Block {i + 1} · {shortName(b.name)}</span>
              </>
            ) : (
              <>
                <span className={cn("h-2 w-2 shrink-0 rounded-full", tint.dot)} aria-hidden /><span className="max-w-[220px] truncate">Block {i + 1} · {shortName(b.name)}</span>
                {!active && status && (
                  <span className="text-xs font-normal text-muted-foreground/80">{status}</span>
                )}
                {missingDates && (
                  <AlertTriangle
                    className="h-3 w-3 shrink-0 text-amber-500"
                    aria-label="No dates scheduled for this block"
                  />
                )}
              </>
            )}
          </button>
          {canManage && (
            <BlockActionsMenu
              block={{ id: b.id, name: b.name }}
              index={i}
              count={blocks.length}
              clientId={clientId}
              siblings={blocks}
              onChanged={(c) => void onBlockChanged(c)}
              className={active ? "-ml-1.5 mr-0.5" : "-ml-2 opacity-60 hover:opacity-100"}
            />
          )}
          </span>
        );
      })}
    </div>
      {allowAdd && <button type="button" className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:bg-muted max-md:h-10" aria-label="Add block" onClick={() => setAddOpen(true)}><Plus className="h-4 w-4" aria-hidden /> Add block</button>}
    </div>}
    {allowAdd && addOpen && <NewBlockDialog open={addOpen} onOpenChange={setAddOpen} clientId={clientId} preps={preps} onCreated={(id: string) => { void qc.invalidateQueries({ queryKey: ["pl-blocks", clientId] }); void qc.invalidateQueries({ queryKey: ["pl-template-assignments"] }); void qc.invalidateQueries({ queryKey: ["admin-finder-assignments"] }); void handleClick(null, id); }} />}
    <AlertDialog
      open={!!pendingBlockId}
      onOpenChange={(v) => { if (!v) setPendingBlockId(null); }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Unsaved changes in {currentBlockName ?? "this block"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            Save your edits before switching, discard them, or stay on this block.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-col gap-2 sm:flex-row">
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <button
            type="button"
            className="inline-flex h-10 items-center justify-center rounded-md border border-border px-4 py-2 text-sm font-medium hover:bg-muted"
            onClick={async () => {
              const target = pendingBlockId;
              setPendingBlockId(null);
              if (onDiscardUnsaved) onDiscardUnsaved();
              if (target) await doNavigate(target);
            }}
          >
            Discard and switch
          </button>
          <AlertDialogAction
            onClick={async (e) => {
              e.preventDefault();
              const target = pendingBlockId;
              setPendingBlockId(null);
              try {
                if (onBeforeNavigate) await onBeforeNavigate();
              } catch (err) {
                // If saving failed, don't navigate — leave the coach on
                // the current block so they can fix and retry.
                // eslint-disable-next-line no-console
                console.error("[block-switcher] save-before-switch failed", err);
                return;
              }
              if (target) await doNavigate(target);
            }}
          >
            Save and switch
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}