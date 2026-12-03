/**
 * Present from the command centre's Prepare stage (the presentation card) goes
 * through the command centre's own Present (#22): it opens the slides, starts
 * the meeting and so moves the screen to Connect, where the timer, live notes
 * and recorder are, instead of leaving it in Prepare with "Start meeting".
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@tanstack/react-start", () => {
  const chain = (): any => {
    const c: any = {
      middleware: () => c,
      inputValidator: () => c,
      validator: () => c,
      server: () => c,
      client: () => c,
      handler: () => vi.fn(),
    };
    return c;
  };
  return {
    useServerFn: (fn: unknown) => fn,
    createServerFn: chain,
    createMiddleware: chain,
    createIsomorphicFn: chain,
    createServerOnlyFn: (f: any) => f,
    createClientOnlyFn: (f: any) => f,
  };
});
vi.mock("@tanstack/react-router", async () => {
  const { createElement: h } = await import("react");
  return {
    Link: ({ children, to }: any) => h("a", { href: String(to ?? "") }, children),
    useNavigate: () => () => undefined,
    useRouter: () => ({ navigate: () => undefined }),
    useLocation: () => ({ pathname: "/admin/meetings/m1", hash: "" }),
  };
});
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({}),
    rpc: async () => ({ data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: null } }) },
  },
}));
const seen = vi.hoisted(() => ({
  onPresent: null as null | (() => Promise<unknown>),
  opened: [] as any[],
  status: [] as string[],
}));
vi.mock("@/components/coaching-sessions/deck-summary-card", () => ({
  DeckSummaryCard: (p: { onPresent?: () => Promise<unknown> }) => {
    seen.onPresent = p.onPresent ?? null;
    return null;
  },
  usePresentWindow: () => async (opts: any) => {
    seen.opened.push(opts);
    opts?.onOpen?.();
    return true;
  },
  useEnsureDeckStored: () => async () => true,
}));
vi.mock("@/lib/coaching-sessions/sessions.functions", async (orig) => ({
  ...((await orig()) as object),
  updateSessionFn: async ({ data }: any) => {
    if (data.status) seen.status.push(data.status);
    return {};
  },
}));

const { planAgenda } = await import("@/lib/coaching-sessions/prepare");
const { MeetingCommandCentre } = await import("@/components/coaching-sessions/command-centre");
const { sessionKey } = await import("@/components/coaching-sessions/keys");

const NOW = "2026-12-02T15:00:00.000Z";
const agenda = planAgenda(
  {
    objective: "Set up the next block",
    outcome: "They leave knowing the next block",
    connect: [],
    goingWell: [{ text: "Squat up 10 kg this block", source: "record", slot: "win-squat" }],
    observations: [],
    improve: [],
    recommendations: [],
    athleteNeeds: [],
    coachNeeds: [],
    clientActions: [],
    coachActions: [],
    clarify: [],
    missing: [],
    decisions: [],
    milestones: [],
    nextObjective: "Pick the meet",
    carriedOver: [],
  } as any,
  { minutes: 30, format: "call", firstName: "Marc", now: NOW },
);

describe("Present from Prepare (#22)", () => {
  it("is the command centre's own Present: the slides open in their window, the meeting starts and the screen goes to Connect", async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    qc.setQueryData(sessionKey("m1"), {
      session: {
        id: "m1",
        client_id: "c1",
        status: "ready",
        format: "call",
        agenda,
        live: {},
        questionnaire: null,
        write_up_status: "none",
        changes: [],
        updated_at: NOW,
        created_at: NOW,
      },
      firstName: "Marc",
      clientName: "Marc Asugui",
      hasApp: true,
      unit: "lb",
      cleo: false,
      questions: null,
      reviewedBefore: null,
      changesSinceReview: [],
      appointment: null,
      readiness: null,
      audio: [],
      commitments: [],
      recommendations: [],
      intelligence: [],
      memories: [],
      access: null,
      forms: [],
      deck: null,
      nextConversation: null,
    });
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(MeetingCommandCentre, { sessionId: "m1" }),
      ),
    );
    expect(html).toContain('data-stage="prepare"');
    expect(typeof seen.onPresent).toBe("function");
    await seen.onPresent!();
    // the shared screen opens (in this tab if the window was blocked) with the deck stored first
    expect(seen.opened).toHaveLength(1);
    expect(seen.opened[0].inTab).toBe(true);
    // and the meeting goes live: the same status change that moves the command centre to Connect on success
    await vi.waitFor(() => expect(seen.status).toEqual(["live"]));
  });
});
