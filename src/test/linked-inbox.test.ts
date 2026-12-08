import { describe, expect, it } from "vitest";
import { OWNER_PERSONAL, OWNER_STAFF, isLinkedWorkUpload, linkedMessengerPeer, linkedStaffFor, linkedWorkClientIds, assertScopedWorkChat } from "@/lib/linked-inbox.server";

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
  it("accepts a different verified pair for member messages, never for owner-only tools", async () => {
    const personal = "11111111-1111-1111-1111-111111111111";
    const staff = "22222222-2222-2222-2222-222222222222";
    await expect(linkedMessengerPeer(ctx(personal, staff))).resolves.toBe(staff);
    await expect(linkedMessengerPeer(ctx(staff, personal))).resolves.toBe(personal);
    await expect(linkedMessengerPeer(ctx(personal, personal))).rejects.toThrow();
    await expect(linkedStaffFor(ctx(personal, staff))).rejects.toThrow();
  });
  it("fails closed for work outside the linked coach's authorized roster", async () => {
    const staff = "22222222-2222-2222-2222-222222222222";
    const personal = "11111111-1111-1111-1111-111111111111";
    const own = "33333333-3333-3333-3333-333333333333";
    const db = { rpc: async () => ({ data: [own], error: null }) };
    await expect(linkedWorkClientIds(db, staff, personal)).resolves.toEqual([own]);
    await expect(assertScopedWorkChat(db, "44444444-4444-4444-4444-444444444444", staff, personal)).rejects.toThrow("Not allowed");
    await expect(linkedWorkClientIds({ rpc: async () => ({ data: null, error: "unavailable" }) }, staff, personal)).rejects.toThrow();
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
