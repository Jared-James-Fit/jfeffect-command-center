/**
 * Edit with AI: the coach types what to change about a program (or asks
 * about the athlete), the AI proposes exact changes, the coach unticks what
 * they don't want, refines by typing, and applies. Undo and the program's
 * history are one tap away, and so are the rules the AI follows for this
 * athlete. Admins and the client's own coaches only (the server checks).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ErrorState } from "@/components/loading";
import { useKeyedSingleFlight } from "@/hooks/use-load-phase";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, ArrowUp, Check, ChevronDown, Loader2, Plus, ShieldCheck, SlidersHorizontal, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { AutoGrowTextarea } from "@/components/ui/auto-grow-textarea";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { invalidateProgramEditQueries } from "@/lib/schedule-invalidate";
import {
  applyProgramAiFn,
  askProgramAiFn,
  athleteGapsFn,
  deleteProgramRuleFn,
  discardProgramAiFn,
  latestProgramAiThreadFn,
  listProgramRulesFn,
  programAiThreadFn,
  programHistoryFn,
  saveProgramRuleFn,
  undoProgramAiFn,
  type ProgramAiTarget,
} from "@/lib/program-ai/program-ai.functions";
import { editorPlaces, manualReviewVisible, reviewChanges } from "@/lib/program-ai/editor-handoff";
import { dayNames } from "@/lib/program-ai/engine";
import type { DayDiff, ResolvedChange } from "@/lib/program-ai/types";
import { durationWords, editEta } from "@/lib/program-intel/run-eta";
import { useCoachVoice, VoiceButton, VoiceStatus } from "./coach-voice";
import { programIntelAiAccessFn } from "@/lib/program-intel/intel.functions";
import { isCoachConsentMessage } from "@/lib/ai-consent/consent";

/** What the coach was looking at, sent ahead of their words ("this day" means it). */
const CONTEXT_PREFIX = /^\[Looking at: ([^\]\n]{1,200})\]\n/;
export function withContext(text: string, context: string | null | undefined): string {
  return context ? `[Looking at: ${context}]\n${text}` : text;
}
export function splitContext(instruction: string): { context: string | null; text: string } {
  const m = CONTEXT_PREFIX.exec(instruction ?? "");
  return m ? { context: m[1], text: instruction.slice(m[0].length) } : { context: null, text: instruction ?? "" };
}

/** Standalone planning answers do not replace the coach's most recent edit. */
export function proposalOwner<T extends { planningSideTurn?: boolean; result?: { planningOnly?: boolean } | null }>(turns: T[]): T | undefined {
  return [...turns].reverse().find(t => !t.planningSideTurn && !t.result?.planningOnly);
}

type Tab = "chat" | "rules" | "history";

const BASIS: Record<ResolvedChange["basis"], string> = { requested: "You asked", data: "Data-backed", speculative: "Try & watch" };
const KIND: Record<string, string> = { fact: "Measured", estimate: "Estimate", hypothesis: "Hypothesis" };
const RULE_LABEL: Record<string, string> = {
  hard_constraint: "Hard constraint",
  temporary_restriction: "Temporary restriction",
  coach_preference: "Coach preference",
  client_preference: "Client preference",
};

const CLIENT_STARTERS = ["Review the program and fix anything you'd improve", "Make every workout fit in 60 minutes", "Which lift is progressing the slowest?", "Is their weekly volume recoverable?"];
const TEMPLATE_STARTERS = ["Make a 3-day version of this", "Adapt it for a home gym with dumbbells and a rack", "Turn it into a powerbuilding program", "Simplify the accessories"];

