import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProgramStartOptions } from "@/components/program-import/program-start-options";
import { ProgramsCard } from "@/components/athlete-programs/programs-card";

vi.mock("@/lib/client-impersonation", () => ({ useViewingAsClient: () => false }));
vi.mock("@/lib/program-history-queries", () => ({ useMyDrafts: () => ({ data: [{ id: "draft" }] }) }));
vi.mock("@/lib/program-import/queries", () => ({ useOpenImports: () => ({ data: [{ status: "ready" }] }) }));
vi.mock("@/components/premium/premium-ui", () => ({ BuildWithCleoRow: () => null }));

function renderInRouter(component: ReactNode) {
  const root = createRootRoute();
  const routes = ["/", "/portal/programs", "/portal/programs/new", "/portal/programs/import"].map(path =>
    createRoute({ getParentRoute: () => root, path }),
  );
  const router = createRouter({ routeTree: root.addChildren(routes), history: createMemoryHistory() });
  return renderToStaticMarkup(
    <RouterContextProvider router={router}>{component}</RouterContextProvider>,
  );
}

function destinations(markup: string) {
  return [...markup.matchAll(/href="([^"]+)"/g)].map(match => match[1]);
}

describe("Free workout entry", () => {
  it("opens the catalog, blank builder, file importer or paste directly, once each", () => {
    // Dec 12 2026: the Workouts + menu's actions (PROGRAM_ADD_ACTIONS), Paste text included
    expect(destinations(renderInRouter(<ProgramStartOptions />))).toEqual(["/portal/programs?tab=jf", "/portal/programs/new", "/portal/programs/import", "/portal/programs/import?paste=1"]);
  });
  it("a member already in the library can start a new program without being sent back to browsing", () => {
    expect(destinations(renderInRouter(<ProgramStartOptions browse={false} />))).toEqual(["/portal/programs/new", "/portal/programs/import", "/portal/programs/import?paste=1"]);
  });
  it("lists actual waiting work on the one My programs link", () => {
    const markup = renderInRouter(<ProgramsCard isSelfServe />);
    expect(markup).toContain("1 draft · 1 import to check");
    expect(destinations(markup)).toEqual([
      "/portal/programs?tab=mine", "/portal/programs?tab=jf", "/portal/programs/new", "/portal/programs/import",
    ]);
  });
  it("keeps the Crew shortcut available to coaching clients", () => {
    expect(destinations(renderInRouter(<ProgramsCard isSelfServe={false} />))).toEqual([
      "/portal/programs?tab=mine", "/portal/programs/new", "/portal/programs/import", "/portal/programs?tab=crew",
    ]);
  });
});
