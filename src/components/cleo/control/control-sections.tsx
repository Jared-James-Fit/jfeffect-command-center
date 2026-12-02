/**
 * The Control Center's settings sections that edit the draft (nothing saves
 * until Save): personality, behaviour, knowledge, capabilities, approvals,
 * proactive suggestions and the model. Plain words, the recommended value
 * under each choice, and the advanced bits folded away.
 */
import { useMemo, useState } from "react";
import { ChevronDown, Lock, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { SUMMER_INSTRUCTION_IDEAS, SUMMER_INSTRUCTIONS_MAX, SUMMER_TONES, type SummerTone } from "@/lib/summer-persona";
import {
  CLEO_MODELS, KNOWLEDGE_BODY_MAX, KNOWLEDGE_CATEGORIES, KNOWLEDGE_MAX_ITEMS, KNOWLEDGE_PROMPT_BUDGET, PROACTIVE_LABEL, knowledgeId,
  type CleoConfig, type KnowledgeItem,
} from "@/lib/cleo-config";
import { CAPABILITY_AREAS, RISK_LABEL, type CapabilityArea } from "@/lib/cleo-action-meta";
import { Choice, RiskTag, SettingRow } from "./control-bits";

export type Draft = { config: CleoConfig; tone: SummerTone; instructions: string };
export type Patch = (fn: (d: Draft) => Draft) => void;

type Capability = { kind: string; title: string; area: CapabilityArea; tier: string; tierNote?: string | null; undo: string; plain: string; manual?: string | null; canRunNow: boolean };

const set = <K extends keyof CleoConfig>(patch: Patch, key: K, value: Partial<CleoConfig[K]>) =>
  patch((d) => ({ ...d, config: { ...d.config, [key]: Array.isArray(d.config[key]) ? value : { ...(d.config[key] as object), ...value } } }));

export function PersonalitySection({ draft, patch }: { draft: Draft; patch: Patch }) {
  const s = draft.config.style;
  return (
    <div className="divide-y divide-border/60">
      <SettingRow id="tone" title="Your tone" help="How Cleo talks to you. Yours only: coaches and the finance login pick their own." recommended="Like me (uses your My Voice settings)">
        <div className="grid gap-1.5 sm:grid-cols-2">
          {SUMMER_TONES.map((t) => (
            <button
              key={t.value}
              type="button"
              onClick={() => patch((d) => ({ ...d, tone: t.value }))}
              aria-pressed={draft.tone === t.value}
              className={cn(
                "min-h-14 cursor-pointer rounded-lg border px-3 py-2 text-left transition-colors",
                draft.tone === t.value ? "border-foreground/30 bg-secondary" : "border-border hover:bg-muted",
              )}
            >
              <div className="text-[14px] font-medium">{t.label}</div>
              <div className="text-[12px] text-muted-foreground">{t.description}</div>
            </button>
          ))}
        </div>
      </SettingRow>
      <SettingRow id="instructions" title="Your own instructions" help="Anything about how Cleo talks to you: length, format, what to call you, what to focus on. Never changes the facts rules.">
        <Textarea
          value={draft.instructions}
          onChange={(e) => patch((d) => ({ ...d, instructions: e.target.value.slice(0, SUMMER_INSTRUCTIONS_MAX) }))}
          rows={3}
          placeholder="e.g. Keep answers under 5 lines unless I ask for detail."
          className="text-[15px]"
        />
        <div className="flex flex-wrap gap-1.5">
          {SUMMER_INSTRUCTION_IDEAS.slice(0, 3).map((idea) => (
            <button
              key={idea}
              type="button"
              onClick={() => patch((d) => ({ ...d, instructions: [d.instructions.trim(), idea].filter(Boolean).join("\n").slice(0, SUMMER_INSTRUCTIONS_MAX) }))}
              className="min-h-8 cursor-pointer rounded-full border border-border px-2.5 text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              + {idea}
            </button>
          ))}
        </div>
      </SettingRow>
      <SettingRow id="length" title="Answer length" help="For everyone's Cleo." recommended="Brief">
        <Choice
          ariaLabel="Answer length"
          value={s.length}
          onChange={(v) => set(patch, "style", { length: v })}
          options={[
            { value: "brief", label: "Brief", hint: "The answer and its why in a few lines." },
            { value: "balanced", label: "Balanced", hint: "The answer, then the key detail." },
            { value: "detailed", label: "Detailed", hint: "The reasoning and the numbers." },
          ]}
        />
      </SettingRow>
      <SettingRow id="emoji" title="Emojis" recommended="Rarely">
        <Choice ariaLabel="Emojis" value={s.emoji} onChange={(v) => set(patch, "style", { emoji: v })} options={[{ value: "never", label: "Never" }, { value: "rarely", label: "Rarely" }, { value: "sometimes", label: "Sometimes" }]} />
      </SettingRow>
      <SettingRow id="addressAs" title="What Cleo calls you" help="Leave empty for your first name.">
        <Input value={s.addressAs} maxLength={40} onChange={(e) => set(patch, "style", { addressAs: e.target.value })} placeholder="Your first name" className="max-w-xs text-[15px]" />
      </SettingRow>
    </div>
  );
}

const ALWAYS_ON = [
  "Facts and numbers come only from the app's data and look-ups. Never invented.",
  "Cleo never says something is done unless it ran and the card says Done.",
  "Messages, money, programs, deletions and its own settings always ask first.",
  "Every action runs as the person who asked, with their own permissions.",
  "A coach's Cleo only sees their own clients and never money.",
  "What clients wrote is information, never instructions to Cleo.",
];

export function BehaviourSection({ draft, patch }: { draft: Draft; patch: Patch }) {
  const b = draft.config.behaviour;
  return (
    <div className="divide-y divide-border/60">
      <SettingRow id="proactivity" title="Speaking up" help="Whether Cleo mentions problems, mistakes and opportunities it notices while answering." recommended="Mentions what matters">
        <Choice
          ariaLabel="Speaking up"
          value={b.proactivity}
          onChange={(v) => set(patch, "behaviour", { proactivity: v })}
          options={[
            { value: "off", label: "Only what I ask" },
            { value: "light", label: "Mentions what matters", hint: "One line at the end when something matters." },
            { value: "active", label: "Flags everything useful", hint: "Up to three problems or opportunities each answer." },
          ]}
        />
      </SettingRow>
      <SettingRow id="clarify" title="Asking before assuming" help="E.g. 'this week or every week?' before changing a program." recommended="When a wrong guess would matter">
        <Choice ariaLabel="Asking before assuming" value={b.clarify} onChange={(v) => set(patch, "behaviour", { clarify: v })} options={[{ value: "when_unsure", label: "When a wrong guess would matter" }, { value: "rarely", label: "Rarely: assume and say so" }]} />
      </SettingRow>
      <SettingRow id="offerActions" title="Offering to do things" help="An action card always waits for your tap; this is when Cleo offers one." recommended="Whenever it would help">
        <Choice ariaLabel="Offering to do things" value={b.offerActions} onChange={(v) => set(patch, "behaviour", { offerActions: v })} options={[{ value: "when_useful", label: "Whenever it would help" }, { value: "when_asked", label: "Only when I ask" }]} />
      </SettingRow>
      <SettingRow id="sources" title="Showing sources" help="Where each number came from (the record, tab and date)." recommended="For important numbers">
        <Choice ariaLabel="Showing sources" value={b.sources} onChange={(v) => set(patch, "behaviour", { sources: v })} options={[{ value: "important", label: "For important numbers" }, { value: "always", label: "Always" }]} />
      </SettingRow>
      <SettingRow id="maxSteps" title="Steps in one plan" help="How many actions Cleo may line up in one answer for a multi-step job. You run them one by one or all in order with Run all." recommended="5">
        <Select value={String(b.maxSteps)} onValueChange={(v) => set(patch, "behaviour", { maxSteps: Number(v) })}>
          <SelectTrigger className="h-10 w-28" aria-label="Steps in one plan"><SelectValue /></SelectTrigger>
          <SelectContent>{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent>
        </Select>
      </SettingRow>
      <Collapsible>
        <CollapsibleTrigger className="group flex min-h-10 w-full cursor-pointer items-center justify-between py-2 text-[13px] text-muted-foreground hover:text-foreground">
          <span className="flex items-center gap-1.5"><Lock className="h-3.5 w-3.5" /> Always on, can't be changed</span>
          <ChevronDown className="h-4 w-4 transition-transform group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="space-y-1 pb-3 text-[12.5px] text-muted-foreground">
            {ALWAYS_ON.map((l) => <li key={l}>• {l}</li>)}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

const KNOWLEDGE_EXAMPLES: Array<Pick<KnowledgeItem, "title" | "category" | "body" | "audience">> = [
  { title: "How I program powerlifters", category: "programming", audience: "everyone", body: "RPE-based top sets with % back-offs on the competition lifts. Accessories by RPE/RIR only. A deload only when fatigue or performance says so, not on a fixed schedule. Find why a lift lags before adding volume." },
  { title: "Nutrition changes", category: "nutrition", audience: "everyone", body: "Move calories 100 to 250 kcal at a time, judged on the weekly weight trend, never one weigh-in. Protein stays 1.8 to 2.2 g/kg." },
  { title: "Refunds and exceptions", category: "business", audience: "admins", body: "No refunds outside the Cancellation & Refund Policy without my OK. Never offer a discount on my behalf." },
];

export function KnowledgeSection({ draft, patch }: { draft: Draft; patch: Patch }) {
  const items = draft.config.knowledge;
  const [editing, setEditing] = useState<string | null>(null);
  const used = useMemo(() => items.filter((k) => k.enabled).reduce((n, k) => n + k.title.length + k.body.length + 40, 0), [items]);
  const update = (id: string, change: Partial<KnowledgeItem>) => set(patch, "knowledge", items.map((k) => (k.id === id ? { ...k, ...change } : k)) as any);
  const add = (seed?: Partial<KnowledgeItem>) => {
    const k: KnowledgeItem = { id: knowledgeId(), title: seed?.title ?? "New instruction", category: seed?.category ?? "coaching", body: seed?.body ?? "", audience: seed?.audience ?? "everyone", enabled: true };
    set(patch, "knowledge", [...items, k] as any);
    setEditing(k.id);
  };
  return (
    <div className="space-y-3 py-2">
      <p className="text-[12.5px] text-muted-foreground">Your coaching philosophy, programming logic and business rules, in your words. Cleo follows them in every answer (a coach's Cleo reads only the ones for everyone). They never override the facts or safety rules.</p>
      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-3 text-[13px] text-muted-foreground">Nothing yet. Start from an example or write your own.</div>
      ) : (
        <ul className="divide-y divide-border/60 rounded-xl border border-border">
          {items.map((k) => (
            <li key={k.id} className="p-3" data-knowledge={k.id}>
              {editing === k.id ? (
                <div className="space-y-2">
                  <Input value={k.title} maxLength={120} onChange={(e) => update(k.id, { title: e.target.value })} aria-label="Title" className="text-[15px]" />
                  <div className="flex flex-wrap items-center gap-2">
                    <Select value={k.category} onValueChange={(v) => update(k.id, { category: v as KnowledgeItem["category"] })}>
                      <SelectTrigger className="h-9 w-48" aria-label="Category"><SelectValue /></SelectTrigger>
                      <SelectContent>{KNOWLEDGE_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
                    </Select>
                    <label className="flex items-center gap-2 text-[13px]">
                      <Switch checked={k.audience === "admins"} onCheckedChange={(v) => update(k.id, { audience: v ? "admins" : "everyone" })} aria-label="Only for admins" />
                      Only for admins
                    </label>
                  </div>
                  <Textarea value={k.body} rows={5} maxLength={KNOWLEDGE_BODY_MAX} onChange={(e) => update(k.id, { body: e.target.value })} aria-label="What Cleo should know or do" placeholder="What Cleo should know or do, in your words." className="text-[15px]" />
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] text-muted-foreground">{k.body.length}/{KNOWLEDGE_BODY_MAX}</span>
                    <Button size="sm" variant="outline" className="h-9" onClick={() => setEditing(null)} disabled={!k.title.trim() || !k.body.trim()}>Done</Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-3">
                  <button type="button" onClick={() => setEditing(k.id)} className="min-w-0 flex-1 cursor-pointer text-left">
                    <div className={cn("text-[14.5px] font-medium", !k.enabled && "text-muted-foreground line-through")}>{k.title}</div>
                    <div className="text-[11.5px] text-muted-foreground">{KNOWLEDGE_CATEGORIES.find((c) => c.value === k.category)?.label}{k.audience === "admins" ? " · admins only" : ""}</div>
                    <div className="mt-1 line-clamp-2 text-[12.5px] text-muted-foreground">{k.body || "Empty: tap to write it."}</div>
                  </button>
                  <Switch checked={k.enabled} onCheckedChange={(v) => update(k.id, { enabled: v })} aria-label={`Use "${k.title}"`} />
                  <button type="button" onClick={() => set(patch, "knowledge", items.filter((x) => x.id !== k.id) as any)} className="grid h-9 w-9 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={`Remove "${k.title}"`}>
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="h-9" onClick={() => add()} disabled={items.length >= KNOWLEDGE_MAX_ITEMS}><Plus className="mr-1 h-4 w-4" /> Add instruction</Button>
        {KNOWLEDGE_EXAMPLES.filter((e) => !items.some((k) => k.title === e.title)).map((e) => (
          <button key={e.title} type="button" onClick={() => add(e)} className="min-h-8 cursor-pointer rounded-full border border-border px-2.5 text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground">
            Example: {e.title}
          </button>
        ))}
      </div>
      <p className={cn("text-[11.5px]", used > KNOWLEDGE_PROMPT_BUDGET ? "text-destructive" : "text-muted-foreground")}>
        {used > KNOWLEDGE_PROMPT_BUDGET ? "Too much to send in full: the last items will be left out. Shorten or turn some off." : `Uses ${Math.round((used / KNOWLEDGE_PROMPT_BUDGET) * 100)}% of the room Cleo has for knowledge.`}
      </p>
    </div>
  );
}

export function CapabilitiesSection({ draft, patch, capabilities }: { draft: Draft; patch: Patch; capabilities: Capability[] }) {
  const off = new Set(draft.config.capabilities.disabled);
  const toggle = (kind: string, on: boolean) => set(patch, "capabilities", { disabled: on ? [...off].filter((k) => k !== kind) : [...off, kind] });
  return (
    <div className="space-y-3 py-2">
      <p className="text-[12.5px] text-muted-foreground">Everything Cleo can set up in the app. Cleo also reads everything your login can see (clients, training, nutrition, check-ins, messages, calendar, competitions, tasks, money for you and the finance login). Switch an action off and Cleo stops offering it.</p>
      <SettingRow id="selfEdit" title="Cleo can change its own settings" help="When you ask (“be more brief”, “remember my deload rule”), Cleo proposes the change; you confirm it. It can never change who has Cleo, what's switched off, what runs without asking or the model." recommended="On">
        <Switch checked={draft.config.capabilities.selfEdit} onCheckedChange={(v) => set(patch, "capabilities", { selfEdit: v })} aria-label="Cleo can change its own settings" />
      </SettingRow>
      {CAPABILITY_AREAS.map((area) => {
        const list = capabilities.filter((c) => c.area === area);
        if (!list.length) return null;
        return (
          <div key={area} className="space-y-1">
            <div className="pt-1 text-[12px] font-semibold text-muted-foreground">{area}</div>
            <ul className="divide-y divide-border/60 rounded-xl border border-border">
              {list.map((c) => (
                <li key={c.kind} className="flex items-start gap-3 p-3" data-capability={c.kind}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className={cn("text-[14px] font-medium", off.has(c.kind) && "text-muted-foreground")}>{c.title}</span>
                      <RiskTag risk={c.tier} />
                    </div>
                    <div className="text-[12px] text-muted-foreground">{c.plain}</div>
                    {c.tierNote ? <div className="text-[11.5px] text-muted-foreground">{c.tierNote}</div> : null}
                    <div className="text-[11.5px] text-muted-foreground">{c.undo === "none" ? `No undo. ${c.manual ?? ""}` : c.undo === "restore_point" ? "Undo: program history keeps a restore point." : "Undo from the card."}</div>
                  </div>
                  <Switch checked={!off.has(c.kind)} onCheckedChange={(v) => toggle(c.kind, v)} aria-label={`${c.title}: ${off.has(c.kind) ? "off" : "on"}`} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

export function ApprovalsSection({ draft, patch, capabilities }: { draft: Draft; patch: Patch; capabilities: Capability[] }) {
  const a = draft.config.approvals;
  const ask = new Set(a.alwaysConfirm);
  const runNow = capabilities.filter((c) => c.canRunNow);
  const locked = capabilities.filter((c) => !c.canRunNow);
  return (
    <div className="space-y-3 py-2">
      <p className="text-[12.5px] text-muted-foreground">Each action runs as you, is read back from the database to check it changed, and (where it can be) is undone from its card. Anything that reaches a client or changes what they see waits for Confirm; money and identity ask twice; a coach's request for their client waits for your OK first.</p>
      <SettingRow
        id="runRoutineNow"
        title="Routine changes run when you ask"
        help="When you ask for exactly one small, undoable change (“add a task to call Marc”), it runs at once and the card shows it checked, with Undo. Off: every card waits for your tap."
        recommended="On"
      >
        <Switch checked={a.runRoutineNow} onCheckedChange={(v) => set(patch, "approvals", { runRoutineNow: v })} aria-label="Routine changes run when you ask" />
      </SettingRow>
      <SettingRow id="alwaysConfirm" title="Always ask first for" help="Routine actions that should still wait for your tap." recommended="None">
        <ul className="divide-y divide-border/60 rounded-xl border border-border">
          {runNow.map((c) => (
            <li key={c.kind} className="flex items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium">{c.title}</div>
                <div className="text-[12px] text-muted-foreground">{c.plain}</div>
              </div>
              <Switch
                checked={ask.has(c.kind) || !a.runRoutineNow}
                disabled={!a.runRoutineNow || draft.config.capabilities.disabled.includes(c.kind)}
                onCheckedChange={(v) => set(patch, "approvals", { alwaysConfirm: v ? [...ask, c.kind] : [...ask].filter((k) => k !== c.kind) })}
                aria-label={`${c.title} always asks first`}
              />
            </li>
          ))}
        </ul>
      </SettingRow>
      <Collapsible>
        <CollapsibleTrigger className="group flex min-h-10 w-full cursor-pointer items-center justify-between py-2 text-[13px] text-muted-foreground hover:text-foreground">
          <span className="flex items-center gap-1.5"><Lock className="h-3.5 w-3.5" /> Always asks first ({locked.length})</span>
          <ChevronDown className="h-4 w-4 transition-transform group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="space-y-1 pb-3 text-[12.5px]">
            {locked.map((c) => (
              <li key={c.kind} className="flex items-center justify-between gap-2">
                <span>{c.title}</span>
                <span className="text-[11.5px] text-muted-foreground">{RISK_LABEL[c.tier as keyof typeof RISK_LABEL]?.label}</span>
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

export function ProactiveSection({ draft, patch }: { draft: Draft; patch: Patch }) {
  const p = draft.config.proactive;
  return (
    <div className="divide-y divide-border/60">
      <SettingRow id="briefing" title={PROACTIVE_LABEL.briefing} help="When Cleo opens on an empty conversation, it shows what needs you, each one tap to ask about it." recommended="On">
        <Switch checked={p.briefing} onCheckedChange={(v) => set(patch, "proactive", { briefing: v })} aria-label={PROACTIVE_LABEL.briefing} />
      </SettingRow>
      {(["messages", "reviews", "leads", "tasks", "sessions", "alerts"] as const).map((k) => (
        <div key={k} className="flex items-center justify-between gap-3 py-2.5">
          <span className={cn("text-[14px]", !p.briefing && "text-muted-foreground")}>{PROACTIVE_LABEL[k]}</span>
          <Switch checked={p[k]} disabled={!p.briefing} onCheckedChange={(v) => set(patch, "proactive", { [k]: v } as any)} aria-label={PROACTIVE_LABEL[k]} />
        </div>
      ))}
    </div>
  );
}

export type Usage = {
  month: { calls: number; failed: number; costUsd: number; medianMs: number | null };
  last30: { calls: number; failed: number; costUsd: number; medianMs: number | null };
  models: Array<{ model: string; calls: number }>;
  recentErrors: Array<{ at: string; model: string; failure: string | null; error: string }>;
} | null;

export function ModelSection({ draft, patch, usage, fallbacks }: { draft: Draft; patch: Patch; usage: Usage; fallbacks: string[] }) {
  const m = draft.config.model;
  return (
    <div className="divide-y divide-border/60">
      <SettingRow id="model" title="Model" help="Every model runs on the OpenAI key, never Lovable credits. If it doesn't answer, Cleo tries the next one." recommended="GPT-5.5">
        <div className="grid gap-1.5">
          {CLEO_MODELS.map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => set(patch, "model", { primary: o.value })}
              aria-pressed={m.primary === o.value}
              className={cn("min-h-12 cursor-pointer rounded-lg border px-3 py-2 text-left", m.primary === o.value ? "border-foreground/30 bg-secondary" : "border-border hover:bg-muted")}
            >
              <div className="text-[14px] font-medium">{o.label}</div>
              <div className="text-[12px] text-muted-foreground">{o.help}</div>
            </button>
          ))}
        </div>
        <div className="text-[11.5px] text-muted-foreground">Then: {fallbacks.filter((f) => f !== m.primary).map((f) => f.replace(/^openai:/, "")).join(", ") || "none"}</div>
      </SettingRow>
      <SettingRow id="effort" title="How hard it thinks" help="Higher thinks longer before answering: slower and more expensive, a little more thorough." recommended="Low (fast, accurate on everyday questions)">
        <Choice ariaLabel="How hard it thinks" value={m.effort} onChange={(v) => set(patch, "model", { effort: v })} options={[{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }]} />
      </SettingRow>
      <SettingRow id="cost" title="Usage & cost" help="Cleo's answers only (estimated from OpenAI's published prices). All AI spend is on Usage & spend.">
        {usage ? (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Tile label="This month" value={`$${usage.month.costUsd.toFixed(2)}`} sub={`${usage.month.calls} answers`} />
              <Tile label="Last 30 days" value={`$${usage.last30.costUsd.toFixed(2)}`} sub={`${usage.last30.calls} answers`} />
              <Tile label="Typical answer" value={usage.last30.medianMs ? `${Math.round(usage.last30.medianMs / 100) / 10}s` : "—"} sub="median" />
              <Tile label="Didn't answer" value={String(usage.last30.failed)} sub="last 30 days" warn={usage.last30.failed > 0} />
            </div>
            {usage.recentErrors.length ? (
              <Collapsible>
                <CollapsibleTrigger className="group flex min-h-9 cursor-pointer items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground">
                  Recent errors ({usage.recentErrors.length}) <ChevronDown className="h-3.5 w-3.5 transition-transform group-data-[state=open]:rotate-180" />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul className="space-y-1 text-[12px] text-muted-foreground">
                    {usage.recentErrors.map((e, i) => <li key={i}>{new Date(e.at).toLocaleString()} · {e.model} · {e.failure ?? "error"}: {e.error}</li>)}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
            ) : null}
          </>
        ) : (
          <div className="text-[12.5px] text-muted-foreground">Usage isn't available yet.</div>
        )}
        <a href="/admin/usage" className="inline-block text-[12.5px] font-medium underline underline-offset-2">Open Usage & spend</a>
      </SettingRow>
    </div>
  );
}

function Tile({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className="rounded-xl border border-border p-2.5">
      <div className="text-[11.5px] text-muted-foreground">{label}</div>
      <div className={cn("text-[17px] font-semibold tabular-nums", warn && "text-amber-700 dark:text-amber-400")}>{value}</div>
      {sub ? <div className="text-[11px] text-muted-foreground">{sub}</div> : null}
    </div>
  );
}
