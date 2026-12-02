/**
 * The Control Center's sections that act at once (no Save): long-term memory,
 * activity & errors, and version history. Each change is the server's after
 * the admin check (cleo-control.functions.ts), with Undo or Restore.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { ArrowUpRight, ChevronDown, Loader2, RotateCcw, Search, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import {
  addCleoMemoryFn, getCleoConfigVersionFn, listCleoActivityFn, restoreCleoConfigFn, setCleoMemoryStatusFn, undoCleoActionFn, updateCleoMemoryFn,
} from "@/lib/cleo-control.functions";
import { statusLabel, type CleoActionView } from "@/lib/cleo-actions";
import { Choice, when } from "./control-bits";
import { ActionTimeline } from "@/components/cleo/action-timeline";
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
          <Button size="sm" className="h-9" disabled={body.trim().length < 3 || busy === "add"} onClick={() => void run("add", () => addFn({ data: { body: body.trim(), kind } }).then(() => setBody("")), "Remembered")}>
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
                    <Button size="sm" className="h-9" disabled={editing.body.trim().length < 3 || busy === m.id} onClick={() => void run(m.id, () => updateFn({ data: { id: m.id, body: editing.body.trim() } }).then(() => setEditing(null)), "Saved")}>Save</Button>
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

type ActivityItem = CleoActionView & { workflowId: string | null };

const FILTERS = [
  { value: "all", label: "All" },
  { value: "done", label: "Done" },
  { value: "failed", label: "Failed" },
  { value: "waiting", label: "Waiting" },
  { value: "cancelled", label: "Cancelled" },
] as const;

export function ActivitySection({ onOpen }: { onOpen: (href: string) => void }) {
  const listFn = useServerFn(listCleoActivityFn);
  const undoFn = useServerFn(undoCleoActionFn);
  const qc = useQueryClient();
  const [status, setStatus] = useState<(typeof FILTERS)[number]["value"]>("all");
  const [q, setQ] = useState("");
  const [limitPages, setPages] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["cleo-activity", status, q, limitPages],
    queryFn: async () => {
      const pages = await Promise.all(Array.from({ length: limitPages }, (_, i) => listFn({ data: { status, q: q.trim() || null, offset: i * 40 } })));
      return { items: pages.flatMap((p: any) => p.items) as ActivityItem[], total: (pages[0] as any)?.total ?? 0 };
    },
    staleTime: 15_000,
  });
  const undo = async (a: ActivityItem) => {
    setUndoing(a.id);
    try {
      const r: any = await undoFn({ data: { id: a.id } });
      toast.success(r?.result ?? "Undone");
      await Promise.all([qc.invalidateQueries({ queryKey: ["cleo-activity"] }), qc.invalidateQueries({ queryKey: ["cleo-actions"] })]);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't undo that");
    } finally {
      setUndoing(null);
    }
  };
  const items = query.data?.items ?? [];
  return (
    <div className="space-y-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Choice ariaLabel="Show" value={status} onChange={(v) => { setStatus(v); setPages(1); }} options={FILTERS.map((f) => ({ value: f.value, label: f.label }))} />
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => { setQ(e.target.value); setPages(1); }} placeholder="Search what Cleo did" className="h-10 pl-8 text-[15px]" aria-label="Search activity" />
        </div>
      </div>
      {query.isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-12 jf-skeleton rounded-xl bg-muted" />)}</div>
      ) : query.error ? (
        <div className="text-[13px] text-destructive">{String((query.error as any)?.message ?? "Couldn't load the activity")} <button type="button" className="underline" onClick={() => void query.refetch()}>Try again</button></div>
      ) : !items.length ? (
        <div className="text-[13px] text-muted-foreground">Nothing here yet.</div>
      ) : (
        <ul className="divide-y divide-border/60 rounded-xl border border-border">
          {items.map((a) => {
            const isOpen = open === a.id;
            const tone = a.status === "done" ? (a.verified === false ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400") : a.status === "failed" || a.status === "declined" ? "text-destructive" : "text-muted-foreground";
            const canUndo = a.status === "done" && ((a.directUndo?.available ?? false) || (a.undo && !a.undo.undone));
            return (
              <li key={a.id} data-activity={a.id}>
                <button type="button" onClick={() => setOpen(isOpen ? null : a.id)} className="flex w-full cursor-pointer items-start gap-3 p-3 text-left hover:bg-muted/50" aria-expanded={isOpen}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <span className="text-[14px] font-medium">{a.title}</span>
                      <span className={cn("text-[11.5px] font-medium", tone)}>
                        {a.status === "done" && a.directUndo?.undoneAt ? "Undone" : statusLabel(a.status, "the owner")}
                        {a.status === "done" && a.verified === true ? " · checked" : a.status === "done" && a.verified === false ? " · didn't check out" : ""}
                        {a.autoRun ? " · ran without asking" : ""}
                      </span>
                    </div>
                    <div className="truncate text-[12.5px] text-muted-foreground">{a.summary.split("\n")[0]}</div>
                    <div className="text-[11.5px] text-muted-foreground">{a.requesterName ?? "Someone"} · {when(a.doneAt ?? a.createdAt)}</div>
                  </div>
                  <ChevronDown className={cn("mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")} />
                </button>
                {isOpen ? (
                  <div className="space-y-2 px-3 pb-3 text-[13px]">
                    <p className="whitespace-pre-wrap text-foreground/90">{a.summary}</p>
                    <ActionTimeline a={a} />
                    {a.error ? <p className="text-destructive">{a.error}</p> : null}
                    <div className="flex flex-wrap gap-2">
                      {a.link ? <Button size="sm" variant="outline" className="h-9" onClick={() => onOpen(a.link!.href)}>{a.link.label} <ArrowUpRight className="ml-1 h-3.5 w-3.5" /></Button> : null}
                      {canUndo ? (
                        <Button size="sm" variant="ghost" className="h-9" disabled={undoing === a.id} onClick={() => void undo(a)}>
                          {undoing === a.id ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Undo2 className="mr-1 h-3.5 w-3.5" />} Undo
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {items.length < (query.data?.total ?? 0) ? (
        <Button size="sm" variant="outline" className="h-9" onClick={() => setPages((n) => n + 1)} disabled={query.isFetching}>Load more</Button>
      ) : null}
    </div>
  );
}

type Version = { id: string; version: number; changes: string[]; note: string | null; source: string; changedByName: string | null; restored_from: number | null; created_at: string };

const SOURCE: Record<string, string> = { admin: "Saved", cleo: "Changed by Cleo (confirmed)", reset: "Reset", restore: "Restored" };

export function VersionsSection({ versions, current }: { versions: Version[]; current: number }) {
  const qc = useQueryClient();
  const previewFn = useServerFn(getCleoConfigVersionFn);
  const restoreFn = useServerFn(restoreCleoConfigFn);
  const [asking, setAsking] = useState<{ version: number; restoring: string[] } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const ask = async (version: number) => {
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
