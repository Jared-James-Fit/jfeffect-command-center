import { beforeEach, describe, expect, it, vi } from "vitest";

const { from, rpc, authAdmin } = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(),
  authAdmin: { getUserById: vi.fn(), createUser: vi.fn(), updateUserById: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from, rpc, auth: { admin: authAdmin } },
}));
vi.mock("@/lib/team-profile-photo.server", () => ({ applyPreparedTeamPhoto: vi.fn(async () => {}) }));
import { endTeamTest, retireTeamTestIdentity, startTeamTest } from "@/lib/account-onboarding.server";

const adminId = "b9e26529-474f-4127-b3b6-e51364d22756";
const ref = { kind: "staff" as const, id: "41b05f5b-798c-4ee0-9ad4-152126fa47ab" };
const password = "Example42!fixture";
const ownRoles = vi.fn();
const ctx = { supabase: { rpc, from: ownRoles }, userId: adminId } as never;

function query(data: unknown) {
  const result = Promise.resolve({ data, error: null });
  const chain = Object.assign(result, {
    eq: vi.fn(), is: vi.fn(), select: vi.fn(), update: vi.fn(), delete: vi.fn(),
    maybeSingle: () => result,
  });
  for (const method of [chain.eq, chain.is, chain.select, chain.update, chain.delete]) {
    method.mockReturnValue(chain);
  }
  return chain;
}

beforeEach(() => {
  vi.resetAllMocks();
  ownRoles.mockReturnValue(query({ role: "admin" }));
});

describe("team test identities", () => {
  it("requires the real caller's admin role before accessing a draft or Auth", async () => {
    rpc.mockResolvedValue({ data: false });
    await expect(startTeamTest(ctx, ref, password)).rejects.toThrow("administrator");
    expect(rpc).toHaveBeenCalledWith("has_role", { _user_id: adminId, _role: "admin" });
    expect(from).not.toHaveBeenCalled();
    expect(authAdmin.createUser).not.toHaveBeenCalled();
  });

  it("rejects a view-only admin simulation", async () => {
    rpc.mockResolvedValue({ data: true });
    ownRoles.mockReturnValue(query(null));
    await expect(startTeamTest(ctx, ref, password)).rejects.toThrow("Admin required");
    expect(authAdmin.createUser).not.toHaveBeenCalled();
  });

  it("refuses to provision a password on a profile with an existing login", async () => {
    rpc.mockResolvedValue({ data: true });
    from.mockReturnValue(query({ status: "redeemed", redeemed_user_id: "real-login" }));
    await expect(startTeamTest(ctx, ref, password)).rejects.toThrow("available for testing");
    expect(authAdmin.createUser).not.toHaveBeenCalled();
    expect(authAdmin.updateUserById).not.toHaveBeenCalled();
  });

  it("creates an isolated staff credential and binds it through normal activation", async () => {
    const row = { id: ref.id, role: "finance", status: "draft", email: null, phone: null, onboarding: {} };
    let testId = "";
    let testEmail = "";
    authAdmin.createUser.mockImplementation(async ({ id, email }) => {
      testId = id;
      testEmail = email;
      return { data: { user: { id } }, error: null };
    });
    rpc.mockImplementation(async (name: string) => ({ data: name === "has_role", error: null }));
    from.mockReturnValueOnce(query(row)).mockReturnValueOnce(query({ id: ref.id }))
      .mockImplementationOnce(() => query({ ...row, email: testEmail, redeemed_user_id: testId,
        onboarding: { activatedAt: new Date().toISOString() } })).mockReturnValueOnce(query(null));
    await expect(startTeamTest(ctx, ref, password)).resolves.toMatchObject({ email: expect.stringMatching(/@staff\.jfeffect\.invalid$/) });
    expect(authAdmin.createUser).toHaveBeenCalledWith(expect.objectContaining({
      email: testEmail, password, app_metadata: expect.objectContaining({
        account_kind: "staff", prepared_account: ref.id, test_recipient_email: null,
      }),
    }));
    expect(rpc).toHaveBeenCalledWith("activate_prepared_account", {
      _kind: "staff", _id: ref.id, _user: testId, _invite: expect.any(String),
    });
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(password);
    expect(authAdmin.updateUserById).not.toHaveBeenCalled();
  });

  it("rejects an old finish action and refuses to retire another identity", async () => {
    rpc.mockResolvedValue({ data: true });
    from.mockReturnValue(query({ onboarding: { testLogin: { userId: "newer-test" } } }));
    await expect(endTeamTest(ctx, ref, false, "older-test")).rejects.toThrow("test changed");
    authAdmin.getUserById.mockResolvedValue({ data: { user: { app_metadata: {
      account_kind: "staff", prepared_account: ref.id, test_account: "another-profile", test_kind: "staff",
    } } } });
    await expect(retireTeamTestIdentity(ref, "real-staff")).rejects.toThrow("does not belong");
    expect(authAdmin.updateUserById).not.toHaveBeenCalled();
  });
});
