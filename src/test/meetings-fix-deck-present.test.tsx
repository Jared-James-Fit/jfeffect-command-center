/**
 * Present and Preview show the slides the coach prepared (#20): the shared
 * screen reads a stored deck only (else the plan's own slides), so the window
 * opens inside the tap and loads the screen only once the deck is on file.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
const spies = vi.hoisted(() => ({ updateDeck: null as any, events: [] as string[] }));
vi.mock("@/lib/coaching-sessions/deck.functions", async (orig) => ({
  ...((await orig()) as object),
  updateDeckFn: (...a: any[]) => spies.updateDeck(...a),
}));

const { useEnsureDeckStored, usePresentWindow } =
  await import("@/components/coaching-sessions/deck-summary-card");
const { deckKey } = await import("@/components/coaching-sessions/deck-state");

const STORED = {
  v: 1,
  template: "check_in",
  title: "Check-in with Shaina",
  slides: [],
  updatedAt: "2026-12-02T15:00:00.000Z",
};

function hooks(qc: QueryClient) {
  const out: {
    present?: ReturnType<typeof usePresentWindow>;
    ensure?: ReturnType<typeof useEnsureDeckStored>;
  } = {};
  function Probe() {
    out.present = usePresentWindow("m1");
    out.ensure = useEnsureDeckStored("m1");
    return null;
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)));
  return out as Required<typeof out>;
}

let win: { opener: unknown; location: { replace: ReturnType<typeof vi.fn> } } | null;
const saved = (globalThis as any).window;
beforeEach(() => {
  spies.events = [];
  win = { opener: {}, location: { replace: vi.fn((u: string) => spies.events.push(`load ${u}`)) } };
  spies.updateDeck = vi.fn(async ({ data }: any) => {
    spies.events.push(`store ${JSON.stringify(data.ops)}`);
    return { deck: STORED, updatedAt: STORED.updatedAt };
  });
  (globalThis as any).window = {
    open: vi.fn((url: string, name: string) => {
      spies.events.push(`open "${url}" ${name}`);
      return win;
    }),
    location: { assign: vi.fn((u: string) => spies.events.push(`tab ${u}`)) },
  };
});
afterEach(() => {
  (globalThis as any).window = saved;
});

describe("presenting stores the deck first (#20)", () => {
  it("opens the window inside the tap, stores a deck still made from the plan, then loads the screen", async () => {
    const qc = new QueryClient();
    qc.setQueryData(deckKey("m1"), { stored: false, deck: { slides: [] } });
    const { present } = hooks(qc);
    const p = present({ onOpen: () => spies.events.push("meeting started") });
    // the window is open before anything is awaited (a pop-up blocker lets a tap through, not a promise)
    expect(spies.events).toEqual([`open "" jf-present-m1`, "meeting started"]);
    expect(await p).toBe(true);
    expect(spies.events).toEqual([
      `open "" jf-present-m1`,
      "meeting started",
      `store [{"op":"meta"}]`,
      "load /admin/meetings/m1/present",
    ]);
    expect(win!.opener).toBeNull();
    // the editor and the card read it as stored from here
    expect((qc.getQueryData(deckKey("m1")) as any).stored).toBe(true);
    expect((qc.getQueryData(deckKey("m1")) as any).deck).toEqual(STORED);
  });

  it("waits for the editor's own edits before storing", async () => {
    const qc = new QueryClient();
    const { present } = hooks(qc);
    await present({ beforeStore: async () => spies.events.push("edits saved") });
    expect(spies.events).toEqual([
      `open "" jf-present-m1`,
      "edits saved",
      `store [{"op":"meta"}]`,
      "load /admin/meetings/m1/present",
    ]);
  });

  it("a deck already on file is left alone", async () => {
    const qc = new QueryClient();
    qc.setQueryData(deckKey("m1"), { stored: true, deck: STORED });
    const { present, ensure } = hooks(qc);
    await present();
    expect(spies.updateDeck).not.toHaveBeenCalled();
    expect(spies.events).toEqual([`open "" jf-present-m1`, "load /admin/meetings/m1/present"]);
    expect(await ensure()).toBe(true);
    expect(spies.updateDeck).not.toHaveBeenCalled();
  });

  it("a blocked window opens nothing and stores nothing; the command centre's goes there in this tab instead", async () => {
    (globalThis as any).window.open = vi.fn(() => null);
    const qc = new QueryClient();
    const { present } = hooks(qc);
    expect(await present()).toBe(false);
    expect(spies.updateDeck).not.toHaveBeenCalled();
    expect(await present({ inTab: true })).toBe(true);
    expect(spies.events).toEqual([`store [{"op":"meta"}]`, "tab /admin/meetings/m1/present"]);
  });

  it("a deck that couldn't be saved still opens the screen (the meeting goes ahead), and says it wasn't stored (Preview stays shut)", async () => {
    spies.updateDeck = vi.fn(async () => {
      throw new Error("offline");
    });
    const qc = new QueryClient();
    const { present, ensure } = hooks(qc);
    expect(await ensure()).toBe(false);
    expect(await present()).toBe(true);
    expect(spies.events).toEqual([`open "" jf-present-m1`, "load /admin/meetings/m1/present"]);
  });
});
