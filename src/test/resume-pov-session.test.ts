import { beforeEach, expect, it, vi } from "vitest";
import { useResumePovSession } from "@/lib/pov/use-resume-pov-session";

const f = vi.hoisted(() => ({
  client: { id: "first", user_id: "first-user", pov: null as { id: string } | null },
  clean: undefined as undefined | (() => void),
  begin: vi.fn(), end: vi.fn(), update: vi.fn(), stop: vi.fn(), navigate: vi.fn(), pending: vi.fn(), purge: vi.fn(),
}));
vi.mock("react", () => ({ useEffect: (effect: () => typeof f.clean) => { f.clean = effect(); } }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "staff" } }) }));
vi.mock("@/lib/client-impersonation", () => ({
  useClientImpersonation: () => ({ client: f.client, returnTo: "/admin", stop: f.stop, updatePov: f.update }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => f.navigate }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/lib/pov/pov-client", () => ({ beginPov: f.begin }));
vi.mock("@/lib/pov/pov-store", () => ({ installPovFetchGuard: vi.fn(), setPovPending: f.pending }));
vi.mock("@/lib/pov/pov-session.functions", () => ({ endPovFn: f.end }));
vi.mock("@/lib/pov/purge-client-cache", () => ({ purgeClientData: f.purge }));

const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  f.client = { id: "first", user_id: "first-user", pov: null };
  f.end.mockResolvedValue(undefined);
});
it("opens a missing session once, including a discarded effect, and leaves an existing session alone", async () => {
  f.begin.mockResolvedValue({ id: "session" });
  useResumePovSession();
  f.clean?.();
  useResumePovSession();
  await flush();
  expect(f.begin.mock.calls).toEqual([["first"]]);
  expect(f.update).toHaveBeenCalledWith({ id: "session" });
  f.clean?.();
  expect(f.pending).toHaveBeenLastCalledWith(false);
  f.client.pov = { id: "session" };
  useResumePovSession();
  await flush();
  expect(f.begin).toHaveBeenCalledTimes(1);
});

it("ends a late session if the coach switches accounts while opening it", async () => {
  let finish!: (value: { id: string }) => void;
  f.begin.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ id: "second-session" });
  useResumePovSession();
  await flush();
  f.clean?.();
  f.client = { id: "second", user_id: "second-user", pov: null };
  useResumePovSession();
  finish({ id: "orphan-session" });
  await flush();
  expect(f.update.mock.calls).toEqual([[{ id: "second-session" }]]);
  expect(f.end).toHaveBeenCalledWith({ data: { sessionId: "orphan-session", why: "exit" } });
  expect(f.stop).not.toHaveBeenCalled();
  f.clean?.();
});

it("returns to the coach's own page and clears target data when the restored view is refused", async () => {
  f.begin.mockRejectedValue(new Error("Access denied"));
  useResumePovSession();
  await flush();
  expect(f.update).not.toHaveBeenCalled();
  expect(f.purge).toHaveBeenCalledWith({}, ["first", "first-user"]);
  expect(f.stop).toHaveBeenCalledOnce();
  expect(f.navigate).toHaveBeenCalledWith({ to: "/admin" });
  f.clean?.();
});
