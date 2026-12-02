import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLEO_SECTIONS, CLEO_SETTINGS_INDEX, DEFAULT_CLEO_CONFIG, KNOWLEDGE_PROMPT_BUDGET, applySelfEdit, cleoConfigSchema, cleoSelfEditSchema, configPromptLines,
  describeConfigChanges, normalizeCleoConfig, resetSection, routineMayRunNow, sanitizeKinds, searchSettings, selfEditSummary, switchedOffReason, type CleoConfig,
} from "@/lib/cleo-config";
import { CLEO_ACTION_META, RUN_NOW_KINDS, canUndo, capabilityList } from "@/lib/cleo-action-meta";
import { CLEO_ACTION_INFO, CLEO_ACTION_KINDS, CLEO_ACTION_PARAMS, CLEO_ACTION_RULES, availableKinds, routeFor } from "@/lib/cleo-actions";
import { actionRisk, canAutoRun, isAutoRunKind } from "@/lib/cleo-risk";
import { buildBriefing } from "@/lib/cleo-briefing";
import { findInApp } from "@/lib/cleo-find";
import { EMPTY_APP_SNAPSHOT } from "@/lib/summer-app";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
const cfg = (over: Partial<CleoConfig> = {}): CleoConfig => ({ ...structuredClone(DEFAULT_CLEO_CONFIG), ...over });

describe("Cleo's config: recommended defaults, tolerant reads, resets", () => {
  it("the recommended settings are what an empty row reads as", () => {
    expect(normalizeCleoConfig({})).toEqual(DEFAULT_CLEO_CONFIG);
    expect(normalizeCleoConfig(null)).toEqual(DEFAULT_CLEO_CONFIG);
    expect(DEFAULT_CLEO_CONFIG.style.length).toBe("brief");
    expect(DEFAULT_CLEO_CONFIG.model.primary).toBe("openai:gpt-5.5");
    expect(DEFAULT_CLEO_CONFIG.model.effort).toBe("low");
    expect(DEFAULT_CLEO_CONFIG.approvals).toEqual({ runRoutineNow: true, alwaysConfirm: [] });
    expect(DEFAULT_CLEO_CONFIG.capabilities.disabled).toEqual([]);
  });

  it("a field that doesn't read falls back on its own, the rest kept", () => {
    const c = normalizeCleoConfig({ style: { length: "detailed" }, behaviour: { proactivity: "loud" }, knowledge: [{ id: "a", title: "T", body: "B" }, { bad: true }] });
    expect(c.style.length).toBe("detailed");
    expect(c.behaviour).toEqual(DEFAULT_CLEO_CONFIG.behaviour);
    expect(c.knowledge).toHaveLength(1);
    expect(c.knowledge[0]).toMatchObject({ id: "a", category: "other", audience: "everyone", enabled: true });
  });

  it("only OpenAI models, never a gateway (Lovable credits) model", () => {
    expect(cleoConfigSchema.safeParse({ model: { primary: "gateway:google/gemini-3" } }).success).toBe(false);
    for (const v of ["openai:gpt-5.5", "openai:gpt-5-mini", "openai:gpt-6-astra"]) expect(cleoConfigSchema.safeParse({ model: { primary: v } }).success).toBe(true);
  });

  it("unknown kinds are dropped; 'always ask first' only lists kinds that could ever run without a tap", () => {
    const c = sanitizeKinds(cfg({ capabilities: { disabled: ["send_message", "nope"], selfEdit: true }, approvals: { runRoutineNow: true, alwaysConfirm: ["create_task", "send_message", "record_payment", "x"] } }), CLEO_ACTION_KINDS, RUN_NOW_KINDS);
    expect(c.capabilities.disabled).toEqual(["send_message"]);
    expect(c.approvals.alwaysConfirm).toEqual(["create_task"]);
  });

  it("an older stored shape reads as the recommended approvals", () => {
    expect(normalizeCleoConfig({ approvals: { autoRun: ["create_task"] } }).approvals).toEqual(DEFAULT_CLEO_CONFIG.approvals);
  });

  it("resetting a section puts back only that section", () => {
    const c = cfg({ style: { length: "detailed", emoji: "never", addressAs: "J" }, behaviour: { ...DEFAULT_CLEO_CONFIG.behaviour, proactivity: "active" } });
    const r = resetSection(c, "personality");
    expect(r.style).toEqual(DEFAULT_CLEO_CONFIG.style);
    expect(r.behaviour.proactivity).toBe("active");
    expect(resetSection(cfg({ knowledge: [{ id: "k", title: "T", body: "B", category: "other", audience: "everyone", enabled: true }] }), "knowledge").knowledge).toEqual([]);
  });

  it("every setting in the index points at a real section, and search finds by plain words", () => {
    const ids = new Set(CLEO_SECTIONS.map((s) => s.id));
    for (const s of CLEO_SETTINGS_INDEX) expect(ids.has(s.section)).toBe(true);
    expect(searchSettings("emoji")[0]?.id).toBe("emoji");
    expect(searchSettings("auto")[0]?.section).toBe("approvals");
    expect(searchSettings("cost")[0]?.section).toBe("model");
    expect(searchSettings("remember")[0]?.section).toBe("memory");
    expect(searchSettings("zzzz")).toEqual([]);
  });
});

