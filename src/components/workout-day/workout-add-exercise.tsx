import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useExerciseSearch, recentBoost, resultsNote } from "@/hooks/use-exercise-search";
import { DescribedMatches } from "@/components/exercise-search/described-matches";
import { HighlightedExerciseName } from "@/components/exercise-search-highlight";
import { useExerciseAliasIndex } from "@/hooks/use-exercise-alias-index";
import { sameMuscleGroup, topMuscleGroups } from "@/lib/athlete-program-draft";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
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
};

const LIBRARY_PAGE = 1000;

/**
 * The unarchived library, light (one shared cache for every picker that adds
 * an exercise), read whole page by page: one request capped at 2,000 rows
 * could silently drop the end of the alphabet as the library grows past it.
 */
export function useExerciseLibraryLite(enabled: boolean) {
  return useQuery({
    queryKey: ["workout-add-exercise-library"],
    enabled,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const all: ExerciseLite[] = [];
      for (let from = 0; from < 20 * LIBRARY_PAGE; from += LIBRARY_PAGE) {
        const { data, error } = await supabase
          .from("exercises")
          .select("id,name,muscle_group,equipment,category,primary_movement_pattern,muscle_groups,exercise_family")
          .eq("archived", false)
          .order("name")
          .order("id")
          .range(from, from + LIBRARY_PAGE - 1);
        if (error) throw error;
        all.push(...((data ?? []) as ExerciseLite[]));
        if (!data || data.length < LIBRARY_PAGE) break;
      }
      return all;
    },
  });
}

/**
 * The exercises this athlete logged most recently, newest first (their own
 * sets, so RLS keeps it to them): what they're most likely to add.
 */
function useRecentExerciseIds(clientId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["workout-add-recent", clientId ?? null],
    enabled: enabled && !!clientId,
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
  });
}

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
/** Search results shown: enough to choose from, few enough that the best aren't buried. */
const SEARCH_SHOWN = 25;

export function WorkoutAddExercise({
  onAdd,
  disabled = false,
  subtle = false,
  className,
  description = "Add it here without leaving the workout.",
  clientId = null,
}: {
  onAdd: (exercise: ExerciseLite) => Promise<void>;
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
  const inputRef = useRef<HTMLInputElement>(null);
  // "squat" / "bench" / "deadlift" are aliases of the competition lifts; shared with the app shell's read.
  useExerciseAliasIndex();
  const typing = search.trim().length >= 2;

  const { data: library = [], isLoading } = useExerciseLibraryLite(open);
  const { data: recentIds = [] } = useRecentExerciseIds(clientId, open);

  const recent = useMemo<ExerciseLite[]>(() => {
    const byId = new Map(library.map((e) => [e.id, e]));
    return recentIds.map((id) => byId.get(id)).filter(Boolean) as ExerciseLite[];
  }, [library, recentIds]);
  const groups = useMemo(() => topMuscleGroups(library, 8), [library]);
  // Opens on what they've done lately; a muscle chip or a search takes over.
  const chip = group ?? (recent.length ? RECENT : null);
  const pool = useMemo(
    () => (chip && chip !== RECENT ? library.filter((e) => sameMuscleGroup(e.muscle_group, chip)) : library),
    [library, chip],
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
          {[hint, ex.muscle_group, ex.equipment].filter(Boolean).join(" · ") || "Exercise"}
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

  const chips = [...(recent.length ? [RECENT] : []), ...groups];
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
          onClick={() => setOpen(true)}
        >
          <Plus className="mr-2 h-4 w-4" /> Add exercise
        </Button>
      )}

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          hideCloseButton
          className="flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            inputRef.current?.focus({ preventScroll: true });
          }}
        >
          <SheetHeader className="shrink-0 border-b border-border px-4 py-3 text-left">
            <SheetTitle>Add exercise</SheetTitle>
            <SheetDescription className="sr-only">{description}</SheetDescription>
            <div className="relative mt-2">
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input
                ref={inputRef}
                autoFocus
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  if (topRow && addingId == null) void add(topRow);
                }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search or describe an exercise…"
                aria-label="Search exercises"
                enterKeyHint="search"
                className="h-10 pl-9 text-base"
                autoComplete="off"
                autoCorrect="off"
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
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-1">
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
                {results.length === 0 && described.length === 0 && describeState !== "loading" && (
                  <p className="py-6 text-center text-sm text-muted-foreground">No exercises match.</p>
                )}
                {results.map((ex) => (
                  <div key={ex.id}>{row(ex)}</div>
                ))}
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
