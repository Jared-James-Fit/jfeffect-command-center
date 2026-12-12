/**
 * Paste a workout (Smart Import, Dec 12 2026): text from a notes app, a coach's
 * message or an AI, or a spreadsheet, CSV, Word file or text file, read on the
 * phone by the program importer's parser (no AI, no credits). Each exercise is
 * matched to the library (shorthand like "RDL" or "DB bench" included) and
 * keeps the numbers it was written with. Paste → check → Add: one sheet. A
 * name the library doesn't have is picked from its likeliest matches or made
 * a new exercise of their own; anything can be skipped. Nothing the workout
 * already has is changed: the exercises go in after it.
 */
import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ClipboardPaste, FileUp, Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { pickableExercises } from "@/lib/exercise-ownership";
import { QuickAddExerciseDialog } from "@/components/quick-add-exercise-dialog";
import { useExerciseLibraryLite, type ExerciseLite } from "@/components/workout-day/workout-add-exercise";
import { matchExerciseNames, nameKey } from "@/lib/program-import/match";
import { pastedDays, rowMissing, rowSummary, toWorkoutRow, type PastedDay } from "@/lib/program-import/workout-import";
import type { ImportedExercise, SourceDoc, WeightUnit } from "@/lib/program-import/types";

export type WorkoutImportRow = ReturnType<typeof toWorkoutRow>;

type Item = {
  src: ImportedExercise;
  pick: ExerciseLite | null;
  options: ExerciseLite[];
  sets: number | null;
  reps: string | null;
  skip: boolean;
};

function useAliases(enabled: boolean) {
  // the same query (and cache) the program importer reads
  return useQuery({
    queryKey: ["exercise-aliases"],
    enabled,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("exercise_aliases").select("alias_key, alias_name, exercise_id, source").order("alias_name");
      if (error) throw error;
      return (data ?? []) as Array<{ exercise_id: string; alias_name: string }>;
    },
  });
}