describe("what changed, in plain words", () => {
  it("names each change with before and after", () => {
    const before = cfg();
    const after = cfg({
      style: { ...before.style, length: "detailed" },
      capabilities: { disabled: ["send_message"], selfEdit: true },
      approvals: { runRoutineNow: false, alwaysConfirm: ["create_task"] },
      knowledge: [{ id: "k1", title: "Deloads", body: "Only when earned.", category: "programming", audience: "everyone", enabled: true }],
    });
    const out = describeConfigChanges(before, after, (k) => (CLEO_ACTION_INFO as any)[k]?.title ?? k);
    expect(out).toContain("Answer length: Brief → Detailed");
    expect(out).toContain("Turned off: Send a message");
    expect(out).toContain("Routine changes you ask for: wait for a tap");
    expect(out).toContain("Always asks first: Add a task");
    expect(out).toContain('Knowledge added: "Deloads"');
    expect(describeConfigChanges(after, after)).toEqual([]);
  });
});

describe("Cleo changing its own settings", () => {
  it("can change style, behaviour, knowledge and proactive suggestions", () => {
    const p = cleoSelfEditSchema.parse({ style: { length: "balanced" }, knowledge_add: [{ title: "Tone with clients", body: "Plain and warm.", audience: "admins" }], note: "asked" });
    const next = applySelfEdit(cfg(), p, () => "k_new");
    expect(next.style.length).toBe("balanced");
    expect(next.knowledge[0]).toMatchObject({ id: "k_new", title: "Tone with clients", enabled: true });
  });

  it("can never grant itself anything: capabilities, approvals, memory switches and the model are stripped", () => {
    const parsed = cleoSelfEditSchema.parse({ style: { emoji: "never" }, capabilities: { disabled: [] }, approvals: { runRoutineNow: true, alwaysConfirm: [] }, model: { primary: "openai:gpt-6-astra" }, memory: { enabled: false } } as any);
    expect(Object.keys(parsed)).not.toContain("capabilities");
    expect(Object.keys(parsed)).not.toContain("approvals");
    expect(Object.keys(parsed)).not.toContain("model");
    const base = cfg({ capabilities: { disabled: ["record_payment"], selfEdit: true } });
    const next = applySelfEdit(base, parsed);
    expect(next.capabilities).toEqual(base.capabilities);
    expect(next.approvals).toEqual(base.approvals);
    expect(next.model).toEqual(base.model);
    expect(next.memory).toEqual(base.memory);
  });

  it("a new knowledge item's audience is always chosen, never defaulted to every Cleo", () => {
    expect(cleoSelfEditSchema.safeParse({ knowledge_add: [{ title: "Pricing", body: "Our rates." }] }).success).toBe(false);
    expect(cleoSelfEditSchema.safeParse({ knowledge_add: [{ title: "Pricing", body: "Our rates.", audience: "admins" }] }).success).toBe(true);
  });

  it("the card shows every knowledge item added in full, with who reads it, and each edit's before and after", () => {
    const base = cfg({ knowledge: [{ id: "k1", title: "Deloads", body: "Only when earned.", category: "programming", audience: "admins", enabled: true }] });
    const p = cleoSelfEditSchema.parse({
      style: { length: "balanced" },
      knowledge_add: [
        { title: "Pricing", body: "Coaching is $130 a month.", audience: "everyone" },
        { title: "Refunds", body: "Never without me.", audience: "admins" },
      ],
      knowledge_edit: [{ id: "k1", body: "Every 4th week, or when RPE drifts." }],
    });
    const lines = selfEditSummary(base, p).join("\n");
    expect(lines).toContain("Answer length: Brief → Balanced");
    expect(lines).toContain('Knowledge added: "Pricing" (every Cleo reads it');
    expect(lines).toContain("Coaching is $130 a month.");
    expect(lines).toContain('Knowledge added: "Refunds" (only an admin\'s Cleo reads it)');
    expect(lines).toContain("Never without me.");
    expect(lines).toContain("Every 4th week, or when RPE drifts.");
    expect(lines).toContain("was:\nOnly when earned.");
  });

  it("two items added at once are two lines, never one", () => {
    const before = cfg();
    const after = cfg({ knowledge: [
      { id: "x", title: "A", body: "a", category: "other", audience: "admins", enabled: true },
      { id: "x", title: "B", body: "b", category: "other", audience: "admins", enabled: true },
    ] });
    expect(describeConfigChanges(before, after).filter((l) => l.startsWith("Knowledge added"))).toHaveLength(2);
  });

  it("an edit or removal of knowledge that isn't there is refused; an empty change is refused", () => {
    expect(() => applySelfEdit(cfg(), cleoSelfEditSchema.parse({ knowledge_remove: ["missing"] }))).toThrow(/No knowledge/);
    expect(cleoSelfEditSchema.safeParse({ note: "only a note" }).success).toBe(false);
  });

  it("the card's params are the self-edit schema, and it's the admin's alone, never approvable or auto-run", () => {
    expect(CLEO_ACTION_PARAMS.update_cleo_settings).toBe(cleoSelfEditSchema);
    expect(CLEO_ACTION_RULES.update_cleo_settings).toEqual({ need: "owner", approvable: false });
    expect(isAutoRunKind("update_cleo_settings")).toBe(false);
    expect(actionRisk("update_cleo_settings", {})).toBe("significant");
    expect(routeFor("update_cleo_settings", { isAdmin: false, isCoach: true, permissions: [] })).toBe("not_allowed");
    expect(routeFor("update_cleo_settings", { isAdmin: true, permissions: [] })).toBe("run");
  });
});

