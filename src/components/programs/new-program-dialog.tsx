import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronDown, Copy, FilePlus2, LayoutList, ListChecks, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { EditWithAiSheet } from "@/components/program-ai/edit-with-ai";
import { createTemplate, type TrainingStyle } from "@/lib/pl-programs";
import { cn } from "@/lib/utils";
import {
  BLOCK_TYPE_CHOICES, DEFAULT_GENERAL, DEFAULT_PL, DEFAULT_BB, MAX_BLOCKS, MAX_WEEKS, PRIORITY_MUSCLES, SPLIT_LABEL,
  clampBlock, defaultStructure, generatorInstruction, modeForStyle, scaffoldPayload, specRanges, suggestSplit,
  type BlockSpec, type BodybuildingSpec, type GeneralSpec, type GeneratorMode, type PowerliftingSpec, type Split, type StartMode,
} from "@/lib/programs/new-program";

const STYLES: { v: TrainingStyle; label: string }[] = [
  { v: "powerlifting", label: "Powerlifting" },
  { v: "bodybuilding", label: "Bodybuilding" },
  { v: "strength", label: "Strength" },
  { v: "hybrid", label: "Powerbuilding / hybrid" },
  { v: "lifestyle", label: "General fitness" },
  { v: "conditioning", label: "Conditioning" },
  { v: "rehab", label: "Rehab / pivot" },
  { v: "custom", label: "Other" },
];

const STARTS: { key: StartMode; label: string; detail: string; Icon: typeof FilePlus2 }[] = [
  { key: "blank", label: "Blank", detail: "Build it yourself", Icon: FilePlus2 },
  { key: "structure", label: "Structure", detail: "Blocks, weeks and days", Icon: LayoutList },
  { key: "full", label: "Full program", detail: "Filled in for you", Icon: ListChecks },
];

const pill = (on: boolean) => cn(
  "h-9 min-w-9 rounded-lg px-2.5 text-sm font-medium transition",
  on ? "bg-foreground text-background" : "bg-secondary text-foreground hover:bg-secondary/80",
);

/**
 * New program: three starts, one builder. Every start creates an ordinary
 * library program and opens it in the builder; nothing is assigned or scheduled
 * here. "Full program" also opens Edit with AI on it with the instruction written
 * from these choices, so the coach sends it and reviews every change.
 */
