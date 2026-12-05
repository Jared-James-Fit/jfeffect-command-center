import { useState, type Dispatch, type SetStateAction, type KeyboardEvent, type ClipboardEvent } from "react";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { LIFTS, type GameplanDoc } from "@/lib/competition/gameplan";
import { pasteWorksheet, parseWorksheetWeight, setWorksheetOption, worksheetOptions, WORKSHEET_ATTEMPTS, WORKSHEET_OPTIONS } from "@/lib/competition/worksheet";

function nextCell(event: KeyboardEvent<HTMLInputElement>) {
  const move = event.key === "Enter" ? (event.shiftKey ? -1 : 1) : 0;
  if (!move) return;
  event.preventDefault();
  const group = event.currentTarget.closest("[data-lift-worksheet]");
  const cells = Array.from(group?.querySelectorAll<HTMLInputElement>("input") ?? []);
  cells[cells.indexOf(event.currentTarget) + move]?.focus();
}

const OPTION_TONES = ["bg-red-100 text-red-900 border-red-200 dark:bg-red-950/60 dark:text-red-100 dark:border-red-900/60", "bg-amber-100 text-amber-950 border-amber-200 dark:bg-amber-950/60 dark:text-amber-100 dark:border-amber-900/60", "bg-green-100 text-green-900 border-green-200 dark:bg-green-950/60 dark:text-green-100 dark:border-green-900/60"] as const;

function NumericCell({ value, label, onChange, onPaste, option }: { value: number | null; label: string; option?: number; onChange: (value: number | null) => void; onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <Input inputMode="decimal" value={draft ?? value ?? ""} aria-label={label} className={`h-10 min-w-0 px-2 tabular-nums ${option == null ? "text-foreground" : `text-center text-lg font-semibold ${OPTION_TONES[option] ?? ""}`}`}
    onFocus={event => event.currentTarget.select()} onKeyDown={nextCell} onBlur={() => setDraft(null)}
    onChange={event => { const text = event.target.value; setDraft(text); const parsed = parseWorksheetWeight(text); if (parsed !== undefined) onChange(parsed); }}
    onPaste={event => { if (onPaste && /[\t\n]/.test(event.clipboardData.getData("text"))) { setDraft(null); onPaste(event); } }} />;
}

export function LiftWorksheet({ plan, setPlan }: { plan: GameplanDoc; setPlan: Dispatch<SetStateAction<GameplanDoc>> }) {
  return <div className="space-y-5">{LIFTS.map(lift => <section key={lift} data-lift-worksheet={lift} className="border-b border-border pb-4">
    <h3 className="mb-2 text-base font-semibold capitalize">{lift}</h3>
    <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="min-w-0">
        <div className="grid grid-cols-[4rem_repeat(3,minmax(0,1fr))] gap-1 text-xs text-muted-foreground">
          <span className="self-center">Attempt (kg)</span>{WORKSHEET_OPTIONS.map((label, i) => <span key={label} className={`rounded-sm px-1 py-1 text-center font-medium ${OPTION_TONES[i]}`}>{label}</span>)}
          {WORKSHEET_ATTEMPTS.map((key, row) => <div key={key} className="contents">
            <span className="self-center font-medium">{["1st", "2nd", "3rd"][row]}</span>
            {worksheetOptions(plan.attempts[lift], key).map((kg, column) => <NumericCell key={column} value={kg} option={column}
              label={`${lift} ${key} ${WORKSHEET_OPTIONS[column]} kg`}
              onChange={value => setPlan(old => setWorksheetOption(old, lift, key, column, value))}
              onPaste={event => { const text = event.clipboardData.getData("text"); if (/[\t\n]/.test(text)) { event.preventDefault(); setPlan(old => pasteWorksheet(old, lift, row, column, text)); } }} />)}
          </div>)}
        </div>
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_2.5rem] gap-1 text-xs text-muted-foreground">
          <span>Warm-up kg</span><span>Reps</span><span>Min before opener</span><span />
          {(plan.warmups[lift]?.rows ?? []).map((warmup, index) => <div key={index} className="contents">
            {(["kg", "reps", "minutesBefore"] as const).map(field => <NumericCell key={field} value={warmup[field] ?? null}
              label={`${lift} warm-up ${index + 1} ${field}`} onChange={value => { if (value == null && field !== "minutesBefore") return;
                setPlan(old => { const ladder = old.warmups[lift]; if (!ladder) return old; return { ...old, warmups: { ...old.warmups, [lift]: { ...ladder, rows: ladder.rows.map((r, i) => i === index ? { ...r, [field]: value } : r) } } }; }); }} />)}
            <Button size="icon" variant="ghost" aria-label={`Remove ${lift} warm-up ${index + 1}`} onClick={() => setPlan(old => { const ladder = old.warmups[lift]; return ladder ? { ...old, warmups: { ...old.warmups, [lift]: { ...ladder, rows: ladder.rows.filter((_, i) => i !== index) } } } : old; })}><Minus /></Button>
            {warmup.note ? <p className="col-span-4 text-xs text-muted-foreground">{warmup.note}</p> : null}
          </div>)}
        </div>
        <Button size="sm" variant="ghost" onClick={() => setPlan(old => ({ ...old, warmups: { ...old.warmups, [lift]: { status: "confirmed", source: "coach", ...old.warmups[lift], rows: [...(old.warmups[lift]?.rows ?? []), { kg: 20, reps: 1, minutesBefore: null }] } } }))}><Plus />Warm-up</Button>
      </div>
      <div className="space-y-2">
        <label className="block text-xs text-muted-foreground">Lift notes<Textarea className="mt-1 text-foreground" rows={3} value={plan.attempts[lift]?.note ?? ""} maxLength={300}
          onChange={event => { const note = event.target.value; setPlan(old => ({ ...old, attempts: { ...old.attempts, [lift]: { opener: null, second: null, third: null, status: "unconfirmed", source: "coach", ...old.attempts[lift], note } } })); }} /></label>
        <label className="block text-xs text-muted-foreground">Cues<Textarea className="mt-1 text-foreground" rows={3} value={(plan.cues[lift] ?? []).join("\n")} onChange={event => { const value = event.target.value; setPlan(old => ({ ...old, cues: { ...old.cues, [lift]: value.split("\n").slice(0, 12) } })); }} /></label>
      </div>
    </div>
  </section>)}</div>;
}