import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountLifecycleGate } from "@/components/account/account-lifecycle";

const state = vi.hoisted(() => ({
  pov: false, linked: true, stalled: false, failed: false, error: undefined as Error | undefined,
  data: undefined as { deletion: null; deactivation: null | { state: string; source: string } } | undefined,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "staff" } }) }));
vi.mock("@/lib/client-impersonation", () => ({
  useClientImpersonation: () => ({ isImpersonating: state.pov, client: state.pov ? { user_id: state.linked ? "member" : null, pov: { id: "session" } } : null }),
}));
vi.mock("@/lib/pov/use-resume-pov-session", () => ({ useResumePovSession() {} }));
vi.mock("@/lib/pov/use-pov-access", () => ({
  usePovAccess: () => ({ isPov: state.pov, data: { lifecycle: state.data }, isError: state.failed, error: state.error }),
}));
vi.mock("@tanstack/react-query", async (load) => ({
  ...await load<object>(), useQueryClient: () => ({}), useQuery: () => ({ data: state.data, isError: state.failed }),
}));
vi.mock("@tanstack/react-router", async (load) => ({
  ...await load<object>(), useNavigate: () => vi.fn(), useRouterState: () => "/portal",
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("@tanstack/react-start", async (load) => ({ ...await load<object>(), useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-load-phase", async (load) => ({ ...await load<object>(), useShowAfter: () => state.stalled }));

const render = () => renderToStaticMarkup(<AccountLifecycleGate><span>Portal content</span></AccountLifecycleGate>);
beforeEach(() => Object.assign(state, { pov: false, linked: true, stalled: false, failed: false, error: undefined, data: undefined }));

describe.each([false, true])("account lifecycle loading, POV = %s", (pov) => {
  beforeEach(() => { state.pov = pov; });

  it("opens with only the shared loader while access is pending", () => {
    const first = render();
    expect(first).toContain("data-app-loader");
    expect(first).not.toMatch(/Account setup|Checking account status|Contact support|Exit POV|Sign out|Try again|Portal content/);
    state.stalled = true;
    const stalled = render();
    expect(stalled).toContain("Try again");
    expect(stalled).toContain(pov ? "Exit POV" : "Sign out");
  });

  it("keeps errors and actual restrictions actionable and opens authorized accounts", () => {
    state.failed = true;
    expect(render()).toContain("Couldn't verify account status".replace("'", "&#x27;"));
    expect(render()).toContain("Contact support");
    expect(render()).not.toContain("Portal content");

    state.failed = false;
    state.data = { deletion: null, deactivation: { state: "deactivated", source: "staff" } };
    expect(render()).toContain("Your account is paused");
    expect(render()).not.toContain("data-app-loader");

    state.data = { deletion: null, deactivation: null };
    expect(render()).toContain("Portal content");
  });
});

it("hands an unlinked POV off to the portal's no-login screen", () => {
  state.pov = true;
  state.linked = false;
  expect(render()).toContain("Portal content");
});

it("leaves an account view that ended on the server instead of showing a dead end", () => {
  state.pov = true;
  state.failed = true;
  state.error = new Error("This account view is unavailable. Reopen it from the client profile.");
  const html = render();
  expect(html).not.toContain("Couldn&#x27;t verify account status");
  expect(html).not.toContain("Portal content");
  // any other failure (offline, a server error) keeps Try again
  state.error = new Error("Failed to fetch");
  expect(render()).toContain("Couldn&#x27;t verify account status");
});
