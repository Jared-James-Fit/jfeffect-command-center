/**
 * Calls & Meetings review fixes (Dec 2 2026), the workspace's sheets:
 * - #21 "Log it" on a booked call always links that booking: nothing can be saved while its call is
 *   still loading, and once loaded (or if the list can't have it) it goes with no time of its own,
 *   so the server marks the booking's own meeting done at the booking's time, never a second meeting.
 * - #23 History's older pages stay through a background read that comes back the same.
 * - #24 A custom purpose of any length the box takes makes a title the server accepts.
 * - #25 Sending a suggestion's form reads the lists again once the form is linked.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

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
vi.mock("@tanstack/react-router", () => ({
  Link: () => null,
  useNavigate: () => () => undefined,
  useRouter: () => ({ navigate: () => undefined }),
  useLocation: () => ({ pathname: "/admin/meetings", hash: "" }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({}),
    rpc: async () => ({ data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: null } }) },
  },
}));

const { logRequest, logReady, joinNotes } =
  await import("@/components/coaching-sessions/log-meeting-sheet");
const { historyResetKey, sendSuggestionForm } =
  await import("@/components/coaching-sessions/calls-meetings-workspace");
type SuggestedItem =
  import("@/components/coaching-sessions/calls-meetings-workspace").SuggestedItem;
type LinkArg = { data: { sessionId: string; formId: string; send: true } };
const { presentationTitle, CUSTOM_PURPOSE_MAX } =
  await import("@/components/coaching-sessions/create-presentation-sheet");

const src = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
const NOW = Date.parse("2026-12-02T15:00:00.000Z");
const typedWhen = "2026-12-02T14:30:00.000Z";
const base = { initialCall: "pt1", callId: "pt1", typedWhen, minutes: 30, method: "meet" as const };

describe("#21 Log it on a booked call", () => {
  it("can't be saved while the booking's call is still loading", () => {
    const req = logRequest({ ...base, call: null, loading: true });
    expect(req.waiting).toBe(true);
    expect(req.bookingOnly).toBe(true);
    expect(
      logReady({ hasClient: true, req, alreadyLogged: false, transcriptOk: true, now: NOW }),
    ).toBe(false);
  });

  it("with the call not in the list (failed or older than 15), links the booking at its own time", () => {
    const req = logRequest({ ...base, call: null, loading: false });
    expect(req).toMatchObject({
      waiting: false,
      bookingOnly: true,
      ptSessionId: "pt1",
      scheduledAt: null,
      minutes: null,
      method: null,
      when: null,
    });
    // the typed "now − 30 min" never goes, and the button is ready
    expect(req.scheduledAt).not.toBe(typedWhen);
    expect(
      logReady({ hasClient: true, req, alreadyLogged: false, transcriptOk: true, now: NOW }),
    ).toBe(true);
  });

  it("the server takes the booking's own time when none is sent", () => {
    const ops = src("src/lib/coaching-sessions/sessions.ops.server.ts");
    expect(ops).toMatch(
      /data\.scheduledAt \?\? \(retro \? booking\?\.starts_at \?\? null : null\)/,
    );
  });

  it("a call picked from the list goes at its own time and length", () => {
    const call = { id: "pt1", startsAt: "2026-12-01T16:00:00.000Z", minutes: 45 };
    const req = logRequest({ ...base, call, loading: false });
    expect(req).toMatchObject({
      bookingOnly: false,
      ptSessionId: "pt1",
      scheduledAt: call.startsAt,
      minutes: 45,
      method: null,
      when: call.startsAt,
    });
    expect(
      logReady({ hasClient: true, req, alreadyLogged: false, transcriptOk: true, now: NOW }),
    ).toBe(true);
    expect(
      logReady({ hasClient: true, req, alreadyLogged: true, transcriptOk: true, now: NOW }),
    ).toBe(false);
  });

  it("unpicked ('Not this call') or opened without a booking: the coach's own when, length and how", () => {
    for (const x of [
      { ...base, callId: null },
      { ...base, initialCall: null, callId: null },
    ]) {
      const req = logRequest({ ...x, call: null, loading: true });
      expect(req).toMatchObject({
        waiting: false,
        bookingOnly: false,
        ptSessionId: null,
        scheduledAt: typedWhen,
        minutes: 30,
        method: "meet",
      });
      expect(
        logReady({ hasClient: true, req, alreadyLogged: false, transcriptOk: true, now: NOW }),
      ).toBe(true);
    }
    const future = logRequest({
      ...base,
      callId: null,
      call: null,
      loading: false,
      typedWhen: "2026-12-03T15:00:00.000Z",
    });
    expect(
      logReady({
        hasClient: true,
        req: future,
        alreadyLogged: false,
        transcriptOk: true,
        now: NOW,
      }),
    ).toBe(false);
  });

  it("the coach's notes go after what the meeting holds, never over it, and never twice", () => {
    expect(joinNotes("", "Agreed to deload")).toBe("Agreed to deload");
    expect(joinNotes(" From the call ", "Agreed to deload")).toBe(
      "From the call\n\nAgreed to deload",
    );
    // a retry after the notes were written leaves them as they are
    expect(joinNotes("From the call\n\nAgreed to deload", "Agreed to deload")).toBe(
      "From the call\n\nAgreed to deload",
    );
    expect(joinNotes("Agreed to deload", "Agreed to deload")).toBe("Agreed to deload");
    expect(joinNotes("x".repeat(7990), "y".repeat(50)).length).toBe(8000);
  });
});

describe("#23 History's older pages", () => {
  const first = { items: [{ key: "m1" }, { key: "m2" }], nextCursor: "c2" };

  it("a background read that comes back the same keeps them", () => {
    const again = { items: [{ key: "m1" }, { key: "m2" }], nextCursor: "c2" };
    expect(historyResetKey(null, again)).toBe(historyResetKey(null, first));
    // the workspace no longer hands HistoryTab the query's update time
    expect(src("src/components/coaching-sessions/calls-meetings-workspace.tsx")).not.toMatch(
      /stamp=\{q\.dataUpdatedAt\}/,
    );
  });

  it("a first page that changed, or another coach's meetings, starts the list over", () => {
    const k = historyResetKey(null, first);
    expect(
      historyResetKey(null, { items: [{ key: "m0" }, { key: "m1" }], nextCursor: "c1" }),
    ).not.toBe(k);
    expect(historyResetKey(null, { ...first, nextCursor: null })).not.toBe(k);
    expect(historyResetKey("coach-2", first)).not.toBe(k);
  });
});

describe("#24 A custom purpose", () => {
  it("is held to the title the server takes", () => {
    const fns = src("src/lib/coaching-sessions/sessions.functions.ts");
    const max = Number(/customTitle: z\.string\(\)\.trim\(\)\.max\((\d+)\)/.exec(fns)?.[1]);
    expect(max).toBe(CUSTOM_PURPOSE_MAX);
  });

  it("of 161 to 200 characters still makes a title the server accepts", () => {
    for (const n of [160, 161, 180, 200]) {
      const t = presentationTitle("a".repeat(n), false);
      expect(t).not.toBeNull();
      expect(t!.length).toBeLessThanOrEqual(CUSTOM_PURPOSE_MAX);
      expect(t!.length).toBeGreaterThan(0);
    }
    expect(presentationTitle("  Talk about the next block  ", false)).toBe(
      "Talk about the next block",
    );
    expect(presentationTitle("", false)).toBe("General meeting");
    expect(presentationTitle("Anything", true)).toBeNull();
  });
});

describe("#25 Send a form", () => {
  const suggestion = { id: "s1", clientId: "c1" } as unknown as SuggestedItem;

  it("reads the lists again once the form is linked, with the meeting it went to", async () => {
    const order: string[] = [];
    const refresh = vi.fn((clientId: string, sessionId: string) =>
      order.push(`refresh:${clientId}:${sessionId}`),
    );
    const link = vi.fn(async (a: LinkArg) => {
      await new Promise((r) => setTimeout(r, 5));
      order.push(`link:${a.data.sessionId}:${a.data.formId}:${a.data.send}`);
    });
    const prepare = vi.fn(async () => {
      order.push("prepare");
      return "m1";
    });
    await expect(sendSuggestionForm({ prepare, link, refresh }, suggestion, "f1")).resolves.toBe(
      "m1",
    );
    expect(order).toEqual(["prepare", "link:m1:f1:true", "refresh:c1:m1"]);
  });

  it("still reads them again when sending fails part way (the link may be on file)", async () => {
    const refresh = vi.fn();
    const link = vi.fn(async () => {
      throw new Error("Couldn't send it");
    });
    await expect(
      sendSuggestionForm({ prepare: async () => "m1", link, refresh }, suggestion, "f1"),
    ).rejects.toThrow("Couldn't send it");
    expect(refresh).toHaveBeenCalledWith("c1", "m1");
  });

  it("no meeting, no link", async () => {
    const link = vi.fn();
    const refresh = vi.fn();
    await expect(
      sendSuggestionForm({ prepare: async () => null, link, refresh }, suggestion, "f1"),
    ).rejects.toThrow("Couldn't make its meeting");
    expect(link).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});
