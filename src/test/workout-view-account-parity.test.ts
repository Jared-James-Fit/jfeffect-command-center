import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { useWorkoutView, workoutViewKey } from "@/lib/use-workout-view";

const env = vi.hoisted(() => ({
  client: null as { id: string; user_id: string | null; pov: { id: string } } | null,
  readView: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "staff" }, loading: false }) }));
vi.mock("@/lib/client-impersonation", () => ({
  useClientImpersonation: () => ({ client: env.client, isImpersonating: !!env.client }),
}));
vi.mock("@/lib/pov/pov-workout-view.functions", () => ({ getPovWorkoutView: env.readView }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: env.from, rpc: env.rpc } }));

it("reopens each athlete's workout in their own layout and keeps preview switches out of personal preferences and usage", async () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(workoutViewKey("staff"), { view: "story", tried: true, tipsSeen: true });
  let controls!: ReturnType<typeof useWorkoutView>;
  function Probe() { controls = useWorkoutView(); return null; }
  const render = () => renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(Probe)));
  env.readView.mockImplementation(async ({ data }) => data.userId === "athlete-focus" ? "story" : "list");

  for (const [userId, view] of [["athlete-list", "list"], ["athlete-focus", "story"]]) {
    env.client = { id: `client-${userId}`, user_id: userId, pov: { id: `visit-${userId}` } };
    render();
    const query = queryClient.getQueryCache().getAll().find(q => q.queryKey.includes(userId));
    expect(query).toBeDefined();
    await query!.fetch();
    render();
    expect(controls.view).toBe(view);
    expect(env.readView).toHaveBeenLastCalledWith({ data: { sessionId: env.client.pov.id, clientId: env.client.id, userId } });
    controls.setView(view === "list" ? "story" : "list");
    controls.markTipsSeen();
    controls.markLoggingTipsSeen();
    controls.noteIntro("shown");
    expect(queryClient.getQueryData(workoutViewKey(userId))).toBeUndefined();
  }

  env.client = { id: "unlinked", user_id: null, pov: { id: "unlinked-visit" } };
  render();
  expect(controls.view).toBe("list");
  expect(controls.known).toBe(false);
  env.client = null;
  render();
  expect(controls.view).toBe("story");
  expect(env.readView).toHaveBeenCalledTimes(2);
  expect(env.from).not.toHaveBeenCalled();
  expect(env.rpc).not.toHaveBeenCalled();
  queryClient.clear();
});
