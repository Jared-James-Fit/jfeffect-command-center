/**
 * Cleo's admin-controlled configuration (Admin → Settings → Cleo, the Control
 * Center). Pure: the schema, the recommended defaults, the searchable index of
 * every setting, what changed between two versions in plain words, what Cleo
 * may change about itself, and the lines the settings add to Cleo's prompt.
 *
 * Stored as one row (`cleo_config`) with every saved version kept
 * (`cleo_config_versions`), written only by the server after an admin check
 * (cleo-config.server.ts). A person's own tone and instructions stay theirs
 * (summer_profiles); these settings are the business's and apply to every Cleo.
 *
 * Nothing here can loosen a safety rule: the facts rules, who has Cleo, client
 * isolation and the confirmations for messages, money, programs and Cleo's own
 * settings live in code and the database, never in this config.
 */
import { z } from "zod";

export const CLEO_CONFIG_VERSION = 1;

export const KNOWLEDGE_CATEGORIES = [
  { value: "coaching", label: "Coaching philosophy" },
  { value: "programming", label: "Programming logic" },
  { value: "nutrition", label: "Nutrition approach" },
  { value: "business", label: "Business rules" },
  { value: "communication", label: "How we talk to clients" },
  { value: "other", label: "Other" },
] as const;
export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number]["value"];

export const CLEO_MODELS = [
  { value: "openai:gpt-5.5", label: "GPT-5.5", help: "Recommended. Accurate on real coaching and business questions, about 10 seconds an answer." },
  { value: "openai:gpt-5-mini", label: "GPT-5 mini", help: "Cheapest and quick, a little less careful on multi-step work." },
  { value: "openai:gpt-6-astra", label: "GPT-6 Astra", help: "The strongest reasoning. Slower and several times the cost." },
] as const;
export type CleoModelRef = (typeof CLEO_MODELS)[number]["value"];

export const KNOWLEDGE_MAX_ITEMS = 40;
export const KNOWLEDGE_BODY_MAX = 2000;
/** What all enabled knowledge may add to one prompt (the rest is left out, and the page says so). */
export const KNOWLEDGE_PROMPT_BUDGET = 12_000;

const knowledgeItem = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(120),
  category: z.enum(["coaching", "programming", "nutrition", "business", "communication", "other"]).default("other"),
  body: z.string().trim().min(1).max(KNOWLEDGE_BODY_MAX),
  /** "admins": only an admin's Cleo reads it (a coach's never does). */
  audience: z.enum(["everyone", "admins"]).default("everyone"),
  enabled: z.boolean().default(true),
});
export type KnowledgeItem = z.infer<typeof knowledgeItem>;

export const cleoConfigSchema = z.object({
  v: z.literal(CLEO_CONFIG_VERSION).default(CLEO_CONFIG_VERSION),
  style: z
    .object({
      length: z.enum(["brief", "balanced", "detailed"]).default("brief"),
      emoji: z.enum(["never", "rarely", "sometimes"]).default("rarely"),
      addressAs: z.string().trim().max(40).default(""),
    })
    .default({}),
  behaviour: z
    .object({
      proactivity: z.enum(["off", "light", "active"]).default("light"),
      clarify: z.enum(["when_unsure", "rarely"]).default("when_unsure"),
      offerActions: z.enum(["when_asked", "when_useful"]).default("when_useful"),
      sources: z.enum(["important", "always"]).default("important"),
      maxSteps: z.number().int().min(1).max(8).default(5),
    })
    .default({}),
  model: z
    .object({
      primary: z.enum(["openai:gpt-5.5", "openai:gpt-5-mini", "openai:gpt-6-astra"]).default("openai:gpt-5.5"),
      effort: z.enum(["low", "medium", "high"]).default("low"),
    })
    .default({}),
  knowledge: z.array(knowledgeItem).max(KNOWLEDGE_MAX_ITEMS).default([]),
  memory: z
    .object({
      enabled: z.boolean().default(true),
      suggest: z.boolean().default(true),
    })
    .default({}),
  capabilities: z
    .object({
      /** Action kinds turned off for everyone's Cleo. */
      disabled: z.array(z.string().max(64)).max(60).default([]),
      /** Cleo may propose changes to its own style, behaviour and knowledge (each one confirmed). */
      selfEdit: z.boolean().default(true),
    })
    .default({}),
  approvals: z
    .object({
      /**
       * A routine change the person asked for in so many words runs at once,
       * checked after with Undo on its card (cleo-risk.ts `canAutoRun`, which
       * still decides what's routine). Off: every card waits for a tap.
       */
      runRoutineNow: z.boolean().default(true),
      /** Routine kinds that always wait for a tap anyway. */
      alwaysConfirm: z.array(z.string().max(64)).max(20).default([]),
    })
    .default({}),
  proactive: z
    .object({
      briefing: z.boolean().default(true),
      messages: z.boolean().default(true),
      reviews: z.boolean().default(true),
      leads: z.boolean().default(true),
      tasks: z.boolean().default(true),
      alerts: z.boolean().default(true),
      sessions: z.boolean().default(true),
    })
    .default({}),
});
export type CleoConfig = z.infer<typeof cleoConfigSchema>;