export function PasteWorkoutSheet({
  open,
  onOpenChange,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Adds the checked rows to the workout; a throw keeps the sheet open with the rows. */
  onAdd: (rows: WorkoutImportRow[]) => Promise<void>;
}) {
  const { user, role } = useAuth();
  const me = user?.id ?? null;
  const staff = role === "admin" || role === "coach";
  const { data: everything = [], isLoading } = useExerciseLibraryLite(open);
  const library = useMemo(() => pickableExercises(everything, me, staff) as ExerciseLite[], [everything, me, staff]);
  const aliases = useAliases(open);

  const [text, setText] = useState("");
  const [read, setRead] = useState<{ days: PastedDay[]; unit: WeightUnit | null } | null>(null);
  const [dayIndex, setDayIndex] = useState(0);
  const [items, setItems] = useState<Item[]>([]);
  const [creating, setCreating] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setText("");
    setRead(null);
    setItems([]);
    setDayIndex(0);
  };
  const close = (o: boolean) => {
    if (adding) return;
    onOpenChange(o);
    if (!o) reset();
  };

  const itemsFor = (day: PastedDay): Item[] => {
    const matches = matchExerciseNames(library, day.exercises.map((e) => e.name), aliases.data ?? []);
    return day.exercises.map((e) => {
      const m = matches.get(nameKey(e.name));
      return { src: e, pick: m?.exercise ?? null, options: (m?.options ?? []).slice(0, 2), sets: e.sets, reps: e.reps, skip: false };
    });
  };

  const readDoc = (doc: SourceDoc) => {
    const r = pastedDays(doc);
    if (!r.days.length) {
      toast.error("No exercises found in it. Try one exercise a line, like “Squat 3x5 @ 225”.");
      return;
    }
    setRead(r);
    setDayIndex(0);
    setItems(itemsFor(r.days[0]));
  };

  const pickFile = async (f: File) => {
    try {
      const { fileKind, readLocalFile } = await import("@/lib/program-import/extract");
      const kind = fileKind(f.name, f.type);
      if (kind !== "csv" && kind !== "xlsx" && kind !== "docx" && kind !== "text") {
        toast.error(kind === "pdf" || kind === "image" ? "For a PDF or a photo, use Import a program. Here, paste the text or pick a spreadsheet, CSV, Word or text file." : "That kind of file can't be read here.");
        return;
      }
      readDoc(readLocalFile(f.name, kind, new Uint8Array(await f.arrayBuffer())));
    } catch (e: any) {
      toast.error(e?.message || "That file couldn't be read.");
    }
  };

  const chooseDay = (i: number) => {
    if (!read) return;
    setDayIndex(i);
    setItems(itemsFor(read.days[i]));
  };
  const patch = (i: number, p: Partial<Item>) => setItems((list) => list.map((it, j) => (j === i ? { ...it, ...p } : it)));

  const live = items.filter((it) => !it.skip);
  const blocked = live.filter((it) => rowMissing({ exerciseId: it.pick?.id ?? null, sets: it.sets, reps: it.reps })).length;

  const add = async () => {
    if (!live.length || blocked) return;
    setAdding(true);
    try {
      await onAdd(live.map((it) => toWorkoutRow(it.src, { exerciseId: it.pick!.id, sets: it.sets!, reps: it.reps! }, read?.unit ?? null)));
      onOpenChange(false);
      reset();
    } catch {
      /* the logger said what went wrong; the rows stay here */
    } finally {
      setAdding(false);
    }
  };

  const ready = !isLoading && (aliases.isSuccess || aliases.isError);

  return (
    <>
      <Sheet open={open} onOpenChange={close}>
        <SheetContent
          side="bottom"
          hideCloseButton
          swipeToClose
          className="flex max-h-[90dvh] flex-col gap-0 rounded-t-[24px] p-0 sm:mx-auto sm:max-w-lg"
          data-paste-workout
        >
          <div aria-hidden className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/30" />
          <SheetHeader className="shrink-0 px-4 pb-2 pt-2 text-left">
            <SheetTitle>{read ? "Check it" : "Paste a workout"}</SheetTitle>
            <SheetDescription className="text-[13px]">
              {read ? "Matched to the library with the numbers as written. Fix or skip anything, then add it." : "From notes, a message, a spreadsheet or an AI. One exercise a line works best."}
            </SheetDescription>
          </SheetHeader>

          {!read ? (
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-[max(env(safe-area-inset-bottom),16px)]">
              <Textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={"Back Squat 3x5 @ 225\nBench Press 4x8 RPE 8\nRDL 3x10"}
                className="min-h-[180px] text-base"
                aria-label="Your workout"
                data-paste-text
              />
              <div className="flex gap-2">
                <Button
                  className="h-12 flex-1"
                  disabled={!text.trim() || !ready}
                  onClick={() => readDoc({ kind: "text", name: "", text })}
                  data-paste-read
                >
                  {ready ? <ClipboardPaste className="mr-2 h-4 w-4" /> : <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Read it
                </Button>
                <Button variant="outline" className="h-12" disabled={!ready} onClick={() => fileRef.current?.click()}>
                  <FileUp className="mr-2 h-4 w-4" /> File
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  className="hidden"
                  accept=".csv,.tsv,.xlsx,.xlsm,.docx,.txt,.md,text/plain,text/csv"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void pickFile(f);
                  }}
                />
              </div>
            </div>
          ) : (
            <>
              {read.days.length > 1 && (
                <div className="-mb-1 flex shrink-0 gap-1.5 overflow-x-auto px-4 pb-2 [scrollbar-width:none]" role="group" aria-label="Which day">
                  {read.days.map((d, i) => (
                    <button
                      key={i}
                      type="button"
                      aria-pressed={i === dayIndex}
                      onClick={() => chooseDay(i)}
                      className={cn(
                        "h-9 shrink-0 rounded-full border px-3 text-xs font-semibold",
                        i === dayIndex ? "border-foreground bg-foreground text-background" : "border-border bg-background",
                      )}
                    >
                      {d.title}
                    </button>
                  ))}
                </div>
              )}
              <ul className="min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto px-4" data-paste-rows>
                {items.map((it, i) => {
                  const missing = rowMissing({ exerciseId: it.pick?.id ?? null, sets: it.sets, reps: it.reps });
                  const summary = rowSummary({ ...it.src, sets: it.sets, reps: it.reps }, read.unit);
                  return (
                    <li key={i} className={cn("py-2.5", it.skip && "opacity-45")} data-paste-row>
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[15px] font-semibold">{it.pick?.name ?? it.src.name}</div>
                          <div className="truncate text-[12px] text-muted-foreground">
                            {it.pick && nameKey(it.pick.name) !== nameKey(it.src.name) ? `“${it.src.name}” · ` : ""}
                            {summary || "No sets or reps written"}
                          </div>
                        </div>
                        {!it.skip && !missing && <Check className="mt-1 h-4 w-4 shrink-0 text-success" aria-label="Ready" />}
                        <button
                          type="button"
                          onClick={() => patch(i, { skip: !it.skip })}
                          className="h-8 shrink-0 rounded-lg px-2 text-[12px] font-medium text-muted-foreground hover:bg-secondary"
                          aria-label={it.skip ? `Add ${it.src.name} back` : `Skip ${it.src.name}`}
                        >
                          {it.skip ? "Undo" : <X className="h-4 w-4" />}
                        </button>
                      </div>
                      {!it.skip && missing === "exercise" && (
                        <div className="mt-2 flex flex-wrap gap-1.5" data-paste-unmatched>
                          {it.options.map((o) => (
                            <button
                              key={o.id}
                              type="button"
                              onClick={() => patch(i, { pick: o })}
                              className="inline-flex h-9 max-w-full items-center truncate rounded-full border border-border bg-background px-3 text-[13px] font-medium hover:bg-secondary"
                            >
                              {o.name}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() => setCreating(i)}
                            className="inline-flex h-9 items-center gap-1 rounded-full px-3 text-[13px] font-semibold hover:bg-secondary"
                            data-paste-create
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden /> New exercise
                          </button>
                        </div>
                      )}
                      {!it.skip && it.pick && missing === "numbers" && (
                        <div className="mt-2 flex items-center gap-2 text-[13px]" data-paste-numbers>
                          <Input
                            inputMode="numeric"
                            aria-label="Sets"
                            placeholder="Sets"
                            value={it.sets ?? ""}
                            onChange={(e) => patch(i, { sets: e.target.value ? Math.max(0, Math.min(20, Number(e.target.value.replace(/\D/g, "")) || 0)) || null : null })}
                            className="h-9 w-20 text-base"
                          />
                          <span className="text-muted-foreground">×</span>
                          <Input
                            aria-label="Reps"
                            placeholder="Reps"
                            value={it.reps ?? ""}
                            onChange={(e) => patch(i, { reps: e.target.value.slice(0, 30) || null })}
                            className="h-9 w-24 text-base"
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              <div className="shrink-0 space-y-2 border-t border-border px-4 pb-[max(env(safe-area-inset-bottom),16px)] pt-3">
                {blocked > 0 && (
                  <p className="text-center text-[12.5px] text-muted-foreground">
                    {blocked} {blocked === 1 ? "needs" : "need"} an exercise or its sets and reps, or skip {blocked === 1 ? "it" : "them"}.
                  </p>
                )}
                <div className="flex gap-2">
                  <Button variant="secondary" className="h-12" disabled={adding} onClick={reset}>
                    Back
                  </Button>
                  <Button className="h-12 flex-1" disabled={!live.length || blocked > 0 || adding} onClick={() => void add()} data-paste-add>
                    {adding && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Add {live.length} {live.length === 1 ? "exercise" : "exercises"}
                  </Button>
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
      <QuickAddExerciseDialog
        open={creating != null}
        onOpenChange={(o) => !o && setCreating(null)}
        defaultName={creating != null ? items[creating]?.src.name : undefined}
        onCreated={(id, name) => {
          if (creating != null) patch(creating, { pick: { id, name, muscle_group: null, equipment: null, category: null } });
          setCreating(null);
        }}
      />
    </>
  );
}
