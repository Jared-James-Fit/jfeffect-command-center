import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { PageSkeleton, SlowNote } from "@/components/loading";
import { useEffect, useMemo, useRef, useState } from "react";
import { ClientNameLink } from "@/components/clients/client-name-link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AlertTriangle, ArrowLeft, BarChart3, CalendarRange, Flame, History, Info, LayoutTemplate, Layers3, MessageSquare, Milestone, MoreHorizontal, Save, Settings2, User as UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { BuilderHeader, BuilderNotice, BuilderTitleInput } from "@/components/program-editor/builder-chrome";
import { BlockSettingsSheet, type BlockSettingsTab } from "@/components/program-editor/block-settings-sheet";
import { ProgramHistorySheet } from "@/components/program-editor/program-history-sheet";
import { useIsMobileNow } from "@/hooks/use-mobile";
import { clearLocalDraft, readLocalDraft, useAutosave } from "@/hooks/use-autosave";
import { SaveStatus } from "@/components/save-status";
import { ActionButton } from "@/components/action-button";
import {
  getBlockTree, updateBlock, addWeek as addWeekFn, deleteWeek, addDay as addDayFn, updateDay, loggedIds,
  deleteDay, updateRow, deleteRow,
  listClientBlocks, saveBlockAsTemplate,
} from "@/lib/pl-programs";
import { deriveBlockStatuses } from "@/lib/block-status";
import {
  buildProgramScheduleStatus,
  summarizeProgramSchedule,
} from "@/lib/program-schedule-status";
import { invalidateScheduleQueries } from "@/lib/schedule-invalidate";
import {
  syncProgramDaySchedule,
  reconcileDayScheduleMirror,
} from "@/lib/scheduled-workouts.functions";
import { toast } from "sonner";
import { cloneBlocksForRowsFn } from "@/lib/exercise-blocks.functions";
import { useBuilderExerciseLibrary } from "@/lib/builder-exercise-library";
import {
  StructureCanvas,
  appendRowToFirstDay,
} from "@/route-pages/_authenticated/admin/program-library_.$templateId";
import { usePersistentUndoStack } from "@/lib/persistent-undo";
import { useScrollRestoration } from "@/lib/scroll-restore";
import { BlockSwitcher } from "@/components/block-switcher";
import { CleoDock, CleoLauncher, useCleoDock } from "@/components/program-ai/cleo-dock";
import { BlockTypeChip, BlockTypeSheet } from "@/components/program-editor/block-type-picker";
import { blockEvidence, colorClass, inferBlockType, resolveBlockType, type BlockMeta } from "@/lib/block-types";
import { cn } from "@/lib/utils";
import { setClientBlockType, useBlockTypeLibrary } from "@/lib/block-types-queries";
import { useBuilderAthlete } from "@/lib/builder-athlete";
import { builderNav } from "@/lib/builder-nav";
import type { CompletenessGap } from "@/lib/program-check";
import type { ProgramOverviewValue } from "@/components/program-editor/program-overview";
import { clientTrainingHref, useEditorBack } from "@/lib/editor-back";

export const Route = createFileRoute("/_authenticated/admin/blocks/$blockId")({
  component: BlockEditor,
  // Surface the actual error inline instead of the router's generic
  // "Something went wrong loading this page" fallback. Coaches reporting
  // "the block won't open" need the underlying message + a working
  // back-to-clients link — not a bare Try again button.
  errorComponent: BlockEditorErrorFallback as unknown as import("@tanstack/react-router").ErrorRouteComponent,
});

function BlockEditorErrorFallback({ error, reset }: { error: Error; reset: () => void }) {
  // eslint-disable-next-line no-console
  console.error("[block-editor] route error", error);
  return (
    <div className="mx-auto max-w-lg space-y-3 p-8 text-center">
      <h2 className="text-lg font-semibold">Couldn't open this block</h2>
      <p className="text-sm text-muted-foreground">
        {error?.message ?? "The block editor failed to load."}
      </p>
      <div className="flex justify-center gap-2">
        <button
          type="button"
          onClick={() => reset()}
          className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          Try again
        </button>
        <Link
          to="/admin/clients"
          className="inline-flex items-center justify-center rounded-md border border-border px-4 py-2 text-sm font-medium hover:bg-muted"
        >
          Back to clients
        </Link>
      </div>
    </div>
  );
}

// ---------- Tree ↔ payload adapters ----------

const ROW_FIELDS = [
  "exercise_id","exercise_name_override","sets","reps_text","rpe","rir",
  "percentage","percentage_basis","load_kg","load_lb","rest_seconds",
  "tempo","time_profile","notes",
  "manual_override","override_of_pct","load_unit","card_color",
  // Time-vs-reps prescription. Without these, toggling the Reps/Time
  // pill in the builder updates local state but the next save drops
  // measurement_type and duration_seconds, so the toggle silently reverts
  // back to reps on reload. The *_backup columns preserve the last value
  // entered in the inactive mode so flipping back restores it.
  "measurement_type","duration_seconds","tracking_type",
  "reps_text_backup","duration_seconds_backup",
  // What the row's ⋯ More and rest controls set: its label (Primary Squat,
  // Backoff…), its movement family and a rest set by hand. Left out, the
  // builder showed every row as "auto" and dropped the coach's change on save.
  "purpose_label","movement_family","rest_seconds_override",
  // How a % of the top set rounds ("fine": 2.5 lb / 1 kg), set by the row's
  // Round to; the logger reads it (backoffRoundStep).
  "load_round",
] as const;