describe("the capability framework", () => {
  it("every action kind has its meta (a new kind must say where it lives, what it does and how it's undone)", () => {
    for (const k of CLEO_ACTION_KINDS) {
      expect(CLEO_ACTION_META[k], k).toBeTruthy();
      expect(CLEO_ACTION_META[k].plain.length).toBeGreaterThan(5);
    }
  });

  it("the tier shown is cleo-risk's; only its routine kinds can ever run without a tap", () => {
    for (const c of capabilityList()) {
      if (c.canRunNow) expect(["routine"], c.kind).toContain(c.tier);
    }
    for (const k of ["send_message", "schedule_message", "record_payment", "send_payment_link", "remove_workout", "build_program", "set_nutrition_targets", "update_cleo_settings"] as const) {
      expect(isAutoRunKind(k), k).toBe(false);
    }
    expect(capabilityList().find((c) => c.kind === "record_payment")?.tier).toBe("sensitive");
  });

  it("memory and Cleo's own settings always wait for a tap: they go into every later conversation", () => {
    for (const k of ["remember", "forget_memory", "update_cleo_settings"] as const) {
      expect(isAutoRunKind(k), k).toBe(false);
      expect(actionRisk(k, {}), k).toBe("significant");
      expect(canAutoRun({ kind: k, params: {}, route: "run", requested: true, allowed: true }), k).toBe(false);
    }
  });

  it("what's switched off, said in words (a capability, memory, self-edit)", () => {
    expect(switchedOffReason(cfg({ capabilities: { disabled: ["send_message"], selfEdit: true } }), "send_message", "Send a message")).toMatch(/switched off/);
    expect(switchedOffReason(cfg({ memory: { enabled: false, suggest: true } }), "remember", "Remember this")).toMatch(/memory is switched off/);
    expect(switchedOffReason(cfg({ capabilities: { disabled: [], selfEdit: false } }), "update_cleo_settings", "Change Cleo's settings")).toMatch(/switched off/);
    expect(switchedOffReason(cfg(), "create_task", "Add a task")).toBeNull();
  });

  it("the Control Center only ever takes the run-now away: it can't make a significant card run", () => {
    const route = "run" as const;
    const off = cfg({ approvals: { runRoutineNow: false, alwaysConfirm: [] } });
    const ask = cfg({ approvals: { runRoutineNow: true, alwaysConfirm: ["create_task"] } });
    expect(canAutoRun({ kind: "create_task", params: {}, route, requested: true, allowed: routineMayRunNow(cfg(), "create_task") })).toBe(true);
    expect(canAutoRun({ kind: "create_task", params: {}, route, requested: true, allowed: routineMayRunNow(off, "create_task") })).toBe(false);
    expect(canAutoRun({ kind: "create_task", params: {}, route, requested: true, allowed: routineMayRunNow(ask, "create_task") })).toBe(false);
    expect(canAutoRun({ kind: "complete_task", params: {}, route, requested: true, allowed: routineMayRunNow(ask, "complete_task") })).toBe(true);
    expect(canAutoRun({ kind: "send_message", params: {}, route, requested: true, allowed: routineMayRunNow(cfg(), "send_message") })).toBe(false);
  });

  it("money and messages never claim an undo they don't have", () => {
    expect(canUndo("record_payment")).toBe(false);
    expect(canUndo("send_message")).toBe(false);
    expect(canUndo("create_task")).toBe(true);
    expect(canUndo("update_task")).toBe(true);
  });

  it("memory and settings kinds are the admin's (a coach never gets them)", () => {
    const coach = availableKinds({ isAdmin: false, isCoach: true, permissions: [] });
    for (const k of ["remember", "forget_memory", "update_cleo_settings"] as const) expect(coach).not.toContain(k);
    expect(coach).toContain("update_task");
  });

  it("every new kind is read back and has a way back", () => {
    const v = read("lib/cleo-verify.server.ts");
    for (const k of ["update_task", "remember", "forget_memory", "update_cleo_settings"]) expect(v, k).toContain(`case "${k}"`);
    const server = read("lib/cleo-actions.server.ts");
    for (const t of ["restore_task", "archive_memory", "restore_memory", "restore_cleo_settings"]) expect(server, t).toContain(`case "${t}"`);
  });
});

