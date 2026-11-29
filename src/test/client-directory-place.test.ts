import { afterEach, describe, expect, it, vi } from "vitest";

const { restorePlace } = vi.hoisted(() => ({
  restorePlace: vi.fn(() => vi.fn()),
}));
vi.mock("@/lib/tab-places", () => ({ restorePlace }));

import { captureClientDirectoryPlace, clientDirectoryPlaceKey, restoreClientDirectoryPlace } from "@/lib/client-directory-place";

function at(pathname: string, search: string, scrollY: number) {
  vi.stubGlobal("window", { location: { pathname, search }, scrollY });
}

afterEach(() => {
  at("/admin/overview", "", 0);
  captureClientDirectoryPlace();
  vi.unstubAllGlobals();
  restorePlace.mockClear();
});

describe("client directory return position", () => {
  it("treats validated defaults and overlay-only search params as the same directory", () => {
    expect(clientDirectoryPlaceKey("/admin/clients/", "?clientId=c1&clientTab=training&page=1&size=15&sort=name&kind=clients")).toBe(
      clientDirectoryPlaceKey("/admin/clients", ""),
    );
    expect(clientDirectoryPlaceKey("/admin/clients", "?page=2&search=Alex")).toBe(
      clientDirectoryPlaceKey("/admin/clients", "?search=Alex&clientId=c1&page=2"),
    );
  });

  it("restores the position saved before opening, not the profile's scroll", () => {
    at("/admin/clients", "?page=2&flags=no_program", 1250);
    captureClientDirectoryPlace();
    at("/admin/clients", "?page=2&flags=no_program&clientId=c1", 0);
    captureClientDirectoryPlace();
    at("/admin/clients", "?flags=no_program&page=2", 0);
    restoreClientDirectoryPlace();
    expect(restorePlace).toHaveBeenCalledExactlyOnceWith(1250);
    restoreClientDirectoryPlace();
    expect(restorePlace).toHaveBeenCalledTimes(1);
  });

  it("keeps the original place when moving from a quick view into the profile", () => {
    at("/admin/clients", "", 780);
    captureClientDirectoryPlace();
    at("/admin/clients", "?peek=c1", 0);
    captureClientDirectoryPlace();
    at("/admin/clients", "?clientId=c1", 0);
    restoreClientDirectoryPlace();
    expect(restorePlace).not.toHaveBeenCalled();
    at("/admin/clients", "", 0);
    restoreClientDirectoryPlace();
    expect(restorePlace).toHaveBeenCalledExactlyOnceWith(780);
  });

  it("never restores a stale position onto another filter or route", () => {
    at("/admin/clients", "?page=2", 1300);
    captureClientDirectoryPlace();
    at("/admin/clients", "?page=3", 0);
    restoreClientDirectoryPlace();
    expect(restorePlace).not.toHaveBeenCalled();

    at("/admin/clients", "", 900);
    captureClientDirectoryPlace();
    at("/admin/overview", "", 0);
    restoreClientDirectoryPlace();
    expect(restorePlace).not.toHaveBeenCalled();
  });

  it("does not reuse the last client's position when a new visit opens from the top", () => {
    at("/admin/clients", "", 900);
    captureClientDirectoryPlace();
    at("/admin/clients", "", 0);
    captureClientDirectoryPlace();
    restoreClientDirectoryPlace();
    expect(restorePlace).toHaveBeenCalledExactlyOnceWith(0);
  });
});