/** A short fingerprint of a block's saved structure (what a draft was edited from). */
function treeFingerprint(tree: any): string | null {
  if (!tree) return null;
  const text = JSON.stringify(treeToPayload(tree));
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length}:${(h >>> 0).toString(36)}`;
}

function treeToPayload(tree: any) {
  const weeks = (tree.weeks ?? []).slice().sort((a: any, b: any) => a.week_index - b.week_index);
  return {
    weeks_data: weeks.map((w: any) => {
      const days = (tree.days ?? [])
        .filter((d: any) => d.week_id === w.id)
        .slice()
        .sort((a: any, b: any) => a.day_index - b.day_index);
      return {
        _dbId: w.id,
        week_index: w.week_index,
        notes: w.notes ?? "",
        days: days.map((d: any) => {
          const rows = (tree.rows ?? [])
            .filter((r: any) => r.day_id === d.id)
            .slice()
            .sort((a: any, b: any) => a.sort_order - b.sort_order);
          return {
            _dbId: d.id,
            day_index: d.day_index,
            title: d.title ?? "",
            subtitle: d.subtitle ?? "",
            focus: d.focus ?? "",
            notes: d.notes ?? "",
            scheduled_date: d.scheduled_date ?? null,
            rows: rows.map((r: any) => {
              const out: any = { _dbId: r.id, sort_order: r.sort_order };
              for (const k of ROW_FIELDS) out[k] = r[k];
              return out;
            }),
          };
        }),
      };
    }),
  };
}

/** Strip any duplicate _dbIds so duplicates are treated as fresh inserts. */
function deduplicateDbIds(payload: any) {
  const seenW = new Set<string>();
  const seenD = new Set<string>();
  const seenR = new Set<string>();
  const seenNew = new Set<string>();
  for (const w of payload.weeks_data ?? []) {
    if (w._dbId && seenW.has(w._dbId)) delete w._dbId;
    if (w._dbId) seenW.add(w._dbId);
    for (const d of w.days ?? []) {
      if (d._dbId && seenD.has(d._dbId)) delete d._dbId;
      if (d._dbId) seenD.add(d._dbId);
      for (const r of d.rows ?? []) {
        if (r._dbId && seenR.has(r._dbId)) delete r._dbId;
        if (r._dbId) seenR.add(r._dbId);
        // a new row's own id (below): a copied row must not share it
        if (r._dbId || (r._newId && seenNew.has(r._newId))) delete r._newId;
        if (r._newId) seenNew.add(r._newId);
      }
    }
  }
}

/**
 * Puts back (in place, at its old position) every week, workout and exercise
 * the coach removed that a client already trained: the database refuses to
 * delete logged training, so the save keeps it instead of failing. Returns
 * how many came back of each.
 */
async function restoreLoggedParts(origWeeks: any[], curWeeks: any[]): Promise<{ weeks: number; days: number; rows: number }> {
  const clone = (x: any) => JSON.parse(JSON.stringify(x));
  const curW = new Map(curWeeks.filter((w) => w._dbId).map((w) => [w._dbId, w]));
  const removedWeeks: string[] = [];
  const removedDays: string[] = [];
  const removedRows: string[] = [];
  for (const ow of origWeeks) {
    const cw = curW.get(ow._dbId);
    if (!cw) { removedWeeks.push(ow._dbId); continue; }
    const curD = new Map((cw.days ?? []).filter((d: any) => d._dbId).map((d: any) => [d._dbId, d]));
    for (const od of ow.days ?? []) {
      const cd: any = curD.get(od._dbId);
      if (!cd) { removedDays.push(od._dbId); continue; }
      const curR = new Set((cd.rows ?? []).filter((r: any) => r._dbId).map((r: any) => r._dbId));
      for (const orr of od.rows ?? []) if (!curR.has(orr._dbId)) removedRows.push(orr._dbId);
    }
  }
  const [weeks, days, rows] = await Promise.all([loggedIds("week", removedWeeks), loggedIds("day", removedDays), loggedIds("row", removedRows)]);
  const put = (list: any[], item: any, at: number) => list.splice(Math.min(at, list.length), 0, clone(item));
  origWeeks.forEach((ow, wi) => {
    if (weeks.has(ow._dbId)) return void put(curWeeks, ow, wi);
    const cw = curW.get(ow._dbId);
    if (!cw) return;
    cw.days = cw.days ?? [];
    (ow.days ?? []).forEach((od: any, di: number) => {
      if (days.has(od._dbId)) return void put(cw.days, od, di);
      const cd = cw.days.find((d: any) => d._dbId === od._dbId);
      if (!cd) return;
      cd.rows = cd.rows ?? [];
      (od.rows ?? []).forEach((orr: any, ri: number) => {
        if (rows.has(orr._dbId)) put(cd.rows, orr, ri);
      });
    });
  });
  const n = { weeks: weeks.size, days: days.size, rows: rows.size };
  if (n.weeks + n.days + n.rows > 0) {
    const parts = [
      n.weeks ? `${n.weeks} week${n.weeks === 1 ? "" : "s"}` : null,
      n.days ? `${n.days} workout${n.days === 1 ? "" : "s"}` : null,
      n.rows ? `${n.rows} exercise${n.rows === 1 ? "" : "s"}` : null,
    ].filter(Boolean);
    toast(`Kept ${parts.join(", ")} the client already logged`, { description: "Workout history is never deleted." });
  }
  return n;
}

/**
 * Non-destructive diff + apply. Preserves DB ids (and the per-row completion
 * history) whenever possible. Mutates `current` so newly-inserted entities get
 * their fresh `_dbId` attached.
 */
async function applyPayloadDiff(blockId: string, originalTree: any, current: any, clientId?: string | null) {
  deduplicateDbIds(current);
  const original = treeToPayload(originalTree);
  const origWeeks: any[] = original.weeks_data;
  const curWeeks: any[] = current.weeks_data ?? [];

  // Slice 3 containment: collect every paste mapping
  // (source row id from the in-memory clipboard → freshly inserted dest row id)
  // so attached pl_exercise_blocks survive copy/paste. The mapping is applied
  // once at the very end via a single atomic two-pass RPC. Any per-row
  // `_sourceDbId` is cleared after a successful clone so re-saving never
  // duplicates blocks (idempotency: clone runs exactly once per paste).
  const blockCloneMappings: Array<{ source_row_id: string; dest_row_id: string; carrier: any }> = [];

  // Anything a client already trained stays: a logged week, workout or
  // exercise the coach removed goes back where it was (its history is never
  // deleted), so the rest of the save numbers around it.
  // A draft may have been open when the client started this workout. Recheck
  // every day whose exercise identity is changing before saving any row edits.
  const originalDays = new Map<string, any>(origWeeks.flatMap((week) => week.days ?? []).map((day) => [day._dbId, day]));
  const swapDayIds = curWeeks.flatMap((week) => week.days ?? []).filter((day) => {
    const originalDay = originalDays.get(day._dbId);
    return originalDay && (day.rows ?? []).some((row: any) => {
      const old = originalDay.rows.find((originalRow: any) => row._dbId === originalRow._dbId);
      return old && (row.exercise_id !== old.exercise_id || row.exercise_name_override !== old.exercise_name_override);
    });
  }).map((day) => day._dbId);
  const lockedSwapDays = await loggedIds("day", swapDayIds, { strict: true });
  if (lockedSwapDays.size) {
    for (const day of curWeeks.flatMap((week) => week.days ?? [])) {
      if (lockedSwapDays.has(day._dbId)) day.rows = originalDays.get(day._dbId).rows;
    }
    toast.warning("Kept logged workouts as recorded");
  }

  const restored = await restoreLoggedParts(origWeeks, curWeeks);
  if (!current.weeks_data) current.weeks_data = curWeeks;

  // Delete weeks the user removed
  const keepWeekIds = new Set(curWeeks.filter((w) => w._dbId).map((w) => w._dbId));
  for (const ow of origWeeks) {
    if (!keepWeekIds.has(ow._dbId)) await deleteWeek(ow._dbId);
  }

  for (let i = 0; i < curWeeks.length; i++) {
    const cw = curWeeks[i];
    const wantIdx = i + 1;
    let ow = cw._dbId ? origWeeks.find((o) => o._dbId === cw._dbId) : undefined;

    if (!cw._dbId) {
      const created = await addWeekFn(blockId);
      cw._dbId = created.id;
      // addWeek seeds a default day — remove it so we apply the user's own days below.
      await supabase.from("pl_days").delete().eq("week_id", created.id);
      ow = { _dbId: created.id, week_index: created.week_index, notes: "", days: [] };
    }

    // Update week metadata if changed
    const wPatch: any = {};
    if ((cw.notes ?? "") !== (ow?.notes ?? "")) wPatch.notes = cw.notes || null;
    if (wantIdx !== ow?.week_index) wPatch.week_index = wantIdx;
    if (Object.keys(wPatch).length) {
      await supabase.from("pl_weeks").update(wPatch).eq("id", cw._dbId);
    }

    // DAYS within this week
    const owDays: any[] = ow?.days ?? [];
    const cwDays: any[] = cw.days ?? [];
    const keepDayIds = new Set(cwDays.filter((d) => d._dbId).map((d) => d._dbId));
    for (const od of owDays) {
      if (!keepDayIds.has(od._dbId)) await deleteDay(od._dbId);
    }

    for (let j = 0; j < cwDays.length; j++) {
      const cd = cwDays[j];
      const wantDayIdx = j + 1;
      let od = cd._dbId ? owDays.find((o) => o._dbId === cd._dbId) : undefined;

      if (!cd._dbId) {
        // Do NOT pre-seed the row's `title` with a generated "Day N" string —
        // Day labels are derived from position at render time. Preserve any
        // real coach-typed title only if it looks non-generic; otherwise keep
        // it NULL so the label stays clean on reload.
        const seedTitle = (cd.title ?? "").trim();
        const created = await addDayFn(cw._dbId, wantDayIdx, seedTitle || null);
        cd._dbId = created.id;
        od = { _dbId: created.id, day_index: created.day_index, title: created.title, subtitle: "", focus: "", notes: "", rows: [] };
        if (cd.subtitle || cd.focus || cd.notes || cd.scheduled_date) {
          await updateDay(created.id, {
            subtitle: cd.subtitle || null,
            focus: cd.focus || null,
            notes: cd.notes || null,
            scheduled_date: cd.scheduled_date || null,
          });
        }
      } else {
        const dPatch: any = {};
        if ((cd.title ?? "") !== (od?.title ?? "")) dPatch.title = cd.title || null;
        if ((cd.subtitle ?? "") !== (od?.subtitle ?? "")) dPatch.subtitle = cd.subtitle || null;
        if ((cd.focus ?? "") !== (od?.focus ?? "")) dPatch.focus = cd.focus || null;
        if ((cd.notes ?? "") !== (od?.notes ?? "")) dPatch.notes = cd.notes || null;
        if (wantDayIdx !== od?.day_index) dPatch.day_index = wantDayIdx;
        if (Object.keys(dPatch).length) await updateDay(cd._dbId, dPatch);
        // Training Date writes go through the canonical schedule sync
        // (instance-first + legacy mirror) so the editor, Schedule Manager,
        // and calendar can never desync. A direct pl_days write is IGNORED by
        // the calendar whenever an instance exists — that was the desync bug.
        if ((cd.scheduled_date ?? null) !== (od?.scheduled_date ?? null)) {
          if (clientId) {
            await syncProgramDaySchedule({
              data: { clientId, dayId: cd._dbId, newDate: cd.scheduled_date || null },
            });
          } else {
            await updateDay(cd._dbId, { scheduled_date: cd.scheduled_date || null });
          }
        }
      }

      // ROWS within this day
      const odRows: any[] = od?.rows ?? [];
      const cdRows: any[] = cd.rows ?? [];
      const keepRowIds = new Set(cdRows.filter((r) => r._dbId).map((r) => r._dbId));
      for (const orr of odRows) {
        if (!keepRowIds.has(orr._dbId)) await deleteRow(orr._dbId);
      }

      // Positional truth: legacy rows may carry 1-based or gapped sort_order
      // values while their RELATIVE order is already correct. Comparing the
      // stored value against the 0-based array index produced dozens of no-op
      // PATCHes on every save (~35 sequential writes ≈ 20s), which tripped the
      // autosave's 8s timeout and looped "Save timed out — will retry" even
      // though nothing was wrong. Only renumber when the day's row SEQUENCE
      // actually changed (reorder / insert / delete); that also converges
      // legacy rows to 0-based the first time the day is truly restructured.
      const sequenceChanged =
        cdRows.length !== odRows.length ||
        cdRows.some((cr, k) => (cr._dbId ?? null) !== (odRows[k]?._dbId ?? null));

      for (let k = 0; k < cdRows.length; k++) {
        const cr = cdRows[k];
        const desired: any = { sort_order: k };
        for (const f of ROW_FIELDS) desired[f] = cr[f] ?? null;
        if (!desired.time_profile) desired.time_profile = "accessory_compound";
        // NOT NULL columns with a database default. A row that never set them
        // (pasted, copied or added by AI) would send an explicit null, and the
        // save failed with "null value in column manual_override".
        if (desired.manual_override == null) desired.manual_override = false;
        if (!desired.measurement_type) desired.measurement_type = "reps";
        if (!desired.tracking_type) desired.tracking_type = "reps_weight";

        if (cr._dbId) {
          const orr = odRows.find((o) => o._dbId === cr._dbId);
          const patch: any = {};
          for (const [k2, v] of Object.entries(desired)) {
            // Skip pure renumbering when the row sequence is untouched —
            // a stored 1-based/gapped order that matches the relative
            // sequence is not a change worth writing.
            if (k2 === "sort_order" && !sequenceChanged) continue;
            if ((orr as any)?.[k2] !== v) patch[k2] = v;
          }
          if (Object.keys(patch).length) await updateRow(cr._dbId, patch);
        } else {
          // The row's id is made here once and kept on it, so a save retried
          // after a lost answer finds the row it already made instead of adding
          // the exercise a second time.
          if (!cr._newId) cr._newId = crypto.randomUUID();
          const { data: ins, error } = await supabase
            .from("pl_exercise_rows")
            .insert({ id: cr._newId, day_id: cd._dbId, ...desired })
            .select("id")
            .single();
          let insertedId: string | null = ins?.id ?? null;
          if (error) {
            if (error.code !== "23505") throw error;
            const { data: landed } = await supabase.from("pl_exercise_rows").select("id").eq("id", cr._newId).eq("day_id", cd._dbId).maybeSingle();
            if (!landed?.id) throw error;
            insertedId = landed.id;
          }
          cr._dbId = insertedId!;
          delete cr._newId;
          // If this row came from a copy/paste of a persisted source
          // row, queue a block clone for it. The clone runs after the
          // whole tree has been materialized so backoffs / refs that
          // point at sibling-copied rows resolve through the same map.
          if (cr._sourceDbId && typeof cr._sourceDbId === "string") {
            blockCloneMappings.push({
              source_row_id: cr._sourceDbId,
              dest_row_id: insertedId!,
              carrier: cr,
            });
          }
        }
      }
    }
  }

  // Atomic two-pass block clone. SECURITY DEFINER + transactional, so a
  // single failure rolls back the entire block-copy step. The
  // pl_guard_block_save trigger still fires for each insert: pasting a
  // multi-block prescription into a client-visible program is rejected
  // with the slice-3 message, exactly as required.
  if (blockCloneMappings.length) {
    await cloneBlocksForRowsFn({
      data: {
        mappings: blockCloneMappings.map(({ source_row_id, dest_row_id }) => ({
          source_row_id,
          dest_row_id,
        })),
      },
    });
    // Idempotency: strip _sourceDbId now that the clone has succeeded.
    // A later save() with the same in-memory payload will see no
    // mappings and skip the RPC entirely.
    for (const m of blockCloneMappings) {
      delete (m.carrier as any)._sourceDbId;
    }
  }
  return { restored: restored.weeks + restored.days + restored.rows };
}

function BlockEditor() {
  const { blockId } = Route.useParams();
  const qc = useQueryClient();

  const { data: tree, isLoading, error: treeError, refetch: refetchTree } = useQuery({
    queryKey: ["pl-block-tree", blockId],
    queryFn: () => getBlockTree(blockId),
    retry: 2,
  });
  // Surface the underlying error in the console so a coach who reports
  // "block won't open" can share the exact failure. Previously the block
  // page silently stuck on "Loading block…" whenever the tree fetch failed.
  useEffect(() => {
    if (treeError) {
      // eslint-disable-next-line no-console
      console.error("[block-editor] getBlockTree failed", { blockId, error: treeError });
    }
  }, [blockId, treeError]);
  const clientIdFromTree = tree?.block?.client_id ?? null;
  // Load the client identity + (optional) parent Program (prep) so the
  // header can show whose plan is being edited without any guessing.
  // Scoped per-block to avoid cross-client leakage when navigating routes.
  const { data: clientRow } = useQuery({
    queryKey: ["pl-block-client", blockId, clientIdFromTree],
    enabled: !!clientIdFromTree,
    queryFn: async () => {
      const { data } = await supabase
        .from("clients")
        .select("id, full_name, status")
        .eq("id", clientIdFromTree as string)
        .maybeSingle();
      return data;
    },
  });
  const prepIdFromTree = (tree?.block as any)?.prep_id ?? null;
  const { data: prepRow } = useQuery({
    queryKey: ["pl-block-prep", blockId, prepIdFromTree],
    enabled: !!prepIdFromTree,
    queryFn: async () => {
      const { data } = await (supabase as any)
        .from("pl_preps")
        .select("id, title, client_id")
        .eq("id", prepIdFromTree)
        .maybeSingle();
      return data;
    },
  });
  const { data: exercises = [] } = useBuilderExerciseLibrary();
  // Sibling blocks for this client — shared cache key with BlockSwitcher —
  // used to derive the ONE canonical active block and per-block statuses so
  // the header + pills never show a stale/conflicting "Active" badge.
  const { data: siblingBlocks = [] } = useQuery({
    queryKey: ["pl-blocks", clientIdFromTree],
    queryFn: () => listClientBlocks(clientIdFromTree as string),
    enabled: !!clientIdFromTree,
    staleTime: 30_000,
  });
  const blockStatusMap = useMemo(() => deriveBlockStatuses(siblingBlocks as any[]), [siblingBlocks]);
  const canonicalActiveBlock = useMemo(
    () => (siblingBlocks as any[]).find((b) => blockStatusMap.get(b.id) === "Active") ?? null,
    [siblingBlocks, blockStatusMap],
  );

  const navigate = useNavigate();
  const athleteQ = useBuilderAthlete(clientIdFromTree);
  const { library: blockTypes } = useBlockTypeLibrary();
  const [typeOpen, setTypeOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // what the coach just picked, shown at once while the block re-reads
  const [typeLocal, setTypeLocal] = useState<{ type: string | null; meta: BlockMeta | null } | null>(null);
  useEffect(() => setTypeLocal(null), [blockId]);
  // Adjust program (Cleo), opened with words and with the workout on screen as context
  // Cleo docked beside the program (cleo-dock.tsx), Adjust program's engine
  const cleoDock = useCleoDock();
  const [name, setName] = useState<string>("");
  // The header's second row: the canvas puts undo / redo / the weeks there.
  const [toolbarEl, setToolbarEl] = useState<HTMLDivElement | null>(null);
  const phone = useIsMobileNow();
  // "Edit" on the athlete's roadmap card lands here (#roadmap): open it.
  const [openRoadmap] = useState(() => typeof window !== "undefined" && window.location.hash === "#roadmap");
  // Schedule · Athlete roadmap · Warm-ups, in one sheet off the workout editor (#roadmap opens it there)
  const [settingsTab, setSettingsTab] = useState<BlockSettingsTab>(openRoadmap ? "roadmap" : "schedule");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [payload, setPayload] = useState<any>(null);
  const [dirty, setDirty] = useState(false);
  const originalTreeRef = useRef<any>(null);
  /** Fingerprint of originalTreeRef: kept with a draft, so it's only offered back onto the same block. */
  const baseFpRef = useRef<string | null>(null);
  const [leftover, setLeftover] = useState<{ value: { name?: string; payload: any }; savedAt: number } | null>(null);
  // Track WHICH block the editor is currently hydrated for. A boolean
  // "hydrated once" ref caused the block-tab switcher bug: switching to
  // a different block updated the URL param and refetched the new tree,
  // but this effect saw hydratedRef.current === true and refused to
  // rehydrate, so the editor kept rendering the previously-opened block.
  const hydratedBlockIdRef = useRef<string | null>(null);
  // JSON of the payload as first hydrated — the undo stack compares its
  // persisted content fingerprint against this to detect stale history.
  const initialPayloadJsonRef = useRef<string | null>(null);

  // Durable per-block undo/redo. Baseline = the block's server `updated_at`;
  // mismatches drop stale history without applying it. See persistent-undo.
  const undoStack = usePersistentUndoStack({
    scope: `block:${blockId}`,
    baseline: (tree?.block as any)?.updated_at ?? null,
    // Client-program rows save individually, so pl_blocks.updated_at never
    // moves — the content fingerprint is the real staleness guard here.
    freshSnapshot: hydratedBlockIdRef.current === blockId ? initialPayloadJsonRef.current : null,
    enabled: hydratedBlockIdRef.current === blockId,
  });
  const lastPushTs = useRef(0);

  // When the route param changes (block tab click, back/forward, deep link),
  // synchronously reset per-block editor state so we never briefly show the
  // previous block's rows as though they belonged to the new one. The
  // hydration effect below then rehydrates from the freshly-fetched tree.
  useEffect(() => {
    if (hydratedBlockIdRef.current && hydratedBlockIdRef.current !== blockId) {
      hydratedBlockIdRef.current = null;
      originalTreeRef.current = null;
      setPayload(null);
      setName("");
      setDirty(false);
    }
  }, [blockId]);

  useEffect(() => {
    if (tree && hydratedBlockIdRef.current !== tree.block.id) {
      originalTreeRef.current = tree;
      baseFpRef.current = treeFingerprint(tree);
      setName(tree.block.name ?? "");
      const nextPayload = treeToPayload(tree);
      initialPayloadJsonRef.current = JSON.stringify(nextPayload);
      setPayload(nextPayload);
      setDirty(false);
      hydratedBlockIdRef.current = tree.block.id;
      // Changes that never saved (a failed save, or the app put away or closed
      // first) were kept on this device: offer them back, but only when the
      // block is exactly as it was when they were made. Anything saved since
      // (another coach, Cleo, a partly applied save) and they're dropped,
      // because applying them would undo that work.
      const draftKey = `pl-block:${tree.block.id}:editor`;
      const d = readLocalDraft<{ name?: string; payload?: any; base?: string | null }>(draftKey);
      const differs = !!d?.value?.payload && (JSON.stringify(d.value.payload) !== initialPayloadJsonRef.current || (d.value.name ?? "") !== (tree.block.name ?? ""));
      if (d && differs && d.value.base && d.value.base === baseFpRef.current) setLeftover(d as { value: { name?: string; payload: any }; savedAt: number });
      else {
        setLeftover(null);
        if (d) clearLocalDraft(draftKey);
      }
    }
  }, [tree]);

  const setP = (next: any, opts?: { skipHistory?: boolean }) => {
    if (!opts?.skipHistory && payload != null) {
      const now = Date.now();
      if (now - lastPushTs.current > 600) {
        undoStack.pushSnapshot(JSON.stringify(payload), JSON.stringify(next));
      }
      lastPushTs.current = now;
    }
    setPayload(next);
    setDirty(true);
  };
  const undo = () => {
    if (payload == null) return;
    const prev = undoStack.undo(JSON.stringify(payload));
    if (!prev) return;
    setPayload(JSON.parse(prev));
    setDirty(true);
    lastPushTs.current = 0;
  };
  const redo = () => {
    if (payload == null) return;
    const next = undoStack.redo(JSON.stringify(payload));
    if (!next) return;
    setPayload(JSON.parse(next));
    setDirty(true);
    lastPushTs.current = 0;
  };

  // ── Canonical schedule status per day (editor ↔ calendar sync) ──
  // The calendar treats pl_scheduled_workouts instances as the source of
  // truth and pl_days.scheduled_date as a legacy fallback. These queries +
  // the resolver tell the editor what the calendar ACTUALLY shows per day.
  const editorDays = useMemo(() => {
    const out: Array<{ id: string; scheduled_date: string | null }> = [];
    for (const w of payload?.weeks_data ?? []) {
      for (const d of w.days ?? []) {
        if (d._dbId) out.push({ id: d._dbId, scheduled_date: d.scheduled_date ?? null });
      }
    }
    return out;
  }, [payload]);
  const editorDayIds = useMemo(() => editorDays.map((d) => d.id), [editorDays]);
  const { data: schedInstances = [] } = useQuery({
    queryKey: ["block-schedule-instances", blockId],
    enabled: !!clientIdFromTree && editorDayIds.length > 0,
    queryFn: async () =>
      ((
        await supabase
          .from("pl_scheduled_workouts")
          .select("id, source_day_id, scheduled_date")
          .eq("client_id", clientIdFromTree as string)
          .in("source_day_id", editorDayIds)
      ).data ?? []) as any[],
    staleTime: 15_000,
  });
  const { data: dayCompletions = [] } = useQuery({
    queryKey: ["block-day-completions", blockId],
    enabled: editorDayIds.length > 0,
    queryFn: async () =>
      ((
        await supabase
          .from("pl_day_completions")
          .select("day_id, scheduled_workout_id, completed_at")
          .in("day_id", editorDayIds)
      ).data ?? []) as any[],
    staleTime: 15_000,
  });
  const dayStatusMap = useMemo(
    () =>
      buildProgramScheduleStatus({
        days: editorDays,
        instances: schedInstances,
        completions: dayCompletions,
      }),
    [editorDays, schedInstances, dayCompletions],
  );
  const scheduleSummary = useMemo(
    () => summarizeProgramSchedule(dayStatusMap.values()),
    [dayStatusMap],
  );

  // One-click repair for a "Calendar Issue" badge: aligns the legacy mirror
  // to the canonical instance date. Updates both the server snapshot and the
  // local editor value so no phantom diff remains for the next save.
  const fixCalendarIssue = async (dayId: string) => {
    if (!clientIdFromTree) return;
    try {
      const res = await reconcileDayScheduleMirror({
        data: { clientId: clientIdFromTree, dayId },
      });
      if (!res.ok) {
        toast.error("No scheduled calendar entry found for this day.");
        return;
      }
      toast.success(`Aligned to the calendar date (${res.date}).`);
      setPayload((p: any) => {
        if (!p) return p;
        return {
          ...p,
          weeks_data: (p.weeks_data ?? []).map((w: any) => ({
            ...w,
            days: (w.days ?? []).map((d: any) =>
              d._dbId === dayId ? { ...d, scheduled_date: res.date } : d,
            ),
          })),
        };
      });
      if (originalTreeRef.current) {
        for (const w of originalTreeRef.current.weeks ?? []) {
          for (const d of w.days ?? []) {
            if (d.id === dayId) d.scheduled_date = res.date;
          }
        }
      }
      invalidateScheduleQueries(qc, { clientId: clientIdFromTree, blockId });
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't fix this calendar issue.");
    }
  };

  // A restore point before the first save of each editing session (the database keeps at most
  // one per block every 10 minutes; migration 0063_program_archive). Never blocks the save.
  const lastKeptRef = useRef<{ blockId: string; at: number } | null>(null);
  const keepVersionBeforeSave = async () => {
    if (!clientIdFromTree) return;
    const last = lastKeptRef.current;
    if (last && last.blockId === blockId && Date.now() - last.at < 10 * 60_000) return;
    lastKeptRef.current = { blockId, at: Date.now() };
    try {
      const { error } = await (supabase as any).rpc("pl_keep_block_version", { _block: blockId });
      if (error) throw error;
    } catch (e) {
      console.warn("[builder] restore point not kept", e);
    }
  };

  const persist = async () => {
    if (!payload) return;
    await keepVersionBeforeSave();
    // Update name first
    if (tree?.block && name !== tree.block.name) {
      await updateBlock(blockId, { name });
    }
    // Apply structural diff. `applyPayloadDiff` mutates `payload` in place to
    // attach fresh _dbIds to any newly-inserted weeks/days/rows, so we don't
    // need to swap the payload reference afterwards — keeping the same object
    // identity preserves scroll position, input focus, and prevents the editor
    // from re-rendering every cell after autosave.
    const { restored } = await applyPayloadDiff(blockId, originalTreeRef.current, payload, clientIdFromTree ?? null);
    // Logged parts the coach removed were put back into the payload: show them
    // (the one time a save re-renders the builder).
    if (restored) setPayload((p: any) => (p ? { ...p } : p));
    // Refresh just the snapshot used for future diffs. Do NOT replace `payload`
    // here — that would re-render the entire builder mid-edit and bounce the
    // coach's scroll position / blur the active input.
    const fresh = await getBlockTree(blockId);
    if (fresh) {
      originalTreeRef.current = fresh;
      baseFpRef.current = treeFingerprint(fresh);
    }
    // Server truth now equals the saved payload — advance the undo content
    // fingerprint so a later reload doesn't flag our own history as stale.
    undoStack.markClean(JSON.stringify(payload));
    // Invalidate sibling caches but skip the tree query — refetching it would
    // overwrite our in-memory payload via the hydration effect on the next mount.
    qc.invalidateQueries({ queryKey: ["pl-block-summary", blockId] });
    qc.invalidateQueries({ queryKey: ["client-assigned-programs"] });
    invalidateScheduleQueries(qc, { clientId: clientIdFromTree, blockId });
  };

  // `base` rides along in the device copy (what these edits were made from); it's never itself a change
  const autosaveValue = useMemo(() => ({ name, payload, base: baseFpRef.current }), [name, payload]);
  const autosave = useAutosave({
    key: `pl-block:${blockId}:editor`,
    value: autosaveValue,
    equals: (a, b) => a.name === b.name && JSON.stringify(a.payload) === JSON.stringify(b.payload),
    delay: 8000,
    enabled: hydratedBlockIdRef.current === blockId && dirty,
    onSave: async () => { await persist(); },
    // Structural saves (e.g. "Copy Week → all weeks") write many rows
    // sequentially — 20s+ of legit work. The default 8s hard timeout
    // falsely reported "Save timed out" while the writes were landing
    // fine. Give the full-block persist a generous window.
    timeoutMs: 60_000,
  });

  // Save-state truth: only clear the editor's dirty flag once the autosave
  // state machine confirms a successful write with nothing still pending.
  // persist() itself must never flip this — a timed-out save whose request
  // settles in the background would otherwise show "Saved to X's Program"
  // while the status chip still reads "Save failed · retrying".
  useEffect(() => {
    if (autosave.state === "saved" && !autosave.hasPending()) setDirty(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autosave.state, autosaveValue]);

  // One save at a time: a second tap on Save now, or a quick second block switch,
  // waits on the save that's running instead of starting another persist()
  // (two at once race the ids the first insert returns).
  const saveInFlight = useRef<Promise<void> | null>(null);
  const save = (): Promise<void> => {
    if (saveInFlight.current) return saveInFlight.current;
    const run = runSave().finally(() => {
      saveInFlight.current = null;
    });
    saveInFlight.current = run;
    return run;
  };
  const runSave = async () => {
    // Safety guard: never let a stale save land on a different block than
    // the one currently loaded in the editor. If the hydrated block id
    // doesn't match the route param, skip — the next render will hydrate
    // the correct block and the coach can save there.
    if (hydratedBlockIdRef.current !== blockId) return;
    // Manual save: if there are pending autosave changes, flush() will run
    // the autosave's onSave (which already calls persist()) exactly once.
    // Otherwise nothing is pending and we still want to persist current
    // local state (e.g. just clicked Save without typing). Never do both —
    // that would issue two full persist() flows and race the IDs returned
    // from the first insert against the second.
    if (autosave.hasPending()) {
      // flush() REJECTS on failure — ActionButton surfaces the error
      // instead of a false green "Saved to X's Program" toast.
      await autosave.flush();
    } else {
      await persist();
    }
    // an edit made while that was saving is still unsaved: it keeps its autosave
    if (!autosave.hasPending()) setDirty(false);
  };

  // ← goes back to where the coach came from (their Training tab, Program
  // data, a draft…), saving anything unsaved first; opened cold, the client's
  // Training tab. Never the profile's Summary.
  const goBack = useEditorBack({
    fallbackHref: clientIdFromTree ? clientTrainingHref(clientIdFromTree) : null,
    beforeLeave: async () => {
      if (dirty || autosave.hasPending()) await save();
    },
  });

  // Restore the coach's vertical scroll for this block. Scoped per
  // user + block id, gated on hydration so the saved position is meaningful.
  useScrollRestoration({
    key: `block:${blockId}`,
    ready: !!tree && !!payload,
  });
  useEffect(() => {
    if (!openRoadmap || !tree || !payload) return;
    const t = setTimeout(() => setSettingsOpen(true), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRoadmap, !!tree, !!payload]);

  if (treeError) {
    return (
      <div className="mx-auto max-w-lg space-y-3 p-8 text-center">
        <h2 className="text-lg font-semibold">Couldn't load this block</h2>
        <p className="text-sm text-muted-foreground">
          {(treeError as any)?.message ?? "The block data didn't load. This is usually a temporary connection issue."}
        </p>
        <div className="flex justify-center gap-2">
          <button
            type="button"
            onClick={() => refetchTree()}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Try again
          </button>
          <Link
            to="/admin/clients"
            className="inline-flex items-center justify-center rounded-md border border-border px-4 py-2 text-sm font-medium hover:bg-muted"
          >
            Back to clients
          </Link>
        </div>
      </div>
    );
  }
  if (!isLoading && tree === null) {
    return (
      <div className="mx-auto max-w-lg space-y-3 p-8 text-center">
        <h2 className="text-lg font-semibold">Block not found</h2>
        <p className="text-sm text-muted-foreground">
          This block has been deleted, or you don't have access to it.
        </p>
        <div className="flex justify-center">
          <Link
            to="/admin/clients"
            className="inline-flex items-center justify-center rounded-md border border-border px-4 py-2 text-sm font-medium hover:bg-muted"
          >
            Back to clients
          </Link>
        </div>
      </div>
    );
  }
  if (isLoading || !tree || !payload) {
    return (
      <div className="mx-auto w-full max-w-5xl p-4 md:p-8">
        <PageSkeleton label="Loading block" />
        <SlowNote active onRetry={() => refetchTree()} what="this block" />
      </div>
    );
  }

  const clientId = tree.block.client_id;
  const totalWeeks = payload.weeks_data?.length ?? 0;
  const totalDays = (payload.weeks_data ?? []).reduce((n: number, w: any) => n + (w.days?.length ?? 0), 0);
  const totalRows = (payload.weeks_data ?? []).reduce((n: number, w: any) =>
    n + (w.days ?? []).reduce((m: number, d: any) => m + (d.rows?.length ?? 0), 0), 0);

  const canUndo = undoStack.canUndo;
  const canRedo = undoStack.canRedo;
  const clientName = clientRow?.full_name ?? "Loading client…";
  const programName = prepRow?.title ?? null;
  const editingStatus = blockStatusMap.get(blockId) ?? (tree.block as any).status ?? null;
  const editingNonActive =
    !!canonicalActiveBlock && canonicalActiveBlock.id !== blockId && !!editingStatus;

  const blockLabel = name || tree.block.name || "Block";
  // The block as a private library program: prescriptions only, never their logged work, dates or name.
  const saveToLibrary = async () => {
    const title = window.prompt(`Save this block to your library as a program. Remove ${clientName}'s name and anything personal from it. Name it:`, blockLabel);
    if (title == null) return;
    try {
      if (dirty) await save();
      const made = await saveBlockAsTemplate(blockId, title);
      toast.success(`"${made.name}" is in your library (only you see it)`, {
        action: { label: "Open", onClick: () => void navigate({ to: "/admin/program-library/$templateId", params: { templateId: made.id } }) },
      });
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save it to your library.");
    }
  };
  const blockType = typeLocal ?? { type: ((tree.block as any).block_type as string | null) ?? null, meta: ((tree.block as any).block_meta as BlockMeta | null) ?? null };
  // the block's own sets inform the suggestion, never its words alone (a "Peak" focus on 8–12 rep sets isn't a peak)
  const typeEvidence = blockEvidence((tree.rows ?? []) as any[], (tree.weeks ?? []).length || 1);
  const resolvedType = resolveBlockType({ block_type: blockType.type, block_meta: blockType.meta, name: blockLabel, training_focus: tree.block.training_focus, evidence: typeEvidence }, blockTypes);
  const settingsTint = colorClass(resolvedType.type);
  const openSettings = (t: BlockSettingsTab) => {
    setSettingsTab(t);
    setSettingsOpen(true);
  };
  const fixGap = (gap: CompletenessGap) => {
    if (gap.fix === "block_type") setTypeOpen(true);
    else if (gap.fix === "goals") void navigate({ to: "/admin/clients/$id", params: { id: clientId }, search: { tab: "goals-setup" } as any });
    else if (gap.fix === "athlete_setup") void navigate({ to: "/admin/clients/$id", params: { id: clientId }, search: { tab: "training" } as any, hash: "athlete-setup" });
    else if (gap.at) builderNav.go({ blockIndex: 0, week: gap.at.week, day: gap.at.day, row: gap.at.row, view: "day" });
  };
  const overview: ProgramOverviewValue = {
    title: programName,
    blocks: (siblingBlocks as any[]).map((b) => {
      const mine = b.id === blockId;
      const status = blockStatusMap.get(b.id) ?? null;
      return {
        id: b.id,
        name: mine ? blockLabel : b.name,
        weeks: Number(b.weeks) || 1,
        start: b.start_date ?? null,
        end: b.end_date ?? null,
        status: b.client_visible === false && status !== "Completed" && status !== "Archived" ? `${status ?? "Draft"} · Hidden from client` : status,
        resolved: mine ? resolvedType : resolveBlockType(b, blockTypes),
        current: mine,
        onOpen: (w?: number) => {
          if (mine) builderNav.go({ blockIndex: 0, week: w ?? 0, view: "week" });
          else void (async () => { if (dirty) await save(); void navigate({ to: "/admin/blocks/$blockId", params: { blockId: b.id } }); })();
        },
        onType: mine ? () => setTypeOpen(true) : undefined,
      };
    }),
  };
  const missingDates = scheduleSummary.missingCount;
  const calendarIssues = scheduleSummary.issueCount;

  return (
    <div className="space-y-3 px-2 pb-8 md:px-3" data-builder-page>
      <BuilderHeader
        onToolbarEl={setToolbarEl}
        back={
          <button
            type="button"
            onClick={() => { void goBack(); }}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Back"
            title="Back"
            data-editor-back
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
        }
        title={
          <BuilderTitleInput
            value={name}
            onChange={(v) => { setName(v); setDirty(true); }}
            placeholder="Block name"
            label="Block name"
          />
        }
        meta={
          <>
            <ClientNameLink clientId={clientId} className="hover:text-foreground hover:underline">{clientName}</ClientNameLink>
            {programName && programName !== blockLabel ? ` · ${programName}` : ""}
            {editingStatus ? ` · ${editingStatus}` : ""}
            {` · ${totalWeeks} week${totalWeeks === 1 ? "" : "s"}`}
          </>
        }
        actions={
          <>
            {/* only news: saving, saved, failed, offline (an unsaved edit shows as Save) */}
            {autosave.state !== "idle" && (
              <SaveStatus state={autosave.state} savedAt={autosave.savedAt} compact={phone} className="max-md:px-1" />
            )}
            {dirty && (
              <ActionButton
                onAction={save}
                loadingLabel="Saving…"
                successLabel="Saved"
                successToast={`Saved to ${clientName}'s Program`}
                size="sm"
                variant="outline"
                className="h-9"
              >
                Save
              </ActionButton>
            )}
            {clientId && <CleoLauncher dock={cleoDock} compact={phone} />}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn("h-10 w-10 shrink-0 xl:w-auto xl:gap-1.5 xl:px-2.5", settingsOpen ? cn("ring-1 ring-inset", settingsTint.chip, settingsTint.ring) : "text-muted-foreground hover:text-foreground")}
              onClick={() => setSettingsOpen(true)}
              aria-expanded={settingsOpen}
              aria-haspopup="dialog"
              aria-label="Block settings: schedule, athlete roadmap, warm-ups"
              title="Block settings"
              data-block-settings-open
            >
              <Settings2 className={cn("h-[18px] w-[18px] shrink-0", settingsTint.text)} aria-hidden />
              <span className="hidden text-xs font-medium xl:inline">Settings</span>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon" variant="ghost" className="h-10 w-10" aria-label="Block options">
                  <MoreHorizontal className="h-5 w-5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onSelect={() => openSettings("schedule")}>
                  <CalendarRange className="mr-2 h-4 w-4" /> Schedule
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openSettings("roadmap")}>
                  <Milestone className="mr-2 h-4 w-4" /> Athlete roadmap
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openSettings("warmups")}>
                  <Flame className="mr-2 h-4 w-4" /> Warm-ups
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <ClientNameLink clientId={clientId}><UserIcon className="mr-2 h-4 w-4" /> {clientName}'s profile</ClientNameLink>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <ClientNameLink clientId={clientId} tab="messages"><MessageSquare className="mr-2 h-4 w-4" /> Messages</ClientNameLink>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setTypeOpen(true)} data-block-type-menu>
                  <Layers3 className="mr-2 h-4 w-4" /> Block type{resolvedType?.type ? `: ${resolvedType.type.name}` : ""}
                </DropdownMenuItem>
                {/* how this block is landing: volume against what's written, by week, muscle and day */}
                <DropdownMenuItem asChild>
                  <Link
                    to="/admin/client-programs/$clientId/analytics"
                    params={{ clientId }}
                    search={{ filter: "exact_block", blockId, view: "training" } as any}
                    data-block-analytics
                  >
                    <BarChart3 className="mr-2 h-4 w-4" /> Training analytics
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    // what's on screen is saved first, so the list and any restore start from it
                    void (dirty ? save() : Promise.resolve()).catch(() => {}).finally(() => setHistoryOpen(true));
                  }}
                  data-program-history-open
                >
                  <History className="mr-2 h-4 w-4" /> Program history
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void saveToLibrary()} data-save-block-as-template>
                  <LayoutTemplate className="mr-2 h-4 w-4" /> Save to my library
                </DropdownMenuItem>
                {!dirty && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => { void save().then(() => toast.success(`Saved to ${clientName}'s Program`)).catch((e: any) => toast.error(e?.message ?? "Couldn't save")); }}>
                      <Save className="mr-2 h-4 w-4" /> Save now
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />

      {leftover && (
        <div className="flex flex-wrap items-start gap-3 rounded-xl border border-amber-500/60 bg-amber-500/5 p-3 text-sm" data-draft-recovery>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-amber-700 dark:text-amber-400">
              Changes from {new Date(leftover.savedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} weren't saved.
            </div>
            <div className="text-xs text-muted-foreground">They're still on this device and the block hasn't changed since. Restore them to save them now, or discard them.</div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => {
                const d = leftover;
                setLeftover(null);
                if (typeof d.value.name === "string") setName(d.value.name);
                setP(d.value.payload);
              }}
            >
              Restore
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { clearLocalDraft(`pl-block:${blockId}:editor`); setLeftover(null); }}>
              Discard
            </Button>
          </div>
        </div>
      )}

      {/* Only what's news: a block that isn't the one running, workouts
          with no date, a calendar out of step. */}
      {(editingNonActive || missingDates > 0 || calendarIssues > 0) && (
        <div className="space-y-1">
          {editingNonActive && (
            <BuilderNotice icon={<Info className="h-3.5 w-3.5" />}>
              This block isn't running yet. {clientName}'s current block is {canonicalActiveBlock!.name}. Editing here is safe.
            </BuilderNotice>
          )}
          {missingDates > 0 && (
            <BuilderNotice tone="warning" icon={<AlertTriangle className="h-3.5 w-3.5" />}>
              {missingDates} workout{missingDates === 1 ? " has" : "s have"} no date, so {clientName.split(" ")[0]} can't see {missingDates === 1 ? "it" : "them"} yet.
            </BuilderNotice>
          )}
          {calendarIssues > 0 && (
            <BuilderNotice tone="warning" icon={<AlertTriangle className="h-3.5 w-3.5" />}>
              {calendarIssues} workout{calendarIssues === 1 ? "'s date doesn't" : "s' dates don't"} match the calendar. Fix is on the day.
            </BuilderNotice>
          )}
        </div>
      )}

      <StructureCanvas
        type="block"
        payload={payload}
        setP={(next: any, opts?: { skipHistory?: boolean }) => {
          // StructureCanvas calls setP with whole payload object — keep our wrapper signature.
          setP(next, opts);
        }}
        exercises={exercises as any[]}
        appendRowToFirstDay={appendRowToFirstDay}
        undo={undo}
        redo={redo}
        canUndo={canUndo}
        canRedo={canRedo}
        clientId={clientId}
        blockId={blockId}
        dayScheduleStatus={dayStatusMap}
        onFixCalendarIssue={fixCalendarIssue}
        toolbarTarget={toolbarEl}
        singleBlock
        programStyle={athleteQ.data?.style ?? null}
        athlete={athleteQ.data ?? null}
        blockTypeOverride={blockType}
        needsDates={tree.block.client_visible !== false && !!tree.block.start_date}
        onAskCleo={(text) => cleoDock.ask(text)}
        onFixGap={fixGap}
        programOverview={overview}
        statusLeading={<BlockTypeChip resolved={resolvedType} onClick={() => setTypeOpen(true)} />}
        navLeading={
          <BlockSwitcher
            variant="pills"
            allowAdd
            manage
            onCurrentRenamed={(n) => {
              // renamed from its ⋯ menu: the editor's name follows, so a later save never writes the old one back
              setName(n);
              if (originalTreeRef.current) originalTreeRef.current = { ...originalTreeRef.current, block: { ...originalTreeRef.current.block, name: n } };
            }}
            clientId={clientId}
            currentBlockId={blockId}
            statusMap={blockStatusMap}
            resolvedTypes={new Map(overview.blocks.map((b) => [b.id, b.resolved]))}
            hasUnsavedChanges={dirty}
            currentBlockName={blockLabel}
            onBeforeNavigate={save}
            onDiscardUnsaved={() => {
              // Rehydrate from the last-loaded server snapshot so unsaved
              // local edits are dropped without touching the database. The
              // hydration effect will re-run for the new blockId on navigate.
              if (originalTreeRef.current) {
                setPayload(treeToPayload(originalTreeRef.current));
                setName(originalTreeRef.current.block?.name ?? "");
              }
              setDirty(false);
            }}
          />
        }
      />
      {typeOpen && (
        <BlockTypeSheet
          open={typeOpen}
          onOpenChange={setTypeOpen}
          title={`${blockLabel}: block type`}
          value={blockType}
          inferredKey={inferBlockType({ name: blockLabel, training_focus: tree.block.training_focus, evidence: typeEvidence })}
          onSave={async (type, meta) => {
            await setClientBlockType(blockId, type, meta);
            setTypeLocal({ type, meta });
            qc.invalidateQueries({ queryKey: ["pl-blocks", clientIdFromTree] });
            qc.invalidateQueries({ queryKey: ["pl-block-tree", blockId] });
            toast.success(type ? "Block type saved" : "Block type cleared");
          }}
        />
      )}
      {clientId && (
        <ProgramHistorySheet
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          clientId={clientId}
          title={`${clientName} · ${blockLabel}`}
          onChanged={async () => {
            // a restore changed the saved program: rehydrate the builder from it
            hydratedBlockIdRef.current = null;
            await refetchTree();
            qc.invalidateQueries({ queryKey: ["pl-blocks", clientIdFromTree] });
            qc.invalidateQueries({ queryKey: ["pl-block-summary", blockId] });
            qc.invalidateQueries({ queryKey: ["client-assigned-programs"] });
            qc.invalidateQueries({ queryKey: ["block-schedule-instances", blockId] });
            invalidateScheduleQueries(qc, { clientId: clientIdFromTree, blockId });
          }}
        />
      )}
      {clientId && (
        <CleoDock
          dock={cleoDock}
          target={{ kind: "client", clientId, focusBlockId: blockId }}
          title={`${clientName} · ${blockLabel}`}
          // the AI reads what's saved: save what's on screen before every message
          beforeSend={async () => { if (dirty) await save(); }}
          onApplied={async () => {
            // rehydrate the builder from the program as it is now
            hydratedBlockIdRef.current = null;
            await refetchTree();
            qc.invalidateQueries({ queryKey: ["pl-block-summary", blockId] });
            qc.invalidateQueries({ queryKey: ["client-assigned-programs"] });
            qc.invalidateQueries({ queryKey: ["block-schedule-instances", blockId] });
            invalidateScheduleQueries(qc, { clientId: clientIdFromTree, blockId });
          }}
        />
      )}

      {/* The block's settings (Schedule · Athlete roadmap · Warm-ups) live in one sheet off the
          workout editor, opened from the header (block-settings-sheet.tsx). */}
      <BlockSettingsSheet
        blockId={blockId}
        blockName={blockLabel}
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        tab={settingsTab}
        onTab={setSettingsTab}
      />
    </div>
  );
}