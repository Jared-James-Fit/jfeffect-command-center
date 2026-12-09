/**
 * "How to add a program": a short, animated walkthrough of the ways into a
 * program, played on small copies of the real screens (nothing here saves or
 * navigates). Same look and controls as the logger's "Fastest way to log"
 * (`QuickLogTips`): a card over the screen, one step at a time, each step
 * looping its beats (before, the tap, after); reduced motion holds the last.
 *
 * A JF member: the three ways (Browse · Build · Import), picking a plan,
 * choosing days, building, importing, and switching later.
 * A coaching client: their coach writes their training, so no plan to follow;
 * Build, Import and copying from the Crew, all their own.
 *
 * Opened on demand only ("How it works" beside the ways in, and Account →
 * Help & Tutorials) through the tutorial gate, which records it as seen.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check, Compass, FileSpreadsheet, Hammer, LayoutGrid, Pause, Plus, Repeat, Square, Upload, Users, X,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type TourStepKey = "ways" | "browse" | "days" | "build" | "import" | "crew" | "change";
export type TourStep = { key: TourStepKey; title: string; body: string };

const STEP: Record<TourStepKey, TourStep> = {
  ways: { key: "ways", title: "3 ways to add a program", body: "Browse one we wrote, build your own, or import one you already have. Each ends up as a program you can train from." },
  browse: { key: "browse", title: "Browse and pick one", body: "Tap a program to see what's in it, then tap Start." },
  days: { key: "days", title: "Pick your days. That's it.", body: "Choose the days you train and tap Start. Your workouts land on your calendar." },
  build: { key: "build", title: "Or build your own", body: "Add a day, add exercises, type sets × reps like a spreadsheet. Save when you're done." },
  import: { key: "import", title: "Already have a program? Import it", body: "Upload a spreadsheet, PDF, photo or paste the text. Check what came in, then Save." },
  crew: { key: "crew", title: "Copy one from the Crew", body: "Programs members share are in Crew. Save a copy and it's yours to change." },
  change: { key: "change", title: "Change your mind any time", body: "Switch, pause or end a program from My programs. Everything you've logged stays." },
};

/** The steps someone sees: a coaching client's coach writes their training, so no plan to start. */
export function addProgramSteps(selfServe: boolean): TourStep[] {
  const keys: TourStepKey[] = selfServe
    ? ["ways", "browse", "days", "build", "import", "change"]
    : ["ways", "build", "import", "crew"];
  return keys.map((k) => STEP[k]);
}

/** Each step's loop, beat by beat (ms). The last beat is what a reduced-motion phone holds. */
export const ADD_PROGRAM_BEATS: Record<TourStepKey, readonly number[]> = {
  ways: [1100, 1100, 1100, 1300],
  browse: [900, 600, 1000, 600, 1600],
  days: [700, 500, 500, 500, 600, 1800],
  build: [800, 600, 900, 900, 600, 1600],
  import: [900, 1300, 1800],
  crew: [900, 600, 1800],
  change: [1100, 1100, 1100, 1500],
};

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

