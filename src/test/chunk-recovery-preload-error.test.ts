import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Vite's preload helper resolves a failed dynamic import with `undefined` when
// a `vite:preloadError` listener calls preventDefault. The app then crashed with
// "undefined is not an object (evaluating 'i[t??"default"]')" (Dec 10 2026).
// preventDefault is allowed only when the page is actually reloading.

class FakeEvent {
  defaultPrevented = false;
  payload = new TypeError("Importing a module script failed.");
  constructor(public type: string) {}
  preventDefault() {
    this.defaultPrevented = true;
  }
}

function fakeWindow() {
  const listeners: Record<string, ((e: FakeEvent) => void)[]> = {};
  const session = new Map<string, string>();
  const reload = vi.fn();
  return {
    reload,
    session,
    fire(type: string) {
      const e = new FakeEvent(type);
      (listeners[type] ?? []).forEach((l) => l(e));
      return e;
    },
    win: {
      addEventListener: (t: string, l: (e: FakeEvent) => void) => (listeners[t] ??= []).push(l),
      setTimeout: () => 0,
      location: { reload },
      sessionStorage: {
        getItem: (k: string) => session.get(k) ?? null,
        setItem: (k: string, v: string) => void session.set(k, v),
        removeItem: (k: string) => void session.delete(k),
      },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    },
  };
}

describe("vite:preloadError handling", () => {
  let w: ReturnType<typeof fakeWindow>;
  beforeEach(() => {
    vi.resetModules();
    w = fakeWindow();
    vi.stubGlobal("window", w.win);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("swallows the error only when it reloads the page", async () => {
    const { initChunkRecovery } = await import("@/lib/chunk-recovery");
    initChunkRecovery();
    const e = w.fire("vite:preloadError");
    expect(w.reload).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it("lets the import reject when the one-time reload is already spent", async () => {
    w.session.set("jfe_chunk_reload_v1", "1");
    const { initChunkRecovery } = await import("@/lib/chunk-recovery");
    initChunkRecovery();
    const e = w.fire("vite:preloadError");
    expect(w.reload).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("lets the import reject while a lazy section is handling its own retry", async () => {
    const { initChunkRecovery, holdChunkRecovery } = await import("@/lib/chunk-recovery");
    initChunkRecovery();
    const release = holdChunkRecovery();
    const e = w.fire("vite:preloadError");
    release();
    expect(w.reload).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });
});
