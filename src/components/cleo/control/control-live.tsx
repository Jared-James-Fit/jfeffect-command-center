/**
 * The Control Center's sections that act at once (no Save): long-term memory,
 * activity & errors, and version history. Each change is the server's after
 * the admin check (cleo-control.functions.ts), with Restore; activity is
 * the app's own activity history.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ArrowUpRight, ChevronDown, Loader2, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import {
  addCleoMemoryFn, getCleoConfigVersionFn, restoreCleoConfigFn, setCleoMemoryStatusFn, updateCleoMemoryFn,
} from "@/lib/cleo-control.functions";
import { Choice, when } from "./control-bits";
import { ActivityFeed } from "@/components/activity/activity-feed";
import type { Draft, Patch } from "./control-sections";

export const CONTROL_KEY = ["cleo-control"];

type Memory = { id: string; body: string; kind: string; status: string; source: string; created_at: string; createdByName: string | null };

const KINDS = [
  { value: "preference", label: "Preference" },
  { value: "decision", label: "Decision" },
  { value: "rule", label: "Rule" },
  { value: "fact", label: "Fact" },
] as const;

export function MemorySection({ memories, draft, patch }: { memories: Memory[]; draft: Draft; patch: Patch }) {
  const qc = useQueryClient();
  const addFn = useServerFn(addCleoMemoryFn);
  const updateFn = useServerFn(updateCleoMemoryFn);
  const statusFn = useServerFn(setCleoMemoryStatusFn);
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<(typeof KINDS)[number]["value"]>("preference");
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const active = memories.filter((m) => m.status === "active");
  const archived = memories.filter((m) => m.status !== "active");
  const run = async (key: string, fn: () => Promise<unknown>, done: string, undo?: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: CONTROL_KEY });
      toast.success(done, undo ? { action: { label: "Undo", onClick: () => void undo().then(() => qc.invalidateQueries({ queryKey: CONTROL_KEY })) } } : undefined);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save that");
    } finally {
      setBusy(null);
    }
  };
  const mem = draft.config.memory;
  return (
    <div className="space-y-3 py-2">
      <p className="text-[12.5px] text-muted-foreground">What Cleo keeps across every conversation: your decisions, preferences and standing rules. Only an admin's Cleo reads them. A client's own details belong in their file, never here.</p>
      <div className="flex items-center justify-between gap-3">
        <span className="text-[14px]">Use long-term memory</span>
        <Switch checked={mem.enabled} onCheckedChange={(v) => patch((d) => ({ ...d, config: { ...d.config, memory: { ...d.config.memory, enabled: v } } }))} aria-label="Use long-term memory" />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className={cn("text-[14px]", !mem.enabled && "text-muted-foreground")}>Cleo offers to remember things you decide</span>
        <Switch checked={mem.suggest} disabled={!mem.enabled} onCheckedChange={(v) => patch((d) => ({ ...d, config: { ...d.config, memory: { ...d.config.memory, suggest: v } } }))} aria-label="Cleo offers to remember things" />
      </div>
      <div className="space-y-2 rounded-xl border border-border p-3">
        <Textarea value={body} onChange={(e) => setBody(e.target.value.slice(0, 600))} rows={2} placeholder="e.g. New clients get a 2-week intro block before their first real block." className="text-[15px]" aria-label="Something for Cleo to remember" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Choice ariaLabel="Kind of memory" value={kind} onChange={setKind} options={KINDS.map((k) => ({ value: k.value, label: k.label }))} />
          <Button size="sm" variant="outline" className="h-9" disabled={body.trim().length < 3 || busy === "add"} onClick={() => void run("add", () => addFn({ data: { body: body.trim(), kind } }).then(() => setBody("")), "Remembered")}>
            {busy === "add" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null} Remember
          </Button>
        </div>
      </div>
      {active.length ? (
        <ul className="divide-y divide-border/60 rounded-xl border border-border" data-cleo-memories>
          {active.map((m) => (
            <li key={m.id} className="p-3">
              {editing?.id === m.id ? (
                <div className="space-y-2">
                  <Textarea value={editing.body} onChange={(e) => setEditing({ id: m.id, body: e.target.value.slice(0, 600) })} rows={3} className="text-[15px]" aria-label="Memory" />
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" className="h-9" disabled={editing.body.trim().length < 3 || busy === m.id} onClick={() => void run(m.id, () => updateFn({ data: { id: m.id, body: editing.body.trim() } }).then(() => setEditing(null)), "Saved")}>Save</Button>
                    <Button size="sm" variant="ghost" className="h-9" onClick={() => setEditing(null)}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2">
                  <button type="button" className="min-w-0 flex-1 cursor-pointer text-left" onClick={() => setEditing({ id: m.id, body: m.body })}>
                    <div className="text-[14px]">{m.body}</div>
                    <div className="text-[11.5px] text-muted-foreground">{KINDS.find((k) => k.value === m.kind)?.label ?? m.kind} · {m.source === "cleo" ? "suggested by Cleo" : "added"}{m.createdByName ? ` by ${m.createdByName}` : ""} · {when(m.created_at)}</div>
                  </button>
                  <button
                    type="button"
                    className="grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label="Forget this"
                    title="Forget (archive)"
                    disabled={busy === m.id}
                    onClick={() => void run(m.id, () => statusFn({ data: { id: m.id, status: "archived" } }), "Archived", () => statusFn({ data: { id: m.id, status: "active" } }))}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="text-[13px] text-muted-foreground">Nothing remembered yet. Tell Cleo "remember that…" or add one above.</div>
      )}
      {archived.length ? (
        <Collapsible>
          <CollapsibleTrigger className="group flex min-h-9 cursor-pointer items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground">
            Archived ({archived.length}) <ChevronDown className="h-3.5 w-3.5 transition-transform group-data-[state=open]:rotate-180" />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="space-y-1.5 pt-1">
              {archived.map((m) => (
                <li key={m.id} className="flex items-start justify-between gap-2 text-[13px] text-muted-foreground">
                  <span className="min-w-0">{m.body}</span>
                  <Button size="sm" variant="ghost" className="h-8 shrink-0" disabled={busy === m.id} onClick={() => void run(m.id, () => statusFn({ data: { id: m.id, status: "active" } }), "Restored")}>Restore</Button>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}

/**
 * Activity & errors is main's activity history, opened on Cleo's rows: every
 * card anyone's Cleo ran, what changed, whether it was checked, failures with
 * why. Undo stays on the card itself (it runs with the requester's own login).
 */
