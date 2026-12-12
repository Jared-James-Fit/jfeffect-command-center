/**
 * The Workouts page's + (Dec 12 2026): every way to add training, in one menu by the
 * title, on every account. A bottom sheet on a phone, a dropdown elsewhere (CardMenu).
 *
 * First the day you're on: "Log a workout" on today or a day that's passed, "Plan a
 * workout" on a day ahead, named by its day ("Today", "Yesterday", "Fri, Dec 15").
 * A day that already has a workout of your own says "Open" instead: one a day, the
 * server reopens it (useStartOwnWorkout), never a second one. Then programs: build,
 * upload a file, paste text, browse. The empty state's tiles are these same actions
 * (PROGRAM_ADD_ACTIONS), in this order.
 */
import { useNavigate } from "@tanstack/react-router";
import { BookOpen, CalendarPlus, ClipboardPaste, Dumbbell, Hammer, Plus, Upload, type LucideIcon } from "lucide-react";
import { CardMenu, CardMenuItem, CardMenuSeparator } from "@/components/workout-day/card-menu";
import { dayWords, isPlannedDay, logWorkoutLabel, useStartOwnWorkout } from "@/components/workouts/log-workout";

export type ProgramAddAction = {
  key: "build" | "upload" | "paste" | "browse";
  label: string;
  /** a three-across tile's room (the empty state): the same action, fewer words */
  short: string;
  icon: LucideIcon;
  to: "/portal/programs/new" | "/portal/programs/import" | "/portal/programs";
  search?: Record<string, unknown>;
};

/** The ways to a program, in this order, wherever they're offered. */
export const PROGRAM_ADD_ACTIONS: readonly ProgramAddAction[] = [
  { key: "build", label: "Build a program", short: "Build a program", icon: Hammer, to: "/portal/programs/new" },
  { key: "upload", label: "Upload a file", short: "Upload a file", icon: Upload, to: "/portal/programs/import" },
  { key: "paste", label: "Paste a workout or program", short: "Paste text", icon: ClipboardPaste, to: "/portal/programs/import", search: { paste: 1 } },
  { key: "browse", label: "Browse programs", short: "Browse programs", icon: BookOpen, to: "/portal/programs" },
];

/** What the day's own-workout item says: Open (one a day), else Log or Plan by the date. */
export function ownWorkoutItem(date: Date, hasOwnWorkout: boolean, today: Date = new Date()): { label: string; day: string; planned: boolean } {
  const day = dayWords(date, today);
  if (hasOwnWorkout) return { label: "Open your workout", day, planned: isPlannedDay(date, today) };
  return { label: logWorkoutLabel(date, today), day, planned: isPlannedDay(date, today) };
}

export function WorkoutsAddMenu({ clientId, date, hasOwnWorkout }: { clientId: string; date: Date; hasOwnWorkout: boolean }) {
  const navigate = useNavigate();
  const startOwn = useStartOwnWorkout(clientId);
  const own = ownWorkoutItem(date, hasOwnWorkout);
  const OwnIcon = own.planned ? CalendarPlus : Dumbbell;
  return (
    <CardMenu
      name="Add"
      ariaLabel="Add a workout or program"
      description="Log or plan a workout, or add a program"
      icon={Plus}
      iconClassName="h-5 w-5"
      align="end"
      buttonClassName="h-9 w-9 p-0"
    >
      <CardMenuItem onSelect={() => void startOwn.run(date)} disabled={startOwn.pending} data-add-own-workout data-add-planned={own.planned ? "" : undefined}>
        <OwnIcon className="mr-2 h-4 w-4" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{own.label}</span>
        <span className="ml-3 shrink-0 text-xs text-muted-foreground" data-add-day>{own.day}</span>
      </CardMenuItem>
      <CardMenuSeparator />
      {PROGRAM_ADD_ACTIONS.map((a) => (
        <CardMenuItem
          key={a.key}
          onSelect={() => void navigate({ to: a.to as any, search: (a.search ?? {}) as any })}
          data-add-action={a.key}
        >
          <a.icon className="mr-2 h-4 w-4" aria-hidden /> {a.label}
        </CardMenuItem>
      ))}
    </CardMenu>
  );
}
