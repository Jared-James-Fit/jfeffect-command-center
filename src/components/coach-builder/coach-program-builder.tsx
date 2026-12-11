/**
 * The coach's program builder: a few questions (days, which of squat, bench
 * and deadlift each day, how many variations and accessories, the blocks),
 * a program built from the exercise library, swaps per block, then Create.
 * No AI: the same answers always build the same program.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeftRight, Loader2, Minus, Plus, RotateCcw, Search, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app-shell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { DateField } from "@/components/ui/date-field";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { useBuilderExerciseLibrary } from "@/lib/builder-exercise-library";
import { clientTrainingScheduleKey } from "@/lib/use-client-training-schedule";
import { coachBuildProgramFn, coachGeneratorProfileFn } from "@/lib/coach-builder/coach-builder.functions";
import {
  BLOCK_FOCUSES, FOCUS_LABEL, LIFTS, LIFT_LABEL, LIMITS,
  buildPlan, cleanReps, defaultDays, defaultSetup, indexLibrary, normalizeSetup, setupProblems, smartDay, swapInPlan, swapOptions, withSmartRx,
  type AthleteProfile, type BlockSpec, type CoachBuilderSetup, type CoachPlan, type DaySpec, type ExerciseRx, type LibraryExercise, type Lift, type PlanExercise,
} from "@/lib/coach-builder/build";

function nextMonday(): string {
  const d = new Date();
  const add = ((8 - d.getDay()) % 7) || 7;
  d.setDate(d.getDate() + add);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const ROLE_LABEL: Record<PlanExercise["role"], string> = { Competition: "Main", Variation: "Variation", Accessory: "Accessory" };

const GOAL_LABEL: Record<NonNullable<AthleteProfile["goal"]>, string> = { strength: "strength", muscle: "muscle", both: "strength and muscle", general: "general fitness" };

/** What on the client's account the optimal prescriptions were set from, as short facts. */
export function profileFacts(p: AthleteProfile | null | undefined): string[] {
  if (!p) return [];
  const out: string[] = [];
  if (p.level) out.push(p.level);
  if (p.goal) out.push(`goal: ${GOAL_LABEL[p.goal]}`);
  if (p.age != null) out.push(`age ${p.age}`);
  if (p.sessionMinutes) out.push(`${p.sessionMinutes}-min sessions`);
  if (p.weeksToMeet != null) out.push(`${p.meetName ?? "meet"} in ${p.weeksToMeet} wk`);
  if (p.painAreas.length) out.push(`recent ${p.painAreas.join(", ").replace(/_/g, " ")} pain`);
  return out;
}

const rxLine = (rx: ExerciseRx | undefined) =>
  rx ? `${rx.sets} × ${rx.reps}${rx.rpe != null ? ` @ RPE ${rx.rpe}` : rx.rir != null ? ` · ${rx.rir} RIR` : ""}` : "";

function Stepper({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (n: number) => void; label: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm">{label}</span>
      <div className="flex items-center gap-1">
        <Button type="button" size="icon" variant="outline" className="h-9 w-9" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)}>
          <Minus className="h-4 w-4" />
        </Button>
        <span className="w-7 text-center text-sm font-semibold tabular-nums">{value}</span>
        <Button type="button" size="icon" variant="outline" className="h-9 w-9" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)}>
          <Plus className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

function Chip({ active, onClick, children, label }: { active: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      onClick={onClick}
      className={cn(
        "min-h-[40px] rounded-full border px-4 text-sm font-semibold transition-colors",
        active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-muted",
      )}
    >
      {children}
    </button>
  );
}