export const DEFAULT_CLEO_CONFIG: CleoConfig = cleoConfigSchema.parse({});

/**
 * Whatever is stored, read tolerantly: a field that doesn't read falls back to
 * its recommended default rather than failing the whole config (an older row,
 * a hand edit). Unknown action kinds are dropped by the caller (cleo-config.server.ts).
 */
export function normalizeCleoConfig(raw: unknown): CleoConfig {
  const parsed = cleoConfigSchema.safeParse(raw ?? {});
  if (parsed.success) return parsed.data;
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: any = { ...DEFAULT_CLEO_CONFIG };
  for (const key of Object.keys(cleoConfigSchema.shape) as Array<keyof CleoConfig>) {
    const field = (cleoConfigSchema.shape as any)[key];
    const one = field.safeParse(r[key]);
    if (one.success) out[key] = one.data;
    else if (key === "knowledge" && Array.isArray(r.knowledge)) {
      out.knowledge = (r.knowledge as unknown[]).map((k) => knowledgeItem.safeParse(k)).filter((k) => k.success).map((k: any) => k.data).slice(0, KNOWLEDGE_MAX_ITEMS);
    }
  }
  return out as CleoConfig;
}

/** Drops action kinds the app doesn't have, and "always ask" kinds that never run without a tap anyway. */
export function sanitizeKinds(config: CleoConfig, known: readonly string[], eligible: readonly string[]): CleoConfig {
  const k = new Set(known);
  const e = new Set(eligible);
  return {
    ...config,
    capabilities: { ...config.capabilities, disabled: [...new Set(config.capabilities.disabled.filter((x) => k.has(x)))] },
    approvals: { ...config.approvals, alwaysConfirm: [...new Set(config.approvals.alwaysConfirm.filter((x) => k.has(x) && e.has(x)))] },
  };
}

/**
 * The Control Center's say on whether a routine card may run without a tap.
 * Only ever takes the permission away: what's routine is cleo-risk.ts's call,
 * and nothing here can make a message, money or a program run unconfirmed.
 */
export function routineMayRunNow(config: CleoConfig, kind: string): boolean {
  return config.approvals.runRoutineNow && !config.approvals.alwaysConfirm.includes(kind);
}

// ---------------------------------------------------------------------------
// Sections and the searchable index

export type CleoSectionId = "personality" | "behaviour" | "knowledge" | "memory" | "capabilities" | "approvals" | "proactive" | "model" | "activity" | "versions" | "access";

