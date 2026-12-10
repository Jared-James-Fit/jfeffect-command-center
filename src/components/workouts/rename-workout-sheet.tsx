import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { renameLoggedWorkout } from "@/lib/at-home-backup.functions";
import {
  LOGGED_WORKOUT_NAME_MAX,
  loggedWorkoutOwnName,
  normalizeLoggedWorkoutName,
} from "@/lib/at-home-backup";

/**
 * Name a workout logged off-program (Dec 10 2026). Opened from the logger's
 * title and the day card's menu. Left blank, it's named for what's in it
 * ("Push", "Squat & Bench"), which the field shows as its placeholder.
 */
export function RenameWorkoutSheet({
  open,
  onOpenChange,
  clientId,
  dayId,
  storedTitle,
  autoName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientId: string;
  dayId: string;
  /** pl_days.title as stored ("Workout" = not named yet) */
  storedTitle: string | null | undefined;
  /** what it's called when it has no name of its own, when known (the field's placeholder) */
  autoName?: string | null;
}) {
  const qc = useQueryClient();
  const rename = useServerFn(renameLoggedWorkout);
  const ownName = loggedWorkoutOwnName(storedTitle);
  const [value, setValue] = useState(ownName ?? "");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) setValue(ownName ?? "");
  }, [open, ownName]);

  const save = async (name: string) => {
    const next = normalizeLoggedWorkoutName(name);
    if ((next || null) === ownName) {
      onOpenChange(false);
      return;
    }
    setSaving(true);
    try {
      const res = await rename({ data: { clientId, dayId, name: next } });
      // the open logger reads its day from here: show the name at once
      qc.setQueriesData({ queryKey: ["pl-day", dayId] }, (old: any) => (old ? { ...old, title: res.title } : old));
      void qc.invalidateQueries({ queryKey: ["my-workouts", clientId] });
      void qc.invalidateQueries({
        predicate: (q) => {
          const key = q.queryKey?.[0];
          return (
            typeof key === "string" &&
            (key === "pl-day" || key.startsWith("workouts-") || key.startsWith("scheduled-workouts") || key.startsWith("training-analytics"))
          );
        },
      });
      toast.success(next ? "Workout renamed" : "Name reset");
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e?.message || "Couldn't rename the workout");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(o) => !saving && onOpenChange(o)}>
      <SheetContent
        side="bottom"
        className="rounded-t-2xl pb-safe"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          inputRef.current?.focus();
          inputRef.current?.select();
        }}
      >
        <SheetHeader className="pb-2 text-left">
          <SheetTitle className="text-lg font-bold">Name this workout</SheetTitle>
          <SheetDescription className="text-xs">
            Leave it blank and it's named for what you train in it.
          </SheetDescription>
        </SheetHeader>
        <form
          className="space-y-4 pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save(value);
          }}
        >
          <input
            ref={inputRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={autoName || "e.g. Upper Pump"}
            maxLength={LOGGED_WORKOUT_NAME_MAX}
            enterKeyHint="done"
            autoComplete="off"
            autoCapitalize="words"
            aria-label="Workout name"
            className="h-12 w-full rounded-xl border border-border bg-background px-3 text-base font-semibold text-foreground placeholder:font-normal placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            data-testid="rename-workout-input"
          />
          <div className="flex gap-2">
            {ownName && (
              <Button type="button" variant="outline" className="h-11 flex-1" disabled={saving} onClick={() => void save("")}>
                Use automatic name
              </Button>
            )}
            <Button type="submit" className="h-11 flex-1" loading={saving}>
              Save
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
