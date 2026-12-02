import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLEO_SECTIONS, CLEO_SETTINGS_INDEX, DEFAULT_CLEO_CONFIG, KNOWLEDGE_PROMPT_BUDGET, applySelfEdit, cleoConfigSchema, cleoSelfEditSchema, configPromptLines,
  describeConfigChanges, normalizeCleoConfig, resetSection, sanitizeKinds, searchSettings, type CleoConfig,
} from "@/lib/cleo-config";
import { AUTO_RUN_ELIGIBLE, CLEO_ACTION_META, autoRunEligible, canUndo, estimateMs, estimateWords } from "@/lib/cleo-action-meta";
import { CLEO_ACTION_INFO, CLEO_ACTION_KINDS, CLEO_ACTION_PARAMS, CLEO_ACTION_RULES, availableKinds, routeFor } from "@/lib/cleo-actions";
import { judge, diffReadings, DIRECT_UNDO } from "@/lib/cleo-verify.server";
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
    expect(DEFAULT_CLEO_CONFIG.approvals.autoRun).toEqual([]);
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

  it("unknown kinds are dropped and only low-risk kinds may run without asking", () => {
    const c = sanitizeKinds(cfg({ capabilities: { disabled: ["send_message", "nope"], selfEdit: true }, approvals: { autoRun: ["create_task", "send_message", "record_payment", "x"] } }), CLEO_ACTION_KINDS, AUTO_RUN_ELIGIBLE);
    expect(c.capabilities.disabled).toEqual(["send_message"]);
    expect(c.approvals.autoRun).toEqual(["create_task"]);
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
      approvals: { autoRun: ["create_task"] },
      knowledge: [{ id: "k1", title: "Deloads", body: "Only when earned.", category: "programming", audience: "everyone", enabled: true }],
    });
    const out = describeConfigChanges(before, after, (k) => (CLEO_ACTION_INFO as any)[k]?.title ?? k);
    expect(out).toContain("Answer length: Brief → Detailed");
    expect(out).toContain("Turned off: Send a message");
    expect(out).toContain("Runs without asking: Add a task");
    expect(out).toContain('Knowledge added: "Deloads"');
    expect(describeConfigChanges(after, after)).toEqual([]);
  });
});