export const CLEO_SECTIONS: Array<{ id: CleoSectionId; title: string; blurb: string; resettable: boolean }> = [
  { id: "personality", title: "Personality & tone", blurb: "How Cleo talks: your tone, answer length, emojis, what it calls you.", resettable: true },
  { id: "behaviour", title: "Intelligence & behaviour", blurb: "When Cleo asks before assuming, offers actions, speaks up about problems, and shows its sources.", resettable: true },
  { id: "knowledge", title: "Knowledge & instructions", blurb: "Your coaching philosophy, programming logic and business rules. Cleo follows them in every answer.", resettable: true },
  { id: "memory", title: "Long-term memory", blurb: "Decisions and preferences Cleo keeps across conversations. You see and edit every one.", resettable: false },
  { id: "capabilities", title: "Capabilities", blurb: "Everything Cleo can do in the app, how risky each is, and what's switched off.", resettable: true },
  { id: "approvals", title: "Approvals & execution", blurb: "What always asks first, and the few low-risk things you can let run without a tap.", resettable: true },
  { id: "proactive", title: "Proactive suggestions", blurb: "What Cleo brings up on its own when you open it.", resettable: true },
  { id: "model", title: "Model, usage & cost", blurb: "Which model answers, how hard it thinks, and what Cleo costs.", resettable: true },
  { id: "activity", title: "Activity & errors", blurb: "Every action Cleo set up or ran, what changed, and anything that failed.", resettable: false },
  { id: "versions", title: "Version history", blurb: "Every saved change to these settings. Restore any version.", resettable: false },
  { id: "access", title: "Who has Cleo", blurb: "The admin always; coaches and the finance login by switch.", resettable: false },
];

export type SettingEntry = { id: string; section: CleoSectionId; label: string; help: string; keywords: string[] };

/** One row per setting, for the Control Center's search. */
export const CLEO_SETTINGS_INDEX: SettingEntry[] = [
  { id: "tone", section: "personality", label: "Your tone", help: "Like me, Gen Z hype, Chill or Straight business. Yours only.", keywords: ["voice", "vibe", "style", "personality", "like me", "professional", "casual"] },
  { id: "instructions", section: "personality", label: "Your own instructions", help: "Anything about how Cleo talks to you.", keywords: ["custom", "prompt", "rules", "address"] },
  { id: "length", section: "personality", label: "Answer length", help: "Brief, balanced or detailed.", keywords: ["short", "long", "verbose", "concise", "detail"] },
  { id: "emoji", section: "personality", label: "Emojis", help: "Never, rarely or sometimes.", keywords: ["emoji", "emojis", "icons"] },
  { id: "addressAs", section: "personality", label: "What Cleo calls you", help: "Your first name unless you set one.", keywords: ["name", "call me", "nickname"] },
  { id: "proactivity", section: "behaviour", label: "Speaking up", help: "Whether Cleo mentions problems and opportunities it notices.", keywords: ["proactive", "flag", "notice", "problems", "opportunities", "inefficiencies"] },
  { id: "clarify", section: "behaviour", label: "Asking before assuming", help: "A quick question when a wrong guess would change the wrong thing.", keywords: ["clarify", "questions", "ambiguous", "ask"] },
  { id: "offerActions", section: "behaviour", label: "Offering to do things", help: "Only when you ask, or whenever it would help.", keywords: ["actions", "cards", "suggest", "execute"] },
  { id: "sources", section: "behaviour", label: "Showing sources", help: "Where each number came from.", keywords: ["sources", "evidence", "citations", "where from"] },
  { id: "maxSteps", section: "behaviour", label: "Steps in one plan", help: "How many actions Cleo may line up in one answer.", keywords: ["workflow", "multi-step", "steps", "plan", "cards"] },
  { id: "knowledge", section: "knowledge", label: "Knowledge & instructions", help: "Coaching philosophy, programming logic, business rules.", keywords: ["philosophy", "programming", "rules", "instructions", "knowledge", "playbook", "sop"] },
  { id: "memory", section: "memory", label: "Long-term memory", help: "What Cleo remembers across conversations.", keywords: ["memory", "remember", "forget", "context", "decisions", "preferences"] },
  { id: "suggestMemory", section: "memory", label: "Cleo suggests things to remember", help: "Cleo offers a card to save a decision or preference.", keywords: ["remember", "suggest"] },
  { id: "capabilities", section: "capabilities", label: "Capabilities", help: "Turn any action off for everyone's Cleo.", keywords: ["permissions", "abilities", "actions", "integrations", "turn off", "disable"] },
  { id: "selfEdit", section: "capabilities", label: "Cleo can change its own settings", help: "Cleo proposes changes to its style, behaviour or knowledge; you confirm each.", keywords: ["self edit", "settings", "configure"] },
  { id: "runRoutineNow", section: "approvals", label: "Routine changes run when you ask", help: "A small, undoable change you asked for in so many words runs at once, checked, with Undo.", keywords: ["auto", "automatic", "confirm", "approval", "execute", "run now", "without asking"] },
  { id: "alwaysConfirm", section: "approvals", label: "Always ask first for", help: "Routine actions that should still wait for your tap.", keywords: ["confirm", "approval", "ask first", "tap"] },
  { id: "briefing", section: "proactive", label: "Worth a look", help: "Things Cleo brings up when you open it.", keywords: ["briefing", "suggestions", "proactive", "inbox", "today"] },
  { id: "model", section: "model", label: "Model", help: "Which model answers.", keywords: ["gpt", "openai", "model", "ai", "brain"] },
  { id: "effort", section: "model", label: "How hard it thinks", help: "Low, medium or high reasoning.", keywords: ["reasoning", "effort", "thinking", "speed"] },
  { id: "cost", section: "model", label: "Usage & cost", help: "What Cleo has cost this month.", keywords: ["cost", "spend", "usage", "tokens", "money", "budget"] },
  { id: "activity", section: "activity", label: "Activity & errors", help: "What Cleo did, what changed, what failed.", keywords: ["history", "log", "audit", "errors", "failed", "done", "undo"] },
  { id: "versions", section: "versions", label: "Version history", help: "Every saved change. Restore any version.", keywords: ["versions", "history", "restore", "rollback", "undo"] },
  { id: "access", section: "access", label: "Who has Cleo", help: "Coaches and the finance login by switch.", keywords: ["access", "coaches", "finance", "who"] },
];

