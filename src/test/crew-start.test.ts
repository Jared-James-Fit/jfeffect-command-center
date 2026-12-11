import { describe, expect, it, vi, beforeEach } from "vitest";
import { startMemberCrew } from "@/lib/crew-start.server";
import { OWNER_PERSONAL, OWNER_STAFF } from "@/lib/linked-owner";

const compat = vi.hoisted(() => ({ createLinkedCrew: vi.fn(), readLinkedCrewReceipt: vi.fn() }));
vi.mock("@/lib/crew-start-compat.server", () => compat);
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
const requestId = "d03aac88-0cbf-43f4-8f8a-57d12c10cb82";
const users = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
const input = { requestId, name: null, userIds: users };
const receipt = { group_id: requestId, invited: users };
const thread = { group_id: requestId, status: "joined", invited: 3, joined: 1 };
const missing = { data: null, error: { code: "PGRST202", message: "Could not find public.crew_create_once in schema cache" } };
const denied = { data: null, error: { code: "42501", message: "Group chats here are for members" } };

function session(userId: string, ...results: unknown[]) {
  const rpc = vi.fn(async () => results.shift());
  return { rpc, start: () => startMemberCrew({ userId, supabase: { rpc } as any }, input) };
}

beforeEach(() => { vi.resetAllMocks(); compat.readLinkedCrewReceipt.mockResolvedValue(null); });

describe("creating a private Crew group", () => {
  it("opens the member's own confirmed thread when the transaction is installed", async () => {
    const { start, rpc } = session(users[0], { data: receipt, error: null }, { data: [thread] });
    expect(await start()).toMatchObject({ group_id: requestId, thread });
    expect(rpc).toHaveBeenNthCalledWith(1, "crew_create_once", { _name: null, _invite: users.slice(1), _request_id: requestId });
    expect(compat.createLinkedCrew).not.toHaveBeenCalled();
  });
  it("preserves ordinary member creation on the current database", async () => {
    const { start, rpc } = session(crypto.randomUUID(), missing, { data: receipt }, { data: [thread] });
    expect((await start()).invited).toHaveLength(3);
    expect(rpc).toHaveBeenNthCalledWith(2, "crew_create", { _name: null, _invite: users });
    expect(compat.createLinkedCrew).not.toHaveBeenCalled();
  });
  it("recovers only the linked personal login's exact public-badge rejection", async () => {
    compat.createLinkedCrew.mockResolvedValue(receipt);
    const { start } = session(OWNER_PERSONAL, missing, denied, { data: [thread] });
    expect((await start()).thread).toEqual(thread);
    expect(compat.createLinkedCrew).toHaveBeenCalledOnce();
  });
  it("reopens an already completed request without retrying the creation RPC", async () => {
    compat.readLinkedCrewReceipt.mockResolvedValue({ ...receipt, invited: [], repeated: true });
    const { start, rpc } = session(OWNER_PERSONAL, missing, { data: [thread] });
    expect(await start()).toMatchObject({ invited: [], repeated: true, thread });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(compat.createLinkedCrew).not.toHaveBeenCalled();
  });
  it("preserves real staff and unrelated authorization denials", async () => {
    await expect(session(OWNER_STAFF, missing, denied).start()).rejects.toThrow("for members");
    await expect(session(OWNER_PERSONAL, { error: { code: "42501", message: "Access denied" } }).start()).rejects.toThrow("Access denied");
    expect(compat.createLinkedCrew).not.toHaveBeenCalled();
  });
});
