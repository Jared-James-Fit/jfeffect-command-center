import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { priorityLabel, RECORD_LEVEL_LABEL, RECORD_LEVELS, TARGET_LIFTS, targetLabel,
  type CompetitionPriority, type CompetitionTarget } from "@/lib/competition/record-opportunities";

const kinds = { priority: "Custom priority", record: "Record goal", qualifying: "Qualification goal", placing: "Placement goal" };
const selectStyle = "min-h-9 w-full rounded-md border bg-background px-2 text-sm";

export function CompetitionPriorities({ values, onChange, targets = [] }: { values: CompetitionPriority[];
  onChange?: (values: CompetitionPriority[]) => void; targets?: CompetitionTarget[];
}) {
  const update = (id: string, patch: Partial<CompetitionPriority>) =>
    onChange?.(values.map(row => row.id === id ? { ...row, ...patch } : row));
  const rows = onChange ? values : [...values].sort((a, b) => Number(!!b.important) - Number(!!a.important));
  return <details className="space-y-2 rounded-xl border p-3 text-sm">
    <summary className="cursor-pointer font-medium">Competition goals {values.length ? `· ${values.length}` : ""}</summary>
    {targets.length ? <ul className="space-y-1 text-xs text-muted-foreground">
      {targets.map(target => <li key={target.id}>{targetLabel(target)}
        {target.source ? <> · <a className="underline" href={target.source} target="_blank" rel="noreferrer">Source</a></> : null}
      </li>)}
    </ul> : null}
    {rows.map((row, index) => onChange ? <div key={row.id} className="space-y-2 border-t pt-2">
      <p className="font-medium">{row.important ? "Priority · " : ""}{priorityLabel(row)}</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1 text-xs">Type
          <select className={selectStyle} value={row.kind} onChange={e => update(row.id, { kind: e.target.value as CompetitionPriority["kind"] })}>
            {Object.entries(kinds).map(([kind, title]) => <option key={kind} value={kind}>{title}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-xs">Goal name
          <Input aria-label={`Goal ${index + 1} name`} maxLength={100} value={row.label} onChange={e => update(row.id, { label: e.target.value })} />
        </label>
        {row.kind === "record" ? <>
          <label className="space-y-1 text-xs">Record level
            <select className={selectStyle} value={row.level ?? "personal"} onChange={e => update(row.id, { level: e.target.value as CompetitionPriority["level"] })}>
              {RECORD_LEVELS.map(level => <option key={level} value={level}>{RECORD_LEVEL_LABEL[level]}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-xs">Lift or total
            <select className={selectStyle} value={row.lift ?? "total"} onChange={e => update(row.id, { lift: e.target.value as CompetitionPriority["lift"] })}>
              {TARGET_LIFTS.map(lift => <option key={lift} value={lift}>{lift === "bench" ? "Bench press" : lift[0].toUpperCase() + lift.slice(1)}</option>)}
            </select>
          </label>
        </> : null}
        {row.kind === "record" || row.kind === "qualifying" ? <label className="space-y-1 text-xs">Target weight (kg)
          <Input type="number" min="0.5" max={row.lift && row.lift !== "total" ? 600 : 2000} step="any" value={row.kg ?? ""}
            onChange={e => update(row.id, { kg: e.target.valueAsNumber > 0 && e.target.valueAsNumber <= (row.lift && row.lift !== "total" ? 600 : 2000) ? e.target.valueAsNumber : undefined })} />
        </label> : null}
        {row.kind === "placing" ? <label className="space-y-1 text-xs">Target place
          <Input type="number" min={1} max={1000} value={row.place ?? ""} onChange={e => update(row.id, {
            place: Number.isInteger(e.target.valueAsNumber) && e.target.valueAsNumber > 0 && e.target.valueAsNumber <= 1000
              ? e.target.valueAsNumber : undefined })} />
        </label> : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={!!row.important}
          onChange={e => update(row.id, { important: e.target.checked })} /> Prioritize this goal</label>
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange(values.filter(item => item.id !== row.id))}>
          <Trash2 className="h-3.5 w-3.5" /> Remove goal
        </Button>
      </div>
    </div> : <p key={row.id}>{row.important ? "Priority · " : ""}{priorityLabel(row)}</p>)}
    {onChange ? <Button type="button" variant="outline" size="sm" disabled={values.length >= 12}
      onClick={() => onChange([...values, { id: crypto.randomUUID(), label: "", kind: "priority" }])}>
      <Plus className="h-3.5 w-3.5" /> Add a goal
    </Button> : null}
  </details>;
}
