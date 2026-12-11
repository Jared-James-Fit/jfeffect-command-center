import type { ButtonHTMLAttributes, PropsWithChildren, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CheckinAnswersSheet, MessengerCheckinRequestCard, MessengerCheckinSubmissionCard,
} from "@/components/messages/messenger-checkin-card";

const mocks = vi.hoisted(() => ({
  get: vi.fn(), analyze: vi.fn(), userId: "signed-in-account", retry: undefined as (() => void) | undefined,
}));
vi.mock("@/lib/messenger-checkins.functions", () => ({
  getMessengerCheckin: mocks.get, analyzeMessengerCheckin: mocks.analyze, isStandInRecap: () => false,
  getMessengerYourWeek: vi.fn(),
}));
vi.mock("@tanstack/react-start", async (load) => ({ ...await load<object>(), useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: mocks.userId } }) }));
vi.mock("@/components/clients/filming-accountability-card", () => ({ CheckinFootageLine: () => null }));
vi.mock("@/components/messages/cleo-recommendation-card", () => ({ CleoRecommendationCard: () => null }));
vi.mock("@/components/autopilot/reply-recreate", () => ({ ReplyRecreate: () => null }));
vi.mock("@/components/forms/client-form-sheet", () => ({ ClientFormSheet: () => null }));
vi.mock("@/components/ui/sheet", () => {
  const section = ({ children }: PropsWithChildren) => <div>{children}</div>;
  return { Sheet: section, SheetContent: section, SheetHeader: section, SheetTitle: section, SheetDescription: section };
});
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onClick }: ButtonHTMLAttributes<HTMLButtonElement>) => {
    if (children === "Try again") {
      mocks.retry = () => onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    }
    return <button>{children}</button>;
  },
}));

const submission = { submissionId: "checkin", taskType: "weekly_checkin" as const };
const work = { linkedWorkClientId: "athlete", linkedWorkMessageId: "message" };
const saved = {
  id: "checkin", client_id: "athlete", status: "completed", ai_status: "ready",
  answers: { training_highlight: "Paused all five reps" },
  ai_analysis: { wins: ["Matched last week's top set"], suggested_response: "Keep the pause consistent." },
};
let cache: QueryClient;

beforeEach(() => {
  cache = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false } } });
  mocks.get.mockReset().mockResolvedValue(saved);
  mocks.analyze.mockReset();
  mocks.retry = undefined;
  mocks.userId = "signed-in-account";
});

function render(card: ReactNode) {
  return renderToStaticMarkup(<QueryClientProvider client={cache}>{card}</QueryClientProvider>);
}

function checkinQuery() {
  const query = cache.getQueryCache().findAll().find(q => q.queryKey[0] === "messenger-checkin");
  if (!query) throw new Error("Check-in card did not register a query");
  return query;
}

describe("weekly check-in message reads", () => {
  it("opens the recap and original answers stored for this Work message", async () => {
    const card = <MessengerCheckinSubmissionCard {...submission} {...work} role="admin" />;
    render(card);
    await checkinQuery().fetch();
    expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({ data: { submissionId: "checkin", ...work } }));
    const html = render(card);
    expect(html).toContain("Keep the pause consistent.");
    expect(html).toContain("All answers");
    expect(html).toContain("Paused all five reps");
    expect(html).not.toMatch(/Loading check-in|Mark reviewed/);
    expect(mocks.analyze).not.toHaveBeenCalled();
  });

  it("retries a failed read from the message and recovers the same check-in", async () => {
    mocks.get.mockRejectedValueOnce(new Error("Offline"));
    const card = <MessengerCheckinSubmissionCard {...submission} {...work} role="admin" />;
    render(card);
    await expect(checkinQuery().fetch()).rejects.toThrow();
    const failed = render(card);
    expect(failed).toContain("Try again");
    expect(failed).not.toContain("Loading check-in");
    expect(mocks.retry).toBeTypeOf("function");
    mocks.retry!();
    await vi.waitFor(() => expect(checkinQuery().state.status).toBe("success"));
    expect(render(card)).toContain("Paused all five reps");
    expect(mocks.get).toHaveBeenCalledTimes(2);
  });

  it("ends a stalled mobile read, aborts the request and offers a retry", async () => {
    vi.useFakeTimers();
    try {
      mocks.get.mockImplementationOnce(() => new Promise(() => {}));
      const card = <MessengerCheckinSubmissionCard {...submission} {...work} role="admin" />;
      render(card);
      const result = expect(checkinQuery().fetch()).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(15_000);
      await result;
      expect(mocks.get.mock.calls[0][0].signal.aborted).toBe(true);
      expect(render(card)).toContain("Try again");
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides previously loaded Work answers after access is revoked or the account switches", async () => {
    const card = <MessengerCheckinSubmissionCard {...submission} {...work} role="admin" />;
    render(card);
    await checkinQuery().fetch();
    expect(render(card)).toContain("Paused all five reps");
    mocks.userId = "different-account";
    expect(render(card)).not.toContain("Paused all five reps");
    mocks.userId = "signed-in-account";
    mocks.get.mockRejectedValueOnce(new Error("Work access expired"));
    await expect(checkinQuery().fetch()).rejects.toThrow();
    const html = render(card);
    expect(html).toContain("Try again");
    expect(html).not.toContain("Paused all five reps");
  });

  it.each(["request", "history"] as const)("keeps the %s scoped to the linked conversation on a denied read", async view => {
    mocks.get.mockRejectedValue(new Error("Work access expired"));
    const card = view === "request"
      ? <MessengerCheckinRequestCard {...submission} {...work} role="admin" clientId="athlete" />
      : <CheckinAnswersSheet {...submission} {...work} role="admin" open onOpenChange={() => {}} submittedAt={null} />;
    render(card);
    await expect(checkinQuery().fetch()).rejects.toThrow();
    expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({ data: { submissionId: "checkin", ...work } }));
    const html = render(card);
    expect(html).toContain("Try again");
    expect(html).not.toMatch(/Waiting for client|Paused all five reps|Keep the pause consistent/);
  });

  it("keeps a client's own completion separate from the coach recap", async () => {
    const card = <MessengerCheckinSubmissionCard {...submission} role="client" />;
    render(card);
    await checkinQuery().fetch();
    expect(mocks.get).toHaveBeenCalledWith(expect.objectContaining({ data: { submissionId: "checkin" } }));
    const html = render(card);
    expect(html).toContain("Your coach has the full update.");
    expect(html).not.toContain("Keep the pause consistent.");
  });
});