describe("Cleo changing its own settings", () => {
  it("can change style, behaviour, knowledge and proactive suggestions", () => {
    const p = cleoSelfEditSchema.parse({ style: { length: "balanced" }, knowledge_add: [{ title: "Tone with clients", body: "Plain and warm." }], note: "asked" });
    const next = applySelfEdit(cfg(), p, () => "k_new");
    expect(next.style.length).toBe("balanced");
    expect(next.knowledge[0]).toMatchObject({ id: "k_new", title: "Tone with clients", enabled: true });
  });

  it("can never grant itself anything: capabilities, approvals, memory switches and the model are stripped", () => {
    const parsed = cleoSelfEditSchema.parse({ style: { emoji: "never" }, capabilities: { disabled: [] }, approvals: { autoRun: ["send_message"] }, model: { primary: "openai:gpt-6-astra" }, memory: { enabled: false } } as any);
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

  it("an edit or removal of knowledge that isn't there is refused; an empty change is refused", () => {
    expect(() => applySelfEdit(cfg(), cleoSelfEditSchema.parse({ knowledge_remove: ["missing"] }))).toThrow(/No knowledge/);
    expect(cleoSelfEditSchema.safeParse({ note: "only a note" }).success).toBe(false);
  });

  it("the card's params are the self-edit schema, and it's the admin's alone, never approvable or auto-run", () => {
    expect(CLEO_ACTION_PARAMS.update_cleo_settings).toBe(cleoSelfEditSchema);
    expect(CLEO_ACTION_RULES.update_cleo_settings).toEqual({ need: "owner", approvable: false });
    expect(autoRunEligible("update_cleo_settings")).toBe(false);
    expect(routeFor("update_cleo_settings", { isAdmin: false, isCoach: true, permissions: [] })).toBe("not_allowed");
    expect(routeFor("update_cleo_settings", { isAdmin: true, permissions: [] })).toBe("run");
  });
});

describe("the capability framework", () => {
  it("every action kind has its meta (a new kind must say its risk, undo and time)", () => {
    for (const k of CLEO_ACTION_KINDS) {
      expect(CLEO_ACTION_META[k], k).toBeTruthy();
      expect(CLEO_ACTION_META[k].plain.length).toBeGreaterThan(5);
    }
  });

  it("only low-risk, internal kinds can ever run without a tap", () => {
    for (const k of AUTO_RUN_ELIGIBLE) expect(CLEO_ACTION_META[k].risk).toBe("low");
    for (const k of ["send_message", "schedule_message", "record_payment", "send_payment_link", "remove_workout", "build_program", "set_nutrition_targets", "update_cleo_settings"] as const) {
      expect(autoRunEligible(k), k).toBe(false);
    }
  });

  it("money and messages never claim an undo they don't have", () => {
    expect(canUndo("record_payment")).toBe(false);
    expect(canUndo("send_message")).toBe(false);
    expect(canUndo("create_task")).toBe(true);
    // every direct-undo kind is marked direct in the meta, and the view's list matches
    for (const k of DIRECT_UNDO) expect(CLEO_ACTION_META[k].undo, k).toBe("direct");
    for (const k of CLEO_ACTION_KINDS) if (CLEO_ACTION_META[k].undo === "direct") expect(DIRECT_UNDO.has(k), k).toBe(true);
    const server = read("lib/cleo-actions.server.ts");
    const listed = /DIRECT_UNDO_KINDS: ReadonlySet<string> = new Set\(\[([^\]]+)\]\)/.exec(server)?.[1] ?? "";
    for (const k of DIRECT_UNDO) expect(listed, k).toContain(`"${k}"`);
  });

  it("estimates come from history once there is some, else the typical time, said in words", () => {
    expect(estimateMs("create_task")).toBe(CLEO_ACTION_META.create_task.typicalMs);
    expect(estimateMs("create_task", [1000, 3000, 2000, 900000000])).toBe(2000);
    expect(estimateWords(800)).toBe("about a second");
    expect(estimateWords(8000)).toBe("about 8 seconds");
  });

  it("memory and settings kinds are the admin's (a coach never gets them)", () => {
    const coach = availableKinds({ isAdmin: false, isCoach: true, permissions: [] });
    for (const k of ["remember", "forget_memory", "update_cleo_settings"] as const) expect(coach).not.toContain(k);
    expect(coach).toContain("update_task");
  });
});

describe("verification: the database read back against what the card said", () => {
  it("a created task that's on the board checks out; a missing one doesn't", () => {
    expect(judge("create_task", { title: "Call Marc" }, {}, { Task: "Call Marc", Due: null, Status: "open" }).verified).toBe(true);
    expect(judge("create_task", { title: "Call Marc" }, {}, {}).verified).toBe(false);
  });

  it("a moved workout is on the asked date, nutrition shows every day's numbers", () => {
    expect(judge("move_workout", { date: "2026-12-05" }, { Date: "2026-12-04" }, { Date: "2026-12-05" }).verified).toBe(true);
    expect(judge("move_workout", { date: "2026-12-05" }, { Date: "2026-12-04" }, { Date: "2026-12-04" }).verified).toBe(false);
    const days = [{ day_label: "Training Day", calories: 2400, protein: 180, carbs: 250, fats: 74 }];
    expect(judge("set_nutrition_targets", { days }, {}, { "Training Day": "2,400 kcal · P180 C250 F74" }).verified).toBe(true);
    expect(judge("set_nutrition_targets", { days }, {}, { "Training Day": "2,200 kcal · P180 C200 F74" }).verified).toBe(false);
  });

  it("no reader is 'not independently checked', never a pass", () => {
    const r = judge("send_payment_link", {}, null, null);
    expect(r.verified).toBeNull();
    expect(r.verification).toMatch(/Not independently checked/);
  });

  it("before → after lists only what moved", () => {
    expect(diffReadings({ Date: "a", Status: "x" }, { Date: "b", Status: "x" })).toEqual([{ label: "Date", before: "a", after: "b" }]);
    expect(diffReadings({}, { Task: "New" })).toEqual([{ label: "Task", before: null, after: "New" }]);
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
  it("the migration is admin-read, server-written and keeps every version", () => {
    const m = read("../supabase/migrations/20271206100000_cleo_control_center.sql");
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

  it("every Control Center server function checks the admin first (or Cleo access for undo, run all, briefing)", () => {
    const f = read("lib/cleo-control.functions.ts");
    const fns = [...f.matchAll(/export const (\w+) = createServerFn/g)].map((m) => m[1]);
    expect(fns.length).toBeGreaterThanOrEqual(12);
    for (const name of fns) {
      const body = f.slice(f.indexOf(`export const ${name}`), f.indexOf("export const", f.indexOf(`export const ${name}`) + 10) >>> 0 || undefined);
      expect(/adminCtx\(context\)|cleoActor\(context\)|assertCleo\(context/.test(body), name).toBe(true);
    }
  });
});
