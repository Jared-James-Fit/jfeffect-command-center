import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ClipboardPaste, Plus, Search, Loader2 } from "lucide-react";
import type { WorkoutImportRow } from "@/components/workout-day/paste-workout";
import { supabase } from "@/integrations/supabase/client";
import { useExerciseSearch, recentBoost, resultsNote } from "@/hooks/use-exercise-search";
import { DescribedMatches } from "@/components/exercise-search/described-matches";
import { HighlightedExerciseName } from "@/components/exercise-search-highlight";
import { useExerciseAliasIndex } from "@/hooks/use-exercise-alias-index";
import { sameMuscleGroup, topMuscleGroups } from "@/lib/athlete-program-draft";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useIsCoarsePointer, useVisualViewportBox } from "@/hooks/use-touch-viewport";
import { useAuth } from "@/lib/auth";
import { exerciseScope, pickableExercises } from "@/lib/exercise-ownership";
import { normalizeText } from "@/lib/exercise-search";
import { QuickAddExerciseDialog } from "@/components/quick-add-exercise-dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

export type ExerciseLite = {
  id: string;
  name: string;
  muscle_group: string | null;
  equipment: string | null;
  category: string | null;
  /** Search reads these too (a muscle, a movement); optional for older cached copies. */
  primary_movement_pattern?: string | null;
  muscle_groups?: string[] | null;
  exercise_family?: string | null;
  owner_user_id?: string | null;
};

const LIBRARY_PAGE = 1000;

/**
 * The unarchived library, light (one shared cache for every picker that adds
 * an exercise), read whole page by page: one request capped at 2,000 rows
 * could silently drop the end of the alphabet as the library grows past it.
 */
const LIBRARY_KEY = ["workout-add-exercise-library"] as const;
const LIBRARY_STALE_MS = 10 * 60_000;

async function readExerciseLibraryLite(): Promise<ExerciseLite[]> {
  const all: ExerciseLite[] = [];
  for (let from = 0; from < 20 * LIBRARY_PAGE; from += LIBRARY_PAGE) {
    const { data, error } = await supabase
      .from("exercises")
      .select("id,name,muscle_group,equipment,category,primary_movement_pattern,muscle_groups,exercise_family,owner_user_id")
      .eq("archived", false)
      .order("name")
      .order("id")
      .range(from, from + LIBRARY_PAGE - 1);
    if (error) throw error;
    all.push(...((data ?? []) as ExerciseLite[]));
    if (!data || data.length < LIBRARY_PAGE) break;
  }
  return all;
}

export function useExerciseLibraryLite(enabled: boolean) {
  return useQuery({
    queryKey: LIBRARY_KEY,
    enabled,
    staleTime: LIBRARY_STALE_MS,
    queryFn: readExerciseLibraryLite,
  });
}

/**
 * Read the library ahead (once fresh, a no-op), so the picker opens straight
 * onto the list: no spinner, no list jumping in under a keyboard on first open.
 */
export function prefetchExerciseLibraryLite(qc: QueryClient) {
  return qc.prefetchQuery({ queryKey: LIBRARY_KEY, queryFn: readExerciseLibraryLite, staleTime: LIBRARY_STALE_MS });
}

/**
 * The exercises this athlete logged most recently, newest first (their own
 * sets, so RLS keeps it to them): what they're most likely to add.
 */
function recentQuery(clientId: string | null | undefined) {
  return {
    queryKey: ["workout-add-recent", clientId ?? null] as const,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("pl_row_results")
        .select("completed_at, pl_exercise_rows!inner(exercise_id)")
        .eq("client_id", clientId)
        .not("completed_at", "is", null)
        .order("completed_at", { ascending: false })
        .limit(400);
      if (error) throw error;
      return recentExerciseIds(data ?? []);
    },
  };
}

function useRecentExerciseIds(clientId: string | null | undefined, enabled: boolean) {
  return useQuery({ ...recentQuery(clientId), enabled: enabled && !!clientId });
}

/** One read ahead per page load, once the screen is idle (every picker on the page shares it). */
let warmedAhead = false;