/** Settings matching a search, best first: every word must appear in the label, help or keywords. */
export function searchSettings(query: string): SettingEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored = CLEO_SETTINGS_INDEX.map((s) => {
    const label = s.label.toLowerCase();
    const hay = [label, s.help.toLowerCase(), ...s.keywords].join(" ");
    if (!words.every((w) => hay.includes(w))) return null;
    const score = words.reduce((n, w) => n + (label.includes(w) ? 3 : 0) + (s.keywords.some((k) => k.startsWith(w)) ? 2 : 1), 0);
    return { s, score };
  }).filter(Boolean) as Array<{ s: SettingEntry; score: number }>;
  return scored.sort((a, b) => b.score - a.score).map((x) => x.s);
}

/** Puts one section back to the recommended defaults (knowledge: empty). */
export function resetSection(config: CleoConfig, section: CleoSectionId): CleoConfig {
  const d = DEFAULT_CLEO_CONFIG;
  switch (section) {
    case "personality":
      return { ...config, style: d.style };
    case "behaviour":
      return { ...config, behaviour: d.behaviour };
    case "knowledge":
      return { ...config, knowledge: [] };
    case "capabilities":
      return { ...config, capabilities: d.capabilities };
    case "approvals":
      return { ...config, approvals: d.approvals };
    case "proactive":
      return { ...config, proactive: d.proactive };
    case "model":
      return { ...config, model: d.model };
    default:
      return config;
  }
}

// ---------------------------------------------------------------------------
// What changed, in plain words

const LABELS: Record<string, Record<string, string>> = {
  length: { brief: "Brief", balanced: "Balanced", detailed: "Detailed" },
  emoji: { never: "Never", rarely: "Rarely", sometimes: "Sometimes" },
  proactivity: { off: "Only when asked", light: "Mentions what matters", active: "Actively flags problems and opportunities" },
  clarify: { when_unsure: "When a wrong guess would matter", rarely: "Rarely" },
  offerActions: { when_asked: "Only when asked", when_useful: "Whenever it would help" },
  sources: { important: "For important numbers", always: "Always" },
  effort: { low: "Low", medium: "Medium", high: "High" },
};

const label = (field: string, v: unknown) => LABELS[field]?.[String(v)] ?? String(v);

