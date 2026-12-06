import { afterEach, describe, expect, it, vi } from "vitest";
import { readSetAutofill, writeSetAutofill } from "@/lib/workouts/set-autofill-preference";

function installStorage() {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: storage }));
  return { entries, storage };
}

afterEach(() => vi.unstubAllGlobals());

describe("workout set autofill preference", () => {
  it("defaults on and remembers each signed-in athlete’s choice after a reload", async () => {
    installStorage();
    expect(readSetAutofill("athlete-a")).toBe(true);
    writeSetAutofill("athlete-a", false);
    expect(readSetAutofill("athlete-b")).toBe(true);
    vi.resetModules();
    const reloaded = await import("@/lib/workouts/set-autofill-preference");
    expect(reloaded.readSetAutofill("athlete-a")).toBe(false);
    reloaded.writeSetAutofill("athlete-a", true);
    expect(reloaded.readSetAutofill("athlete-a")).toBe(true);
    expect(reloaded.readSetAutofill("athlete-b")).toBe(true);
  });

  it("does not assign a preference to an unidentified athlete", () => {
    const { entries } = installStorage();
    writeSetAutofill(undefined, false);
    expect(readSetAutofill(undefined)).toBe(true);
    expect(entries.size).toBe(0);
  });

  it("keeps the switch usable during the session when device storage is blocked", () => {
    const { storage } = installStorage();
    const unavailable = () => { throw new Error("Storage unavailable"); };
    vi.spyOn(storage, "getItem").mockImplementation(unavailable);
    vi.spyOn(storage, "setItem").mockImplementation(unavailable);
    writeSetAutofill("restricted-athlete", false);
    expect(readSetAutofill("restricted-athlete")).toBe(false);
    expect(readSetAutofill("other-restricted-athlete")).toBe(true);
    writeSetAutofill("restricted-athlete", true);
    expect(readSetAutofill("restricted-athlete")).toBe(true);
  });
});
