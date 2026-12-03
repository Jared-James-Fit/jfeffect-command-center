import { describe, expect, it } from "vitest";
import { coachMayOpen } from "./coach-routes";

describe("coachMayOpen", () => {
  it("keeps administration out", () => {
    for (const p of ["/admin/settings/features", "/admin/test-accounts", "/admin/access-log/", "/admin/businesses"]) expect(coachMayOpen(p)).toBe(false);
  });
  it("leaves coaching pages", () => {
    for (const p of ["/admin", "/admin/clients", "/admin/clients/abc", "/admin/messages", "/admin/program-library", "/admin/my-business", "/admin/welcome"]) expect(coachMayOpen(p)).toBe(true);
  });
});
