import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProgramQualityStrip } from "@/components/clients/client-training-tab";
import type { CleoDockHandle } from "@/components/program-ai/cleo-dock";
import { proposalOwner } from "@/components/program-ai/edit-with-ai";
import { PROGRAM_ROADMAP_REQUEST } from "@/lib/program-ai/extension-roadmap";

const actions = vi.hoisted(() => new Map<string, () => void>());
vi.mock("@/components/ui/button", async (original) => {
  const { Button } = await original<typeof import("@/components/ui/button")>();
  return { Button: (props: React.ComponentProps<typeof Button>) => {
    if (typeof props.children === "string" && props.onClick) {
      actions.set(props.children, () => props.onClick!({} as React.MouseEvent<HTMLButtonElement>));
    }
    return <Button {...props} />;
  } };
});
vi.mock("@/hooks/use-cleo-access", () => ({ useCleoAccess: () => true }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...await original<typeof import("@tanstack/react-router")>(),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

describe("the coach's program review", () => {
  it("opens the roadmap from a written block and restores its saved outline without counting proposed weeks", () => {
    const qc = new QueryClient();
    const dock = { ask: vi.fn() } as unknown as CleoDockHandle;
    const key = ["program-authoring", "client-a", "block-a"];
    const render = () => renderToStaticMarkup(
      <QueryClientProvider client={qc}><ProgramQualityStrip clientId="client-a" focusId="block-a" dock={dock} /></QueryClientProvider>,
    );
    qc.setQueryData(key, { ready: false, writtenWeeks: 3, completeBlocks: 0, roadmap: null });
    expect(render()).toContain("Continue block");
    expect(render()).not.toContain("Map next weeks");
    const base = { ready: true, writtenWeeks: 4, completeBlocks: 1 };
    qc.setQueryData(key, { ...base, roadmap: null });
    expect(render()).toContain("4 written weeks");
    actions.get("Map next weeks")!();
    expect(dock.ask).toHaveBeenCalledWith(PROGRAM_ROADMAP_REQUEST);
    qc.setQueryData(key, { ...base, roadmap: { id: "turn-a", createdAt: "2026-12-02", answer: "Week 5 · Keep the current squat variation." } });
    const reopened = render();
    expect(reopened).toMatch(/<details[^>]*><summary[^>]*>View proposed roadmap/);
    expect(reopened).toContain("Week 5 · Keep the current squat variation.");
    expect(reopened).toContain("4 written weeks");
  });

  it("keeps the original edit as the approval target after a read-only roadmap", () => {
    const edit = { id: "edit", status: "ready", result: { planningOnly: false } };
    const outline = { id: "outline", status: "ready", result: { planningOnly: true } };
    expect(proposalOwner([outline])).toBeUndefined();
    expect(proposalOwner([edit, outline])).toBe(edit);
    const next = { ...edit, id: "next" };
    expect(proposalOwner([edit, outline, next])).toBe(next);
  });
});