export function ActivitySection({ onOpen }: { onOpen: (href: string) => void }) {
  return (
    <div className="space-y-2 py-2">
      <ActivityFeed clientId={null} showClient initialFilter="cleo" onOpen={onOpen} />
      <button type="button" onClick={() => onOpen("/admin/activity")} className="inline-flex min-h-9 cursor-pointer items-center gap-1 text-[13px] font-medium text-foreground underline-offset-2 hover:underline">
        Everything that changed, by anyone <ArrowUpRight className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

type Version = { id: string; version: number; changes: string[]; note: string | null; source: string; changedByName: string | null; restored_from: number | null; created_at: string };

const SOURCE: Record<string, string> = { admin: "Saved", cleo: "Changed by Cleo (confirmed)", reset: "Reset", restore: "Restored" };

export function VersionsSection({ versions, current, blocked = false }: { versions: Version[]; current: number; blocked?: boolean }) {
  const qc = useQueryClient();
  const previewFn = useServerFn(getCleoConfigVersionFn);
  const restoreFn = useServerFn(restoreCleoConfigFn);
  const [asking, setAsking] = useState<{ version: number; restoring: string[] } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const ask = async (version: number) => {
    // a restore under unsaved edits would be quietly overwritten by the next Save
    if (blocked) {
      toast.error("Save or discard your changes first.");
      return;
    }
    setBusy(version);
    try {
      const r: any = await previewFn({ data: { version } });
      setAsking({ version, restoring: r.restoring ?? [] });
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't read that version");
    } finally {
      setBusy(null);
    }
  };
  const restore = async () => {
    if (!asking) return;
    setBusy(asking.version);
    try {
      const r: any = await restoreFn({ data: { version: asking.version, expected: current } });
      toast.success(r?.changes?.length ? `Restored as version ${r.version}` : "Nothing to restore: it's the same as now");
      await qc.invalidateQueries({ queryKey: CONTROL_KEY });
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't restore it");
    } finally {
      setBusy(null);
      setAsking(null);
    }
  };
  return (
    <div className="space-y-3 py-2">
      <p className="text-[12.5px] text-muted-foreground">Every saved change, newest first. Restoring saves the old settings as a new version, so nothing is ever lost.</p>
      {versions.length ? (
        <ul className="divide-y divide-border/60 rounded-xl border border-border">
          {versions.map((v) => (
            <li key={v.id} className="flex items-start gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium">
                  Version {v.version}{v.version === current ? " (now)" : ""} · {SOURCE[v.source] ?? v.source}{v.restored_from != null ? ` ${v.restored_from === 0 ? "recommended" : `v${v.restored_from}`}` : ""}
                </div>
                <div className="text-[11.5px] text-muted-foreground">{v.changedByName ?? "Someone"} · {when(v.created_at)}{v.note ? ` · ${v.note}` : ""}</div>
                <ul className="mt-1 space-y-0.5 text-[12px] text-muted-foreground">
                  {v.changes.slice(0, 6).map((c, i) => <li key={i}>• {c}</li>)}
                  {v.changes.length > 6 ? <li>• and {v.changes.length - 6} more</li> : null}
                </ul>
              </div>
              {v.version !== current ? (
                <Button size="sm" variant="ghost" className="h-9 shrink-0" disabled={busy !== null} onClick={() => void ask(v.version)}>
                  {busy === v.version ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="mr-1 h-3.5 w-3.5" />} Restore
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <div className="text-[13px] text-muted-foreground">No saved versions yet. Cleo is on the recommended settings.</div>
      )}
      <Button size="sm" variant="outline" className="h-9" disabled={busy !== null || current === 0} onClick={() => void ask(0)}>
        <RotateCcw className="mr-1 h-3.5 w-3.5" /> Back to the recommended settings
      </Button>
      <AlertDialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asking?.version === 0 ? "Back to the recommended settings?" : `Restore version ${asking?.version}?`}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-1 text-[13px]">
                {asking?.restoring.length ? (
                  <>
                    <p>This changes:</p>
                    <ul className="max-h-60 space-y-0.5 overflow-y-auto">{asking.restoring.map((c, i) => <li key={i}>• {c}</li>)}</ul>
                    <p className="pt-1">It's saved as a new version, so you can come back to today's.</p>
                  </>
                ) : (
                  <p>It's the same as the settings now. Nothing would change.</p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep as is</AlertDialogCancel>
            <AlertDialogAction disabled={!asking?.restoring.length} onClick={() => void restore()}>Restore</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
