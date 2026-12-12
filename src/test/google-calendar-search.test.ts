import { describe, expect, it } from "vitest";
import { Route as GoogleCalendarRoute } from "@/routes/_authenticated/admin/google-calendar";

/**
 * Google sends the admin back to /admin/google-calendar?connected=1, and the
 * router reads that "1" as a number. The page crashed on it (a string was
 * required) right after a successful sign-in.
 */
describe("/admin/google-calendar search", () => {
  const validate = (GoogleCalendarRoute.options as any).validateSearch as (s: unknown) => any;

  it("accepts connected=1 as read by the router (a number)", () => {
    expect(validate({ connected: 1 })).toEqual({ connected: "1", error: undefined });
  });

  it("keeps an error message", () => {
    expect(validate({ error: "access_denied" })).toEqual({ connected: undefined, error: "access_denied" });
  });

  it("never throws on a value it can't use", () => {
    expect(() => validate({ connected: { x: 1 }, error: [1, 2] })).not.toThrow();
  });
});
