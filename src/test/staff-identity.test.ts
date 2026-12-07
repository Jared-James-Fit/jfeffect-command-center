import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { FakeDb } from "./helpers/fake-supabase";
import { identityTextPatch, staffIdentity } from "@/lib/staff-identity";
import { readStaffIdentity, writeStaffIdentity } from "@/lib/staff-identity.server";

const staff = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";

function fixture(role = "coach", mfa = true) {
  const db = new FakeDb({
    user_roles: [{ user_id: staff, role }],
    profiles: [
      { id: staff, full_name: "Original Coach", phone: null, avatar_url: null, email: "coach@example.test" },
      { id: other, full_name: "Other Coach", phone: null, avatar_url: null, email: "other@example.test" },
    ],
    coaches: [
      { id: "own-coach", user_id: staff, status: "Active", archived: false, full_name: "Original Coach", phone: null, profile_picture_url: null },
      { id: "other-coach", user_id: other, status: "Active", archived: false, full_name: "Other Coach", phone: null, profile_picture_url: null },
    ],
  });
  vi.spyOn(db, "rpc").mockResolvedValue({ data: mfa, error: null } as any);
  return { db, ctx: { userId: staff, supabase: db } as any };
}

describe("staff profile identity", () => {
  it("the first changed name is a real patch, not a baseline", () => {
    expect(identityTextPatch({ name: "Old", phone: "" }, { name: "  New Name  ", phone: "" })).toEqual({ name: "New Name" });
    expect(identityTextPatch({ name: "New Name", phone: "" }, { name: "New Name", phone: "" })).toEqual({});
  });

  it("normalizes a changed number without touching the display name", () => {
    expect(identityTextPatch({ name: "Coach", phone: "" }, { name: "Coach", phone: "204 555 0123" })).toEqual({ phone: "+12045550123" });
    expect(() => identityTextPatch({ name: "Coach", phone: "" }, { name: "Coach", phone: "123" })).toThrow();
  });

  it("prefers the login identity and detects divergent coaching records", () => {
    expect(staffIdentity(staff, { full_name: "Updated", phone: null, avatar_url: null },
      { id: "own-coach", full_name: "Stale", phone: null, profile_picture_url: null }, "")).toMatchObject({ name: "Updated", coachId: "own-coach", needsSync: true });
  });

  it("writes and verifies the linked coach and the exact login on the first save", async () => {
    const { db, ctx } = fixture();
    const result = await writeStaffIdentity(ctx, staff, { name: "Updated Coach" });
    expect(result).toMatchObject({ name: "Updated Coach", needsSync: false });
    expect(db.rows("profiles").find(r => r.id === staff)?.full_name).toBe("Updated Coach");
    expect(db.rows("coaches").find(r => r.user_id === staff)?.full_name).toBe("Updated Coach");
    expect(db.rows("profiles").find(r => r.id === other)?.full_name).toBe("Other Coach");
    expect((await readStaffIdentity(ctx)).name).toBe("Updated Coach");
  });

  it("does not claim success on a failed second write; retry reconciles", async () => {
    const { db, ctx } = fixture();
    const original = db.from.bind(db);
    const spy = vi.spyOn(db, "from").mockImplementation(table => {
      const q = original(table);
      if (table === "profiles") vi.spyOn(q, "update").mockImplementation(() => { throw new Error("Profile write failed"); });
      return q;
    });
    await expect(writeStaffIdentity(ctx, undefined, { name: "New" })).rejects.toThrow("Profile write failed");
    expect(db.rows("profiles")[0].full_name).toBe("Original Coach");
    spy.mockRestore();
    expect(await writeStaffIdentity(ctx, undefined, { name: "New" })).toMatchObject({ name: "New", needsSync: false });
  });

  it("refuses other team accounts, ordinary clients and unverified staff", async () => {
    const { ctx } = fixture();
    await expect(writeStaffIdentity(ctx, other, { name: "No" })).rejects.toThrow("Only an administrator");
    await expect(writeStaffIdentity(fixture("client").ctx, undefined, { name: "No" })).rejects.toThrow("Confirm your staff");
    await expect(writeStaffIdentity(fixture("coach", false).ctx, undefined, { name: "No" })).rejects.toThrow("Confirm your staff");
  });

  it("syncs and removes photos only for the matching account", async () => {
    const { db, ctx } = fixture();
    const path = staff + "/avatar-123.jpg";
    await expect(writeStaffIdentity(ctx, undefined, { avatar: other + "/avatar-123.jpg" })).rejects.toThrow("Choose a photo");
    expect(await writeStaffIdentity(ctx, undefined, { avatar: path })).toMatchObject({ avatar: path });
    expect(db.rows("coaches")[0].profile_picture_url).toBe(path);
    expect(await writeStaffIdentity(ctx, undefined, { avatar: null })).toMatchObject({ avatar: null });
    expect(db.rows("coaches")[0].profile_picture_url).toBeNull();
  });

  it("shares a visible Save action and immediate identity cache refresh", () => {
    const editor = readFileSync("src/components/account-profile-settings.tsx", "utf8");
    expect(editor).toContain("Save changes");
    expect(editor).toContain("Saved and synced");
    expect(editor).toContain("window.setTimeout(() => void persist(), 650)");
    expect(editor).toContain("refreshStaffIdentity(qc, saved)");
    expect(editor).toContain("if (inflight.current");
    expect(readFileSync("src/route-pages/_authenticated/admin/staff.tsx", "utf8")).toContain("targetUserId={m.user_id}");
  });
});
