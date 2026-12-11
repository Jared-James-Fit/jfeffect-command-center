/**
 * Program setup at a glance: the recommended values as tiles (each with where
 * it came from), the ones the coach changed marked, a tap to edit them all in
 * one sheet (the full setup and the advanced controls, exactly as before).
 */
import { CalendarDays, ChevronDown, Clock, Pencil, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { EQUIPMENT_LABEL } from "@/lib/program-intel/equipment";
import type { GeneratorIntel } from "@/lib/program-intel/intelligence";
import { setupHorizon, type Conflict, type GenerationSetup, type SetupField } from "@/lib/program-intel/recommend";
import { BRAIN_LABEL } from "@/lib/program-intel/types";

function safeHorizon(setup: GenerationSetup, intel: GeneratorIntel) {
  try {
    return setupHorizon(setup, intel.ctx);
  } catch {
    return null;
  }
}
/** "Mon, Nov 30" from a yyyy-mm-dd. */
function dayWords(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

type Tile = { key: string; label: string; value: string; sub?: string | null; edited: boolean; warn?: boolean };

export function setupTiles(intel: GeneratorIntel, setup: GenerationSetup, edited: Set<SetupField>, conflicts: Conflict[]): Tile[] {
  const why = intel.recommendation.why;
  const short = (s?: { source: string } | null) => s?.source ?? null;
  const blocked = (field: string) => conflicts.some((c) => c.severity === "blocker" && c.id.includes(field));
  return [
    { key: "brain", label: "Program type", value: BRAIN_LABEL[setup.brain], sub: edited.has("brain") ? "set by you" : "recommended", edited: edited.has("brain") },
    { key: "goal", label: "Goal", value: setup.mainGoal || "Not on file", sub: setup.meetDate ? `meet ${setup.meetDate}` : short(why.mainGoal), edited: edited.has("mainGoal"), warn: !setup.mainGoal },
    { key: "weeks", label: "Length", value: `${setup.weeks} weeks`, sub: short(why.weeks), edited: edited.has("weeks") || edited.has("durationMode") },
    { key: "days", label: "Training days", value: `${setup.daysPerWeek} days/week`, sub: setup.trainingDays.length ? setup.trainingDays.map((d) => d.slice(0, 3)).join(" ") : short(why.daysPerWeek), edited: edited.has("daysPerWeek") || edited.has("trainingDays"), warn: blocked("days") },
    { key: "session", label: "Session", value: setup.sessionMinutes ? `${setup.sessionMinutes} min` : "—", sub: setup.maxSessionMinutes ? `max ${setup.maxSessionMinutes} · ${short(why.maxSessionMinutes) ?? ""}` : short(why.sessionMinutes), edited: edited.has("sessionMinutes") || edited.has("maxSessionMinutes") },
    { key: "blocks", label: "Blocks", value: setup.blocks.length ? `${setup.blocks.length} block${setup.blocks.length === 1 ? "" : "s"}` : "Cleo decides", sub: setup.blocks.length ? setup.blocks.map((b) => `${b.weeks}w`).join(" + ") : "from the goal and their response", edited: edited.has("blocks") },
    { key: "equipment", label: "Equipment", value: setup.equipment.location ?? (setup.equipment.items.length ? `${setup.equipment.items.length} items` : "Not on file"), sub: setup.equipment.items.slice(0, 3).map((i) => EQUIPMENT_LABEL[i]).join(", ") || (setup.equipment.confidence === "unknown" ? null : "Bodyweight / no shared equipment"), edited: edited.has("equipment"), warn: setup.equipment.confidence === "unknown" },
    { key: "start", label: "Starts", value: dayWords(safeHorizon(setup, intel)?.start ?? setup.startDate), sub: edited.has("startDate") ? "set by you" : safeHorizon({ ...setup, startDate: null }, intel)?.startWhy ?? null, edited: edited.has("startDate") },
  ];
}

export function SetupSummary({ tiles, setup, editedCount, onEdit, onReset }: { tiles: Tile[]; setup: GenerationSetup; editedCount: number; onEdit: () => void; onReset: () => void }) {
  const byKey = (key: string) => tiles.find(t => t.key === key);
  const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const selected = new Set(setup.trainingDays.map(d => d.slice(0, 3).toLowerCase()));
  const total = setup.blocks.reduce((n, b) => n + b.weeks, 0);
  return (
    <Card className="min-w-0 space-y-3 p-3 sm:p-4" data-testid="gen-setup-summary" data-workflow-section="setup">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 text-base font-semibold">Program setup</h2>
        <Button size="sm" variant="outline" className="min-h-11" onClick={onEdit} data-setup-edit>
          <Pencil className="mr-1.5 h-4 w-4" /> Edit
        </Button>
      </div>
      <div className="space-y-1">
        <p className="break-words text-sm font-semibold" data-setup-tile="brain">{byKey("brain")?.value}</p>
        <p className="break-words text-xs text-muted-foreground" data-setup-tile="goal">{byKey("goal")?.value} · {byKey("equipment")?.value}</p>
      </div>
      <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted/40 p-2" data-setup-metrics>
        {[
          { key: "weeks", value: setup.weeks, label: "Weeks" },
          { key: "blocks", value: setup.blocks.length || "Auto", label: "Blocks" },
          { key: "days", value: setup.daysPerWeek, label: "Days/week" },
        ].map(t => (
          <button key={t.key} type="button" onClick={onEdit} data-setup-tile={t.key} className="min-h-11 min-w-0 rounded-lg p-1 text-left focus-visible:ring-2 focus-visible:ring-primary">
            <span className={cn("block break-words text-xl font-semibold tabular-nums", byKey(t.key)?.warn && "text-warning")}>{t.value}</span>
            <span className="block text-xs text-muted-foreground">{t.label}{byKey(t.key)?.edited ? " · edited" : ""}</span>
          </button>
        ))}
      </div>
      {setup.blocks.length > 0 && (
        <div className="space-y-1" data-setup-block-timeline>
          <div className="flex gap-1" aria-label={setup.blocks.map(b => b.name + ": " + b.weeks + " weeks").join(", ")}>
            {setup.blocks.map((b, i) => <span key={i} className="min-w-0 rounded-full bg-primary" style={{ flex: b.weeks, height: 4 }} />)}
          </div>
          <p className={cn("break-words text-xs text-muted-foreground", total !== setup.weeks && "text-destructive")}>{setup.blocks.map(b => b.weeks + "w").join(" + ")}{total !== setup.weeks ? " · Does not match program length" : ""}</p>
        </div>
      )}
      <button type="button" onClick={onEdit} aria-label="Edit training days" className="grid min-h-11 w-full grid-cols-7 gap-1" data-setup-weekdays>
        {weekdays.map(d => <span key={d} aria-label={d + (selected.has(d.slice(0,3).toLowerCase()) ? " training" : " not selected")} className={cn("flex min-w-0 items-center justify-center rounded-lg py-2 text-xs font-medium", selected.has(d.slice(0,3).toLowerCase()) ? "bg-foreground text-background" : "bg-muted text-muted-foreground")}>{d.slice(0, 2)}</span>)}
      </button>
      {!selected.size && <p className="text-xs text-muted-foreground">Training days not confirmed.</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1" data-setup-tile="session"><Clock className="h-3.5 w-3.5 shrink-0" />{byKey("session")?.value} / session</span>
        <span className="inline-flex items-center gap-1" data-setup-tile="start"><CalendarDays className="h-3.5 w-3.5 shrink-0" />{byKey("start")?.value}</span>
      </div>
      <details className="group text-xs" data-setup-details>
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between font-medium text-muted-foreground [&::-webkit-details-marker]:hidden">Setup details <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" /></summary>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {tiles.map(t => <div key={t.key} className="min-w-0 break-words"><span className="font-medium">{t.label}: {t.value}</span>{t.sub && <p className="text-muted-foreground">{t.sub}</p>}</div>)}
        </div>
        {editedCount > 0 && <Button size="sm" variant="ghost" className="mt-2 min-h-11" onClick={onReset}><RotateCcw className="mr-1 h-4 w-4" /> Reset to recommended</Button>}
      </details>

    </Card>
  );
}

/** The full setup and advanced controls, in one sheet (bottom on a phone, side on a computer). */
export function SetupSheet({ open, onOpenChange, children }: { open: boolean; onOpenChange: (o: boolean) => void; children: React.ReactNode }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-xl" data-setup-sheet>
        <SheetHeader navigationInset="0px" className="sticky top-0 z-10 border-b border-border bg-background px-4 pb-3 pt-[calc(env(safe-area-inset-top)+0.75rem)]">
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">
              <SheetTitle className="text-base">Program setup</SheetTitle>
              <SheetDescription className="text-xs">Every value says where it came from. What you change is a requirement.</SheetDescription>
            </div>
            <Button size="sm" className="h-9" onClick={() => onOpenChange(false)}>Done</Button>
          </div>
        </SheetHeader>
        <div className="space-y-3 p-3 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
