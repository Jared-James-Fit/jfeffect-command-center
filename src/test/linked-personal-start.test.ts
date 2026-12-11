import { describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";
import { OWNER_PERSONAL, OWNER_STAFF } from "@/lib/linked-owner";
import { startPersonalRequest } from "@/lib/linked-personal-start.server";

const peer = "0b547249-95a1-4ceb-8255-42ca30de6ed5";
const groupId = "a06da8e1-ce73-4087-85b8-15136be76033";
const row = {
  id: groupId, kind: "direct", direct_key: [OWNER_PERSONAL, peer].sort().join(":"),
  direct_status: "request", requested_by: OWNER_PERSONAL, created_by: OWNER_PERSONAL,
};
const success = (data: any) => ({ data, error: null });
const denied = (message: string, code = "P0001") => ({ data: null, error: { message, code } });

function fixture() {
  const db = new FakeDb({}, { group_messages: [["id"]] });
  const options = {
    link: true, regular: denied("Message clients from your inbox") as any,
    actualStaff: false, peerEligible: true, coachRecipient: false, canView: true,
    hidden: false, verdict: "ok", paused: false, denyInsert: false, follows: false,
  };
  const member = {
    rpc: vi.fn(async (name, args) => {
      switch (name) {
        case "linked_messaging_preference_peer": return success(options.link ? OWNER_STAFF : null);
        case "chat_direct_start": return options.regular;
        case "chat_community_ok": return success(args._uid === OWNER_PERSONAL || options.peerEligible);
        case "can_view_community": return success(options.canView);
        case "crew_text_verdict": return success({ verdict: options.verdict });
        default: throw new Error(name);
      }
    }),
    from: vi.fn((name) => {
      if (name === "chat_groups" && options.hidden) return new FakeDb().from(name);
      const query = db.from(name);
      if (name === "group_messages" && options.denyInsert) {
        vi.spyOn(query, "insert").mockImplementation(() => ({
          select: () => ({ single: async () => denied("row-level policy", "42501") }),
        }) as any);
      }
      return query;
    }),
  };
  const service = {
    rpc: vi.fn(async (name) => {
      switch (name) {
        case "community_is_staff": return success(options.actualStaff);
        case "community_author": return success({ user_id: peer, is_coach: options.coachRecipient });
        case "community_follows_user": return success(options.follows);
        case "crew_assert_can_post": return options.paused ? denied("Posting paused") : success(null);
        case "chat_direct_open":
          if (!db.rows("chat_groups").length) db.rows("chat_groups").push({ ...row });
          return success([row]);
        default: throw new Error(name);
      }
    }),
    from: vi.fn((name) => {
      if (name !== "chat_groups") throw new Error("Privileged access outside pair lookup");
      return db.from(name);
    }),
  };
  const send = (body = "Hello", user = OWNER_PERSONAL, target = peer) =>
    startPersonalRequest({ supabase: member, userId: user }, service, target, body);
  const opens = () => service.rpc.mock.calls.filter(([name]) => name === "chat_direct_open").length;
  return { db, member, options, send, opens, service };
}

describe("linked athlete first message", () => {
  it("sends and reads through the member's session, reuses an exact retry, and keeps a conflicting draft unsent", async () => {
    const { db, send, opens, member } = fixture();
    expect(await send()).toEqual({ group_id: groupId, message_id: groupId, status: "request" });
    expect(await send()).toMatchObject({ repeated: true, message_id: groupId });
    expect(await send("Different draft")).toEqual({ existing: true, group_id: groupId });
    expect(opens()).toBe(1);
    expect(member.from).toHaveBeenCalledWith("group_messages");
    expect(db.rows("group_messages")).toEqual([expect.objectContaining({
      sender_id: OWNER_PERSONAL, sender_role: "member", attachments: [], body: "Hello",
    })]);
  });

  it("allows one first message across concurrent devices", async () => {
    const { db, send } = fixture();
    const outcomes = await Promise.all([send("One"), send("Two")]);
    expect(db.rows("group_messages")).toHaveLength(1);
    expect(outcomes).toEqual(expect.arrayContaining([
      { group_id: groupId, message_id: groupId, status: "request" }, { existing: true, group_id: groupId },
    ]));
  });

  it("retries a failed RLS insert into the same empty pair", async () => {
    const { db, options, send, opens } = fixture();
    options.denyInsert = true;
    await expect(send()).rejects.toThrow("row-level policy");
    expect(db.rows("group_messages")).toHaveLength(0);
    options.denyInsert = false;
    await expect(send()).resolves.toMatchObject({ message_id: groupId });
    expect(opens()).toBe(1);
  });

  it("leaves a prior block, close, or historical thread alone", async () => {
    const { db, options, send, opens } = fixture();
    db.rows("chat_user_blocks").push({ user_id: OWNER_PERSONAL, blocked_user_id: peer });
    await expect(send()).rejects.toThrow("Unblock");
    db.rows("chat_user_blocks").length = 0;
    db.rows("chat_groups").push(row);
    options.hidden = true;
    await expect(send()).rejects.toThrow("unavailable");
    options.hidden = false;
    db.rows("group_messages").push({ id: "prior", group_id: groupId, sender_id: peer, body: "Prior message" });
    await expect(send()).resolves.toEqual({ existing: true, group_id: groupId });
    expect(opens()).toBe(0);
    expect(db.rows("group_messages")).toHaveLength(1);
  });

  it("reserves the opener for the verified personal login and the exact legacy error", async () => {
    const { options, send, opens } = fixture();
    await expect(send("Draft", OWNER_STAFF)).rejects.toThrow("Not allowed");
    options.link = false;
    await expect(send()).rejects.toThrow("Not allowed");
    options.link = true;
    await expect(send("Draft", OWNER_PERSONAL, OWNER_STAFF)).rejects.toThrow("Pick someone");
    options.regular = denied("Message clients from your inbox", "42501");
    await expect(send()).rejects.toThrow("Message clients");
    options.regular = denied("request_daily_limit");
    await expect(send()).rejects.toThrow("request_daily_limit");
    options.regular = success({ group_id: groupId, status: "request", message_id: "ordinary" });
    await expect(send()).resolves.toMatchObject({ message_id: "ordinary" });
    expect(opens()).toBe(0);
  });

  it.each([
    ["actualStaff", true, "Not allowed"], ["canView", false, "Not allowed"],
    ["coachRecipient", true, "coach chat"], ["peerEligible", false, "can't get messages"],
    ["verdict", "block", "community rules"], ["paused", true, "Posting paused"],
  ] as const)("rejects %s before reserving a new chat", async (key, value, message) => {
    const { options, send, opens } = fixture();
    Object.assign(options, { [key]: value });
    await expect(send()).rejects.toThrow(message);
    expect(opens()).toBe(0);
  });
});
