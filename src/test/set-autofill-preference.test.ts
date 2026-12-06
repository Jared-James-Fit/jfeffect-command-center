import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autofillValue, cachedAutofill, flushAutofill, ownAutofill, queueAutofill, syncAutofill } from "@/lib/workouts/set-autofill-state";

const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  vi.stubGlobal("window", { localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
  } });
});
afterEach(() => vi.unstubAllGlobals());

describe("autofill belongs to each signed-in athlete", () => {
  it("opens a first offline login with autofill on by default and respects an explicit account off", () => {
    expect(ownAutofill(null, undefined, {})).toBe(true);
    expect(ownAutofill(null, undefined, { workout_set_autofill: false })).toBe(false);
    expect(ownAutofill(null, false, { workout_set_autofill: true })).toBe(false);
    expect(ownAutofill(null, true, { workout_set_autofill: false })).toBe(true);
    expect(ownAutofill("pending-off", true, {})).toBe(false);
  });

  it("a late read cannot reverse an off/on sequence from another tab with the same final value", async () => {
    const key = "jf-workout-set-autofill:tabs";
    storage.set(key, "saved-on|other:1");
    let resolveRead!: (v: boolean) => void;
    const oldRead = syncAutofill("tabs", () => new Promise<boolean>((r) => { resolveRead = r; }), vi.fn());
    await Promise.resolve();
    storage.set(key, "saved-off|other:2");
    storage.set(key, "saved-on|other:3");
    resolveRead(false);
    await oldRead;
    expect(cachedAutofill("tabs")).toBe("saved-on");
  });

  it("two tabs share a writer and persist the most recent switch", async () => {
    let lock = Promise.resolve();
    vi.stubGlobal("navigator", { locks: { request: (_key: string, action: () => Promise<void>) => {
      lock = lock.then(action);
      return lock;
    } } });
    vi.resetModules();
    const otherTab = await import("@/lib/workouts/set-autofill-state");
    let finishFirst!: () => void;
    let persisted: boolean | null = null;
    const save = vi.fn(async (choice: boolean) => {
      if (persisted === null) await new Promise<void>((resolve) => { finishFirst = resolve; });
      persisted = choice;
    });
    queueAutofill("multi-tab", false);
    const first = flushAutofill("multi-tab", save);
    await Promise.resolve();
    otherTab.queueAutofill("multi-tab", true);
    const second = otherTab.flushAutofill("multi-tab", save);
    expect(save).toHaveBeenCalledExactlyOnceWith(false);
    finishFirst();
    await Promise.all([first, second]);
    expect(persisted).toBe(true);
    expect(save.mock.calls).toEqual([[false], [true]]);
    expect(cachedAutofill("multi-tab")).toBe("saved-on");
  });

  it("defaults on for a new account and leaves its metadata untouched", async () => {
    const write = vi.fn();
    await syncAutofill("new", async () => null, write);
    expect(autofillValue(cachedAutofill("new"))).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it("another device loads the athlete's own choice. Other logins retain their defaults", async () => {
    let accountChoice: boolean | null = null;
    queueAutofill("athlete", false);
    await flushAutofill("athlete", async (enabled) => { accountChoice = enabled; });
    storage.clear(); // a different phone with no previous state
    await syncAutofill("athlete", async () => accountChoice, vi.fn());
    await syncAutofill("other", async () => null, vi.fn());
    expect(autofillValue(cachedAutofill("athlete"))).toBe(false);
    expect(autofillValue(cachedAutofill("other"))).toBe(true);
  });

  it("imports an old explicit choice only if the account has no setting", async () => {
    storage.set("jf-workout-set-autofill:legacy", "off");
    const save = vi.fn();
    await syncAutofill("legacy", async () => null, save);
    expect(save).toHaveBeenCalledExactlyOnceWith(false);
    storage.set("jf-workout-set-autofill:legacy", "off");
    await syncAutofill("legacy", async () => true, save);
    expect(cachedAutofill("legacy")).toBe("saved-on");
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("retries a pending offline choice when the same login returns", async () => {
    queueAutofill("offline", false);
    await expect(flushAutofill("offline", async () => { throw Error("Offline"); })).rejects.toThrow();
    expect(cachedAutofill("offline")).toBe("pending-off");
    const save = vi.fn();
    await syncAutofill("different", async () => null, save);
    expect(save).not.toHaveBeenCalled();
    await syncAutofill("offline", async () => false, save);
    expect(save).toHaveBeenCalledExactlyOnceWith(false);
    expect(cachedAutofill("offline")).toBe("saved-off");
  });

  it("serializes rapid switches and ignores reads predating the edit", async () => {
    let resolveRead!: (v: boolean) => void;
    let finishSave!: () => void;
    const read = vi.fn(() => new Promise<boolean>((resolve) => { resolveRead = resolve; }));
    const save = vi.fn<(_: boolean) => Promise<void>>()
      .mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }))
      .mockResolvedValueOnce();
    const oldRead = syncAutofill("rapid", read, save);
    await Promise.resolve();
    queueAutofill("rapid", false);
    const first = flushAutofill("rapid", save);
    queueAutofill("rapid", true);
    const next = flushAutofill("rapid", save);
    expect(save).toHaveBeenCalledTimes(1);
    finishSave();
    await Promise.all([first, next]);
    resolveRead(false);
    await oldRead;
    expect(save.mock.calls).toEqual([[false], [true]]);
    expect(cachedAutofill("rapid")).toBe("saved-on");
  });

  it("keeps the choice for the visit when private storage rejects writes", async () => {
    vi.stubGlobal("window", { get localStorage() { throw Error("disabled"); } });
    queueAutofill("private", false);
    expect(cachedAutofill("private")).toBe("pending-off");
    await flushAutofill("private", vi.fn());
    expect(cachedAutofill("private")).toBe("saved-off");
    expect(cachedAutofill("another")).toBeNull();
  });
});
