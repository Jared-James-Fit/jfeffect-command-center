import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { SignaturePad } from "@/components/coaching-agreement/signature-pad";
import { useExerciseLibraryLite } from "@/components/workout-day/workout-add-exercise";
import { useExerciseSearch } from "@/hooks/use-exercise-search";
import { clampSlider, emptySetRow, setRowsFor, sliderSpec, type SetRow, type SignatureValue } from "@/lib/form-fields-extra";
import { cn } from "@/lib/utils";

/**
 * The client's inputs for the newer question types (form-fields-extra.ts holds
 * their rules): a time, a slider, a signature, an acknowledgement, an exercise
 * from the library and a sets table. Built for a thumb, 16px text so iOS never
 * zooms, every value saved the way the coach's review reads it.
 */

const field = "h-12 rounded-xl px-3.5 text-[16px]";

export function TimeInput({ value, readOnly, onChange }: { value: unknown; readOnly: boolean; onChange: (v: string) => void }) {
  return <Input type="time" className={field} value={typeof value === "string" ? value : ""} disabled={readOnly} onChange={(e) => onChange(e.target.value)} />;
}

export function SliderInput({ validation, value, readOnly, label, onChange }: { validation: Record<string, unknown>; value: unknown; readOnly: boolean; label: string; onChange: (v: number | "") => void }) {
  const spec = sliderSpec(validation);
  const n = value === "" || value == null ? null : Number(value);
  const set = n != null && Number.isFinite(n);
  return (
    <div className="space-y-2" data-slider-input>
      <div className="flex items-baseline justify-between">
        <span className="text-[28px] font-semibold tabular-nums">{set ? n : "–"}<span className="text-[15px] font-normal text-muted-foreground"> / {spec.max}</span></span>
        {set && !readOnly && <button type="button" onClick={() => onChange("")} className="text-[13px] text-muted-foreground underline-offset-2 hover:underline">Clear</button>}
      </div>
      <input
        type="range"
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={set ? n! : Math.round((spec.min + spec.max) / 2)}
        disabled={readOnly}
        aria-label={label}
        onChange={(e) => onChange(clampSlider(Number(e.target.value), spec))}
        // a tap without a drag still answers
        onPointerUp={(e) => { if (!set) onChange(clampSlider(Number((e.target as HTMLInputElement).value), spec)); }}
        className={cn("h-10 w-full cursor-pointer accent-foreground", !set && "opacity-60")}
      />
      <div className="flex justify-between text-[12px] text-muted-foreground">
        <span>{spec.minLabel ?? spec.min}</span>
        <span>{spec.maxLabel ?? spec.max}</span>
      </div>
    </div>
  );
}

export function AcknowledgementInput({ value, readOnly, label, onChange }: { value: unknown; readOnly: boolean; label: string; onChange: (v: SignatureValue | null) => void }) {
  const on = !!(value && typeof value === "object" && (value as SignatureValue).agreed);
  return (
    <button
      type="button"
      disabled={readOnly}
      aria-pressed={on}
      onClick={() => onChange(on ? null : { agreed: true, at: new Date().toISOString() })}
      className={cn("flex min-h-[52px] w-full items-center gap-3 rounded-xl border px-3.5 text-left text-[15px]", on ? "border-foreground bg-muted" : "border-border")}
      data-ack-input
    >
      <span className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-md border", on ? "border-foreground bg-foreground text-background" : "border-muted-foreground/50")}>
        {on && <Check className="h-4 w-4" />}
      </span>
      <span>{on ? "Agreed" : "Tap to agree"}<span className="sr-only">: {label}</span></span>
    </button>
  );
}

export function SignatureInput({ value, readOnly, onChange }: { value: unknown; readOnly: boolean; onChange: (v: SignatureValue | null) => void }) {
  const v = (value && typeof value === "object" ? value : {}) as Partial<SignatureValue>;
  const [name, setName] = useState(v.name ?? "");
  const [image, setImage] = useState<string | null>(v.image ?? null);
  // The saved answer can arrive after this mounts (the form paints, then fills its answers):
  // take it then, so a reopened draft shows its signature and a blur never erases it.
  const typing = useRef(false);
  const shownImage = useRef<string | null>(v.image ?? null);
  const [padKey, setPadKey] = useState(0);
  useEffect(() => {
    if (!typing.current) setName(v.name ?? "");
    const saved = v.image ?? null;
    if (saved !== shownImage.current) {
      // a drawing that came from the server (not one drawn here): the pad paints it only when it mounts
      shownImage.current = saved;
      setImage(saved);
      setPadKey((k) => k + 1);
    }
  }, [v.name, v.image]);
  const emit = (n: string, img: string | null) => onChange(n.trim() ? { agreed: true, name: n.trim(), image: img, at: new Date().toISOString() } : null);
  if (readOnly && v.name) {
    return (
      <div className="space-y-1">
        {v.image && <img src={v.image} alt="Signature" className="h-16 rounded bg-white p-1" />}
        <p className="text-[15px] font-semibold">{v.name}</p>
      </div>
    );
  }
  return (
    <div className="space-y-2" data-signature-input>
      <Input className={field} value={name} disabled={readOnly} placeholder="Type your full name" autoComplete="name" onFocus={() => { typing.current = true; }} onChange={(e) => setName(e.target.value)} onBlur={() => { typing.current = false; if (name.trim() !== (v.name ?? "").trim()) emit(name, image); }} />
      <SignaturePad
        key={padKey}
        height={120}
        disabled={readOnly}
        initialDataUrl={image}
        ariaLabel="Draw your signature (optional)"
        onChange={(d) => { shownImage.current = d; setImage(d); if (name.trim()) emit(name, d); }}
      />
      <p className="text-[12px] text-muted-foreground">Typing your name signs it. Drawing is optional.</p>
    </div>
  );
}