export function describeConfigChanges(before: CleoConfig, after: CleoConfig, kindTitle: (kind: string) => string = (k) => k): string[] {
  const out: string[] = [];
  const pair = (name: string, field: string, a: unknown, b: unknown) => {
    if (a !== b) out.push(`${name}: ${label(field, a) || "(none)"} → ${label(field, b) || "(none)"}`);
  };
  pair("Answer length", "length", before.style.length, after.style.length);
  pair("Emojis", "emoji", before.style.emoji, after.style.emoji);
  if (before.style.addressAs !== after.style.addressAs) out.push(`What Cleo calls you: ${before.style.addressAs || "your first name"} → ${after.style.addressAs || "your first name"}`);
  pair("Speaking up", "proactivity", before.behaviour.proactivity, after.behaviour.proactivity);
  pair("Asking before assuming", "clarify", before.behaviour.clarify, after.behaviour.clarify);
  pair("Offering to do things", "offerActions", before.behaviour.offerActions, after.behaviour.offerActions);
  pair("Showing sources", "sources", before.behaviour.sources, after.behaviour.sources);
  if (before.behaviour.maxSteps !== after.behaviour.maxSteps) out.push(`Steps in one plan: ${before.behaviour.maxSteps} → ${after.behaviour.maxSteps}`);
  if (before.model.primary !== after.model.primary) out.push(`Model: ${modelLabel(before.model.primary)} → ${modelLabel(after.model.primary)}`);
  pair("How hard it thinks", "effort", before.model.effort, after.model.effort);
  const bk = new Map(before.knowledge.map((k) => [k.id, k]));
  const ak = new Map(after.knowledge.map((k) => [k.id, k]));
  // the list, not a Map: two new items never collapse into one line
  for (const k of after.knowledge) {
    const was = bk.get(k.id);
    if (!was) out.push(`Knowledge added: "${k.title}"`);
    else if (was.enabled !== k.enabled) out.push(`Knowledge ${k.enabled ? "turned on" : "turned off"}: "${k.title}"`);
    else if (was.title !== k.title || was.body !== k.body || was.category !== k.category || was.audience !== k.audience) out.push(`Knowledge edited: "${k.title}"`);
  }
  for (const [id, k] of bk) if (!ak.has(id)) out.push(`Knowledge removed: "${k.title}"`);
  if (before.memory.enabled !== after.memory.enabled) out.push(`Long-term memory ${after.memory.enabled ? "on" : "off"}`);
  if (before.memory.suggest !== after.memory.suggest) out.push(`Cleo suggests memories: ${after.memory.suggest ? "on" : "off"}`);
  const offB = new Set(before.capabilities.disabled);
  const offA = new Set(after.capabilities.disabled);
  for (const k of offA) if (!offB.has(k)) out.push(`Turned off: ${kindTitle(k)}`);
  for (const k of offB) if (!offA.has(k)) out.push(`Turned on: ${kindTitle(k)}`);
  if (before.capabilities.selfEdit !== after.capabilities.selfEdit) out.push(`Cleo can change its own settings: ${after.capabilities.selfEdit ? "on" : "off"}`);
  if (before.approvals.runRoutineNow !== after.approvals.runRoutineNow) out.push(`Routine changes you ask for: ${after.approvals.runRoutineNow ? "run at once" : "wait for a tap"}`);
  const askB = new Set(before.approvals.alwaysConfirm);
  const askA = new Set(after.approvals.alwaysConfirm);
  for (const k of askA) if (!askB.has(k)) out.push(`Always asks first: ${kindTitle(k)}`);
  for (const k of askB) if (!askA.has(k)) out.push(`Runs when you ask: ${kindTitle(k)}`);
  for (const key of ["briefing", "messages", "reviews", "leads", "tasks", "alerts", "sessions"] as const) {
    if (before.proactive[key] !== after.proactive[key]) out.push(`${PROACTIVE_LABEL[key]}: ${after.proactive[key] ? "on" : "off"}`);
  }
  return out;
}

export const PROACTIVE_LABEL: Record<keyof CleoConfig["proactive"], string> = {
  briefing: "Worth a look when Cleo opens",
  messages: "Unread client messages",
  reviews: "Check-ins and forms to review",
  leads: "New coaching applications",
  tasks: "Tasks due",
  alerts: "App alerts",
  sessions: "Today's sessions and calls",
};

