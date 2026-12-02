import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CLEO_CONFIG } from "@/lib/cleo-config";
import { capabilityList } from "@/lib/cleo-action-meta";
import type { CleoActionView } from "@/lib/cleo-actions";

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn, createMiddleware: () => ({ server: () => ({}) }), createServerFn: () => ({ middleware: () => ({ inputValidator: () => ({ handler: () => ({}) }), handler: () => ({}) }) }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {}, useRouterState: () => "", useBlocker: () => ({ status: "idle" }), Link: (p: any) => createElement("a", p) }));
vi.mock("@/components/app-shell", () => ({ PageHeader: ({ title, actions }: any) => createElement("header", null, title, actions) }));
vi.mock("@/lib/cleo-control.functions", () => ({
  getCleoControlFn: vi.fn(), saveCleoConfigFn: vi.fn(), resetCleoConfigFn: vi.fn(), getCleoConfigVersionFn: vi.fn(), restoreCleoConfigFn: vi.fn(),
  addCleoMemoryFn: vi.fn(), updateCleoMemoryFn: vi.fn(), setCleoMemoryStatusFn: vi.fn(), runCleoActionsFn: vi.fn(), getCleoBriefingFn: vi.fn(),
}));
vi.mock("@/lib/business-books.functions", () => ({ saveSummerSettings: vi.fn(), decideCleoAction: vi.fn(), getCleoActions: vi.fn(), undoCleoAction: vi.fn() }));
vi.mock("@/lib/activity/activity.functions", () => ({ getActivityFeed: vi.fn() }));
vi.mock("@/lib/cleo-access.functions", () => ({ getCleoAccessSettingsFn: vi.fn(), setCleoAccessFn: vi.fn() }));

const sections = await import("@/components/cleo/control/control-sections");
const { CleoControlCenter } = await import("@/components/cleo/control/control-center");
const { CleoActionCard, CleoPlanBar } = await import("@/components/admin/books/cleo-action-card");

const draft = { config: structuredClone(DEFAULT_CLEO_CONFIG), tone: "like_me" as const, instructions: "" };
const html = (el: any) => {
  const qc = new QueryClient();
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, el));
};

describe("Control Center sections", () => {
  it("personality: every tone, the length choice with its recommended value", () => {
    const out = html(createElement(sections.PersonalitySection, { draft, patch: () => {} }));
    for (const t of ["Like me", "Gen Z hype", "Chill", "Straight business"]) expect(out).toContain(t);
    expect(out).toContain("Answer length");
    expect(out).toContain("Recommended: Brief");
    expect(out).toContain('aria-checked="true"');
  });

  it("capabilities: every action with its tier", () => {
    const out = html(createElement(sections.CapabilitiesSection, { draft, patch: () => {}, capabilities: capabilityList() as any }));
    expect(out).toContain("Send a message");
    expect(out).toContain("Needs your OK");
    expect(out).toContain("Record a payment");
    expect(out).toContain("Confirm twice");
    expect(out).toContain("Cleo can change its own settings");
  });

  it("approvals: the routine switch, then 'always ask' only for routine kinds; money and messages are locked", () => {
    const out = html(createElement(sections.ApprovalsSection, { draft, patch: () => {}, capabilities: capabilityList() as any }));
    expect(out).toContain("Routine changes run when you ask");
    expect(out).toContain("Add a task always asks first");
    expect(out).not.toContain("Send a message always asks first");
    expect(out).not.toContain("Record a payment always asks first");
    expect(out).toMatch(/Always asks first \(\d+\)/);
  });

  it("model: OpenAI models only, the recommended one, and the cost tiles", () => {
    const usage = { month: { calls: 12, failed: 1, costUsd: 0.42, medianMs: 9100 }, last30: { calls: 40, failed: 1, costUsd: 1.5, medianMs: 9100 }, models: [], recentErrors: [] };
    const out = html(createElement(sections.ModelSection, { draft, patch: () => {}, usage, fallbacks: ["openai:gpt-5.5", "openai:gpt-5-mini"] }));
    expect(out).toContain("GPT-5.5");
    expect(out).toContain("never Lovable credits");
    expect(out).toContain("$0.42");
    expect(out).toContain("9.1s");
  });

  it("knowledge: empty state with examples", () => {
    const out = html(createElement(sections.KnowledgeSection, { draft, patch: () => {} }));
    expect(out).toContain("Example: How I program powerlifters");
    expect(out).toContain("Add instruction");
  });
});

describe("the page", () => {
  it("renders every section with its summary from the loaded settings", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["cleo-control"], {
      migrated: true,
      config: DEFAULT_CLEO_CONFIG,
      version: 3,
      updatedAt: "2026-12-02T10:00:00Z",
      updatedBy: "Jared",
      defaults: DEFAULT_CLEO_CONFIG,
      capabilities: capabilityList(),
      versions: [],
      memories: [{ id: "m1", body: "We never discount.", kind: "rule", status: "active", source: "admin", created_at: "2026-12-01T00:00:00Z", createdByName: "Jared" }],
      models: [],
      fallbacks: ["openai:gpt-5.5"],
      usage: null,
      persona: { tone: "like_me", instructions: null },
    });
    const out = renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(CleoControlCenter)));
    for (const title of ["Personality &amp; tone", "Intelligence &amp; behaviour", "Knowledge &amp; instructions", "Long-term memory", "Capabilities", "Approvals &amp; execution", "Proactive suggestions", "Model, usage &amp; cost", "Activity &amp; errors", "Version history", "Who has Cleo"]) {
      expect(out, title).toContain(title);
    }
    expect(out).toContain("1 remembered");
    expect(out).toContain("Routine changes run when asked");
    expect(out).toContain("Version 3");
    expect(out).toContain("Search Cleo&#x27;s settings");
    // nothing unsaved yet: no save bar
    expect(out).not.toContain("data-cleo-savebar");
  });
});

describe("the chat's plan bar", () => {
  const base: CleoActionView = {
    id: "a1", messageId: "m1", kind: "create_task", title: "Add a task", summary: 'Add "Call Marc" to the team board.', status: "proposed", route: "run",
    result: null, error: null, requestedBy: "u", requesterName: "Jared", createdAt: "2026-12-02T10:00:00Z", link: { href: "/admin/tasks", label: "Open Tasks" }, undo: null,
    risk: "routine", autoRun: false, steps: null, startedAt: null, doneAt: null, typicalMs: null, changes: null, verification: null, canUndo: false, undoneAt: null,
  };

  it("two or more steps the person can run themselves offer Run all; one doesn't", () => {
    expect(html(createElement(CleoPlanBar, { actions: [{ ...base, id: "x" }, { ...base, id: "y" }] }))).toContain("Run all 2");
    expect(html(createElement(CleoPlanBar, { actions: [base] }))).toBe("");
  });

  it("sensitive steps and requests waiting for the owner are never part of it", () => {
    expect(html(createElement(CleoPlanBar, { actions: [{ ...base, id: "x" }, { ...base, id: "y", risk: "sensitive", kind: "record_payment" }] }))).toBe("");
    expect(html(createElement(CleoPlanBar, { actions: [{ ...base, id: "x" }, { ...base, id: "y", route: "ask_owner" }] }))).toBe("");
  });

  it("a proposed card still renders on main's card", () => {
    expect(html(createElement(CleoActionCard, { action: base, ownerName: "Jared" }))).toContain("Call Marc");
  });
});