/** An exercise from the library, searched the app's one way (exercise-search.ts); typed words stay if nothing fits. */
export function ExerciseInput({ value, readOnly, onChange }: { value: unknown; readOnly: boolean; onChange: (v: string) => void }) {
  const current = typeof value === "string" ? value : "";
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const lib = useExerciseLibraryLite(open);
  const pool = lib.data ?? [];
  const { local } = useExerciseSearch(pool, query, { limit: 8, describe: false });
  const results = useMemo(() => local?.results.map((r) => r.exercise) ?? [], [local]);
  if (current && !open) {
    return (
      <div className="flex min-h-[48px] items-center justify-between gap-2 rounded-xl border border-border px-3.5" data-exercise-input>
        <span className="text-[16px] font-semibold">{current}</span>
        {!readOnly && <button type="button" onClick={() => { setOpen(true); setQuery(""); }} className="text-[14px] text-muted-foreground underline-offset-2 hover:underline">Change</button>}
      </div>
    );
  }
  if (readOnly) return <p className="text-[15px] text-muted-foreground">Not answered</p>;
  return (
    <div className="space-y-1.5" data-exercise-input>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input className={cn(field, "pl-10")} value={query} autoFocus={open} placeholder="Search exercises" onFocus={() => setOpen(true)} onChange={(e) => { setOpen(true); setQuery(e.target.value); }} />
      </div>
      {open && query.trim().length >= 2 && (
        <ul className="overflow-hidden rounded-xl border border-border">
          {results.map((ex) => (
            <li key={ex.id}>
              <button type="button" onClick={() => { onChange(ex.name); setOpen(false); }} className="flex min-h-[44px] w-full items-center px-3.5 text-left text-[15px] hover:bg-muted">{ex.name}</button>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => { onChange(query.trim()); setOpen(false); }} className="flex min-h-[44px] w-full items-center gap-2 px-3.5 text-left text-[14px] text-muted-foreground hover:bg-muted">
              <Plus className="h-4 w-4" /> Use “{query.trim()}”
            </button>
          </li>
        </ul>
      )}
      {lib.isPending && open && <p className="text-[12px] text-muted-foreground">Loading the exercise library…</p>}
    </div>
  );
}

/** Sets as rows: weight (with its unit), reps and RPE, the way a set is logged. */
export function SetsInput({ validation, value, readOnly, unit, onChange }: { validation: Record<string, unknown>; value: unknown; readOnly: boolean; unit: "kg" | "lb"; onChange: (rows: SetRow[]) => void }) {
  const rows = setRowsFor(value, validation, unit);
  const update = (i: number, patch: Partial<SetRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const box = "h-11 rounded-lg px-2 text-center text-[16px] tabular-nums";
  const num = (s: string) => s.replace(",", ".").replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1");
  return (
    <div className="space-y-1.5" data-sets-input>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_32px] gap-1.5 px-0.5 text-[12px] text-muted-foreground">
        <span>Set</span><span>Weight</span><span>Reps</span><span>RPE</span><span />
      </div>
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_32px] items-center gap-1.5">
          <span className="truncate text-[14px] font-medium">{r.label || `Set ${i + 1}`}</span>
          <div className="relative">
            <Input className={cn(box, "pr-8")} inputMode="decimal" disabled={readOnly} value={r.weight ?? ""} onChange={(e) => update(i, { weight: num(e.target.value) })} aria-label={`Set ${i + 1} weight`} />
            <button type="button" disabled={readOnly} onClick={() => update(i, { unit: r.unit === "kg" ? "lb" : "kg" })} className="absolute inset-y-0 right-1.5 text-[12px] font-semibold text-muted-foreground" aria-label="Switch unit">{r.unit}</button>
          </div>
          <Input className={box} inputMode="numeric" disabled={readOnly} value={r.reps ?? ""} onChange={(e) => update(i, { reps: e.target.value.replace(/[^0-9]/g, "") })} aria-label={`Set ${i + 1} reps`} />
          <Input className={box} inputMode="decimal" disabled={readOnly} value={r.rpe ?? ""} onChange={(e) => update(i, { rpe: num(e.target.value) })} aria-label={`Set ${i + 1} RPE`} />
          {!readOnly && rows.length > 1 ? (
            <button type="button" onClick={() => onChange(rows.filter((_, j) => j !== i))} className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground hover:bg-muted" aria-label={`Remove set ${i + 1}`}><X className="h-4 w-4" /></button>
          ) : <span />}
        </div>
      ))}
      {!readOnly && rows.length < 12 && (
        <button type="button" onClick={() => onChange([...rows, emptySetRow(rows[rows.length - 1]?.unit ?? unit)])} className="inline-flex min-h-[40px] items-center gap-1.5 text-[14px] font-medium text-muted-foreground hover:text-foreground">
          <Plus className="h-4 w-4" /> Add a set
        </button>
      )}
    </div>
  );
}
