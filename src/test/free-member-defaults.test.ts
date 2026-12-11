import { describe, expect, it, vi } from "vitest";
import { applyConvertedMemberDefaults } from "@/lib/free-member-defaults.server";
import { FakeDb } from "./helpers/fake-supabase";

const defaults = ["app_membership", "community", "program_library", "resource_library", "nutrition_tools", "jf_membership"]
  .map((key) => ({ account_type: "jf_member", access_level_key: key, enabled: true }));
const apply = (db: FakeDb, id: string) =>
  applyConvertedMemberDefaults(db as unknown as Parameters<typeof applyConvertedMemberDefaults>[0], id);

describe("converted member grants", () => {
  it("provisions the configured defaults once per member across concurrent runs and retries", async () => {
    const db = new FakeDb({ member_access_defaults: [
      ...defaults,
      { account_type: "jf_member", access_level_key: "jf_premium", enabled: false },
      { account_type: "other", access_level_key: "other_feature", enabled: true },
    ] }, { member_access: [["id"]] });
    await Promise.all([apply(db, "member-a"), apply(db, "member-a"), apply(db, "member-b")]);
    await apply(db, "member-a");
    for (const id of ["member-a", "member-b"]) {
      const grants = db.rows("member_access").filter((grant) => grant.member_id === id);
      expect(grants.map((grant) => grant.access_level_key).sort()).toEqual(defaults.map((grant) => grant.access_level_key).sort());
      expect(grants.every((grant) => grant.active && grant.source === "admin_grant")).toBe(true);
    }
  });

  it("preserves prior grants, including revoked and expired access", async () => {
    const prior = [
      { id: "revoked", member_id: "m", access_level_key: "community", active: false },
      { id: "expired", member_id: "m", access_level_key: "resource_library", active: true, expires_at: "2025-01-01" },
      { id: "purchased", member_id: "m", access_level_key: "jf_premium", active: true, source: "one_time" },
    ];
    const db = new FakeDb({ member_access: prior, member_access_defaults: defaults });
    await apply(db, "m");
    expect(db.rows("member_access").slice(0, prior.length)).toEqual(prior);
    expect(db.rows("member_access")).toHaveLength(7);
  });

  it("does not grant anything when access history cannot be checked", async () => {
    const db = new FakeDb({ member_access_defaults: defaults });
    const realFrom = db.from.bind(db);
    vi.spyOn(db, "from").mockImplementation((table) => {
      if (table !== "member_access") return realFrom(table);
      return { select: () => ({ eq: async () => ({ error: { message: "read failed" } }) }) } as unknown as ReturnType<FakeDb["from"]>;
    });
    await expect(apply(db, "m")).rejects.toThrow("read failed");
    expect(db.rows("member_access")).toHaveLength(0);
  });
});
