import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { MoreHorizontal, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { deleteExercisePermanently, setExerciseArchived } from "@/lib/exercise-admin.functions";
import { invalidateExerciseLibrary, reconcileExerciseLibraryChange } from "@/lib/exercise-library-cache";
import { EQUIPMENT_OPTIONS, PRIMARY_MUSCLE_GROUPS } from "@/lib/exercise-taxonomy";
import { QuickAddExerciseDialog } from "@/components/quick-add-exercise-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

type CustomExercise = {
  id: string;
  name: string;
  library: string;
  owner_user_id: string;
  archived: boolean | null;
  primary_muscle_group: string | null;
  muscle_group: string | null;
  equipment: string | null;
  cues: string | null;
};

const COLUMNS = "id,name,library,owner_user_id,archived,primary_muscle_group,muscle_group,equipment,cues";
export const MY_EXERCISES_KEY = "my-exercises";
const NONE = "__none__";

/**
 * Your own exercises (and, for a coach, the ones your clients made): create,
 * edit, archive, restore and delete. The App Library itself stays admin-only.
 * Delete never breaks history: an exercise anything uses is hidden instead.
 */
export function MyExercisesPanel({ className }: { className?: string }) {
  const qc = useQueryClient();
  const { user, role } = useAuth();
  const me = user?.id ?? null;
  const coach = role === "coach" || role === "admin";
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<CustomExercise | null>(null);
  const [deleting, setDeleting] = useState<CustomExercise | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const archiveFn = useServerFn(setExerciseArchived);
  const deleteFn = useServerFn(deleteExercisePermanently);

  const { data: rows = [], isLoading } = useQuery({
    queryKey: [MY_EXERCISES_KEY, me],
    enabled: !!me,
    staleTime: 60_000,
    queryFn: async () => {
      // RLS returns your own and (for a coach) your clients'; a deleted one is gone for good.
      const { data, error } = await (supabase as any)
        .from("exercises")
        .select(COLUMNS)
        .neq("library", "app")
        .is("deleted_at", null)
        .order("name")
        .limit(1000);
      if (error) throw error;
      return (data ?? []) as CustomExercise[];
    },
  });

  const q = search.trim().toLowerCase();
  const match = (e: CustomExercise) => !q || e.name.toLowerCase().includes(q);
  const mine = useMemo(() => rows.filter((e) => e.owner_user_id === me && match(e)), [rows, me, q]);
  const clients = useMemo(() => rows.filter((e) => e.owner_user_id !== me && !e.archived && match(e)), [rows, me, q]);
  const active = mine.filter((e) => !e.archived);
  const archived = mine.filter((e) => e.archived);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: [MY_EXERCISES_KEY] });
    void invalidateExerciseLibrary(qc);
  };

  const setArchived = async (e: CustomExercise, next: boolean) => {
    setBusyId(e.id);
    try {
      const updated: any = await archiveFn({ data: { exerciseId: e.id, archived: next } });
      reconcileExerciseLibraryChange(qc, { eventType: "UPDATE", newRow: updated ?? { ...e, archived: next }, oldRow: { id: e.id } });
      toast.success(next ? `Archived ${e.name}` : `Restored ${e.name}`);
      refresh();
    } catch (err: any) {
      toast.error(err?.message ?? "Couldn't update this exercise");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (e: CustomExercise) => {
    setBusyId(e.id);
    try {
      const res: any = await deleteFn({ data: { exerciseId: e.id } });
      reconcileExerciseLibraryChange(qc, { eventType: "DELETE", newRow: null, oldRow: { id: e.id } });
      toast.success(
        res?.outcome === "hidden"
          ? `Removed ${e.name}. Your past workouts and programs keep it.`
          : `Deleted ${e.name}`,
      );
      refresh();
    } catch (err: any) {
      toast.error(err?.message ?? "Couldn't delete this exercise");
    } finally {
      setBusyId(null);
      setDeleting(null);
    }
  };

  const row = (e: CustomExercise, own: boolean) => (
    <li key={e.id} className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className={cn("truncate text-sm font-semibold", e.archived && "text-muted-foreground")}>{e.name}</div>
        <div className="truncate text-[11px] text-muted-foreground">
          {[e.archived && "Archived", e.primary_muscle_group ?? e.muscle_group, e.equipment].filter(Boolean).join(" · ") || "Exercise"}
        </div>
      </div>
      {own ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" disabled={busyId === e.id} aria-label={`Options for ${e.name}`}>
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setEditing(e)}>Edit</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void setArchived(e, !e.archived)}>{e.archived ? "Restore" : "Archive"}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleting(e)}>
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </li>
  );

  return (
    <section className={cn("rounded-2xl border border-border bg-card p-4", className)} data-my-exercises>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-bold">My exercises</h2>
          <p className="text-xs text-muted-foreground">
            {coach ? "Private to you. Your clients can use them in their programs." : "Private to you and your coach."}
          </p>
        </div>
        <Button size="sm" className="shrink-0" onClick={() => setCreating(true)}>
          <Plus className="mr-1 h-4 w-4" /> New
        </Button>
      </div>

      {rows.length > 6 && (
        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" placeholder="Search your exercises" aria-label="Search your exercises" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      )}

      {isLoading ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
      ) : (
        <>
          {active.length ? (
            <ul className="mt-2 divide-y divide-border/60">{active.map((e) => row(e, true))}</ul>
          ) : (
            <p className="py-5 text-center text-sm text-muted-foreground">
              {q ? "None of yours match." : "Nothing here yet. Make one for any movement the App Library doesn't have."}
            </p>
          )}
          {archived.length > 0 && (
            <div className="mt-1">
              <button type="button" className="text-xs font-semibold text-muted-foreground hover:text-foreground" onClick={() => setShowArchived((v) => !v)}>
                {showArchived ? "Hide archived" : `Archived (${archived.length})`}
              </button>
              {showArchived && <ul className="divide-y divide-border/60">{archived.map((e) => row(e, true))}</ul>}
            </div>
          )}
          {coach && clients.length > 0 && (
            <div className="mt-4 border-t border-border pt-3">
              <h3 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Client exercises</h3>
              <p className="text-[11px] text-muted-foreground">Made by your clients. You can program them for that client.</p>
              <ul className="divide-y divide-border/60">{clients.map((e) => row(e, false))}</ul>
            </div>
          )}
        </>
      )}

      <QuickAddExerciseDialog
        open={creating}
        onOpenChange={setCreating}
        defaultName={search.trim() || undefined}
        onCreated={() => refresh()}
      />
      <EditExerciseDialog exercise={editing} onClose={() => setEditing(null)} onSaved={refresh} />
      <AlertDialog open={!!deleting} onOpenChange={(o) => { if (!o) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              It leaves your exercises for good. If a workout or program already uses it, those keep it as it is.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(ev) => {
                ev.preventDefault();
                if (deleting) void remove(deleting);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function EditExerciseDialog({
  exercise,
  onClose,
  onSaved,
}: {
  exercise: CustomExercise | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  return (
    <Dialog open={!!exercise} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit exercise</DialogTitle>
        </DialogHeader>
        {exercise ? <EditExerciseForm key={exercise.id} exercise={exercise} onClose={onClose} onSaved={onSaved} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function EditExerciseForm({
  exercise,
  onClose,
  onSaved,
}: {
  exercise: CustomExercise;
  onClose: () => void;
  onSaved: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(exercise.name);
  const [muscle, setMuscle] = useState(exercise.primary_muscle_group ?? NONE);
  const [equipment, setEquipment] = useState(exercise.equipment ?? NONE);
  const [cues, setCues] = useState(exercise.cues ?? "");
  const [busy, setBusy] = useState(false);

  const save = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    const patch: Record<string, unknown> = {
      name: trimmed,
      equipment: equipment === NONE ? null : equipment,
      cues: cues.trim() || null,
    };
    if (muscle !== NONE) patch.primary_muscle_group = muscle;
    const { data, error } = await (supabase as any).from("exercises").update(patch).eq("id", exercise.id).select("*").maybeSingle();
    setBusy(false);
    if (error) {
      toast.error((error as { code?: string }).code === "23505" ? "You already have an exercise with that name." : error.message);
      return;
    }
    if (!data) {
      toast.error("You can only edit your own exercises.");
      return;
    }
    reconcileExerciseLibraryChange(qc, { eventType: "UPDATE", newRow: data, oldRow: { id: exercise.id } });
    toast.success("Saved");
    onSaved();
    onClose();
  };

  return (
    <form onSubmit={save} className="space-y-3" autoComplete="off">
      <div>
        <Label>Name</Label>
        <Input value={name} onChange={(e) => setName(e.target.value)} required autoCapitalize="words" spellCheck={false} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>Main muscle</Label>
          <Select value={muscle} onValueChange={setMuscle}>
            <SelectTrigger><SelectValue placeholder="Auto" /></SelectTrigger>
            <SelectContent>
              {muscle === NONE && <SelectItem value={NONE}>Auto</SelectItem>}
              {PRIMARY_MUSCLE_GROUPS.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Equipment</Label>
          <Select value={equipment} onValueChange={setEquipment}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>None</SelectItem>
              {EQUIPMENT_OPTIONS.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div>
        <Label>Cues</Label>
        <Textarea value={cues} onChange={(e) => setCues(e.target.value)} rows={3} placeholder="What to focus on (optional)" />
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || !name.trim()}>{busy ? "Saving…" : "Save"}</Button>
      </DialogFooter>
    </form>
  );
}
