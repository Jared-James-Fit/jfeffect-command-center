import { describe, expect, it } from "vitest";
import { OWNER_PERSONAL, OWNER_STAFF, isLinkedWorkUpload, linkedMessengerPeer, linkedStaffFor } from "@/lib/linked-inbox.server";

const ctx = (userId: string, peer: unknown, error: unknown = null) => ({
  userId, supabase: { rpc: async () => ({ data: peer, error }) },
});

describe("linked owner messaging delegation", () => {
  it("lets the verified personal login act for the staff login", async () => {
    await expect(linkedStaffFor(ctx(OWNER_PERSONAL, OWNER_STAFF))).resolves.toBe(OWNER_STAFF);
  });
  it("refuses any other user, even if the rpc were to answer", async () => {
    await expect(linkedStaffFor(ctx("11111111-1111-1111-1111-111111111111", OWNER_STAFF))).rejects.toThrow();
    await expect(linkedStaffFor(ctx(OWNER_STAFF, OWNER_PERSONAL))).rejects.toThrow();
  });
  it("verifies the same account link in either direction for member conversations", async () => {
    await expect(linkedMessengerPeer(ctx(OWNER_PERSONAL, OWNER_STAFF))).resolves.toBe(OWNER_STAFF);
    await expect(linkedMessengerPeer(ctx(OWNER_STAFF, OWNER_PERSONAL))).resolves.toBe(OWNER_PERSONAL);
    await expect(linkedMessengerPeer(ctx(OWNER_STAFF, OWNER_STAFF))).rejects.toThrow();
  });
  it("limits delegated uploads to the signed-in member and the authorized conversation", () => {
    const client = "11111111-1111-1111-1111-111111111111";
    expect(isLinkedWorkUpload(`${client}/linked-${OWNER_PERSONAL}-video.mp4`, client, OWNER_PERSONAL)).toBe(true);
    expect(isLinkedWorkUpload(`${client}/linked-${OWNER_STAFF}-video.mp4`, client, OWNER_PERSONAL)).toBe(false);
    expect(isLinkedWorkUpload(`${client}/linked-${OWNER_PERSONAL}-../other.mp4`, client, OWNER_PERSONAL)).toBe(false);
  });
  it("fails closed when the link, MFA or account checks don't pass", async () => {
    await expect(linkedStaffFor(ctx(OWNER_PERSONAL, null))).rejects.toThrow();
    await expect(linkedStaffFor(ctx(OWNER_PERSONAL, OWNER_STAFF, { message: "x" }))).rejects.toThrow();
  });
});
