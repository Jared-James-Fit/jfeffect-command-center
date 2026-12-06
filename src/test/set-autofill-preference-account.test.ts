import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserById, updateUserById, requirePovTarget, header } = vi.hoisted(() => ({
  getUserById: vi.fn(), updateUserById: vi.fn(), requirePovTarget: vi.fn(), header: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ createServerFn: () => ({
  middleware() { return this; }, inputValidator() { return this; }, handler(fn: unknown) { return fn; },
}) }));
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeader: header }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/pov/pov-target", async () => ({ povTargetInput: (await import("zod")).z.any() }));
vi.mock("@/lib/pov/require-pov-target.server", () => ({ requirePovTarget }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { auth: { admin: { getUserById, updateUserById } } },
}));
import { getWorkoutSetAutofill, setWorkoutSetAutofill } from "@/lib/workouts/set-autofill.functions";

const invoke = (fn: unknown, data: object) =>
  (fn as (input: object) => Promise<unknown>)({ context: { userId: "signed-in" }, data });
beforeEach(() => { vi.resetAllMocks(); });

describe("workout logger account access", () => {
  it("looks up a linked preview only after access verification and returns only its boolean", async () => {
    header.mockReturnValue("preview-session");
    getUserById.mockResolvedValue({ data: { user: { user_metadata: { workout_set_autofill: false, full_name: "Private" } } } });
    const data = { ownerId: "signed-in", pov: { sessionId: "session", userId: "target", clientId: "client" } };
    requirePovTarget.mockRejectedValueOnce(Error("Denied"));
    await expect(invoke(getWorkoutSetAutofill, data)).rejects.toThrow("Denied");
    expect(getUserById).not.toHaveBeenCalled();
    requirePovTarget.mockResolvedValueOnce({ userId: "target" });
    await expect(invoke(getWorkoutSetAutofill, data)).resolves.toBe(false);
    expect(getUserById).toHaveBeenCalledExactlyOnceWith("target");
    await expect(invoke(getWorkoutSetAutofill, { ...data, pov: null })).rejects.toThrow();
  });

  it("saves only one metadata field on the caller and refuses queued writes after an account switch or during preview", async () => {
    await expect(invoke(setWorkoutSetAutofill, { ownerId: "previous", enabled: true })).rejects.toThrow();
    header.mockReturnValueOnce("preview");
    await expect(invoke(setWorkoutSetAutofill, { ownerId: "signed-in", enabled: true })).rejects.toThrow();
    expect(updateUserById).not.toHaveBeenCalled();
    updateUserById.mockResolvedValue({ data: { user: { user_metadata: { workout_set_autofill: true } } } });
    await invoke(setWorkoutSetAutofill, { ownerId: "signed-in", enabled: true });
    expect(updateUserById).toHaveBeenCalledExactlyOnceWith("signed-in", { user_metadata: { workout_set_autofill: true } });
  });
});
