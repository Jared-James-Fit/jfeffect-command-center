/**
 * Adding or editing a competition: one sheet, short on purpose. What's already
 * on file comes prefilled (a meet prep's name, date, federation and class; the
 * competition profile's class); everything else is optional and the
 * Competition tab's missing-information list says what would sharpen the
 * strategy. The meet's rules start from its federation and stay unconfirmed
 * until the coach says they're right for this meet.
 */
import { useEffect, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { OBJECTIVE_LABEL, type Objective } from "@/lib/competition/types";
import { rulesFor, type FederationRules } from "@/lib/competition/rules";
import { readRecordReferences, recordEligibilityKey, RECORD_LEVEL_LABEL, RECORD_LEVELS, saveRecordReferences, TARGET_LIFTS, type RecordTarget } from "@/lib/competition/record-opportunities";

export type CompetitionFormValues = {
  name: string;
  meet_date: string;
  meet_end_date: string | null;
  federation: string | null;
  division: string | null;
  weight_class: string | null;
  location: string | null;
  level: string | null;
  objective: Objective | null;
  objective_note: string | null;
  target_total_kg: number | null;
  target_place: number | null;
  qualification_total_kg: number | null;
  records_note: string | null;
  registration: "registered" | "not_registered" | "unknown";
  lifting_start: string | null;
  weigh_in_at: string | null;
  flight: string | null;
  session_label?: string | null;
  equipment_event?: string | null;
  release_policy: "approve_all" | "auto_routine";
  rules: FederationRules;
};

const LEVELS = [
  ["international", "International"],
  ["national", "National"],
  ["regional", "Regional"],
  ["provincial", "Provincial"],
  ["local", "Local"],
] as const;

export function emptyCompetition(
  prefill: Partial<CompetitionFormValues> = {},
): CompetitionFormValues {
  return {
    name: "",
    meet_date: "",
    meet_end_date: null,
    federation: null,
    division: null,
    weight_class: null,
    location: null,
    level: null,
    objective: null,
    objective_note: null,
    target_total_kg: null,
    target_place: null,
    qualification_total_kg: null,
    records_note: null,
    registration: "unknown",
    lifting_start: null,
    weigh_in_at: null,
    flight: null,
    session_label: null,
    equipment_event: null,
    release_policy: "approve_all",
    rules: rulesFor(prefill.federation ?? null),
    ...prefill,
  };
}

const num = (v: string) => (v.trim() === "" ? null : Number(v));
const txt = (v: string) => (v.trim() === "" ? null : v.trim());

export function CompetitionForm({
  open,
  title,
  initial,
  saving,
  onSave,
  onClose,
}: {
  open: boolean;
  title: string;
  initial: CompetitionFormValues;
  saving: boolean;
  onSave: (v: CompetitionFormValues) => void;
  onClose: () => void;
}) {
  const [v, setV] = useState(initial);
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (open) setV(initial);
  }, [open, initial]);
  const set = <K extends keyof CompetitionFormValues>(k: K, x: CompetitionFormValues[K]) =>
    setV((p) => ({ ...p, [k]: x }));
  const valid = v.name.trim().length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(v.meet_date);

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-lg"
        data-competition-form
      >
        <SheetHeader className="text-left">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>
            Only the name and date are needed. Cleo schedules the preparation from the date.
          </SheetDescription>
        </SheetHeader>
        <form
          className="mt-4 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) onSave(v);
          }}
        >
          <Field label="Meet">
            <Input
              value={v.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="Western Canadian Championships"
              autoComplete="off"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date">
              <Input
                type="date"
                value={v.meet_date}
                onChange={(e) => set("meet_date", e.target.value)}
              />
            </Field>
            <Field label="Last day (multi-day)">
              <Input
                type="date"
                value={v.meet_end_date ?? ""}
                onChange={(e) => set("meet_end_date", e.target.value || null)}
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Federation">
              <Input
                value={v.federation ?? ""}
                onChange={(e) =>
                  setV((p) => ({
                    ...p,
                    federation: txt(e.target.value),
                    rules: p.rules.confirmed ? p.rules : rulesFor(txt(e.target.value)),
                  }))
                }
                placeholder="CPU, CanPL, USAPL…"
              />
            </Field>
            <Field label="Weight class">
              <Input
                value={v.weight_class ?? ""}
                onChange={(e) => set("weight_class", txt(e.target.value))}
                placeholder="83"
                inputMode="decimal"
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Level">
              <select
                className="h-10 w-full rounded-lg border border-input bg-background px-3 text-[14px]"
                value={v.level ?? ""}
                onChange={(e) => set("level", e.target.value || null)}
              >
                <option value="">From the name</option>
                {LEVELS.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Objective">
              <select
                className="h-10 w-full rounded-lg border border-input bg-background px-3 text-[14px]"
                value={v.objective ?? ""}
                onChange={(e) => set("objective", (e.target.value || null) as Objective | null)}
              >
                <option value="">Not set</option>
                {(Object.entries(OBJECTIVE_LABEL) as [Objective, string][]).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Target total (kg)">
              <Input
                inputMode="decimal"
                value={v.target_total_kg ?? ""}
                onChange={(e) => set("target_total_kg", num(e.target.value))}
              />
            </Field>
            <Field label="Target place">
              <Input
                inputMode="numeric"
                value={v.target_place ?? ""}
                onChange={(e) => set("target_place", num(e.target.value))}
              />
            </Field>
            <Field label="Qualifying (kg)">
              <Input
                inputMode="decimal"
                value={v.qualification_total_kg ?? ""}
                onChange={(e) => set("qualification_total_kg", num(e.target.value))}
              />
            </Field>
          </div>
          <Field label="Registered">
            <div className="inline-flex rounded-lg bg-secondary p-0.5 text-[13px]">
              {(["registered", "not_registered", "unknown"] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => set("registration", r)}
                  className={`rounded-md px-3 py-1.5 ${v.registration === r ? "bg-background font-medium shadow-sm" : "text-muted-foreground"}`}
                >
                  {r === "registered" ? "Yes" : r === "not_registered" ? "Not yet" : "Don't know"}
                </button>
              ))}
            </div>
          </Field>

          <div className="space-y-3 rounded-xl border border-border p-3" data-meet-logistics>
            <h3 className="text-sm font-medium">Meet-day logistics</h3>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Division">
                  <Input
                    value={v.division ?? ""}
                    onChange={(e) => set("division", txt(e.target.value))}
                    placeholder="Open, Junior…"
                  />
                </Field>
                <Field label="Venue">
                  <Input
                    value={v.location ?? ""}
                    onChange={(e) => set("location", txt(e.target.value))}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Session">
                  <Input value={v.session_label ?? ""} onChange={(e) => set("session_label", txt(e.target.value))} placeholder="Session 2" maxLength={40} />
                </Field>
                <Field label="Equipment / event">
                  <Input value={v.equipment_event ?? ""} onChange={(e) => set("equipment_event", txt(e.target.value))} placeholder="Unequipped (3 Lift)" maxLength={100} />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Weigh-in">
                  <Input
                    type="time"
                    value={v.weigh_in_at ?? ""}
                    onChange={(e) => set("weigh_in_at", e.target.value || null)}
                  />
                </Field>
                <Field label="Lifting starts">
                  <Input
                    type="time"
                    value={v.lifting_start ?? ""}
                    onChange={(e) => set("lifting_start", e.target.value || null)}
                  />
                </Field>
                <Field label="Flight">
                  <Input
                    value={v.flight ?? ""}
                    onChange={(e) => set("flight", txt(e.target.value))}
                    placeholder="B"
                  />
                </Field>
              </div>
          </div>
          <button
            type="button"
            className="text-[13px] font-medium text-muted-foreground underline-offset-2 hover:underline"
            onClick={() => setMore((m) => !m)}
          >
            {more ? "Fewer details" : "More details: rules, release"}
          </button>
          {more ? (
            <div className="space-y-4">
              <Field label="Objective notes">
                <Textarea
                  rows={2}
                  value={v.objective_note ?? ""}
                  onChange={(e) => set("objective_note", txt(e.target.value))}
                  placeholder="What matters most at this meet"
                />
              </Field>
              <RecordReferences value={v.records_note} eligibilityKey={recordEligibilityKey(v)} onChange={value => set("records_note", value)} />
              <div className="rounded-xl border border-border p-3" data-rules>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[14px] font-medium">Meet rules</p>
                    <p className="text-[12px] text-muted-foreground">{v.rules.source}</p>
                  </div>
                  <label className="flex items-center gap-2 text-[13px]">
                    <Switch
                      checked={v.rules.confirmed}
                      onCheckedChange={(c) => set("rules", { ...v.rules, confirmed: c })}
                    />
                    Confirmed
                  </label>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-3">
                  <Field label="Increment (kg)">
                    <Input
                      inputMode="decimal"
                      value={v.rules.incrementKg}
                      onChange={(e) =>
                        set("rules", { ...v.rules, incrementKg: Number(e.target.value) || 2.5 })
                      }
                    />
                  </Field>
                  <Field label="Weigh-in (hours before)">
                    <Input
                      inputMode="numeric"
                      value={v.rules.weighInHours ?? ""}
                      onChange={(e) =>
                        set("rules", { ...v.rules, weighInHours: num(e.target.value) })
                      }
                    />
                  </Field>
                  <Field label="Tie-break">
                    <select
                      className="h-10 w-full rounded-lg border border-input bg-background px-2 text-[13px]"
                      value={v.rules.tieBreak}
                      onChange={(e) =>
                        set("rules", {
                          ...v.rules,
                          tieBreak: e.target.value as FederationRules["tieBreak"],
                        })
                      }
                    >
                      <option value="lighter_bodyweight">Lighter lifter</option>
                      <option value="lot_number">Lot number</option>
                      <option value="unknown">Not sure</option>
                    </select>
                  </Field>
                </div>
              </div>
              <label className="flex items-start justify-between gap-3 rounded-xl border border-border p-3">
                <span>
                  <span className="block text-[14px] font-medium">
                    Send routine updates by themselves
                  </span>
                  <span className="block text-[12px] text-muted-foreground">
                    Low-risk preparation updates go to the athlete as automated updates. The game
                    plan, its confirmation and the debrief always wait for you.
                  </span>
                </span>
                <Switch
                  checked={v.release_policy === "auto_routine"}
                  onCheckedChange={(c) => set("release_policy", c ? "auto_routine" : "approve_all")}
                />
              </label>
            </div>
          ) : null}

          <div className="flex gap-2 pt-2">
            <Button type="submit" disabled={!valid} loading={saving}>
              Save
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-[12px] text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

function RecordReferences({ value, eligibilityKey, onChange }: { value: string | null; eligibilityKey: string; onChange: (value: string | null) => void }) {
  const { note, targets } = readRecordReferences(value);
  function update(index: number, patch: Partial<RecordTarget>) {
    onChange(saveRecordReferences(note, targets.map((target, i) => i === index ? { ...target, ...patch } : target)));
  }
  return <details className="space-y-2 rounded-xl border border-border p-3">
    <summary className="cursor-pointer text-sm font-medium">Record references</summary>
    <Input aria-label="Record notes" value={note} maxLength={800} placeholder="Record notes" onChange={e => onChange(saveRecordReferences(e.target.value, targets))} />
    {targets.map((target, index) => {
      return <details key={index} className="space-y-2 border-t pt-1 text-sm">
        <summary className="cursor-pointer capitalize">{target.title || target.lift}{target.kg ? ` · ${target.kg} kg` : ""}</summary>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Lift or total"><select className="h-9 w-full rounded-md border bg-background px-2" value={target.lift}
            onChange={e => update(index, { lift: e.target.value as RecordTarget["lift"], eligibilityKey: null })}>
            {TARGET_LIFTS.map(lift => <option key={lift} value={lift}>{lift}</option>)}
          </select></Field>
          <Field label="Record level"><select className="h-9 w-full rounded-md border bg-background px-2" value={target.level ?? ""}
            onChange={e => update(index, { level: (e.target.value || undefined) as RecordTarget["level"], eligibilityKey: null })}>
            <option value="">Choose level</option>
            {RECORD_LEVELS.map(level => <option key={level} value={level}>{RECORD_LEVEL_LABEL[level]}</option>)}
          </select></Field>
          <Field label="Record and category"><Input value={target.title} maxLength={100} onChange={e => update(index, { title: e.target.value, eligibilityKey: null })} /></Field>
          <Field label="Current record (kg)"><Input type="number" min={0.5} max={2000} step="any" value={target.kg ?? ""}
            onChange={e => update(index, { kg: e.target.valueAsNumber > 0 && e.target.valueAsNumber <= 2000 ? e.target.valueAsNumber : null, eligibilityKey: null })} /></Field>
          <Field label="Official source URL"><Input type="url" maxLength={240} value={target.source} onChange={e => update(index, { source: e.target.value, eligibilityKey: null })} /></Field>
          <Field label="Verified on"><Input type="date" value={target.verifiedOn} onChange={e => update(index, { verifiedOn: e.target.value, eligibilityKey: null })} /></Field>
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={target.eligibilityKey === eligibilityKey}
            onChange={e => update(index, { eligibilityKey: e.target.checked ? eligibilityKey : null })} /> Confirm this athlete and meet are eligible for this record
        </label>
        <Button type="button" size="sm" variant="ghost" onClick={() =>
          onChange(saveRecordReferences(note, targets.filter((_, i) => i !== index)))}>Remove reference</Button>
      </details>;
    })}
    <Button type="button" size="sm" variant="outline" disabled={targets.length >= 24} onClick={() =>
      onChange(saveRecordReferences(note, [...targets, { lift: "total", title: "", kg: null, source: "", verifiedOn: "", eligibilityKey: null }]))}>
      Add a record reference
    </Button>
  </details>;
}
