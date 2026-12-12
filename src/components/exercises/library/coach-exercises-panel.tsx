import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ArrowUpToLine, Plus, Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { searchExercises } from "@/lib/exercise-search";
import type { ExerciseUsage } from "@/lib/exercise-library";
import { groupCoachExercises, usageLine } from "@/lib/coach-exercises";

/**
 * Exercises coaches made for themselves (owner_user_id set), apart from the
 * global library. The admin sees every coach's, grouped by coach, and is the
 * only one who can move one into the global library. A coach sees their own
 * ("My exercises"): add, archive, restore. Their assigned clients find them in
 * the logger without any syncing.
 */
export function CoachExercisesPanel({
  exercises, mode, userId, busyId, onAdd, onArchive, onPromote,
}: {
  exercises: any[];
  mode: "admin" | "coach";
  userId: string | null;
  busyId: string | null;
  onAdd: () => void;
  onArchive: (e: any, archived: boolean) => void;
  onPromote: (e: any) => void;
}) {
  const [q, setQ] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const { data: coaches = [] } = useQuery({
    queryKey: ["coach-exercise-owners"],
    enabled: mode === "admin",
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("coaches").select("user_id, full_name, first_name").not("user_id", "is", null);
      if (error) throw error;
      return (data ?? []) as { user_id: string; full_name: string; first_name: string | null }[];
    },
  });
  const { data: usageRows = [] } = useQuery({
    queryKey: ["exercise-usage"],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("exercise_library_usage");
      if (error) throw error;
      return (data ?? []) as ExerciseUsage[];
    },
  });
  const usage = useMemo(() => new Map(usageRows.map((u) => [u.exercise_id, u])), [usageRows]);

  const owned = useMemo(
    () => exercises.filter((e) => e.owner_user_id && (mode === "admin" || e.owner_user_id === userId)),
    [exercises, mode, userId],
  );
  const inScope = owned.filter((e) => !!e.archived === showArchived);
  const shown = q.trim() ? searchExercises(inScope, q, { limit: 500 }).results.map((r) => r.exercise) : inScope;
  const groups = groupCoachExercises(shown, coaches, userId);
  const archivedCount = owned.filter((e) => e.archived).length;

  return (
    <div className="space-y-3 px-3 pb-6 sm:px-6 md:px-8" data-coach-exercises={mode}>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={mode === "admin" ? "Search coach exercises" : "Search my exercises"} className="h-11 pl-9 text-base" aria-label="Search" />
        </div>
        {mode === "coach" && (
          <Button className="h-11 shrink-0" onClick={onAdd}><Plus className="mr-1 h-4 w-4" /> New</Button>
        )}
      </div>
      <p className="text-[12px] text-muted-foreground">
        {mode === "admin"
          ? "Exercises coaches made for themselves and their clients. They never join the global library unless you move them there."
          : "Only you and your clients see these. Your clients find them in their workouts automatically."}
      </p>
      {archivedCount > 0 && (
        <button type="button" className="text-[12px] font-medium text-muted-foreground underline-offset-2 hover:underline" onClick={() => setShowArchived((v) => !v)}>
          {showArchived ? "Show current" : `Show archived (${archivedCount})`}
        </button>
      )}

      {groups.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground" data-coach-exercises-empty>
          {q.trim() ? "No exercises match." : mode === "admin" ? "No coach has added their own exercise yet." : "No exercises of your own yet. Anything you add in the builder lands here."}
        </div>
      ) : groups.map((g) => (
        <section key={g.ownerId} data-coach-exercise-group={g.ownerId}>
          {mode === "admin" && (
            <h2 className="mb-1.5 flex items-baseline gap-2 px-1 text-[15px] font-semibold">
              {g.label}<span className="text-[13px] font-normal text-muted-foreground tabular-nums">{g.items.length}</span>
            </h2>
          )}
          <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
            {g.items.map((e: any) => (
              <li key={e.id} className="flex items-center gap-2 py-2.5 pl-3.5 pr-1.5" data-coach-exercise={e.id}>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium">{e.name}</div>
                  <div className="truncate text-[12px] text-muted-foreground">
                    {[e.primary_muscle_group ?? e.muscle_group, e.equipment, usageLine(usage.get(e.id))].filter(Boolean).join(" · ")}
                  </div>
                </div>
                {mode === "admin" && !e.archived && (
                  <Button size="sm" variant="outline" className="h-9 shrink-0" disabled={busyId === e.id} onClick={() => onPromote(e)} data-promote-exercise>
                    <ArrowUpToLine className="mr-1 h-3.5 w-3.5" /> Move to global
                  </Button>
                )}
                <Button
                  size="icon" variant="ghost" className="h-9 w-9 shrink-0" disabled={busyId === e.id}
                  aria-label={e.archived ? `Restore ${e.name}` : `Archive ${e.name}`}
                  onClick={() => onArchive(e, !e.archived)}
                >
                  {e.archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
