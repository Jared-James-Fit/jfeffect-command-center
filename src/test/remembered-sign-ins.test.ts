import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  forgetSavedSignIns, hasSeparateSignIns, readSavedSignIns, rememberSignIn,
  SAVED_SIGN_INS_KEY, signInKindForRole,
} from "@/lib/remembered-sign-ins";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => { values.set(k, v); },
    removeItem: (k: string) => { values.delete(k); },
  };
}
describe("separate personal and team sign-ins", () => {
  it("classifies actual roles, not a selected login option", () => {
    for (const role of ["client", "member"]) expect(signInKindForRole(role)).toBe("personal");
    for (const role of ["admin", "coach", "finance", "media_manager", "specialist"]) expect(signInKindForRole(role)).toBe("team");
    expect(signInKindForRole("unknown")).toBeNull();
  });
  it("remembers two independent addresses without storing credentials", () => {
    const store = storage();
    rememberSignIn(" Athlete@example.com ", "client", store);
    expect(hasSeparateSignIns(readSavedSignIns(store))).toBe(false);
    rememberSignIn("coach@example.com", "coach", store);
    expect(readSavedSignIns(store)).toEqual({ personal: "athlete@example.com", team: "coach@example.com" });
    expect(hasSeparateSignIns(readSavedSignIns(store))).toBe(true);
    expect(JSON.parse(store.getItem(SAVED_SIGN_INS_KEY)!)).toEqual({ personal: "athlete@example.com", team: "coach@example.com" });
  });
  it("does not claim a single email represents two separate logins", () => {
    const store = storage();
    rememberSignIn("person@example.com", "client", store);
    rememberSignIn("person@example.com", "coach", store);
    expect(readSavedSignIns(store)).toEqual({ team: "person@example.com" });
    expect(hasSeparateSignIns(readSavedSignIns(store))).toBe(false);
  });
  it("handles missing, malformed and blocked storage, and clears remembered addresses", () => {
    const store = storage();
    store.setItem(SAVED_SIGN_INS_KEY, "bad json");
    expect(readSavedSignIns(store)).toEqual({});
    rememberSignIn("person@example.com", "client", store);
    store.setItem("jf:last-email", "person@example.com");
    forgetSavedSignIns(store);
    expect(readSavedSignIns(store)).toEqual({});
    expect(store.getItem("jf:last-email")).toBeNull();
    expect(() => rememberSignIn("person@example.com", "client", {
      getItem: () => null, setItem: () => { throw new Error("blocked"); },
    })).not.toThrow();
  });
  it("retains real password authentication and never changes roles from the account picker", () => {
    const form = readFileSync("src/components/auth/sign-in-form.tsx", "utf8");
    const auth = readFileSync("src/lib/auth.tsx", "utf8");
    // A typed email is used as is; a mobile number tries its placeholder login (signInEmails).
    expect(form).toContain("for (const candidate of signInEmails(normalized, kind))");
    expect(form).toContain("supabase.auth.signInWithPassword({ email: candidate, password })");
    expect(form).toContain("setEmail(signInDisplay(saved[next]))");
    expect(form).toContain('setPassword("")');
    expect(auth).toContain("rememberSignIn(user?.email, resolvedRole)");
  });
});