export function AddProgramTour({ onClose, selfServe }: { onClose: () => void; selfServe: boolean }) {
  const steps = useMemo(() => addProgramSteps(selfServe), [selfServe]);
  const [i, setI] = useState(0);
  const step = steps[i];
  const last = i === steps.length - 1;
  const reduced = useReducedMotion();
  const beats = ADD_PROGRAM_BEATS[step.key];
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (reduced) { setBeat(beats.length - 1); return; }
    setBeat(0);
    let b = 0;
    let t = 0;
    const tick = () => {
      t = window.setTimeout(() => {
        b = (b + 1) % beats.length;
        setBeat(b);
        tick();
      }, beats[b]);
    };
    tick();
    return () => window.clearTimeout(t);
  }, [i, reduced, beats]);

  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => { boxRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      else if (e.key === "ArrowRight" && !last) setI((n) => n + 1);
      else if (e.key === "ArrowLeft" && i > 0) setI((n) => n - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [i, last, onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="How to add a program"
      data-testid="add-program-tour"
      data-state="open"
      className="fixed inset-0 z-[60] flex items-end justify-center animate-in fade-in-0 duration-200 sm:items-center"
    >
      <button type="button" aria-label="Close" tabIndex={-1} className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div
        ref={boxRef}
        tabIndex={-1}
        className="relative mx-3 mb-[calc(env(safe-area-inset-bottom,0px)+12px)] w-full max-w-md rounded-2xl border border-border bg-card p-4 text-foreground shadow-2xl outline-none animate-in slide-in-from-bottom-4 duration-300 sm:mb-0"
      >
        <div className="flex items-center gap-2">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted">
            <LayoutGrid className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold leading-tight">How to add a program</div>
            <div className="text-xs text-muted-foreground">{i + 1} of {steps.length}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            data-testid="add-program-tour-close"
            className="-mr-1 grid h-10 w-10 place-items-center rounded-full text-muted-foreground hover:bg-muted"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-3 h-[188px] overflow-hidden rounded-xl border border-border bg-background" aria-hidden data-testid="add-program-mock">
          <Mock step={step.key} beat={beat} selfServe={selfServe} />
        </div>

        <div className="mt-3 min-h-[76px]" aria-live="polite">
          <div className="text-base font-semibold leading-snug" data-testid="add-program-tour-title">{step.title}</div>
          <p className="mt-1 text-[13px] leading-snug text-muted-foreground">
            {step.key === "ways" && !selfServe
              ? "Your coach writes your training. You can still build, import or copy programs of your own; they never change your coach's plan."
              : step.body}
          </p>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <div className="flex flex-1 items-center gap-1.5" aria-hidden>
            {steps.map((s, k) => (
              <span key={s.key} className={cn("h-1.5 rounded-full transition-all", k === i ? "w-5 bg-foreground" : "w-1.5 bg-muted-foreground/30")} />
            ))}
          </div>
          {i > 0 && (
            <button type="button" onClick={() => setI((n) => n - 1)} className="h-11 rounded-lg px-3 text-sm font-medium text-muted-foreground hover:text-foreground">
              Back
            </button>
          )}
          <button
            type="button"
            data-testid="add-program-tour-next"
            onClick={() => (last ? onClose() : setI((n) => n + 1))}
            className="h-11 min-w-[96px] rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition active:scale-[0.98]"
          >
            {last ? "Got it" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A finger's tap on whatever it sits in (the parent is `relative`). */
function Finger({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute left-1/2 top-1/2 z-10 h-9 w-9 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-foreground/70 bg-foreground/15 transition-all duration-200",
        on ? "scale-100 opacity-100" : "scale-150 opacity-0",
      )}
    />
  );
}

const LIT = "ring-2 ring-foreground/40 ring-offset-1 ring-offset-background";

function Mock({ step, beat, selfServe }: { step: TourStepKey; beat: number; selfServe: boolean }) {
  switch (step) {
    case "ways": return <WaysMock beat={beat} selfServe={selfServe} />;
    case "browse": return <BrowseMock beat={beat} />;
    case "days": return <DaysMock beat={beat} />;
    case "build": return <BuildMock beat={beat} />;
    case "import": return <ImportMock beat={beat} />;
    case "crew": return <CrewMock beat={beat} />;
    case "change": return <ChangeMock beat={beat} />;
  }
}

function MockTitle({ children }: { children: React.ReactNode }) {
  return <div className="px-3 pt-2.5 text-[15px] font-semibold">{children}</div>;
}

function WaysMock({ beat, selfServe }: { beat: number; selfServe: boolean }) {
  const ways = selfServe
    ? [{ icon: Compass, label: "Browse" }, { icon: Hammer, label: "Build" }, { icon: Upload, label: "Import" }]
    : [{ icon: Hammer, label: "Build" }, { icon: Upload, label: "Import" }, { icon: Users, label: "Crew" }];
  // each tile lights in turn, then all three together
  const lit = (k: number) => beat === 3 || beat === k;
  return (
    <div className="flex h-full flex-col">
      <MockTitle>Programs</MockTitle>
      <div className="grid flex-1 grid-cols-3 items-center gap-2 px-3 pb-3">
        {ways.map(({ icon: Icon, label }, k) => (
          <div key={label} className={cn("flex flex-col items-center gap-2 rounded-xl py-4 transition-all duration-300", lit(k) ? "scale-105 bg-muted/70" : "opacity-60")}>
            <span className={cn("grid h-12 w-12 place-items-center rounded-full bg-muted transition-colors", lit(k) && "bg-foreground text-background")}>
              <Icon className="h-5 w-5" />
            </span>
            <span className="text-[13px] font-medium">{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function BrowseMock({ beat }: { beat: number }) {
  const rows = [
    { name: "Strength Foundations", line: "12 weeks · 3 days" },
    { name: "Powerlifting Base", line: "12 weeks · 4 days" },
    { name: "Build Muscle", line: "8 weeks · 4 days" },
  ];
  const opened = beat >= 2;
  return (
    <div className="relative h-full">
      <MockTitle>JF Effect plans</MockTitle>
      <div className="space-y-1.5 px-3 pt-2">
        {rows.map((r, k) => (
          <div key={r.name} className={cn("relative flex items-center justify-between rounded-lg border border-border px-3 py-2 transition-colors", k === 1 && beat >= 1 && "bg-muted/60")}>
            <div>
              <div className="text-[13px] font-semibold">{r.name}</div>
              <div className="text-[11px] text-muted-foreground">{r.line}</div>
            </div>
            {k === 1 && <Finger on={beat === 1} />}
          </div>
        ))}
      </div>
      {/* the plan's page slides up with its Start */}
      <div className={cn("absolute inset-x-0 bottom-0 rounded-t-xl border-t border-border bg-card px-3 pb-3 pt-2.5 transition-transform duration-300", opened ? "translate-y-0" : "translate-y-full")}>
        <div className="text-[13px] font-semibold">Powerlifting Base</div>
        <div className="text-[11px] text-muted-foreground">Squat, bench and deadlift, 4 days a week</div>
        <div className={cn("relative mt-2 grid h-9 place-items-center rounded-lg bg-primary text-[13px] font-semibold text-primary-foreground transition", beat === 3 && "scale-95")}>
          Start program
          <Finger on={beat === 3} />
        </div>
      </div>
    </div>
  );
}

const DAYS = ["M", "T", "W", "T", "F", "S", "S"];
function DaysMock({ beat }: { beat: number }) {
  // Mon, Wed, Fri, then Start, then the calendar
  const picked = [0, 2, 4].filter((_, k) => beat >= k + 1);
  const done = beat >= 5;
  return (
    <div className="flex h-full flex-col">
      <MockTitle>{done ? "Your week" : "Which days do you train?"}</MockTitle>
      {!done ? (
        <>
          <div className="mt-3 grid grid-cols-7 gap-1.5 px-3">
            {DAYS.map((d, k) => {
              const on = picked.includes(k);
              const tapping = (k === 0 && beat === 1) || (k === 2 && beat === 2) || (k === 4 && beat === 3);
              return (
                <span key={k} className={cn("relative grid h-10 place-items-center rounded-full border text-[13px] font-semibold transition-colors duration-200", on ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground")}>
                  {d}
                  <Finger on={tapping} />
                </span>
              );
            })}
          </div>
          <div className="mt-auto px-3 pb-3">
            <div className={cn("relative grid h-9 place-items-center rounded-lg bg-primary text-[13px] font-semibold text-primary-foreground transition", beat === 4 && "scale-95")}>
              Start · 3 days a week
              <Finger on={beat === 4} />
            </div>
          </div>
        </>
      ) : (
        <div className="mt-3 grid grid-cols-7 gap-1.5 px-3 animate-in fade-in-0 duration-300">
          {DAYS.map((d, k) => {
            const train = [0, 2, 4].includes(k);
            return (
              <div key={k} className="flex flex-col items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">{d}</span>
                <span className={cn("grid h-9 w-9 place-items-center rounded-full text-[12px] font-semibold", train ? "bg-muted" : "text-muted-foreground/50")}>{k + 8}</span>
                <span className={cn("h-1.5 w-1.5 rounded-full", train ? "bg-foreground" : "bg-transparent")} />
              </div>
            );
          })}
          <div className="col-span-7 mt-2 rounded-lg bg-muted/50 px-3 py-2 text-[12px]">
            <span className="font-semibold">Mon</span> · Squat & Bench · <span className="text-muted-foreground">ready to start</span>
          </div>
        </div>
      )}
    </div>
  );
}

function BuildMock({ beat }: { beat: number }) {
  const added = beat >= 2;
  const cells = beat >= 3 ? ["4", "5", "7"] : ["", "", ""];
  const saved = beat >= 5;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-3 pt-2.5">
        <span className="text-[15px] font-semibold">My program</span>
        <span className={cn("relative rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors", added ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground", beat === 4 && "scale-95")}>
          {saved ? <span className="inline-flex items-center gap-1"><Check className="h-3 w-3" /> Saved</span> : "Save"}
          <Finger on={beat === 4} />
        </span>
      </div>
      <div className="mt-2 flex gap-1.5 px-3">
        <span className="rounded-full bg-foreground px-3 py-1 text-[12px] font-semibold text-background">Day 1</span>
        <span className="rounded-full border border-border px-3 py-1 text-[12px] text-muted-foreground">Day 2</span>
        <span className="grid h-6 w-6 place-items-center rounded-full border border-dashed border-border text-muted-foreground"><Plus className="h-3 w-3" /></span>
      </div>
      <div className="mt-2 px-3">
        {added && (
          <div className="rounded-lg border border-border px-3 py-2 animate-in fade-in-0 slide-in-from-top-1 duration-300">
            <div className="text-[13px] font-semibold">Competition Squat</div>
            <div className="mt-1.5 grid grid-cols-3 gap-1.5 text-[11px] text-muted-foreground">
              {["Sets", "Reps", "RPE"].map((h, k) => (
                <div key={h}>
                  <div>{h}</div>
                  <div className={cn("mt-0.5 grid h-7 place-items-center rounded-md border text-[13px] font-medium tabular-nums transition-colors", cells[k] ? "border-border/60 bg-muted/40 text-foreground" : "border-muted-foreground/40", beat === 3 && LIT)}>
                    {cells[k] || "—"}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className={cn("relative mt-2 flex h-9 items-center justify-center gap-1.5 rounded-lg border border-dashed border-border text-[13px] font-medium text-muted-foreground", beat === 1 && "bg-muted/60")}>
          <Plus className="h-4 w-4" /> Add exercise
          <Finger on={beat === 1} />
        </div>
      </div>
    </div>
  );
}

function ImportMock({ beat }: { beat: number }) {
  const reading = beat === 1;
  const read = beat >= 2;
  return (
    <div className="flex h-full flex-col">
      <MockTitle>Import a program</MockTitle>
      <div className="mt-2 px-3">
        <div className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5 animate-in fade-in-0 slide-in-from-bottom-2 duration-300">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-muted"><FileSpreadsheet className="h-4 w-4" /></span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold">My program.xlsx</div>
            <div className="text-[11px] text-muted-foreground">{beat === 0 ? "Uploaded" : reading ? "Reading your program…" : "Read"}</div>
            {reading && (
              <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full w-2/3 animate-pulse rounded-full bg-foreground/60" />
              </div>
            )}
          </div>
          {read && <Check className="h-4 w-4 text-success" />}
        </div>
        {read && (
          <div className="mt-2 animate-in fade-in-0 duration-300">
            <div className="grid grid-cols-3 gap-1.5 text-center">
              {[["12", "weeks"], ["4", "days a week"], ["38", "exercises"]].map(([n, l]) => (
                <div key={l} className="rounded-lg bg-muted/50 py-1.5">
                  <div className="text-[15px] font-semibold tabular-nums">{n}</div>
                  <div className="text-[10px] text-muted-foreground">{l}</div>
                </div>
              ))}
            </div>
            <div className="mt-2 grid h-9 place-items-center rounded-lg bg-primary text-[13px] font-semibold text-primary-foreground">Save program</div>
          </div>
        )}
      </div>
    </div>
  );
}

function CrewMock({ beat }: { beat: number }) {
  const copied = beat >= 2;
  return (
    <div className="flex h-full flex-col">
      <MockTitle>Crew programs</MockTitle>
      <div className="mt-2 px-3">
        <div className="rounded-lg border border-border px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="grid h-7 w-7 place-items-center rounded-full bg-muted text-[11px] font-semibold">MA</span>
            <span className="text-[12px] text-muted-foreground">@marc</span>
          </div>
          <div className="mt-1.5 text-[13px] font-semibold">Upper / Lower 4-Day</div>
          <div className="text-[11px] text-muted-foreground">8 weeks · 4 days</div>
          <div className={cn("relative mt-2 grid h-9 place-items-center rounded-lg border text-[13px] font-semibold transition-colors", copied ? "border-success/40 bg-success/10 text-success" : "border-border", beat === 1 && "scale-95")}>
            {copied ? <span className="inline-flex items-center gap-1"><Check className="h-4 w-4" /> In My programs</span> : "Save a copy"}
            <Finger on={beat === 1} />
          </div>
        </div>
      </div>
    </div>
  );
}

function ChangeMock({ beat }: { beat: number }) {
  const rows = [
    { icon: Repeat, label: "Switch program" },
    { icon: Pause, label: "Pause program" },
    { icon: Square, label: "End program" },
  ];
  return (
    <div className="flex h-full flex-col">
      <MockTitle>Manage program</MockTitle>
      <div className="mt-2 space-y-1 px-3">
        {rows.map(({ icon: Icon, label }, k) => (
          <div key={label} className={cn("flex items-center gap-3 rounded-lg px-3 py-2 transition-colors duration-300", beat === k ? "bg-muted/70" : "opacity-70")}>
            <Icon className="h-4 w-4 text-muted-foreground" />
            <span className="text-[13px] font-medium">{label}</span>
          </div>
        ))}
      </div>
      <div className={cn("mx-3 mt-auto mb-3 flex items-center gap-2 rounded-lg bg-success/10 px-3 py-2 text-[12px] font-medium text-success transition-opacity duration-300", beat === 3 ? "opacity-100" : "opacity-0")}>
        <Check className="h-4 w-4" /> Your logged workouts stay in your history
      </div>
    </div>
  );
}