describe("the prompt: the admin's settings shape method, never the safety rules", () => {
  it("says the modes, where to find things, and the admin-only parts only to an admin", () => {
    const c = cfg({ knowledge: [
      { id: "a", title: "Programming", body: "RPE first.", category: "programming", audience: "everyone", enabled: true },
      { id: "b", title: "Refunds", body: "Never without me.", category: "business", audience: "admins", enabled: true },
      { id: "c", title: "Off one", body: "Ignore.", category: "other", audience: "everyone", enabled: false },
    ] });
    const mem = [{ id: "m1", body: "We never discount.", kind: "rule", created_at: "2026-12-01" }];
    const admin = configPromptLines(c, { admin: true, memories: mem, selfEdit: true }).join("\n");
    const coach = configPromptLines(c, { admin: false, memories: mem }).join("\n");
    expect(admin).toMatch(/MODES: .*DISCUSS.*RECOMMEND.*DRAFT.*EXECUTE/);
    expect(admin).toContain("find_in_app");
    expect(admin).toContain("never the facts or safety rules");
    expect(admin).toContain("RPE first.");
    expect(admin).toContain("Never without me.");
    expect(admin).toContain("We never discount.");
    expect(admin).toContain("update_cleo_settings");
    expect(admin).not.toContain("Ignore.");
    expect(coach).toContain("RPE first.");
    expect(coach).not.toContain("Never without me.");
    expect(coach).not.toContain("We never discount.");
    expect(coach).not.toContain("update_cleo_settings");
  });

  it("knowledge past the budget is left out and said so", () => {
    const big = Array.from({ length: 10 }, (_, i) => ({ id: `k${i}`, title: `K${i}`, body: "x".repeat(1900), category: "other" as const, audience: "everyone" as const, enabled: true }));
    const out = configPromptLines(cfg({ knowledge: big }), { admin: true }).join("\n");
    expect(out.length).toBeLessThan(KNOWLEDGE_PROMPT_BUDGET + 6000);
    expect(out).toMatch(/more knowledge items? didn't fit/);
  });

  it("cleoAnswer reads the Control Center: the model, effort, step limit and switched-off kinds", () => {
    const s = read("lib/summer.server.ts");
    expect(s).toContain("cfg.model.primary");
    expect(s).toContain("effort: cfg.model.effort");
    expect(s).toContain("cfg.capabilities.disabled.includes(kind)");
    expect(s).toContain("proposed.length >= maxCards");
    expect(s).toContain("configPromptLines(cfg");
    // attempts fit the 300 s worker request; the follow-up call keeps the attempt's limit
    expect(s).toContain("ANSWER_BUDGET_MS");
    expect(s).toMatch(/toolChoice: "none",[\s\S]{0,400}abortSignal: followSignal/);
    expect(s).toContain("t0 + ANSWER_BUDGET_MS - LAST_MODEL_RESERVE_MS - Date.now()");
  });
});

describe("Worth a look", () => {
  const now = Date.parse("2026-12-02T18:00:00Z");
  const app = {
    ...EMPTY_APP_SNAPSHOT,
    unread: [{ clientId: "c1", count: 2, lastAt: "2026-12-01T18:00:00Z" }],
    reviews: [{ clientId: "c1", source: "checkin", submittedAt: "2026-12-02T10:00:00Z", status: "submitted", priority: null }],
    tasks: [{ title: "Renew Marc", dueAt: "2026-11-30T18:00:00Z", priority: null, status: null }, { title: "Later", dueAt: "2026-12-09T18:00:00Z", priority: null, status: null }],
    alerts: { open: 1, latest: [{ type: "x", message: "Something", at: "2026-12-02T10:00:00Z" }] },
  };

  it("lists what needs the person, most urgent first, each with a question and a page", () => {
    const items = buildBriefing(app, DEFAULT_CLEO_CONFIG.proactive, { today: "2026-12-02", now, staff: "admin" });
    expect(items[0].key).toBe("messages");
    expect(items.map((i) => i.key)).toEqual(expect.arrayContaining(["messages", "reviews", "tasks", "alerts"]));
    expect(items.find((i) => i.key === "tasks")?.title).toBe("1 task due (1 overdue)");
    for (const i of items) {
      expect(i.href.startsWith("/admin")).toBe(true);
      expect(i.ask.length).toBeGreaterThan(10);
    }
  });

  it("follows the Proactive switches, and a coach never sees leads or app alerts", () => {
    expect(buildBriefing(app, { ...DEFAULT_CLEO_CONFIG.proactive, briefing: false }, { today: "2026-12-02", now })).toEqual([]);
    expect(buildBriefing(app, { ...DEFAULT_CLEO_CONFIG.proactive, messages: false }, { today: "2026-12-02", now, staff: "admin" }).some((i) => i.key === "messages")).toBe(false);
    expect(buildBriefing(app, DEFAULT_CLEO_CONFIG.proactive, { today: "2026-12-02", now, staff: "coach" }).some((i) => i.key === "alerts" || i.key === "leads")).toBe(false);
  });
});

describe("find_in_app", () => {
  const entries = [
    { label: "SMS Settings", to: "/admin/settings/sms", keywords: ["texts"] },
    { label: "Discount codes", to: "/admin/sales/discounts", keywords: ["promo", "coupon"] },
    { label: "Cleo: Emojis", to: "/admin/settings/cleo#personality", keywords: ["emoji"] },
    { label: "Cleo: Answer length", to: "/admin/settings/cleo#personality", keywords: ["short", "long"] },
    { label: "Calendar", to: "/admin/calendar", keywords: ["schedule"] },
  ];
  it("finds the page by plain words and synonyms, one result per page", () => {
    expect(findInApp("where do I change the text settings", entries)[0]?.to).toBe("/admin/settings/sms");
    expect(findInApp("add a coupon", entries)[0]?.to).toBe("/admin/sales/discounts");
    const cleo = findInApp("cleo emoji", entries);
    expect(cleo[0]?.to).toBe("/admin/settings/cleo#personality");
    expect(cleo.filter((e) => e.to === "/admin/settings/cleo#personality")).toHaveLength(1);
    expect(findInApp("", entries)).toEqual([]);
  });
});

describe("wiring", () => {
  it("the migration is admin-read, server-written, keeps every version, and leaves cleo_actions to the tasks migration", () => {
    const m = read("../supabase/migrations/20271206100000_cleo_control_center.sql");
    expect(m).not.toMatch(/alter table public\.cleo_actions/i);
    expect(m).toContain("create table if not exists public.cleo_config");
    expect(m).toContain("cleo_config_versions_keep");
    expect(m).toContain("revoke all on function public.cleo_config_save");
    expect(m).toContain("(select public.has_role((select auth.uid()), 'admin'))");
    expect(m).not.toMatch(/for (insert|update|delete) to authenticated/i);
  });

  it("the page, the menu and search all point at /admin/settings/cleo", () => {
    expect(read("routes/_authenticated/admin/settings_.cleo.tsx")).toContain('createFileRoute("/_authenticated/admin/settings_/cleo")');
    expect(read("lib/admin-route-registry.ts")).toContain('to: "/admin/settings/cleo"');
    expect(read("lib/internal-nav.ts")).toContain('to: "/admin/settings/cleo"');
    expect(read("routeTree.gen.ts")).toContain("'/admin/settings/cleo'");
  });

  it("every Control Center server function checks the admin first (or Cleo access for run all and the briefing)", () => {
    const f = read("lib/cleo-control.functions.ts");
    const fns = [...f.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    expect(fns.length).toBeGreaterThanOrEqual(10);
    for (const name of fns) {
      const body = f.slice(f.indexOf(`export const ${name}`), f.indexOf("export const", f.indexOf(`export const ${name}`) + 10) >>> 0 || undefined);
      expect(/adminCtx\(context\)|cleoActor\(context\)|assertCleo\(context/.test(body), name).toBe(true);
    }
  });
});