/** Distinct exercise ids in the order they were last logged (at most `n`). */
export function recentExerciseIds(rows: readonly { pl_exercise_rows?: { exercise_id?: string | null } | null }[], n = 15): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const id = r.pl_exercise_rows?.exercise_id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= n) break;
  }
  return out;
}

const RECENT = "Recent";
/** Source chips: your own exercises, and (for a client) the ones your coach made. */
const MINE = "My exercises";
const COACH = "Coach exercises";
/** The tag a row shows; the global library needs none. */
const SCOPE_TAG = { global: null, mine: "Mine", coach: "Coach" } as const;
/** Search results shown: enough to choose from, few enough that the best aren't buried. */
const SEARCH_SHOWN = 25;

// read only when someone pastes a workout: the parser stays out of the logger's first load
const PasteWorkoutSheet = lazyWithRetry(() => import("@/components/workout-day/paste-workout").then((m) => ({ default: m.PasteWorkoutSheet })));

export function WorkoutAddExercise({
  onAdd,
  disabled = false,
  subtle = false,
  className,
  description = "Add it here without leaving the workout.",
  clientId = null,
  onImport,
}: {
  onAdd: (exercise: ExerciseLite) => Promise<void>;
  /** Several at once from a pasted or uploaded workout (Paste in the sheet's header); absent, no Paste. */
  onImport?: (rows: WorkoutImportRow[]) => Promise<void>;
  disabled?: boolean;
  subtle?: boolean;
  className?: string;
  /** What the sheet is for, read out by screen readers (not shown). */
  description?: string;
  /** Whose recent exercises to offer first (the athlete's own). */
  clientId?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [addingId, setAddingId] = useState<string | null>(null);
  const [group, setGroup] = useState<string | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const { user, role } = useAuth();
  const me = user?.id ?? null;
  const staff = role === "admin" || role === "coach";
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  // A phone never gets the keyboard thrown up mid-slide (iOS pans the page to the box and the
  // sheet lands half off screen): it opens still, and the first tap on the search types.
  const coarse = useIsCoarsePointer();
  // Typing: the sheet is exactly the screen above the keyboard, search box at its top (post-sheet.tsx's way).
  const vv = useVisualViewportBox(open);
  const warm = () => {
    void prefetchExerciseLibraryLite(qc);
    if (clientId) void qc.prefetchQuery(recentQuery(clientId));
  };
  // Read the library ahead once the workout is on screen, so the first open is instant.
  useEffect(() => {
    if (disabled || warmedAhead || typeof window === "undefined") return;
    warmedAhead = true;
    const idle = (window as any).requestIdleCallback as ((cb: () => void, o?: { timeout: number }) => number) | undefined;
    const id = idle ? idle(warm, { timeout: 4000 }) : window.setTimeout(warm, 1500);
    return () => {
      if (!idle) window.clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);
  // A new search starts at the top of its results.
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [search, group]);
  // "squat" / "bench" / "deadlift" are aliases of the competition lifts; shared with the app shell's read.
  useExerciseAliasIndex();
  const typing = search.trim().length >= 2;

  const { data: everything = [], isLoading } = useExerciseLibraryLite(open);
  // The global library, your own and (for a client) your coach's: what a staff login
  // reads of other people's exercises is for resolving ids, not for picking.
  const library = useMemo(() => pickableExercises(everything, me, staff) as ExerciseLite[], [everything, me, staff]);
  const { data: recentIds = [] } = useRecentExerciseIds(clientId, open);

  const recent = useMemo<ExerciseLite[]>(() => {
    const byId = new Map(library.map((e) => [e.id, e]));
    return recentIds.map((id) => byId.get(id)).filter(Boolean) as ExerciseLite[];
  }, [library, recentIds]);
  const groups = useMemo(() => topMuscleGroups(library, 8), [library]);
  const sources = useMemo(() => {
    const has = new Set(library.map((e) => exerciseScope(e, me)));
    return [has.has("mine") && MINE, has.has("coach") && COACH].filter(Boolean) as string[];
  }, [library, me]);
  // Opens on what they've done lately; a muscle chip or a search takes over.
  const chip = group ?? (recent.length ? RECENT : null);
  const pool = useMemo(
    () =>
      chip === MINE || chip === COACH
        ? library.filter((e) => exerciseScope(e, me) === (chip === MINE ? "mine" : "coach"))
        : chip && chip !== RECENT
          ? library.filter((e) => sameMuscleGroup(e.muscle_group, chip))
          : library,
    [library, chip, me],
  );
  // what they've logged lately ranks first among equally good matches
  const boost = useMemo(() => recentBoost(recentIds), [recentIds]);
  // Typing searches the whole library: a chip only filters while browsing.
  const { local, described, describeState } = useExerciseSearch(library, search, { limit: SEARCH_SHOWN, boost });
  const terms = local?.highlightTerms ?? [];

  const results = useMemo<ExerciseLite[]>(() => {
    if (local) {
      const shown = new Set(described.map((d) => d.exercise.id));
      return local.results.map((r) => r.exercise).filter((e) => !shown.has(e.id));
    }
    if (chip === RECENT) return recent;
    return pool.slice(0, 40);
  }, [local, described, chip, recent, pool]);

  const note = resultsNote(local, described.length);

  // One row for a search result and an AI suggestion alike (the hint says how sure it is).
  const row = (ex: ExerciseLite, hint?: string) => (
    <button
      type="button"
      disabled={addingId != null}
      onClick={() => void add(ex)}
      aria-label={`Add ${ex.name}`}
      data-add-row
      className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2.5 text-left transition-colors active:bg-muted/60"
    >
      <span className="min-w-0">
        <HighlightedExerciseName text={ex.name} terms={terms} className="block truncate text-sm font-semibold" />
        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
          {[SCOPE_TAG[exerciseScope(ex, me)], hint, ex.muscle_group, ex.equipment].filter(Boolean).join(" · ") || "Exercise"}
        </span>
      </span>
      {addingId === ex.id ? (
        <span className="shrink-0 text-xs font-semibold text-muted-foreground">Adding…</span>
      ) : (
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-secondary text-foreground" aria-hidden>
          <Plus className="h-4 w-4" />
        </span>
      )}
    </button>
  );

  const add = async (ex: ExerciseLite) => {
    setAddingId(ex.id);
    try {
      await onAdd(ex);
      setOpen(false);
      setSearch("");
      setGroup(null);
    } catch {
      // The workout reports the error. Leave the picker open for a retry.
    } finally {
      setAddingId(null);
    }
  };

  const chips = [...(recent.length ? [RECENT] : []), ...sources, ...groups];
  // Nothing goes by this exact name: offer to make it, without leaving the workout.
  const query = search.trim();
  const canCreate = typing && !isLoading && !library.some((e) => normalizeText(e.name) === normalizeText(query));
  // Enter adds whatever is first on screen.
  const topRow = typing ? (described[0]?.exercise ?? results[0]) : undefined;

  return (
    <>
      {subtle ? (
        <div className={cn("flex items-center gap-2 py-1", className)}>
          <span className="h-px flex-1 bg-border/45" aria-hidden />
          <button
            type="button"
            disabled={disabled}
            onPointerDown={warm}
            onClick={() => setOpen(true)}
            className="group grid h-7 w-7 shrink-0 place-items-center rounded-full border border-border/70 bg-background text-muted-foreground shadow-sm transition hover:border-foreground/40 hover:text-foreground active:scale-95 disabled:pointer-events-none disabled:opacity-40"
            aria-label="Add exercise here"
            title="Add exercise here"
          >
            <Plus className="h-3.5 w-3.5 transition-transform group-hover:scale-110" />
          </button>
          <span className="h-px flex-1 bg-border/45" aria-hidden />
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          className={cn("h-10 w-full rounded-xl border-dashed font-semibold text-foreground", className)}
          disabled={disabled}
          onPointerDown={warm}
          onClick={() => setOpen(true)}
        >
          <Plus className="mr-2 h-4 w-4" /> Add exercise
        </Button>
      )}

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          hideCloseButton
          swipeToClose={!vv?.keyboard}
          className="flex flex-col gap-0 overflow-hidden rounded-t-[24px] p-0 pb-0 data-[state=closed]:duration-150 data-[state=open]:duration-200 sm:mx-auto sm:max-w-[560px]"
          // One fixed size (the list never resizes the sheet as results change); while typing,
          // exactly the visible screen above the keyboard, so the search box can't slide off the top.
          style={
            vv?.keyboard
              ? { top: vv.top + 8, height: vv.height - 8, bottom: "auto", maxHeight: "none" }
              : { height: "min(86dvh, 760px)" }
          }
          data-add-exercise-sheet
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            if (!coarse) inputRef.current?.focus({ preventScroll: true });
          }}
        >
          <div aria-hidden className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/30" />
          <SheetHeader className="shrink-0 border-b border-border px-4 pb-3 pt-2 text-left">
            <div className="flex items-center justify-between gap-2">
              <SheetTitle>Add exercise</SheetTitle>
              {onImport && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setPasting(true);
                  }}
                  className="-mr-2 inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-muted-foreground hover:bg-secondary hover:text-foreground"
                  data-paste-workout-open
                >
                  <ClipboardPaste className="h-4 w-4" aria-hidden /> Paste a workout
                </button>
              )}
            </div>
            <SheetDescription className="sr-only">{description}</SheetDescription>
            <div className="relative mt-2">
              <Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted-foreground" />
              <Input
                ref={inputRef}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  if (topRow && addingId == null) void add(topRow);
                }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search or describe an exercise…"
                aria-label="Search exercises"
                type="search"
                enterKeyHint="search"
                className="h-11 rounded-xl pl-9 text-base"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </div>
            {!typing && chips.length > 1 && (
              <div className="-mx-4 mt-2 flex gap-1.5 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none]" role="group" aria-label="Filter exercises" data-add-chips>
                {chips.map((c) => {
                  const on = chip === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setGroup(c === RECENT || on ? null : c)}
                      className={cn(
                        "h-9 shrink-0 rounded-full border px-3 text-xs font-semibold transition-colors",
                        on ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground",
                      )}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
            )}
          </SheetHeader>
          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-1">
            {isLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading exercises…
              </div>
            ) : (
              <div className="divide-y divide-border/60">
                <DescribedMatches
                  state={describeState}
                  matches={described}
                  renderRow={(m, hint) => row(m.exercise, hint)}
                  className="pb-1"
                />
                {note && results.length > 0 && <p className="py-2 text-[12px] text-muted-foreground">{note}</p>}
                {results.length === 0 && described.length === 0 && describeState !== "loading" && !canCreate && (
                  <p className="py-6 text-center text-sm text-muted-foreground">No exercises match.</p>
                )}
                {results.map((ex) => (
                  <div key={ex.id}>{row(ex)}</div>
                ))}
                {canCreate && (
                  <button
                    type="button"
                    disabled={addingId != null}
                    onClick={() => setCreating(query)}
                    data-create-exercise
                    className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2.5 text-left transition-colors active:bg-muted/60"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold">Create “{query}”</span>
                      <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                        {role === "admin" ? "Adds it to the library" : "Saved to My exercises"}
                      </span>
                    </span>
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-dashed border-border text-foreground" aria-hidden>
                      <Plus className="h-4 w-4" />
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>
      {onImport && pasting && (
        <Suspense fallback={null}>
          <PasteWorkoutSheet open={pasting} onOpenChange={setPasting} onAdd={onImport} />
        </Suspense>
      )}
      <QuickAddExerciseDialog
        open={creating != null}
        onOpenChange={(o) => { if (!o) setCreating(null); }}
        defaultName={creating ?? undefined}
        onCreated={(id, name) => {
          setCreating(null);
          void add(everything.find((e) => e.id === id) ?? { id, name, muscle_group: null, equipment: null, category: null, owner_user_id: me });
        }}
      />
    </>
  );
}