export function CoachProgramBuilder({ clientId }: { clientId: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const build = useServerFn(coachBuildProgramFn);
  const { data: library, isLoading: libraryLoading } = useBuilderExerciseLibrary();
  const { data: client } = useQuery({
    queryKey: ["client", clientId, "builder-name"],
    queryFn: async () => (await supabase.from("clients").select("id, full_name").eq("id", clientId).maybeSingle()).data,
  });
  const index = useMemo(() => indexLibrary((library ?? []) as LibraryExercise[]), [library]);
  const loadProfile = useServerFn(coachGeneratorProfileFn);
  const { data: profile, isLoading: profileLoading } = useQuery({
    queryKey: ["coach-generator-profile", clientId],
    queryFn: () => loadProfile({ data: { clientId } }),
    staleTime: 60_000,
  });

  const [setup, setSetup] = useState<CoachBuilderSetup>(defaultSetup);
  const [startDate, setStartDate] = useState(nextMonday);
  const [plan, setPlan] = useState<CoachPlan | null>(null);
  const [blockTab, setBlockTab] = useState(0);
  const [swapAt, setSwapAt] = useState<{ block: number; day: number; index: number } | null>(null);
  const [overlap, setOverlap] = useState<{ name: string; until: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [editAt, setEditAt] = useState<{ block: number; day: number; index: number } | null>(null);
  const touched = useRef(false);
  // their training days from Goals & Setup, until the coach picks a number
  useEffect(() => {
    const n = profile?.daysPerWeek;
    if (touched.current || !n) return;
    setSetup((s) => ({ ...s, days: defaultDays(Math.min(LIMITS.days[1], Math.max(LIMITS.days[0], n))) }));
  }, [profile?.daysPerWeek]);
  const totalWeeks = setup.blocks.reduce((n, b) => n + b.weeks, 0);

  const problems = setupProblems(normalizeSetup(setup));
  const backTo = `/admin/clients/${clientId}?tab=training`;
  const first = client?.full_name?.split(" ")[0] ?? "them";

  const setDay = (i: number, patch: Partial<DaySpec>) => setSetup((s) => ({ ...s, days: s.days.map((d, di) => (di === i ? { ...d, ...patch } : d)) }));
  const setBlock = (i: number, patch: Partial<BlockSpec>) => setSetup((s) => ({ ...s, blocks: s.blocks.map((b, bi) => (bi === i ? { ...b, ...patch } : b)) }));
  const setDayCount = (n: number) => {
    touched.current = true;
    setSetup((s) => {
      const fresh = defaultDays(n);
      return { ...s, days: fresh.map((d, i) => s.days[i] ?? d) };
    });
  };
  const toggleLift = (i: number, lift: Lift) => {
    const d = setup.days[i];
    setDay(i, { lifts: d.lifts.includes(lift) ? d.lifts.filter((l) => l !== lift) : LIFTS.filter((l) => l === lift || d.lifts.includes(l)) });
  };

  const runBuild = () => {
    const next = withSmartRx(buildPlan(setup, index), profile ?? null);
    setPlan(next);
    setBlockTab(0);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const create = async (allowOverlap: boolean) => {
    if (!plan) return;
    setSaving(true);
    try {
      const r = await build({ data: { clientId, startDate, allowOverlap, plan } });
      if (!r.ok) {
        setOverlap(r.overlap);
        return;
      }
      await qc.invalidateQueries({ queryKey: clientTrainingScheduleKey(clientId) });
      toast.success(r.placedOnTrainingDays ? `Program created and placed on ${first}'s training days` : "Program created");
      void navigate({ to: "/admin/clients/$id", params: { id: clientId }, search: { tab: "training" } as any });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't create the program");
    } finally {
      setSaving(false);
    }
  };

  // ------------------------------------------------------------ questions
  if (!plan) {
    return (
      <div className="mx-auto w-full max-w-2xl space-y-4 pb-28">
        <PageHeader title="Program generator" subtitle={client?.full_name ?? ""} backTo={backTo} backLabel="Training" />

        <Card className="space-y-3 p-4">
          <Label htmlFor="cb-name">Program name</Label>
          <Input id="cb-name" placeholder="e.g. Off-season strength" value={setup.programName} maxLength={80} onChange={(e) => setSetup((s) => ({ ...s, programName: e.target.value }))} />
          <div className="space-y-2 pt-1">
            <Label>Start date</Label>
            <DateField value={startDate} onChange={setStartDate} aria-label="Start date" />
          </div>
        </Card>

        <ProfileCard profile={profile} loading={profileLoading} first={first} totalWeeks={totalWeeks} lastFocus={setup.blocks[setup.blocks.length - 1]?.focus} />

        <Card className="space-y-3 p-4">
          <div>
            <h2 className="text-base font-bold">Training days per week</h2>
            <p className="text-xs text-muted-foreground">
              {profile?.daysPerWeek ? `${first} said ${profile.daysPerWeek} in Goals & Setup. ` : ""}Workouts land on their committed training days.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {Array.from({ length: LIMITS.days[1] - LIMITS.days[0] + 1 }, (_, i) => i + LIMITS.days[0]).map((n) => (
              <Chip key={n} active={setup.days.length === n} onClick={() => setDayCount(n)}>{n}</Chip>
            ))}
          </div>
        </Card>

        <div className="space-y-3">
          <h2 className="px-1 text-base font-bold">Each day</h2>
          {setup.days.map((d, i) => (
            <Card key={i} className="space-y-3 p-4" data-testid={`cb-day-${i + 1}`}>
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold">Day {i + 1}</span>
                <span className="text-xs text-muted-foreground">{d.lifts.length + d.variations + d.accessories} exercises</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {LIFTS.map((l) => (
                  <Chip key={l} active={d.lifts.includes(l)} onClick={() => toggleLift(i, l)}>{LIFT_LABEL[l]}</Chip>
                ))}
              </div>
              <Stepper label="Variations" value={d.variations} min={0} max={LIMITS.variations} onChange={(n) => setDay(i, { variations: n })} />
              <Stepper label="Accessories" value={d.accessories} min={0} max={LIMITS.accessories} onChange={(n) => setDay(i, { accessories: n })} />
            </Card>
          ))}
        </div>

        <div className="space-y-3">
          <h2 className="px-1 text-base font-bold">Blocks</h2>
          {setup.blocks.map((b, i) => (
            <Card key={i} className="space-y-3 p-4">
              <div className="flex items-center gap-2">
                <Input aria-label={`Block ${i + 1} name`} value={b.name} maxLength={60} onChange={(e) => setBlock(i, { name: e.target.value })} />
                {setup.blocks.length > 1 && (
                  <Button type="button" size="icon" variant="ghost" aria-label={`Remove block ${i + 1}`} onClick={() => setSetup((s) => ({ ...s, blocks: s.blocks.filter((_, bi) => bi !== i) }))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {BLOCK_FOCUSES.map((f) => (
                  <Chip key={f} active={b.focus === f} onClick={() => setBlock(i, { focus: f })}>{FOCUS_LABEL[f]}</Chip>
                ))}
              </div>
              <Stepper label="Weeks" value={b.weeks} min={LIMITS.weeks[0]} max={LIMITS.weeks[1]} onChange={(n) => setBlock(i, { weeks: n })} />
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor={`cb-deload-${i}`} className="text-sm font-normal">Deload the last week</Label>
                <Switch id={`cb-deload-${i}`} checked={b.deloadLastWeek} disabled={b.weeks < 3} onCheckedChange={(v) => setBlock(i, { deloadLastWeek: v })} />
              </div>
            </Card>
          ))}
          {setup.blocks.length < LIMITS.blocks && (
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px] w-full"
              onClick={() =>
                setSetup((s) => {
                  const last = s.blocks[s.blocks.length - 1];
                  const focus = last?.focus === "hypertrophy" ? "strength" : "peak";
                  return { ...s, blocks: [...s.blocks, { name: FOCUS_LABEL[focus], weeks: focus === "peak" ? 3 : 4, focus, deloadLastWeek: focus !== "peak" }] };
                })
              }
            >
              <Plus className="mr-2 h-4 w-4" /> Add a block
            </Button>
          )}
        </div>

        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background/95 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] backdrop-blur">
          <div className="mx-auto max-w-2xl space-y-1">
            {problems[0] && <p role="alert" className="text-xs text-destructive">{problems[0]}</p>}
            <Button className="min-h-[48px] w-full" disabled={libraryLoading || problems.length > 0 || !startDate} onClick={runBuild} data-testid="cb-build">
              {libraryLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null} Build program
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------ review + swaps
  const block = plan.blocks[blockTab] ?? plan.blocks[0];
  const swapping = swapAt ? plan.blocks[swapAt.block]?.days[swapAt.day]?.exercises[swapAt.index] ?? null : null;

  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 pb-28">
      <PageHeader title={plan.programName || "Program generator"} subtitle={`Review · ${client?.full_name ?? ""}`} onBack={() => setPlan(null)} backLabel="Questions" />
      <Card className="space-y-1 border-primary/30 bg-primary/5 p-3">
        <div className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="h-4 w-4 text-primary" /> Sets, reps and RPE are set optimally for {first}</div>
        <p className="text-xs text-muted-foreground">
          {profileFacts(profile).length ? `From their account: ${profileFacts(profile).join(" · ")}. ` : "Nothing on their account changes them yet, so they follow the block's focus. "}
          Tap any exercise to adjust it or swap it. Effort builds week to week from what you set.
        </p>
      </Card>
      <p className="px-1 text-xs text-muted-foreground">Going back to the questions rebuilds the program.</p>

      {plan.blocks.length > 1 && (
        <div className="flex gap-2 overflow-x-auto px-1 pb-1" role="tablist">
          {plan.blocks.map((b, i) => (
            <Chip key={i} active={i === blockTab} onClick={() => setBlockTab(i)}>{b.name}</Chip>
          ))}
        </div>
      )}
      <p className="px-1 text-xs text-muted-foreground">
        {FOCUS_LABEL[block.focus]} · {block.weeks} week{block.weeks === 1 ? "" : "s"}{block.deloadLastWeek && block.weeks >= 3 ? " · last week deload" : ""} · week 1 shown, effort builds each week
      </p>

      {block.days.map((d, di) => (
        <Card key={di} className="overflow-hidden p-0">
          <div className="border-b border-border px-4 py-3">
            <div className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Day {di + 1}</div>
            <div className="text-sm font-bold">{d.title}</div>
          </div>
          <ul className="divide-y divide-border">
            {d.exercises.map((e, ei) => {
              return (
                <li key={ei}>
                  <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/60" onClick={() => setEditAt({ block: blockTab, day: di, index: ei })} data-testid="cb-row">
                    <div className="min-w-0 flex-1">
                      <div className={cn("truncate text-sm font-semibold", !e.exerciseId && "text-amber-600")}>{e.name}</div>
                      <div className="text-xs tabular-nums text-muted-foreground">
                        {ROLE_LABEL[e.role]} · {rxLine(e.rx)}
                        {!e.exerciseId ? " · not in your library, swap it" : ""}
                      </div>
                    </div>
                    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide", e.rx?.edited ? "bg-muted text-foreground" : "bg-primary/10 text-primary")}>
                      {e.rx?.edited ? "Edited" : "Optimal"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      ))}

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background/95 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] backdrop-blur">
        <div className="mx-auto max-w-2xl">
          <Button className="min-h-[48px] w-full" disabled={saving} onClick={() => void create(false)} data-testid="cb-create">
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null} Create program for {first}
          </Button>
        </div>
      </div>

      <ExerciseSheet
        at={editAt}
        plan={plan}
        profile={profile ?? null}
        first={first}
        onClose={() => setEditAt(null)}
        onSave={(rx) => {
          if (!editAt) return;
          const at = editAt;
          setPlan((p) => p && ({
            ...p,
            blocks: p.blocks.map((b, bi) => bi !== at.block ? b : { ...b, days: b.days.map((d, di) => di !== at.day ? d : { ...d, exercises: d.exercises.map((x, xi) => (xi === at.index ? { ...x, rx } : x)) }) }),
          }));
          setEditAt(null);
        }}
        onSwap={() => { setSwapAt(editAt); setEditAt(null); }}
      />

      <SwapSheet
        open={!!swapping}
        exercise={swapping}
        blockCount={plan.blocks.length}
        index={index}
        onOpenChange={(v) => !v && setSwapAt(null)}
        onPick={(to, scope) => {
          if (!swapAt) return;
          setPlan((p) => (p ? swapInPlan(p, swapAt, to, scope) : p));
          setSwapAt(null);
        }}
      />

      <AlertDialog open={!!overlap} onOpenChange={(v) => !v && setOverlap(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>It overlaps a running program</AlertDialogTitle>
            <AlertDialogDescription>
              "{overlap?.name}" runs until {overlap?.until}. Both would have workouts on the same days. Pick a later start date, or create it anyway.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setPlan(null)}>Change start date</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setOverlap(null); void create(true); }}>Create anyway</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SwapSheet({
  open, exercise, blockCount, index, onOpenChange, onPick,
}: {
  open: boolean;
  exercise: PlanExercise | null;
  blockCount: number;
  index: ReturnType<typeof indexLibrary>;
  onOpenChange: (v: boolean) => void;
  onPick: (to: { exerciseId: string; name: string }, scope: "block" | "all") => void;
}) {
  const [scope, setScope] = useState<"block" | "all">("all");
  const [q, setQ] = useState("");
  const suggestions = useMemo(() => (exercise ? swapOptions(index, exercise, 12) : []), [exercise, index]);
  const results = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (t.length < 2) return [];
    const words = t.split(/\s+/);
    return index.all.filter((e) => e.id !== exercise?.exerciseId && words.every((w) => e.name.toLowerCase().includes(w))).slice(0, 30);
  }, [q, index, exercise]);
  const list = q.trim().length >= 2 ? results : suggestions;

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) setQ(""); onOpenChange(v); }}>
      <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto rounded-t-[24px] pb-[calc(env(safe-area-inset-bottom)+1rem)] sm:mx-auto sm:max-w-lg">
        <SheetHeader className="mb-3 text-left">
          <SheetTitle>Swap {exercise?.name}</SheetTitle>
          <SheetDescription>{exercise?.role === "Accessory" ? "Closest matches for the same muscles and movement." : `Other ${exercise?.lift ? LIFT_LABEL[exercise.lift].toLowerCase() : ""} movements.`}</SheetDescription>
        </SheetHeader>
        {blockCount > 1 && (
          <div className="mb-3 flex gap-2">
            <Chip active={scope === "all"} onClick={() => setScope("all")}>Every block</Chip>
            <Chip active={scope === "block"} onClick={() => setScope("block")}>This block only</Chip>
          </div>
        )}
        <div className="relative mb-2">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" placeholder="Search the exercise library" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the exercise library" />
        </div>
        {list.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{q.trim().length >= 2 ? "No exercises match." : "No close matches. Search the library instead."}</p>
        ) : (
          <ul className="divide-y divide-border">
            {list.map((e) => (
              <li key={e.id}>
                <button type="button" className="flex min-h-[48px] w-full items-center justify-between gap-3 px-1 py-2 text-left text-sm hover:bg-muted/60" onClick={() => { setQ(""); onPick({ exerciseId: e.id, name: e.name }, blockCount > 1 ? scope : "all"); }}>
                  <span className="min-w-0 truncate font-medium">{e.name}</span>
                  {e.muscle_group ? <span className="shrink-0 text-xs text-muted-foreground">{e.muscle_group}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        )}
      </SheetContent>
    </Sheet>
  );
}

function ProfileCard({ profile, loading, first, totalWeeks, lastFocus }: { profile: AthleteProfile | undefined; loading: boolean; first: string; totalWeeks: number; lastFocus: string | undefined }) {
  if (loading) return <Card className="p-4 text-sm text-muted-foreground"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Reading {first}'s account…</Card>;
  const facts = profileFacts(profile);
  const meetSoon = profile?.weeksToMeet != null && profile.weeksToMeet <= totalWeeks + 1;
  return (
    <Card className="space-y-2 p-4" data-testid="cb-profile">
      <div className="flex items-center gap-2 text-sm font-bold"><Sparkles className="h-4 w-4 text-primary" /> Set for {first}</div>
      <p className="text-xs text-muted-foreground">
        {facts.length
          ? `Sets, reps and RPE will be set from their account: ${facts.join(" · ")}. You can change any of them after it builds.`
          : `Their Goals & Setup is empty, so sets, reps and RPE follow each block's focus. You can change any of them after it builds.`}
      </p>
      {profile?.injuries && <p className="text-xs text-muted-foreground">Injuries they listed: {profile.injuries}</p>}
      {meetSoon && lastFocus !== "peak" && (
        <p className="text-xs font-medium text-amber-700 dark:text-amber-400">{profile?.meetName ?? "Their meet"} is {profile?.weeksToMeet} weeks out. Make the last block a Peak.</p>
      )}
    </Card>
  );
}

const RPE_CHOICES = [5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10];

function ExerciseSheet({
  at, plan, profile, first, onClose, onSave, onSwap,
}: {
  at: { block: number; day: number; index: number } | null;
  plan: CoachPlan;
  profile: AthleteProfile | null;
  first: string;
  onClose: () => void;
  onSave: (rx: ExerciseRx) => void;
  onSwap: () => void;
}) {
  const block = at ? plan.blocks[at.block] : null;
  const day = at && block ? block.days[at.day] : null;
  const ex = at && day ? day.exercises[at.index] : null;
  const optimal = useMemo(() => (at && block && day ? smartDay(day.exercises, block.focus, profile)[at.index] : null), [at, block, day, profile]);
  const [sets, setSets] = useState(3);
  const [reps, setReps] = useState("");
  const [effort, setEffort] = useState<"rpe" | "rir">("rpe");
  const [rpe, setRpe] = useState(7);
  const [rir, setRir] = useState("2");
  useEffect(() => {
    const rx = ex?.rx ?? optimal;
    if (!rx) return;
    setSets(rx.sets);
    setReps(rx.reps);
    setEffort(rx.rpe != null ? "rpe" : "rir");
    setRpe(rx.rpe ?? 7);
    setRir(rx.rir ?? "2");
  }, [ex, optimal]);
  const repsOk = cleanReps(reps);
  const draft: ExerciseRx = { sets, reps: repsOk ?? reps, rpe: effort === "rpe" ? rpe : null, rir: effort === "rir" ? rir : null, edited: true };
  const same = optimal && draft.sets === optimal.sets && draft.reps === optimal.reps && draft.rpe === optimal.rpe && draft.rir === optimal.rir;

  return (
    <Sheet open={!!ex} onOpenChange={(v) => !v && onClose()}>
      <SheetContent side="bottom" className="max-h-[90dvh] overflow-y-auto rounded-t-[24px] pb-[calc(env(safe-area-inset-bottom)+1rem)] sm:mx-auto sm:max-w-lg">
        <SheetHeader className="mb-3 text-left">
          <SheetTitle>{ex?.name}</SheetTitle>
          <SheetDescription>{block ? `${block.name} · Day ${(at?.day ?? 0) + 1} · week 1` : ""}</SheetDescription>
        </SheetHeader>
        {optimal && (
          <div className="mb-4 rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs">
            <div className="font-semibold text-foreground">Optimal for {first}: {rxLine(optimal)}</div>
            <div className="mt-0.5 text-muted-foreground">{optimal.why.length ? optimal.why.join("; ") : `the ${FOCUS_LABEL[block!.focus].toLowerCase()} block's standard`}</div>
          </div>
        )}
        <div className="space-y-4">
          <Stepper label="Sets" value={sets} min={1} max={10} onChange={setSets} />
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="cb-reps" className="text-sm font-normal">Reps</Label>
            <Input id="cb-reps" inputMode="numeric" className="h-10 w-28 text-center" value={reps} onChange={(e) => setReps(e.target.value)} aria-invalid={!repsOk} placeholder="8-10" />
          </div>
          {!repsOk && <p role="alert" className="-mt-2 text-xs text-destructive">A number, or a range like 8-10.</p>}
          <div className="space-y-2">
            <div className="flex gap-2">
              <Chip active={effort === "rpe"} onClick={() => setEffort("rpe")}>RPE</Chip>
              <Chip active={effort === "rir"} onClick={() => setEffort("rir")}>Reps in reserve</Chip>
            </div>
            {effort === "rpe" ? (
              <div className="flex flex-wrap gap-1.5">
                {RPE_CHOICES.map((n) => (
                  <button key={n} type="button" aria-pressed={rpe === n} onClick={() => setRpe(n)} className={cn("h-9 min-w-[44px] rounded-lg border px-2 text-sm tabular-nums", rpe === n ? "border-primary bg-primary text-primary-foreground" : "border-border")}>{n}</button>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {["0", "1", "2", "3", "4", "5"].map((n) => (
                  <button key={n} type="button" aria-pressed={rir === n} onClick={() => setRir(n)} className={cn("h-9 min-w-[44px] rounded-lg border px-2 text-sm tabular-nums", rir === n ? "border-primary bg-primary text-primary-foreground" : "border-border")}>{n}</button>
                ))}
              </div>
            )}
          </div>
          <p className="text-xs text-muted-foreground">Week 1. The weeks after build from it{block?.deloadLastWeek && block.weeks >= 3 ? ", with the last week a deload" : ""}.</p>
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={!optimal || !ex?.rx?.edited} onClick={() => optimal && onSave({ sets: optimal.sets, reps: optimal.reps, rpe: optimal.rpe, rir: optimal.rir, edited: false })}>
              <RotateCcw className="mr-2 h-4 w-4" /> Use optimal
            </Button>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={onSwap}>
              <ArrowLeftRight className="mr-2 h-4 w-4" /> Swap exercise
            </Button>
          </div>
          <Button type="button" className="min-h-[48px] w-full" disabled={!repsOk} onClick={() => onSave(same ? { ...draft, edited: false } : draft)} data-testid="cb-rx-save">
            Save
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
