import { useState, type Dispatch, type SetStateAction, type KeyboardEvent, type ClipboardEvent } from "react";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { LIFTS, type GameplanDoc } from "@/lib/competition/gameplan";
import { pasteWorksheet, parseWorksheetWeight, setWorksheetOption, selectWorksheetWeight, dismissWorksheetSuggestion } from "@/lib/competition/worksheet";
import { AttemptMatrix } from "./attempt-matrix";

function nextCell(event: KeyboardEvent<HTMLInputElement>) {
  const move = event.key === "Enter" ? (event.shiftKey ? -1 : 1) : 0;
  if (!move) return;
  event.preventDefault();
  const group = event.currentTarget.closest("[data-lift-worksheet]");
  const cells = Array.from(group?.querySelectorAll<HTMLInputElement>("input") ?? []);
  cells[cells.indexOf(event.currentTarget) + move]?.focus();
}

function NumericCell({ value, label, onChange, onPaste }: { value: number | null; label: string; onChange: (value: number | null) => void; onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <Input inputMode="decimal" value={draft ?? value ?? ""} aria-label={label} className="h-10 min-w-0 px-2 tabular-nums text-foreground"
    onFocus={event => event.currentTarget.select()} onKeyDown={nextCell} onBlur={() => setDraft(null)}
    onChange={event => { const text = event.target.value; setDraft(text); const parsed = parseWorksheetWeight(text); if (parsed !== undefined) onChange(parsed); }}
    onPaste={event => { if (onPaste && /[\t\n]/.test(event.clipboardData.getData("text"))) { setDraft(null); onPaste(event); } }} />;
}

export function LiftWorksheet({ plan, setPlan, incrementKg = 2.5 }: { plan: GameplanDoc; setPlan: Dispatch<SetStateAction<GameplanDoc>>; incrementKg?: number }) {
  return <div className="space-y-5">{LIFTS.map(lift => <section key={lift} data-lift-worksheet={lift} className="border-b border-border pb-4">
    <h3 className="mb-2 text-base font-semibold capitalize">{lift}</h3>
    <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="min-w-0">
        <AttemptMatrix line={plan.attempts[lift]} lift={lift} step={incrementKg} suggestions
          available={(key, kg) => selectWorksheetWeight(plan, lift, key, kg, incrementKg) !== plan}
          openerFloor={Math.max(0, ...(plan.warmups[lift]?.rows.map(row => row.kg) ?? []))}
          onEdit={(key, column, kg) => setPlan(old => setWorksheetOption(old, lift, key, column, kg))}
          onSelect={(key, kg) => setPlan(old => selectWorksheetWeight(old, lift, key, kg, incrementKg))}
          onAccept={(key, column, kg) => setPlan(old => setWorksheetOption(old, lift, key, column, kg))}
          onDismiss={(key, column) => setPlan(old => dismissWorksheetSuggestion(old, lift, key, column))}
          onPaste={(row, column, event) => { event.preventDefault(); const text = event.clipboardData.getData("text"); setPlan(old => pasteWorksheet(old, lift, row, column, text)); }} />
        <p className="mt-1 text-[11px] text-muted-foreground">* Provisional · not in the plan until accepted</p>
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_2.5rem] gap-1 text-xs text-muted-foreground">
          <span>Warm-up kg</span><span>Reps</span><span>Min before opener</span><span />
          {(plan.warmups[lift]?.rows ?? []).map((warmup, index) => <div key={index} className="contents">
            {(["kg", "reps", "minutesBefore"] as const).map(field => <NumericCell key={field} value={warmup[field] ?? null}
              label={`${lift} warm-up ${index + 1} ${field}`} onChange={value => { if (value == null && field !== "minutesBefore") return;
                setPlan(old => { const ladder = old.warmups[lift]; if (!ladder) return old; return { ...old, warmups: { ...old.warmups, [lift]: { ...ladder, rows: ladder.rows.map((r, i) => i === index ? { ...r, [field]: value } : r) } } }; }); }} />)}
            <Button size="icon" variant="ghost" aria-label={`Remove ${lift} warm-up ${index + 1}`} onClick={() => setPlan(old => { const ladder = old.warmups[lift]; return ladder ? { ...old, warmups: { ...old.warmups, [lift]: { ...ladder, rows: ladder.rows.filter((_, i) => i !== index) } } } : old; })}><Minus /></Button>
            <Input className="col-span-4 h-8 text-xs" value={warmup.note ?? ""} placeholder="Warm-up note"
              aria-label={`${lift} warm-up ${index + 1} note`} onChange={event => { const note = event.target.value; setPlan(old => {
                const ladder = old.warmups[lift]; return ladder ? { ...old, warmups: { ...old.warmups, [lift]: { ...ladder,
                  rows: ladder.rows.map((r, i) => i === index ? { ...r, note } : r) } } } : old;
              }); }} />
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