export function NewProgramDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; onCreated: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [style, setStyle] = useState<TrainingStyle>("powerlifting");
  const [start, setStart] = useState<StartMode>("structure");
  const [days, setDays] = useState(4);
  const [weeks, setWeeks] = useState(4);
  const [blocks, setBlocks] = useState<BlockSpec[]>(() => defaultStructure("powerlifting"));
  const [blocksTouched, setBlocksTouched] = useState(false);
  const [mode, setMode] = useState<GeneratorMode>("powerlifting");
  const [pl, setPl] = useState<PowerliftingSpec>(DEFAULT_PL);
  const [bb, setBb] = useState<BodybuildingSpec>(DEFAULT_BB(4));
  const [general, setGeneral] = useState<GeneralSpec>(DEFAULT_GENERAL);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [generate, setGenerate] = useState<{ id: string; name: string; instruction: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(""); setStyle("powerlifting"); setStart("structure"); setDays(4); setWeeks(4);
    setBlocks(defaultStructure("powerlifting")); setBlocksTouched(false); setMode("powerlifting");
    setPl(DEFAULT_PL); setBb(DEFAULT_BB(4)); setGeneral(DEFAULT_GENERAL); setCustom("");
  }, [open]);

  // the style suggests the generator and, until the coach edits it, the structure
  const pickStyle = (s: TrainingStyle) => {
    setStyle(s);
    const m = modeForStyle(s);
    setMode(m);
    if (!blocksTouched) setBlocks(defaultStructure(m, days));
  };
  const editBlocks = (next: BlockSpec[]) => { setBlocks(next.map(clampBlock)); setBlocksTouched(true); };
  const setBlock = (i: number, patch: Partial<BlockSpec>) => editBlocks(blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= blocks.length) return;
    const next = [...blocks];
    [next[i], next[j]] = [next[j], next[i]];
    editBlocks(next);
  };
  const ranges = specRanges(blocks);
  const total = blocks.reduce((n, b) => n + clampBlock(b).weeks, 0);
  const split: Split | null = mode === "bodybuilding" && start === "full" ? bb.split : null;

  const create = async () => {
    const title = name.trim();
    if (!title) { toast.error("Give the program a name"); return; }
    setBusy(true);
    try {
      const specs = start === "blank" ? [{ type: "Custom", weeks, days }] : blocks;
      const s = scaffoldPayload(specs, split);
      const tpl = await createTemplate({
        name: title, template_type: s.template_type, training_style: style, weeks: s.weeks, days_per_week: s.days,
        payload: s.payload,
      });
      onCreated();
      void qc.invalidateQueries({ queryKey: ["pl-templates"] });
      if (start === "full") {
        setGenerate({ id: tpl.id, name: title, instruction: generatorInstruction({ mode, blocks: specs, pl, bb, general, custom }) });
        onOpenChange(false);
        return;
      }
      onOpenChange(false);
      navigate({ to: "/admin/program-library/$templateId", params: { templateId: tpl.id } });
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't create it");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => { if (!busy) onOpenChange(v); }}>
        <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto" data-new-program-dialog>
          <DialogHeader><DialogTitle>New program</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-[minmax(0,1fr)_10rem] gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="np-name">Name</Label>
                <Input id="np-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. 12-week meet prep" className="h-11 text-base" />
              </div>
              <div className="space-y-1.5">
                <Label>Style</Label>
                <Select value={style} onValueChange={(v) => pickStyle(v as TrainingStyle)}>
                  <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                  <SelectContent>{STYLES.map((s) => <SelectItem key={s.v} value={s.v}>{s.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Start with">
              {STARTS.map(({ key, label, detail, Icon }) => (
                <button
                  key={key} type="button" role="radio" aria-checked={start === key} onClick={() => setStart(key)} data-new-program-start={key}
                  className={cn("rounded-xl border px-2.5 py-2 text-left transition", start === key ? "border-foreground bg-secondary/60" : "border-border hover:bg-secondary/40")}
                >
                  <Icon className="h-4 w-4 text-muted-foreground" />
                  <span className="mt-1 block text-[13px] font-semibold">{label}</span>
                  <span className="block text-[11px] leading-tight text-muted-foreground">{detail}</span>
                </button>
              ))}
            </div>

            {start === "blank" ? (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Days a week</Label>
                  <div className="flex flex-wrap gap-1">{[1, 2, 3, 4, 5, 6, 7].map((d) => <button key={d} type="button" className={pill(days === d)} aria-pressed={days === d} onClick={() => setDays(d)}>{d}</button>)}</div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="np-weeks">Weeks</Label>
                  <Input id="np-weeks" inputMode="numeric" value={String(weeks)} onChange={(e) => setWeeks(Math.max(1, Math.min(MAX_WEEKS, Number(e.target.value.replace(/\D/g, "")) || 1)))} className="h-11 w-24 text-base" />
                </div>
              </div>
            ) : (
              <section className="space-y-2" data-new-program-blocks>
                <div className="flex items-baseline justify-between">
                  <Label>Blocks</Label>
                  <span className="text-[12px] text-muted-foreground tabular-nums" data-new-program-total>{total} weeks in all</span>
                </div>
                <ul className="space-y-1.5">
                  {blocks.map((b, i) => (
                    <li key={i} className="rounded-xl border border-border p-2" data-new-program-block={i}>
                      <div className="flex items-center gap-1.5">
                        <Select value={b.type} onValueChange={(v) => setBlock(i, { type: v })}>
                          <SelectTrigger className="h-9 min-w-0 flex-1"><SelectValue /></SelectTrigger>
                          <SelectContent>{BLOCK_TYPE_CHOICES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                        </Select>
                        <Button size="icon" variant="ghost" className="h-9 w-9" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-4 w-4" /></Button>
                        <Button size="icon" variant="ghost" className="h-9 w-9" aria-label="Move down" disabled={i === blocks.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-4 w-4" /></Button>
                        <Button size="icon" variant="ghost" className="h-9 w-9" aria-label="Duplicate block" disabled={blocks.length >= MAX_BLOCKS} onClick={() => editBlocks([...blocks.slice(0, i + 1), { ...b }, ...blocks.slice(i + 1)])}><Copy className="h-4 w-4" /></Button>
                        <Button size="icon" variant="ghost" className="h-9 w-9" aria-label="Remove block" disabled={blocks.length <= 1} onClick={() => editBlocks(blocks.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
                        <label className="inline-flex items-center gap-1.5">Weeks
                          <Input inputMode="numeric" aria-label={`Block ${i + 1} weeks`} value={String(b.weeks)} onChange={(e) => setBlock(i, { weeks: Number(e.target.value.replace(/\D/g, "")) || 1 })} className="h-8 w-14 text-center text-sm" />
                        </label>
                        <label className="inline-flex items-center gap-1.5">Days a week
                          <Select value={String(b.days)} onValueChange={(v) => setBlock(i, { days: Number(v) })}>
                            <SelectTrigger className="h-8 w-16" aria-label={`Block ${i + 1} days a week`}><SelectValue /></SelectTrigger>
                            <SelectContent>{[1, 2, 3, 4, 5, 6, 7].map((d) => <SelectItem key={d} value={String(d)}>{d}</SelectItem>)}</SelectContent>
                          </Select>
                        </label>
                        <span className="ml-auto tabular-nums" data-new-program-range>{ranges[i]}</span>
                      </div>
                    </li>
                  ))}
                </ul>
                <Button variant="outline" size="sm" className="h-9" disabled={blocks.length >= MAX_BLOCKS} onClick={() => editBlocks([...blocks, { type: "Custom", weeks: 4, days: blocks[blocks.length - 1]?.days ?? 4 }])}>
                  <Plus className="mr-1 h-4 w-4" /> Add block
                </Button>
              </section>
            )}

            {start === "full" && (
              <section className="space-y-3 rounded-xl border border-border p-3" data-new-program-generator={mode}>
                <div className="flex gap-1" role="radiogroup" aria-label="Generator">
                  {(["powerlifting", "bodybuilding", "general"] as GeneratorMode[]).map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={mode === m} className={pill(mode === m)} onClick={() => setMode(m)}>
                      {m === "powerlifting" ? "Powerlifting" : m === "bodybuilding" ? "Bodybuilding" : "General / custom"}
                    </button>
                  ))}
                </div>

                {mode === "powerlifting" && (
                  <div className="space-y-2.5">
                    {(["squat", "bench", "deadlift"] as const).map((lift) => (
                      <div key={lift} className="flex items-center justify-between gap-2">
                        <span className="text-sm">{lift.charAt(0).toUpperCase() + lift.slice(1)} days a week</span>
                        <div className="flex gap-1">{[1, 2, 3, 4].map((n) => <button key={n} type="button" className={pill(pl[lift] === n)} aria-pressed={pl[lift] === n} onClick={() => setPl({ ...pl, [lift]: n })}>{n}</button>)}</div>
                      </div>
                    ))}
                    <Collapsible>
                      <CollapsibleTrigger className="inline-flex items-center gap-1 text-[12px] font-medium text-muted-foreground">More <ChevronDown className="h-3.5 w-3.5" /></CollapsibleTrigger>
                      <CollapsibleContent className="mt-2 space-y-2">
                        <Labeled label="Exposures">
                          <Select value={pl.exposures} onValueChange={(v) => setPl({ ...pl, exposures: v as PowerliftingSpec["exposures"] })}>
                            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="primary_secondary">Primary + secondary</SelectItem>
                              <SelectItem value="primary_secondary_tertiary">Primary + secondary + tertiary</SelectItem>
                              <SelectItem value="primary_variation">Primary + weak-point variations</SelectItem>
                            </SelectContent>
                          </Select>
                        </Labeled>
                        <Labeled label="Accessories">
                          <Select value={pl.accessories} onValueChange={(v) => setPl({ ...pl, accessories: v as PowerliftingSpec["accessories"] })}>
                            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                            <SelectContent><SelectItem value="minimal">Minimal</SelectItem><SelectItem value="moderate">Moderate</SelectItem><SelectItem value="high">High</SelectItem></SelectContent>
                          </Select>
                        </Labeled>
                        <Labeled label="Progression">
                          <Select value={pl.progression} onValueChange={(v) => setPl({ ...pl, progression: v as PowerliftingSpec["progression"] })}>
                            <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                            <SelectContent><SelectItem value="rpe">RPE</SelectItem><SelectItem value="percent">Percentages</SelectItem><SelectItem value="top_set_backoff">Top set + back-offs</SelectItem></SelectContent>
                          </Select>
                        </Labeled>
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                )}

                {mode === "bodybuilding" && (
                  <div className="space-y-2.5">
                    <Labeled label="Split">
                      <Select value={bb.split} onValueChange={(v) => setBb({ ...bb, split: v as Split })}>
                        <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {(Object.keys(SPLIT_LABEL) as Split[]).map((s) => (
                            <SelectItem key={s} value={s}>{SPLIT_LABEL[s]}{s === suggestSplit(blocks[0]?.days ?? 4) ? " (suggested)" : ""}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Labeled>
                    <div className="space-y-1">
                      <span className="text-[12px] text-muted-foreground">Priority muscles</span>
                      <div className="flex flex-wrap gap-1">
                        {PRIORITY_MUSCLES.map((m) => {
                          const on = bb.priorities.includes(m);
                          return <button key={m} type="button" className={pill(on)} aria-pressed={on} onClick={() => setBb({ ...bb, priorities: on ? bb.priorities.filter((x) => x !== m) : [...bb.priorities, m] })}>{m}</button>;
                        })}
                      </div>
                    </div>
                    <Labeled label="Keep these exercises">
                      <Input value={bb.locked} onChange={(e) => setBb({ ...bb, locked: e.target.value })} placeholder="e.g. Hack Squat, Incline DB Press" className="h-9" />
                    </Labeled>
                  </div>
                )}

                {mode === "general" && (
                  <div className="space-y-2">
                    <Labeled label="Goals"><Input value={general.goals} onChange={(e) => setGeneral({ ...general, goals: e.target.value })} placeholder="e.g. lose fat, feel strong, run a 10k" className="h-9" /></Labeled>
                    <Labeled label="Experience">
                      <Select value={general.experience} onValueChange={(v) => setGeneral({ ...general, experience: v as GeneralSpec["experience"] })}>
                        <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="beginner">Beginner</SelectItem><SelectItem value="intermediate">Intermediate</SelectItem><SelectItem value="advanced">Advanced</SelectItem></SelectContent>
                      </Select>
                    </Labeled>
                    <Labeled label="Equipment"><Input value={general.equipment} onChange={(e) => setGeneral({ ...general, equipment: e.target.value })} className="h-9" /></Labeled>
                    <Labeled label="Work around"><Input value={general.limitations} onChange={(e) => setGeneral({ ...general, limitations: e.target.value })} placeholder="e.g. sore left shoulder" className="h-9" /></Labeled>
                  </div>
                )}

                <Labeled label="Anything else (optional)">
                  <Textarea value={custom} onChange={(e) => setCustom(e.target.value)} rows={2} placeholder="Your own instructions. No client names or health details." />
                </Labeled>
                <p className="text-[11px] text-muted-foreground">You'll send this to Cleo and review every change before it's kept.</p>
              </section>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button disabled={busy} onClick={() => void create()} data-new-program-create>
              {busy ? "Creating…" : start === "full" ? "Create and fill in" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {generate && (
        <EditWithAiSheet
          open
          onOpenChange={(v) => {
            if (v) return;
            const id = generate.id;
            setGenerate(null);
            navigate({ to: "/admin/program-library/$templateId", params: { templateId: id } });
          }}
          target={{ kind: "template", templateId: generate.id }}
          title={generate.name}
          initialText={generate.instruction}
          onApplied={() => { void qc.invalidateQueries({ queryKey: ["pl-templates"] }); }}
        />
      )}
    </>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-[12px] text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