export function modelLabel(ref: string): string {
  return CLEO_MODELS.find((m) => m.value === ref)?.label ?? ref.replace(/^openai:/, "");
}

// ---------------------------------------------------------------------------
// Cleo changing its own settings (update_cleo_settings): style, behaviour,
// knowledge and proactive suggestions only. Never who has Cleo, what's
// switched off, what runs without asking, memory switches or the model (cost).

export const cleoSelfEditSchema = z
  .object({
    style: z
      .object({ length: z.enum(["brief", "balanced", "detailed"]).optional(), emoji: z.enum(["never", "rarely", "sometimes"]).optional(), addressAs: z.string().trim().max(40).optional() })
      .optional(),
    behaviour: z
      .object({
        proactivity: z.enum(["off", "light", "active"]).optional(),
        clarify: z.enum(["when_unsure", "rarely"]).optional(),
        offerActions: z.enum(["when_asked", "when_useful"]).optional(),
        sources: z.enum(["important", "always"]).optional(),
        maxSteps: z.number().int().min(1).max(8).optional(),
      })
      .optional(),
    knowledge_add: z
      .array(z.object({ title: z.string().trim().min(1).max(120), category: z.enum(["coaching", "programming", "nutrition", "business", "communication", "other"]).default("other"), body: z.string().trim().min(1).max(KNOWLEDGE_BODY_MAX), audience: z.enum(["everyone", "admins"]).describe("Who reads it, always chosen: 'admins' = only an admin's Cleo; 'everyone' = every Cleo, coaches' and the finance login's too. Anything the admin keeps admins-only stays 'admins'.") }))
      .max(5)
      .optional()
      .describe("New knowledge or standing instructions, in the admin's words."),
    knowledge_edit: z
      .array(z.object({ id: z.string().min(1).max(64), title: z.string().trim().min(1).max(120).optional(), body: z.string().trim().min(1).max(KNOWLEDGE_BODY_MAX).optional(), enabled: z.boolean().optional() }))
      .max(5)
      .optional()
      .describe("Edits to existing knowledge by id (ids from cleo_settings)."),
    knowledge_remove: z.array(z.string().min(1).max(64)).max(5).optional(),
    proactive: z
      .object({ briefing: z.boolean().optional(), messages: z.boolean().optional(), reviews: z.boolean().optional(), leads: z.boolean().optional(), tasks: z.boolean().optional(), alerts: z.boolean().optional(), sessions: z.boolean().optional() })
      .optional(),
    note: z.string().trim().max(300).optional().describe("Why, in a line, for the version history."),
  })
  .refine((p) => Object.entries(p).some(([k, v]) => k !== "note" && v !== undefined), "Name at least one change.");
export type CleoSelfEdit = z.infer<typeof cleoSelfEditSchema>;

export function knowledgeId(seed = Math.random()): string {
  return `k_${Math.floor(seed * 36 ** 8).toString(36).padStart(8, "0")}`;
}

/** The config after Cleo's change, or an error naming what can't be changed. */
export function applySelfEdit(current: CleoConfig, patch: CleoSelfEdit, newId: () => string = () => knowledgeId()): CleoConfig {
  const next: CleoConfig = structuredClone(current);
  if (patch.style) next.style = { ...next.style, ...stripUndefined(patch.style) };
  if (patch.behaviour) next.behaviour = { ...next.behaviour, ...stripUndefined(patch.behaviour) };
  if (patch.proactive) next.proactive = { ...next.proactive, ...stripUndefined(patch.proactive) };
  if (patch.knowledge_remove?.length) {
    const gone = new Set(patch.knowledge_remove);
    const missing = patch.knowledge_remove.filter((id) => !next.knowledge.some((k) => k.id === id));
    if (missing.length) throw new Error(`No knowledge with id ${missing.join(", ")}.`);
    next.knowledge = next.knowledge.filter((k) => !gone.has(k.id));
  }
  for (const e of patch.knowledge_edit ?? []) {
    const i = next.knowledge.findIndex((k) => k.id === e.id);
    if (i < 0) throw new Error(`No knowledge with id ${e.id}.`);
    next.knowledge[i] = { ...next.knowledge[i], ...stripUndefined({ title: e.title, body: e.body, enabled: e.enabled }) };
  }
  for (const a of patch.knowledge_add ?? []) {
    next.knowledge.push({ id: newId(), title: a.title, category: a.category, body: a.body, audience: a.audience, enabled: true });
  }
  if (next.knowledge.length > KNOWLEDGE_MAX_ITEMS) throw new Error(`Cleo keeps at most ${KNOWLEDGE_MAX_ITEMS} knowledge items. Remove one first.`);
  return cleoConfigSchema.parse(next);
}

