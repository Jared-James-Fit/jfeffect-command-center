import { describe, expect, it } from "vitest";
import {
  adminPasswordError,
  isPlaceholderLoginEmail,
  phoneLoginEmail,
  signInDisplay,
  signInEmails,
} from "@/lib/account-onboarding";

describe("admin-set passwords", () => {
  it("accepts anything of six or more characters, with no character rules", () => {
    expect(adminPasswordError("abcdef")).toBeNull();
    expect(adminPasswordError("123456")).toBeNull();
    expect(adminPasswordError("shaina")).toBeNull();
    expect(adminPasswordError("      ")).toBeNull();
  });
  it("refuses fewer than six characters and more than 72 bytes", () => {
    expect(adminPasswordError("")).toMatch(/at least 6/);
    expect(adminPasswordError("abcde")).toMatch(/at least 6/);
    expect(adminPasswordError("a".repeat(72))).toBeNull();
    expect(adminPasswordError("a".repeat(73))).toMatch(/shorter/);
    expect(adminPasswordError("é".repeat(37))).toMatch(/shorter/);
  });
});

describe("mobile-number logins", () => {
  it("keeps team and personal logins separate for the same number", () => {
    expect(phoneLoginEmail("204-509-2903", "team")).toBe("12045092903@team-phone.jfeffect.invalid");
    expect(phoneLoginEmail("(204) 509-2903", "personal")).toBe("12045092903@phone.jfeffect.invalid");
    expect(phoneLoginEmail("+44 7700 900123", "personal")).toBe("447700900123@phone.jfeffect.invalid");
    expect(phoneLoginEmail("12345", "team")).toBeNull();
    expect(phoneLoginEmail(null, "team")).toBeNull();
  });

  it("knows a placeholder address from a real one", () => {
    expect(isPlaceholderLoginEmail("12045092903@team-phone.jfeffect.invalid")).toBe(true);
    expect(isPlaceholderLoginEmail("test-abc@staff.jfeffect.invalid")).toBe(true);
    expect(isPlaceholderLoginEmail("support@jfeffect.com")).toBe(false);
    expect(isPlaceholderLoginEmail("someone@jfeffect.invalid.example.com")).toBe(false);
    expect(isPlaceholderLoginEmail(null)).toBe(false);
  });

  it("shows the number, not the placeholder, as what they sign in with", () => {
    expect(signInDisplay("12045092903@team-phone.jfeffect.invalid")).toBe("(204) 509-2903");
    expect(signInDisplay("447700900123@phone.jfeffect.invalid")).toBe("+447700900123");
    expect(signInDisplay("Coach@Example.com")).toBe("coach@example.com");
    expect(signInDisplay(undefined)).toBe("");
  });

  it("turns a typed number into the logins to try", () => {
    expect(signInEmails("204 509 2903")).toEqual([
      "12045092903@phone.jfeffect.invalid",
      "12045092903@team-phone.jfeffect.invalid",
    ]);
    expect(signInEmails("(204) 509-2903", "team")).toEqual(["12045092903@team-phone.jfeffect.invalid"]);
    expect(signInEmails("2045092903", "personal")).toEqual(["12045092903@phone.jfeffect.invalid"]);
    // The number shown for a saved sign-in signs in again.
    expect(signInEmails(signInDisplay("12045092903@team-phone.jfeffect.invalid"), "team"))
      .toEqual(["12045092903@team-phone.jfeffect.invalid"]);
  });

  it("leaves an email as typed", () => {
    expect(signInEmails(" Coach@Example.com ")).toEqual(["coach@example.com"]);
    expect(signInEmails("")).toEqual([]);
    expect(signInEmails("not-a-number")).toEqual(["not-a-number"]);
  });
});