export function EditWithAiButton({ target, title, onApplied, beforeOpen, className, size = "default", variant = "outline", label = "Adjust program", context, requestOpen }: {
  target: ProgramAiTarget;
  title: string;
  onApplied?: () => void | Promise<void>;
  /** e.g. save the editor's unsaved changes first, so the AI reads what's on screen */
  beforeOpen?: () => Promise<void> | void;
  className?: string;
  size?: "default" | "sm";
  variant?: "outline" | "default" | "secondary" | "ghost";
  label?: string;
  /** What the coach is looking at when it opens (the builder's workout on screen). */
  context?: () => string | null;
  /** Open it from elsewhere (Program Check's "Ask Cleo"), with words in the box: a new nonce opens it again. */
  requestOpen?: { text: string; nonce: number } | null;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [initial, setInitial] = useState<string | undefined>(undefined);
  const [ctx, setCtx] = useState<string | null>(null);
  const openNow = async (text?: string) => {
    setBusy(true);
    try {
      await beforeOpen?.();
      setInitial(text);
      setCtx(context?.() ?? null);
      setOpen(true);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save your changes first.");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (requestOpen) void openNow(requestOpen.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestOpen?.nonce]);
  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        className={className}
        disabled={busy}
        data-testid="edit-with-ai"
        onClick={() => void openNow()}
      >
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <SlidersHorizontal className="mr-2 h-4 w-4" />}
        {label}
      </Button>
      {open && <EditWithAiSheet key={`${requestOpen?.nonce ?? 0}`} open={open} onOpenChange={setOpen} target={target} title={title} onApplied={onApplied} initialText={initial} context={ctx} />}
    </>
  );
}

/** `initialText`: what the box starts with (Missing program data's "Fill in"); the coach still sends it and reviews the changes. */
export function EditWithAiSheet({ open, onOpenChange, target, title, onApplied, initialText, context }: { open: boolean; onOpenChange: (v: boolean) => void; target: ProgramAiTarget; title: string; onApplied?: () => void | Promise<void>; initialText?: string;
  /** What the coach is looking at in the builder ("Week 3 · Day 2 “Lower A”"), told to Cleo with their words. */
  context?: string | null }) {
  const [tab, setTab] = useState<Tab>("chat");
  const clientId = target.kind === "client" ? target.clientId : null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl" data-edit-with-ai>
        <div className="shrink-0 border-b border-border px-4 pb-3">
          <SheetHeader className="pt-3">
            <div className="min-w-0">
              <SheetTitle className="flex items-center gap-2 text-base">
                Adjust program
              </SheetTitle>
              <SheetDescription className="truncate text-xs">{target.kind === "template" ? `Template · ${title}` : title}</SheetDescription>
            </div>
          </SheetHeader>
          <div className="mt-3 grid grid-cols-3 gap-1 rounded-lg border border-border p-1" role="tablist" aria-label="Adjust program">
            {(["chat", "rules", "history"] as Tab[]).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={cn("h-9 rounded-md text-sm font-medium transition", tab === t ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground")}
              >
                {t === "chat" ? "Edit" : t === "rules" ? "Rules" : "History"}
              </button>
            ))}
          </div>
        </div>
        {tab === "chat" && <ChatPanel target={target} onApplied={onApplied} initialText={initialText} context={context} />}
        {tab === "rules" && <RulesPanel clientId={clientId} />}
        {tab === "history" && <HistoryPanel target={target} onChanged={onApplied} />}
      </SheetContent>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// What's not on file about the athlete (never guessed), with where to fix it

const GAP_TAB: Record<string, string> = { info: "info", "goals-setup": "goals-setup", metrics: "metrics", program: "training" };

function AthleteGaps({ clientId }: { clientId: string }) {
  const gaps = useServerFn(athleteGapsFn);
  const q = useQuery({ queryKey: ["athlete-gaps", clientId], queryFn: () => gaps({ data: { clientId } }), staleTime: 60_000 });
  const missing = (q.data?.missing ?? []) as Array<{ field: string; why: string; where: string }>;
  if (!missing.length) return null;
  return (
    <div className="mb-4 rounded-lg border border-border p-3 text-sm" data-athlete-gaps>
      <p className="font-medium">Not on file, so it won't be assumed:</p>
      <ul className="mt-1.5 space-y-1">
        {missing.map((m) => (
          <li key={m.field} className="flex items-baseline justify-between gap-3">
            <span className="min-w-0">
              {m.field} <span className="text-xs text-muted-foreground">· {m.why}</span>
            </span>
            <Link to="/admin/clients/$id" params={{ id: clientId }} search={{ tab: GAP_TAB[m.where] ?? "info" } as any} className="shrink-0 text-xs font-medium underline">
              Add
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The conversation

export function ChatPanel({ target, onApplied, initialText, context, beforeSend, quickActions, seed, onSeedConsumed, onFlowActive }: {
  target: ProgramAiTarget;
  onApplied?: () => void | Promise<void>;
  initialText?: string;
  context?: string | null;
  /** Run before every send (the builder saves what's on screen: the AI reads what's saved). */
  beforeSend?: () => Promise<void> | void;
  /** One-tap asks for where the coach is (Cleo's dock): they fill the box, never send by themselves. */
  quickActions?: string[];
  /** Words put in the box from elsewhere (Program Check's "Ask Cleo"): a new nonce puts them in again; `send` sends them (Optimize's Draft). */
  seed?: { text: string; nonce: number; send?: boolean } | null;
  onSeedConsumed?: (nonce: number) => void;
  onFlowActive?: (active: boolean) => void;

}) {
  const qc = useQueryClient();
  const ask = useServerFn(askProgramAiFn);
  const checkAccess = useServerFn(programIntelAiAccessFn);
  const aboutClient = target.kind === "client" ? target.clientId : target.personalizeClientId ?? null;
  const accessKey = ["cleo-program-ai-access", aboutClient] as const;
  const access = useQuery({
    queryKey: accessKey,
    enabled: !!aboutClient,
    queryFn: () => checkAccess({ data: { clientId: aboutClient! } }),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
  const externalAllowed = !aboutClient || (access.isSuccess && access.data.allowed && !access.isError);
  const useInternal = !!aboutClient && !externalAllowed;
  const canSend = true;
  const getThread = useServerFn(programAiThreadFn);
  const latest = useServerFn(latestProgramAiThreadFn);
  const apply = useServerFn(applyProgramAiFn);
  const discard = useServerFn(discardProgramAiFn);
  const undo = useServerFn(undoProgramAiFn);
  const saveRule = useServerFn(saveProgramRuleFn);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [resumed, setResumed] = useState(false);
  const [text, setText] = useState(initialText ?? "");
  const [withCtx, setWithCtx] = useState(!!context);
  // a live context (the dock follows the coach around the builder) is on whenever there is one
  const hadCtx = useRef(!!context);
  useEffect(() => {
    if (!!context && !hadCtx.current) setWithCtx(true);
    hadCtx.current = !!context;
  }, [context]);
  useEffect(() => {
    if (seed?.text && !seed.send) {
      setText(seed.text.slice(0, 4000));
      onSeedConsumed?.(seed.nonce);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.nonce]);
  // spoken words land in the box (after anything typed) to read and change before sending
  const voice = useCoachVoice((words) => setText((t) => (t.trim() ? `${t.trim()} ${words}` : words).slice(0, 4000)));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [asNew, setAsNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [savedRules, setSavedRules] = useState<Set<string>>(new Set());
  const endRef = useRef<HTMLDivElement | null>(null);
  const key = target.kind === "client" ? `${target.clientId}:${target.focusBlockId ?? "assigned"}` : `${target.templateId}:${target.personalizeClientId ?? "general"}`;

  // pick up a recent unfinished conversation about this program
  useEffect(() => {
    let live = true;
    setThreadId(null);
    setResumed(false);
    latest({ data: { target } })
      .then((r) => live && r.threadId && setThreadId(r.threadId))
      .catch(() => undefined)
      .finally(() => live && setResumed(true));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const thread = useQuery({
    queryKey: ["program-ai-thread", threadId],
    queryFn: () => getThread({ data: { threadId: threadId! } }),
    enabled: !!threadId,
    refetchInterval: (q) => {
      const turns = (q.state.data as any)?.turns ?? [];
      const last = turns[turns.length - 1];
      return last && (last.status === "pending" || last.status === "running") ? 1500 : false;
    },
  });
  const turns: any[] = thread.data?.turns ?? [];
  const last = turns[turns.length - 1] ?? null;
  // A roadmap is returned as an answer, so there is no Apply event to refresh its saved copy.
  const roadmapId = last?.result?.extensionRoadmap ? last.id : null;
  const roadmapClientId = target.kind === "client" ? target.clientId : null;
  useEffect(() => {
    if (roadmapId && roadmapClientId) void qc.invalidateQueries({ queryKey: ["program-authoring", roadmapClientId] });
  }, [roadmapId, roadmapClientId, qc]);
  const working = !!last && (last.status === "pending" || last.status === "running");
  const edit = proposalOwner(turns);
  const proposal = edit?.status === "ready" ? reviewChanges(edit, target.kind === "client").writable : [];

  // a new proposal: everything that can be applied is ticked
  const pickedFor = useRef<string | null>(null);
  useEffect(() => {
    if (edit?.status === "ready" && pickedFor.current !== edit.id) {
      pickedFor.current = edit.id;
      setPicked(new Set(proposal.filter((c) => c.ok).map((c) => c.id)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit?.id, edit?.status]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [turns.length, last?.status, last?.stage]);
  useEffect(() => {
    if (target.kind === "template" && !newName) setNewName("");
  }, [target.kind, newName]);

  const send = useMutation({
    mutationFn: async (instruction: string) => {
      await beforeSend?.();
      const rejected = proposal.filter((c) => !picked.has(c.id)).map((c) => c.id);
      return ask({ data: { target, instruction: withContext(instruction, withCtx ? context : null).slice(0, 4000), threadId: last && edit?.status !== "applied" ? threadId : null, rejected, internal: useInternal } });
    },
    onSuccess: (r) => {
      setText("");
      setThreadId(r.threadId);
      void qc.invalidateQueries({ queryKey: ["program-ai-thread", r.threadId] });
      if (target.kind === "client") void qc.invalidateQueries({ queryKey: ["program-quality", target.clientId] });
    },
    onError: (e: any) => {
      if (aboutClient && isCoachConsentMessage(e?.message)) {
        qc.setQueryData(accessKey, { allowed: false });
        void qc.invalidateQueries({ queryKey: accessKey });
        return;
      }
      toast.error(e?.message ?? "Couldn't send that.");
    },
  });

  const applyNow = useMutation({
    mutationFn: async () =>
      apply({ data: { editId: edit.id, changeIds: proposal.filter(c => c.ok && picked.has(c.id)).map(c => c.id), newTemplateName: target.kind === "template" && asNew ? newName.trim() || null : null } }),
    onSuccess: async (r: any) => {
      setApplied((m) => ({ ...m, [edit.id]: r }));
      await qc.invalidateQueries({ queryKey: ["program-ai-thread", threadId] });
      await qc.invalidateQueries({ queryKey: ["program-ai-history"] });
      if (target.kind === "client") await invalidateProgramEditQueries(qc, target.clientId);
      await onApplied?.();
      if (r.verified?.ok) toast.success("Applied and verified", { description: `${r.verified.checked} saved records checked.` });
      else toast.warning("Saved · verification incomplete", { description: r.verified?.problems?.[0] ?? "Check the program before continuing." });
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't apply it."),
  });
  const [applied, setApplied] = useState<Record<string, any>>({});

  const undoNow = useMutation({
    mutationFn: async (versionId: string) => undo({ data: { versionId } }),
    onSuccess: async (r: any) => {
      toast.success(r.note ?? "Undone", { description: r.scheduleNote ?? undefined });
      await qc.invalidateQueries({ queryKey: ["program-ai-history"] });
      if (target.kind === "client") await invalidateProgramEditQueries(qc, target.clientId);
      await onApplied?.();
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't undo it."),
  });

  const discardNow = useMutation({
    mutationFn: async () => discard({ data: { editId: edit.id } }),
    onSuccess: () => {
      setThreadId(null);
      void qc.invalidateQueries({ queryKey: ["program-ai-thread", threadId] });
      if (target.kind === "client") void qc.invalidateQueries({ queryKey: ["program-quality", target.clientId] });
      toast("Proposal discarded. Nothing changed.");
    },
  });

  const remember = async (r: { kind: any; rule: string }) => {
    try {
      await saveRule({ data: { clientId: target.kind === "client" ? target.clientId : null, kind: r.kind, rule: r.rule, source: "ai_suggested" } });
      setSavedRules((s) => new Set(s).add(r.rule));
      void qc.invalidateQueries({ queryKey: ["program-rules"] });
      toast.success("Saved to the rules");
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save that rule.");
    }
  };

  const flowActive = working || send.isPending || applyNow.isPending || discardNow.isPending || (!!threadId && thread.isFetching && !last) || proposal.some(c => c.ok);
  useEffect(() => {
    onFlowActive?.(flowActive);
  }, [flowActive, onFlowActive]);
  // Optimize's Draft: sent once the conversation it belongs to is known and nothing is running
  const sentSeed = useRef<number | null>(null);
  useEffect(() => {
    if (!seed?.send || !seed.text || sentSeed.current === seed.nonce || !resumed || (threadId && !last && thread.isFetching)) return;
    if (!canSend) {
      if (access.isSuccess && !access.data.allowed) sentSeed.current = seed.nonce;
      return;
    }
    sentSeed.current = seed.nonce;
    onSeedConsumed?.(seed.nonce);
    if (working || send.isPending || applyNow.isPending || discardNow.isPending || proposal.some(c => c.ok)) {
      toast("A proposal is already in progress. Review it here first.");
      return;
    }
    setText(seed.text.slice(0, 4000));
    send.mutate(seed.text.slice(0, 4000));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.nonce, resumed, threadId, last?.id, thread.isFetching, working, send.isPending, applyNow.isPending, discardNow.isPending, canSend, access.isSuccess, access.data?.allowed]);

  const okCount = proposal.filter((c) => c.ok && picked.has(c.id)).length;
  const starters = quickActions?.length ? quickActions : target.kind === "client" ? CLIENT_STARTERS : TEMPLATE_STARTERS;
  const submit = () => {
    const v = text.trim();
    if (!v || send.isPending || working || !canSend) return;
    send.mutate(v);
  };

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" data-chat-scroll>
        {target.kind === "client" && <AthleteGaps clientId={target.clientId} />}
        {!turns.length && resumed && !send.isPending && (
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              {target.kind === "client"
                ? "Tell it what to change, in plain words, or ask about their training. It reads their whole history, proposes the exact changes, and nothing changes until you apply it."
                : "Tell it how to change this template. It edits the template only: programs already assigned from it never change."}
            </p>
            <div className="flex flex-col gap-2">
              {starters.map((s) => (
                <button key={s} type="button" onClick={() => setText(s)} className="min-h-11 rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-secondary">
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {!resumed && <div className="flex h-24 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>}
        <div className="space-y-5">
          {turns.map((t, i) => (
            <TurnView
              key={t.id}
              turn={t}
              latest={i === turns.length - 1 || t.id === edit?.id}
              picked={picked}
              onToggle={(id, on) => setPicked((s) => {
                const n = new Set(s);
                if (on) n.add(id);
                else n.delete(id);
                return n;
              })}
              appliedResult={applied[t.id]}
              onUndo={(v) => undoNow.mutate(v)}
              undoing={undoNow.isPending}
              onRetry={() => { if (!send.isPending) send.mutate(t.instruction); }}
              retrying={send.isPending}
              onRemember={remember}
              savedRules={savedRules}
              target={target}
            />
          ))}
        </div>
        <div ref={endRef} />
      </div>

      <div className="border-t border-border bg-background px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3">
        {proposal.length > 0 && (
          <div className="mb-3 space-y-2">
            {edit.id !== last?.id && <p className="text-xs font-medium">Your pending edits</p>}
            {target.kind === "template" && (
              <div className="space-y-2 rounded-lg border border-border p-3">
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>Save as a new template (keeps this one as it is)</span>
                  <Switch checked={asNew} onCheckedChange={setAsNew} aria-label="Save as a new template" />
                </label>
                {asNew && <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New template name" className="h-10" />}
              </div>
            )}
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <Button className="min-h-11" disabled={!okCount || applyNow.isPending || working || (asNew && !newName.trim())} onClick={() => applyNow.mutate()} data-testid="edit-with-ai-apply">
                {applyNow.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}
                {okCount ? `Apply ${okCount} change${okCount === 1 ? "" : "s"}` : "Tick a change to apply"}
              </Button>
              <Button variant="outline" className="min-h-11" disabled={applyNow.isPending || discardNow.isPending} onClick={() => discardNow.mutate()}>
                Discard
              </Button>
            </div>
            {target.kind === "client" && (
              <p className="text-xs text-muted-foreground" data-edit-with-ai-next>
                Applying changes only workouts that haven't been started; trained ones never change. Not ready? Leave it here: it stays a draft, and Program quality reminds you until you apply or discard it.
              </p>
            )}
          </div>
        )}
        {quickActions?.length && turns.length > 0 && !text.trim() && !working && !proposal.length ? (
          <div className="-mx-4 mb-2 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" data-quick-actions>
            {quickActions.map((q) => (
              <button key={q} type="button" onClick={() => setText(q)} className="inline-flex h-8 shrink-0 items-center rounded-full border border-border px-3 text-xs font-medium hover:bg-secondary">
                {q}
              </button>
            ))}
          </div>
        ) : null}
        {context && (
          <div className="mb-2 flex items-center gap-1.5 text-xs" data-edit-context>
            <button
              type="button"
              onClick={() => setWithCtx((v) => !v)}
              className={cn("inline-flex h-8 max-w-full items-center gap-1.5 rounded-full px-3 transition-colors", withCtx ? "bg-secondary text-foreground" : "bg-muted text-muted-foreground line-through")}
              aria-pressed={withCtx}
              title={withCtx ? "Cleo reads your words as being about this workout. Tap to leave it out." : "Tap to tell Cleo which workout you mean"}
            >
              <span className="truncate">About {context}</span>
            </button>
          </div>
        )}
        {useInternal && (
          <div className="mb-2 rounded-lg border border-border bg-muted/30 p-3 text-xs" role="status" data-cleo-ai-access>
            <div className="flex items-center gap-2 font-medium"><ShieldCheck className="h-4 w-4 shrink-0" />{access.isPending ? "Checking AI availability" : "Internal editing available"}</div>
            {!access.isPending && <p className="mt-1 text-muted-foreground">You can send supported editing requests, including adding quick accessories or reviewing the program. Internal edits stay in JF Effect and require your approval. Other edits remain available in the program builder. External AI is unavailable until the client allows it.</p>}
            {!access.isPending && <Button type="button" variant="outline" size="sm" className="mt-2" disabled={access.isFetching} onClick={() => void access.refetch()}>Refresh AI availability</Button>}
          </div>
        )}
        <div className="flex items-end gap-2">
          <AutoGrowTextarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends, Shift+Enter is a new line (every Cleo box, Nov 24 2026); an input method composing keeps its Enter
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (e.nativeEvent as any).keyCode !== 229) {
                e.preventDefault();
                submit();
              }
            }}
            rows={1}
            maxHeight={140}
            enterKeyHint="send"
            placeholder={proposal.length ? "Refine it: “keep Friday heavy”, “fewer accessories”…" : target.kind === "client" ? "What should change? Or ask a question…" : "How should this template change?"}
            className="min-h-11 flex-1 resize-none rounded-lg text-base"
            aria-label="Message"
            data-testid="edit-with-ai-input"
          />
          <VoiceButton voice={voice} disabled={send.isPending || useInternal} />
          <Button type="button" size="icon" className="h-11 w-11 shrink-0" disabled={!canSend || !text.trim() || send.isPending || working || voice.recording} onClick={submit} aria-label="Send">
            {send.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
          </Button>
        </div>
        <VoiceStatus voice={voice} className="mt-2" />
        {proposal.some((c) => !picked.has(c.id)) && <p className="mt-2 text-xs text-muted-foreground">Unticked changes are left out when you apply, and dropped if you refine.</p>}
      </div>
    </>
  );
}

export function TurnView({ turn, latest, picked, onToggle, appliedResult, onUndo, undoing, onRetry, retrying = false, onRemember, savedRules, target }: {
  turn: any;
  latest: boolean;
  picked: Set<string>;
  onToggle: (id: string, on: boolean) => void;
  appliedResult?: any;
  onUndo: (versionId: string) => void;
  undoing: boolean;
  onRetry: () => void;
  /** Try again is running (one retry at a time). */
  retrying?: boolean;
  onRemember: (r: { kind: any; rule: string }) => void;
  savedRules: Set<string>;
  target: ProgramAiTarget;
}) {
  const r = turn.result ?? {};
  const { writable: changes, manual } = reviewChanges(turn, target.kind === "client");
  const interactive = latest && turn.status === "ready";
  const clientId = target.kind === "client" ? target.clientId : null;
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        {splitContext(turn.instruction).context && <div className="mb-1 max-w-[85%] truncate text-right text-[11px] text-muted-foreground">About {splitContext(turn.instruction).context}</div>}
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-secondary px-3.5 py-2 text-[15px] text-foreground">{splitContext(turn.instruction).text}</div>
      </div>
      {(turn.status === "pending" || turn.status === "running") && <TurnProgress stage={turn.stage} createdAt={turn.created_at} />}
      {turn.status === "error" && (
        <div className="space-y-2 rounded-lg border border-destructive/40 p-3 text-sm">
          <p className="text-destructive">{turn.error ?? "Something went wrong."}</p>
          {latest && (
            <Button size="sm" variant="outline" onClick={onRetry} loading={retrying}>
              Try again
            </Button>
          )}
        </div>
      )}
      {["ready", "applied", "superseded", "discarded"].includes(turn.status) && (
        <div className="space-y-3">
          {r.answer && <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{r.answer}</p>}
          {r.analysis?.length > 0 && (
            <ul className="space-y-1.5">
              {r.analysis.map((a: any, i: number) => (
                <li key={i} className="flex gap-2 text-sm">
                  <span className={cn("mt-0.5 h-5 shrink-0 rounded px-1.5 text-[11px] font-medium leading-5", a.kind === "hypothesis" ? "bg-muted text-muted-foreground" : "bg-secondary text-foreground")}>{KIND[a.kind] ?? a.kind}</span>
                  <span className="text-muted-foreground">{a.text}</span>
                </li>
              ))}
            </ul>
          )}
          {r.questions?.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {r.questions.map((q: string, i: number) => (
                <li key={i}>{q}</li>
              ))}
            </ul>
          )}
          {r.generate && clientId && (
            <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
              <p className="font-medium">That's a new program, not an edit.</p>
              <p className="text-muted-foreground">It'll be written from their whole history by Generate Next Program, audited, and saved as a hidden draft you review before they see it.</p>
              <Button asChild size="sm">
                <Link to="/admin/client-programs/$clientId/next-program" params={{ clientId }} search={{ notes: r.generate.notes || turn.instruction, weeks: r.generate.weeks, days: r.generate.days_per_week, duration: r.generate.timeline === "goal" && !r.generate.weeks ? "goal" : undefined } as any}>
                  Open Generate Next Program
                </Link>
              </Button>
            </div>
          )}
          {manual.length > 0 && target.kind === "client" && manualReviewVisible(turn) && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Suggestions for the program editor</p>
              <p className="text-sm text-muted-foreground">Choose a suggestion to see the workout and enter the changes you want.</p>
              {manual.map(c => <ManualSuggestion key={c.id} change={c} turn={turn} target={target} />)}
            </div>
          )}
          {changes.length > 0 && (
            <div className="space-y-2">
              {!interactive && turn.status !== "applied" && <p className="text-xs text-muted-foreground">{turn.status === "superseded" ? "Updated below." : "Discarded."}</p>}
              {(interactive || turn.status === "applied") &&
                changes.map((c) => (
                  <ChangeCard
                    key={c.id}
                    change={c}
                    checked={interactive ? picked.has(c.id) : (turn.applied_changes ?? []).includes(c.id)}
                    disabled={!interactive || !c.ok}
                    onChange={(v) => onToggle(c.id, v)}
                    faded={turn.status === "applied" && !(turn.applied_changes ?? []).includes(c.id)}
                  />
                ))}
            </div>
          )}
          {turn.status === "applied" && (
            <AppliedLine turn={turn} result={appliedResult ?? r.applyReceipt} onUndo={onUndo} undoing={undoing} />
          )}
          {latest && r.remember?.length > 0 && (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <p className="text-sm font-medium">Remember this for next time?</p>
              {r.remember.map((x: any, i: number) => (
                <div key={i} className="flex items-start justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <p>{x.rule}</p>
                    <p className="text-xs text-muted-foreground">{RULE_LABEL[x.kind] ?? x.kind}</p>
                  </div>
                  <Button size="sm" variant="outline" className="shrink-0" disabled={savedRules.has(x.rule)} onClick={() => onRemember(x)}>
                    {savedRules.has(x.rule) ? "Saved" : "Save"}
                  </Button>
                </div>
              ))}
            </div>
          )}
          {latest && r.context?.brief_warnings?.length > 0 && <p className="text-xs text-muted-foreground">{r.context.brief_warnings.join(" ")}</p>}
        </div>
      )}
    </div>
  );
}

function AppliedLine({ turn, result, onUndo, undoing }: { turn: any; result?: any; onUndo: (v: string) => void; undoing: boolean }) {
  const s = result?.schedule;
  const review = result?.qualityReview;
  return (
    <div className="space-y-1 rounded-lg border border-border p-3 text-sm">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 font-medium">
          <ShieldCheck className={result?.verified?.ok ? "h-4 w-4 text-success" : "h-4 w-4 text-muted-foreground"} />
          {result?.verified?.ok ? "Applied and verified" : result ? "Saved · verification incomplete" : "Saved · verification not retained"}
        </span>
        {turn.version_id && (
          <Button size="sm" variant="outline" disabled={undoing} onClick={() => onUndo(turn.version_id)}>
            <Undo2 className="mr-1.5 h-3.5 w-3.5" /> Undo
          </Button>
        )}
      </div>
      {result?.verified?.ok && <p className="text-xs text-muted-foreground">{result.verified.checked} saved record(s) checked{result.counts?.rows_updated != null ? ` · ${result.counts.rows_updated} exercises updated, ${result.counts.rows_added ?? 0} added, ${result.counts.rows_removed ?? 0} removed` : ""}.</p>}
      {result?.verified && !result.verified.ok && <p className="text-xs text-warning">{result.verified.problems.join(" ")}</p>}
      {s && !s.error && (s.trainingDays || s.moved > 0) && (
        <p className="text-xs text-muted-foreground">
          {s.trainingDays ? `Training days are now ${dayNames(s.trainingDays)}. ` : ""}
          {s.moved > 0 ? `${s.moved} workout${s.moved === 1 ? "" : "s"} re-dated.` : ""}
          {s.keptPinned > 0 ? ` ${s.keptPinned} placed by hand kept their dates.` : ""}
          {s.unplaced > 0 ? ` ${s.unplaced} couldn't be placed on a training day.` : ""}
        </p>
      )}
      {s?.error && <p className="text-xs text-warning">{s.error}</p>}
      {review && <div className="mt-2 space-y-1 border-t border-border pt-2 text-xs" data-apply-quality-review>
        <p className="font-medium">{review.checked ? `Design score: ${review.before} → ${review.after}${review.before === review.after ? " (unchanged)" : ""}` : "Quality recheck incomplete"}</p>
        {review.checked ? <>
          {review.noLongerFlagged.map((c: {key: string; text: string}) => <p key={c.key} className="text-muted-foreground">No longer flagged: {c.text}</p>)}
          {review.remaining.map((c: {key: string; text: string}) => <p key={c.key} className="text-warning">Still flagged: {c.text}</p>)}
          {review.monitoring?.map((c: {key: string; text: string}) => <p key={c.key} className="text-muted-foreground">Monitoring: {c.text}</p>)}
          {review.newFlags.map((c: {key: string; text: string}) => <p key={c.key} className="text-warning">New flag: {c.text}</p>)}
          {review.before === review.after && <p className="text-muted-foreground">Saved changes do not guarantee a higher design score. The weighted checks may be unchanged; clinical recovery and results require new evidence.</p>}
          <p className="text-muted-foreground">This is the check immediately after applying, not a live symptom assessment.</p>
        </> : <p className="text-muted-foreground">The save and design review are separate. Recheck the current program before drafting another change.</p>}
      </div>}
      {result?.newTemplate && result.templateId && (
        <Link to="/admin/program-library/$templateId" params={{ templateId: result.templateId }} className="text-xs underline">
          Open the new template
        </Link>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One proposed change, with its exact before / after

/** "about 52 min" or "52–58 min" after the change. */
function minuteRange(days: DayDiff[]): string {
  const xs = days.map((d) => d.minutesAfter!).filter((n) => n != null);
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  return lo === hi ? `~${lo} min` : `${lo}–${hi} min`;
}

function groupDays(days: DayDiff[]): Array<{ sample: DayDiff; labels: string[] }> {
  const groups = new Map<string, { sample: DayDiff; labels: string[] }>();
  for (const d of days) {
    const key = JSON.stringify([d.kind, d.rows, d.renamed ?? null]);
    const g = groups.get(key);
    if (g) g.labels.push(d.label);
    else groups.set(key, { sample: d, labels: [d.label] });
  }
  return [...groups.values()];
}

function ManualSuggestion({ change, turn, target }: { change: ResolvedChange; turn: any; target: Extract<ProgramAiTarget, { kind: "client" }> }) {
  const places = editorPlaces(turn, change, target.focusBlockId);
  const [part, setPart] = useState(0);
  const place = places[part];
  return (
    <div className="space-y-1 rounded-xl border border-border p-2">
      <ChangeCard change={change} readOnly checked={false} disabled onChange={() => {}} />
      {change.ok && place && (
        <div className="flex flex-wrap items-center gap-2 px-1 py-1">
          {places.length > 1 ? (
            <select aria-label={`Workout or block for ${change.title}`} className="min-h-10 min-w-0 max-w-full flex-1 rounded border border-border bg-background px-2 text-sm" value={part} onChange={e => setPart(Number(e.target.value))}>
              {places.map((p, i) => <option key={i} value={i}>{p.label}</option>)}
            </select>
          ) : <span className="text-xs text-muted-foreground">{place.label}</span>}
          <Button asChild variant="outline" size="sm">
            <Link to="/admin/blocks/$blockId" params={{ blockId: place.blockId }} search={{ cleoReview: turn.id, cleoChange: change.id, cleoPart: part }} target="_blank" rel="noopener noreferrer">
              Open in program editor<span className="sr-only"> (new tab)</span>
            </Link>
          </Button>
        </div>
      )}
      {change.ok && !place && <Link to="/admin/clients/$id" params={{ id: target.clientId }} search={{ tab: "training" } as any} className="inline-block p-2 text-sm font-medium underline">Open client training</Link>}
    </div>
  );
}

export function ChangeCard({ change, checked, disabled, onChange, faded, readOnly = false, defaultOpen = false }: { readOnly?: boolean; change: ResolvedChange; checked: boolean; disabled: boolean; onChange: (v: boolean) => void; faded?: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const errors = change.issues.filter((i) => i.level === "error");
  const warnings = change.issues.filter((i) => i.level === "warning");
  const groups = useMemo(() => groupDays(change.days), [change.days]);
  const minutes = change.days.filter((d) => d.minutesBefore != null && d.minutesAfter != null && d.minutesBefore !== d.minutesAfter);
  const summary = [
    change.blockChanges?.length ? `${change.blockChanges.length} block${change.blockChanges.length === 1 ? "" : "s"}` : null,
    change.touched.workouts ? `${change.touched.workouts} workout${change.touched.workouts === 1 ? "" : "s"}` : null,
    change.touched.weeks.length ? (change.touched.weeks.length > 2 ? `${change.touched.weeks[0]}–${change.touched.weeks[change.touched.weeks.length - 1].replace("Week ", "")}` : change.touched.weeks.join(", ")) : null,
    change.schedule ? "Schedule" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={cn("rounded-xl border border-border", faded && "opacity-50")} data-change={change.id}>
      <div className="flex gap-3 p-3">
        {!readOnly && <Checkbox checked={checked} disabled={disabled} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5 h-5 w-5 data-[state=checked]:border-foreground data-[state=checked]:bg-foreground data-[state=checked]:text-background" aria-label={`Keep: ${change.title}`} />}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[15px] font-medium leading-snug">{change.title}</span>
            <span className={cn("rounded px-1.5 text-[11px] font-medium leading-5", change.basis === "speculative" ? "bg-muted text-muted-foreground" : "bg-secondary text-foreground")}>{BASIS[change.basis]}</span>
          </div>
          {summary && <p className="text-xs text-muted-foreground">{summary}</p>}
          {change.why && <p className="text-sm text-muted-foreground">{change.why}</p>}
          {change.evidence.length > 0 && (
            <ul className="space-y-0.5 text-xs text-muted-foreground">
              {change.evidence.map((e, i) => (
                <li key={i}>· {e}</li>
              ))}
            </ul>
          )}
          {errors.map((e, i) => (
            <p key={i} className="flex gap-1.5 text-sm text-destructive">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>Can't apply: {e.text}</span>
            </p>
          ))}
          {warnings.map((w, i) => (
            <p key={i} className="flex gap-1.5 text-xs text-warning">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{w.text}</span>
            </p>
          ))}
          {(change.days.length > 0 || change.blockChanges?.length || change.schedule) ? (
            <button type="button" onClick={() => setOpen((v) => !v)} className="flex min-h-9 items-center gap-1 text-sm font-medium" aria-expanded={open}>
              <ChevronDown className={cn("h-4 w-4 transition", open && "rotate-180")} /> {open ? "Hide" : "See"} exact changes
              {minutes.length > 0 && !open && <span className="font-normal text-muted-foreground"> · {minuteRange(minutes)}</span>}
            </button>
          ) : null}
        </div>
      </div>
      {open && (
        <div className="space-y-3 border-t border-border px-3 py-3">
          {change.blockChanges?.map(b => <div key={b.ref} className="space-y-1 text-sm"><p className="font-medium">{b.ref} · Phase metadata</p>{b.before.name !== b.after.name && <p><span className="text-muted-foreground line-through">{b.before.name}</span> → {b.after.name}</p>}{b.before.type !== b.after.type && <p className="text-muted-foreground">Type: {b.before.type?.replaceAll("_"," ") || "not set"} → {b.after.type?.replaceAll("_"," ") || "not set"}</p>}{b.before.focus !== b.after.focus && <p className="text-muted-foreground">Objective: {b.before.focus || "not set"} → {b.after.focus || "not set"}</p>}</div>)}
          {change.schedule && (
            <div className="text-sm">
              <p className="font-medium">Schedule</p>
              {change.schedule.after && (
                <p className="text-muted-foreground">
                  Training days: <span className="line-through">{dayNames(change.schedule.before) || "not set"}</span> → {dayNames(change.schedule.after)}
                </p>
              )}
              {change.schedule.redate && <p className="text-muted-foreground">Every upcoming workout goes back on their training days, in order (ones placed by hand keep their dates).</p>}
            </div>
          )}
          {groups.map((g, gi) => (
            <div key={gi} className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-sm font-medium">
                  {g.labels.length === 1 ? g.labels[0] : `Same change in ${g.labels.length} workouts`}
                  {g.sample.kind === "added" && " · new workout"}
                  {g.sample.kind === "removed" && " · removed"}
                </p>
                {g.sample.minutesBefore != null && g.sample.minutesAfter != null && g.sample.minutesBefore !== g.sample.minutesAfter && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    ~{g.sample.minutesBefore} → {g.sample.minutesAfter} min
                  </span>
                )}
              </div>
              {g.labels.length > 1 && <p className="text-xs text-muted-foreground">{g.labels.join("; ")}</p>}
              {g.sample.renamed && (
                <p className="text-sm">
                  <span className="text-muted-foreground line-through">{g.sample.renamed.before}</span> → {g.sample.renamed.after}
                </p>
              )}
              <ul className="space-y-1">
                {g.sample.rows.map((row, ri) => (
                  <li key={ri} className="text-sm">
                    {row.kind === "added" && <span>+ {row.after}</span>}
                    {row.kind === "removed" && <span className="text-muted-foreground line-through">− {row.before}</span>}
                    {(row.kind === "changed" || row.kind === "swapped" || row.kind === "moved") && (
                      <span className="block">
                        <span className="block text-muted-foreground line-through">{row.before}</span>
                        <span className="block">→ {row.after}</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rules the AI follows

export function RulesPanel({ clientId }: { clientId: string | null }) {
  const qc = useQueryClient();
  const list = useServerFn(listProgramRulesFn);
  const save = useServerFn(saveProgramRuleFn);
  const remove = useServerFn(deleteProgramRuleFn);
  const rules = useQuery({ queryKey: ["program-rules", clientId], queryFn: () => list({ data: { clientId } }) });
  const [kind, setKind] = useState("coach_preference");
  const [rule, setRule] = useState("");
  const [until, setUntil] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["program-rules"] });
  // One rule change at a time: a double tap on Add rule used to save the rule twice.
  const once = useKeyedSingleFlight();
  const run = (fn: () => Promise<unknown>, ok?: string) =>
    once.run("rule", async () => {
      try {
        await fn();
        await refresh();
        if (ok) toast.success(ok);
      } catch (e: any) {
        toast.error(e?.message ?? "Couldn't save that.");
      }
    });
  const ruleBusy = once.isBusy("rule");
  const all: any[] = rules.data?.rules ?? [];
  const mine = all.filter((r) => (clientId ? r.client_id === clientId : true));
  const everyone = clientId ? all.filter((r) => !r.client_id) : [];
  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
      <p className="text-sm text-muted-foreground">
        {clientId ? "What every change always follows for this athlete. Your instruction in the moment wins over ordinary rules; hard constraints and restrictions only give way when you say so." : "Rules for every athlete and template (admins)."}
      </p>
      <div className="space-y-2 rounded-xl border border-border p-3">
        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger className="h-11" aria-label="Kind of rule">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(RULE_LABEL).map(([k, v]) => (
              <SelectItem key={k} value={k}>
                {v}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <AutoGrowTextarea value={rule} onChange={(e) => setRule(e.target.value)} rows={2} maxHeight={120} placeholder={clientId ? "e.g. Keeps heavy SBD on Fridays · 60-min sessions · no barbell lunges" : "e.g. Never program wall sits"} className="text-base" aria-label="Rule" />
        {kind === "temporary_restriction" && <Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} className="h-11" aria-label="Until" />}
        <Button
          className="min-h-11 w-full"
          variant="outline"
          disabled={rule.trim().length < 3}
          loading={ruleBusy}
          onClick={() =>
            run(async () => {
              await save({ data: { clientId, kind: kind as any, rule: rule.trim(), expiresOn: kind === "temporary_restriction" && until ? until : null } });
              setRule("");
              setUntil("");
            }, "Rule saved")
          }
        >
          <Plus className="mr-1.5 h-4 w-4" /> Add rule
        </Button>
      </div>
      {rules.isLoading && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      {Object.keys(RULE_LABEL).map((k) => {
        const group = mine.filter((r) => r.kind === k);
        if (!group.length) return null;
        return (
          <div key={k} className="space-y-2">
            <p className="text-sm font-semibold">{RULE_LABEL[k]}s</p>
            {group.map((r) => (
              <div key={r.id} className="space-y-2 rounded-lg border border-border p-3">
                {editing === r.id ? (
                  <>
                    <AutoGrowTextarea value={editText} onChange={(e) => setEditText(e.target.value)} rows={2} maxHeight={120} className="text-base" aria-label="Edit rule" />
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => run(async () => { await save({ data: { id: r.id, clientId: r.client_id, kind: r.kind, rule: editText.trim(), expiresOn: r.expires_on, active: r.active } }); setEditing(null); }, "Saved")}>
                        Save
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className="flex items-start justify-between gap-3">
                    <button type="button" className="min-w-0 text-left text-sm" onClick={() => { setEditing(r.id); setEditText(r.rule); }}>
                      <span className={cn(!r.active && "text-muted-foreground line-through")}>{r.rule}</span>
                      <span className="block text-xs text-muted-foreground">
                        {r.expires_on ? `Until ${r.expires_on} · ` : ""}
                        {r.source === "ai_suggested" ? "Suggested, saved by you" : "Yours"} · tap to edit
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <Switch checked={r.active} onCheckedChange={(v) => run(() => save({ data: { id: r.id, clientId: r.client_id, kind: r.kind, rule: r.rule, expiresOn: r.expires_on, active: v } }))} aria-label={r.active ? "On" : "Off"} />
                      <Button size="icon" variant="ghost" className="h-10 w-10" aria-label="Remove rule" onClick={() => run(() => remove({ data: { id: r.id } }), "Removed")}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })}
      {everyone.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold">Every athlete</p>
          {everyone.map((r) => (
            <p key={r.id} className={cn("rounded-lg border border-border p-3 text-sm", !r.active && "text-muted-foreground line-through")}>
              {r.rule} <span className="block text-xs text-muted-foreground">{RULE_LABEL[r.kind]}</span>
            </p>
          ))}
        </div>
      )}
      {(rules.data?.observations ?? []).length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold">Observations you confirmed</p>
          <p className="text-xs text-muted-foreground">From Program Intelligence. Unconfirmed ones are never treated as facts about the athlete.</p>
          {(rules.data?.observations ?? []).map((o: any) => (
            <p key={o.id} className="rounded-lg border border-border p-3 text-sm">
              {o.corrected_statement || o.statement}
            </p>
          ))}
        </div>
      )}
      {rules.isError && !rules.data ? (
        <ErrorState error={rules.error} what="the rules" size="inline" onRetry={() => rules.refetch()} retrying={rules.isFetching} />
      ) : (
        !rules.isLoading && !mine.length && !everyone.length && <p className="text-sm text-muted-foreground">No rules yet.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// History: every change to this program (Edit with AI and Cleo), with Undo

export function HistoryPanel({ target, onChanged }: { target: ProgramAiTarget; onChanged?: () => void | Promise<void> }) {
  const qc = useQueryClient();
  const history = useServerFn(programHistoryFn);
  const undo = useServerFn(undoProgramAiFn);
  const key = target.kind === "client" ? target.clientId : target.templateId;
  const q = useQuery({ queryKey: ["program-ai-history", key], queryFn: () => history({ data: { target } }) });
  const undoNow = useMutation({
    mutationFn: async (versionId: string) => undo({ data: { versionId } }),
    onSuccess: async (r: any) => {
      toast.success(r.note ?? "Undone", { description: r.scheduleNote ?? undefined });
      await qc.invalidateQueries({ queryKey: ["program-ai-history"] });
      if (target.kind === "client") await invalidateProgramEditQueries(qc, target.clientId);
      await onChanged?.();
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't undo it."),
  });
  const list: any[] = q.data?.versions ?? [];
  return (
    <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
      <p className="text-sm text-muted-foreground">Every change made with Adjust program or by Cleo, newest first. Undo puts it back; workouts trained since stay as trained.</p>
      {q.isLoading && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      {!q.isLoading && !list.length && <p className="text-sm text-muted-foreground">No changes yet.</p>}
      {list.map((v) => {
        const when = new Date(v.created_at).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
        const who = v.source === "restore" ? "Before an undo" : v.source === "ai_editor" ? "Adjust program" : "Cleo";
        return (
          <div key={v.id} className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
            <div className="min-w-0 text-sm">
              <p className="line-clamp-3">{String(v.summary).split("\n")[0]}</p>
              <p className="text-xs text-muted-foreground">
                {who} · {when}
                {v.restored_at ? ` · undone${v.restore_note ? `: ${v.restore_note}` : ""}` : ""}
              </p>
            </div>
            {!v.restored_at && (
              <Button size="sm" variant="outline" className="shrink-0" disabled={undoNow.isPending} onClick={() => undoNow.mutate(v.id)}>
                <Undo2 className="mr-1.5 h-3.5 w-3.5" /> {v.source === "restore" ? "Redo" : "Undo"}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}


/** A turn being written: its stage, a bar from the real stages and the usual time, and what's left (run-eta.ts editEta). */
function TurnProgress({ stage, createdAt }: { stage: string | null; createdAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const eta = editEta(stage, createdAt, now);
  return (
    <div className="space-y-1.5" aria-live="polite" data-testid="edit-progress">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>{stage ?? "Starting"}…</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={eta.pct}>
        <div className="h-full rounded-full bg-foreground transition-[width] duration-1000 ease-linear" style={{ width: `${eta.pct}%` }} />
      </div>
      <div className="text-xs tabular-nums text-muted-foreground">{eta.pct}% · {eta.remainingMs == null ? "taking longer than usual" : `${durationWords(eta.remainingMs)} left`}</div>
    </div>
  );
}