function stripUndefined<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// ---------------------------------------------------------------------------
// The prompt

export type CleoMemoryLine = { id: string; body: string; kind: string; created_at: string };

/**
 * What the settings add to Cleo's instructions. `admin`: knowledge meant for
 * admins and the business memory are included. They never override the facts
 * rules (said in the heading), and their text is the admin's, so it's data the
 * model follows as instructions only for style, priorities and method.
 */
export function configPromptLines(config: CleoConfig, opts: { admin: boolean; memories?: CleoMemoryLine[]; selfEdit?: boolean } = { admin: true }): string[] {
  const s = config.style;
  const b = config.behaviour;
  const lines: string[] = [
    "CONTROL CENTER (the admin's settings for every Cleo; they shape style and method, never the facts or safety rules above):",
    `- Answer length: ${s.length === "brief" ? "brief: the answer and its why in a few lines; more only when asked" : s.length === "balanced" ? "balanced: the answer, then the key detail" : "detailed: walk through the reasoning and the numbers"}.`,
    `- Emojis: ${s.emoji === "never" ? "none" : s.emoji === "rarely" ? "rarely, only where they add feeling" : "now and then where they fit"}.`,
    ...(s.addressAs ? [`- Call the person you're talking with "${s.addressAs}" when you address them${opts.admin ? "" : " (only if that's them)"}.`] : []),
    `- Speaking up: ${b.proactivity === "off" ? "answer what's asked; don't bring up other things" : b.proactivity === "light" ? "when you notice something in the data that matters for what they asked (a risk, a mistake, a missed step), say it in one line at the end" : "actively flag problems, inefficiencies and opportunities you notice in the data, one line each at the end, most important first (at most three)"}.`,
    `- Asking before assuming: ${b.clarify === "when_unsure" ? "when a wrong guess would change the wrong thing, ask one short question (ask_choice) first" : "assume the most likely meaning and say what you assumed; ask only when you truly can't tell"}.`,
    `- Offering to do things: ${b.offerActions === "when_asked" ? "put up an action card only when they ask you to do, change, send or set up something" : "when doing something would clearly help, offer it as a card (they still confirm)"}.`,
    `- Sources: ${b.sources === "always" ? "name the source (record, tab, date) of every number" : "name the source of consequential numbers and recommendations"}.`,
    `- A plan of several steps: up to ${b.maxSteps} action cards in one answer, in the order they should run; say it's a plan and that "Run all" runs them in order and stops at the first problem.`,
    "MODES: always be clear which of these you're doing: DISCUSS (thinking it through, brainstorming, strategy: no card), RECOMMEND (your call and why: no card unless they want it done), DRAFT (text or a plan they can edit, written in the chat: no card), EXECUTE (an action card they confirm, or for the few low-risk kinds the admin allows, one that runs straight away). Never say something is done unless a card says Done; if a card failed, say it failed and why.",
    "WHERE THINGS ARE: when asked where something is, how to change a setting or how to use a feature, call find_in_app and answer with the steps and a markdown link to the exact page (never invent a path). Your own settings are at /admin/settings/cleo.",
  ];
  const knowledge = config.knowledge.filter((k) => k.enabled && (opts.admin || k.audience === "everyone"));
  if (knowledge.length) {
    lines.push("", "THE BUSINESS'S KNOWLEDGE AND STANDING INSTRUCTIONS (written by the admin; follow them for coaching method, programming logic, business rules and priorities; if one conflicts with a safety rule, the facts, or what a client's data shows, say so instead of following it blindly):");
    let used = 0;
    let left = 0;
    for (const k of knowledge) {
      const block = `### ${k.title} (${KNOWLEDGE_CATEGORIES.find((c) => c.value === k.category)?.label ?? "Other"}${opts.selfEdit ? `, id ${k.id}` : ""})\n${k.body}`;
      if (used + block.length > KNOWLEDGE_PROMPT_BUDGET) {
        left++;
        continue;
      }
      used += block.length;
      lines.push(block);
    }
    if (left) lines.push(`(${left} more knowledge item${left === 1 ? "" : "s"} didn't fit; ask the admin to shorten them.)`);
  }
  if (opts.admin && config.memory.enabled && opts.memories?.length) {
    lines.push("", "LONG-TERM MEMORY (decisions and preferences the admin confirmed; use them, and if one looks out of date say so and offer to update it):");
    for (const m of opts.memories) lines.push(`- [${m.kind}${opts.selfEdit ? `, id ${m.id}` : ""}] ${m.body}`);
  }
  if (opts.admin && config.memory.enabled && config.memory.suggest) {
    lines.push("- When the admin states a lasting decision, preference or rule worth keeping (\"from now on…\", \"we never…\", \"remember that…\"), offer propose_remember with it in one line. Never for a client's private data (that goes in their file).");
  }
  if (opts.selfEdit) {
    lines.push("- Your own settings: cleo_settings reads them. When the admin asks you to change how you behave, talk or what you know, propose update_cleo_settings with exactly that change. You can't change who has Cleo, what's switched off, what runs without asking, memory switches or the model: point them to /admin/settings/cleo for those.");
  }
  return lines;
}


