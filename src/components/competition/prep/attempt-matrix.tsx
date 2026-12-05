import { useState, type ClipboardEvent } from "react";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { AttemptLine } from "@/lib/competition/gameplan";
import { parseWorksheetWeight, selectedWorksheetColumn, worksheetCells, WORKSHEET_ATTEMPTS, WORKSHEET_OPTIONS, type AttemptKey } from "@/lib/competition/worksheet";

export const ATTEMPT_TONES = ["bg-red-100 text-red-900 dark:bg-red-950/45 dark:text-red-100", "bg-amber-100 text-amber-950 dark:bg-amber-950/45 dark:text-amber-100", "bg-green-100 text-green-900 dark:bg-green-950/45 dark:text-green-100"] as const;

function EditableWeight({ value, label, onEdit, onPaste }: { value: number | null; label: string; onEdit: (kg: number | null) => void; onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <Input aria-label={label} inputMode="decimal" value={draft ?? value ?? ""} placeholder="—"
    className="h-9 min-w-0 border-0 bg-transparent px-1 text-center text-2xl! font-semibold tabular-nums text-inherit shadow-none"
    onFocus={event => event.currentTarget.select()} onBlur={() => setDraft(null)}
    onKeyDown={event => { if (event.key !== "Enter") return; event.preventDefault(); const inputs = Array.from(event.currentTarget.closest("[data-attempt-matrix]")?.querySelectorAll<HTMLInputElement>("input") ?? []); inputs[inputs.indexOf(event.currentTarget) + (event.shiftKey ? -1 : 1)]?.focus(); }}
    onChange={event => { setDraft(event.target.value); const kg = parseWorksheetWeight(event.target.value); if (kg !== undefined) onEdit(kg); }}
    onPaste={event => { if (onPaste && /[\t\n]/.test(event.clipboardData.getData("text"))) { setDraft(null); onPaste(event); } }} />;
}

export function AttemptMatrix({ line, lift, step = 2.5, openerFloor = 0, suggestions = false, onEdit, onPaste, onSelect, onAccept, onDismiss, available }: {
  line: AttemptLine | undefined; lift: string; step?: number; openerFloor?: number; suggestions?: boolean;
  onEdit?: (key: AttemptKey, column: number, kg: number | null) => void;
  onPaste?: (row: number, column: number, event: ClipboardEvent<HTMLInputElement>) => void;
  onSelect?: (key: AttemptKey, kg: number) => void;
  onAccept?: (key: AttemptKey, column: number, kg: number) => void;
  onDismiss?: (key: AttemptKey, column: number) => void;
  available?: (key: AttemptKey, kg: number) => boolean;
}) {
  return <div data-attempt-matrix className="grid grid-cols-[3rem_repeat(3,minmax(0,1fr))] gap-1.5">
    <span className="self-end text-xs font-medium text-muted-foreground">kg</span>
    {WORKSHEET_OPTIONS.map(word => <span key={word} className="pb-1 text-center text-xs font-medium text-muted-foreground">{word}</span>)}
    {WORKSHEET_ATTEMPTS.map((key, row) => <div key={key} className="contents">
      <span className="self-center text-xs text-muted-foreground">{row === 0 ? "Opener" : row === 1 ? "2nd" : "3rd"}</span>
      {worksheetCells(line, key, step, openerFloor).map((cell, column) => {
        const kg = cell.suggested && !suggestions ? null : cell.kg;
        const selected = kg != null && !cell.suggested && column === selectedWorksheetColumn(line, key);
        const canSelect = kg != null && !cell.suggested && (!available || available(key, kg));
        const label = `${lift} ${key} ${WORKSHEET_OPTIONS[column]} ${kg ?? "blank"} kg`;
        return <div key={column} data-attempt-cell data-selected={selected || undefined} data-provisional={cell.suggested && suggestions || undefined}
          className={cn("relative min-w-0 rounded-lg border pb-1 pt-3", ATTEMPT_TONES[column], selected ? "border-foreground ring-1 ring-foreground" : cell.suggested && suggestions ? "border-dashed border-muted-foreground/50" : "border-transparent")}>
          {onEdit && (!cell.suggested || suggestions) ? <EditableWeight value={kg} label={label} onEdit={value => onEdit(key, column, value)} onPaste={onPaste ? event => onPaste(row, column, event) : undefined} />
            : onSelect && canSelect ? <Button type="button" variant="ghost" aria-label={`Choose ${label}`} aria-pressed={selected} className="h-11 w-full px-0 text-2xl font-semibold tabular-nums text-inherit" onClick={() => { if (kg != null) onSelect(key, kg); }}>{kg}</Button>
            : <div className="flex h-11 items-center justify-center text-2xl font-semibold tabular-nums">{kg ?? "—"}{kg != null && cell.suggested ? <sup className="text-xs">*</sup> : null}</div>}
          {selected ? <Check aria-label="Chosen weight" className="pointer-events-none absolute right-1 top-1 size-3.5" /> : null}
          {cell.suggested && suggestions ? <span className="pointer-events-none absolute left-2 top-1 text-xs text-muted-foreground">*</span> : null}
          {onEdit && onSelect && canSelect && !selected ? <Button type="button" size="icon" variant="ghost" title={`Choose ${kg} kg`} aria-label={`Choose ${label}`} className="absolute right-0 top-0 size-7" onClick={() => { if (kg != null) onSelect(key, kg); }}><Check className="size-3.5" /></Button> : null}
          {cell.suggested && suggestions && kg != null ? <div className="flex justify-center gap-0.5">
            <Button type="button" variant="ghost" size="sm" className="h-7 px-1 text-[10px]" aria-label={`Accept ${label} suggestion`} onClick={() => onAccept?.(key, column, kg)}>Accept *</Button>
            <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={`Dismiss ${label} suggestion`} onClick={() => onDismiss?.(key, column)}><X className="size-3" /></Button>
          </div> : null}
        </div>;
      })}
    </div>)}
    <span className="col-span-4 pt-0.5 text-[10px] text-muted-foreground">Make: +{step} kg minimum · Miss: repeat</span>
  </div>;
}