const AUDIENCE_WORDS: Record<string, string> = { everyone: "every Cleo reads it (coaches' and the finance login's too)", admins: "only an admin's Cleo reads it" };

/**
 * What a card that changes Cleo's own settings says before Confirm: every
 * change in words, and each knowledge item added or rewritten in full with who
 * reads it, so nothing reaches anyone's Cleo unseen. Pure.
 */
export function selfEditSummary(current: CleoConfig, patch: CleoSelfEdit, kindTitle: (kind: string) => string = (k) => k): string[] {
  let n = 0;
  const next = applySelfEdit(current, patch, () => `new_${n++}`);
  const lines = describeConfigChanges(current, next, kindTitle).filter((l) => !/^Knowledge (added|edited): /.test(l));
  for (const a of patch.knowledge_add ?? []) {
    lines.push(`Knowledge added: "${a.title}" (${AUDIENCE_WORDS[a.audience] ?? a.audience}):\n${a.body}`);
  }
  for (const e of patch.knowledge_edit ?? []) {
    const was = current.knowledge.find((k) => k.id === e.id);
    if (!was) continue;
    const parts: string[] = [];
    if (e.title !== undefined && e.title !== was.title) parts.push(`title "${was.title}" → "${e.title}"`);
    if (e.enabled !== undefined && e.enabled !== was.enabled) parts.push(e.enabled ? "turned on" : "turned off");
    if (e.body !== undefined && e.body !== was.body) parts.push(`text now (${AUDIENCE_WORDS[was.audience] ?? was.audience}):\n${e.body}\nwas:\n${was.body}`);
    if (parts.length) lines.push(`Knowledge edited: "${was.title}": ${parts.join("; ")}`);
  }
  return lines;
}

/** Why a card can't be set up or run under the admin's switches right now (null: it can). */
export function switchedOffReason(config: CleoConfig, kind: string, title: string): string | null {
  if (config.capabilities.disabled.includes(kind)) return `"${title}" is switched off in Cleo's settings (Control Center → Capabilities).`;
  if ((kind === "remember" || kind === "forget_memory") && !config.memory.enabled) return "Long-term memory is switched off in Cleo's settings.";
  if (kind === "update_cleo_settings" && !config.capabilities.selfEdit) return "Changing Cleo's own settings is switched off in the Control Center.";
  return null;
}
