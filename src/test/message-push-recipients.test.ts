import { describe, it, expect, vi, beforeEach } from "vitest";

// A client's message pushes to their assigned coach only. Admins (and the
// owner's linked personal login) hear about it only when no coach with a
// login is assigned, so a coach's clients stop pinging the owner.

const sent: string[] = [];
vi.mock("@/lib/push/push.server", () => ({
  sendWebPushToUser: async (_db: any, uid: string) => { sent.push(uid); return { sent: 1, removed: 0, skipped: null }; },
}));
const linked = vi.fn(async () => "owner-personal");
vi.mock("@/lib/linked-inbox.server", () => ({ OWNER_STAFF: "owner-staff", linkedPushPeer: (...a: any[]) => linked(...(a as [])) }));

import { pushNewMessage } from "@/lib/push/message-push.server";

function fakeDb(opts: { assignedCoachId: string | null; coachUserId: string | null; coachStatus?: string }) {
  return {
    from: (table: string) => {
      const b: any = {
        select: () => b,
        eq: () => b,
        maybeSingle: async () => {
          if (table === "clients") return { data: { assigned_coach_id: opts.assignedCoachId, full_name: "Matt Johnson" } };
          if (table === "coaches") return { data: opts.coachUserId ? { id: "coach-row", user_id: opts.coachUserId, archived: false, status: opts.coachStatus ?? "Active" } : null };
          return { data: null };
        },
        then: (resolve: any) => {
          if (table === "user_roles") return resolve({ data: [{ user_id: "owner-staff" }] });
          if (table === "chat_thread_prefs") return resolve({ data: [], error: null });
          return resolve({ data: [] });
        },
      };
      return b;
    },
  };
}

const MSG = { id: "m1", client_id: "c1", sender_id: "client-user", sender_role: "client", is_internal_note: false, body: "hey", attachments: [] };

describe("pushNewMessage: client → staff recipients", () => {
  beforeEach(() => { sent.length = 0; linked.mockClear(); });

  it("tells only the assigned coach, not the admins or the owner's linked login", async () => {
    await pushNewMessage(fakeDb({ assignedCoachId: "coach-row", coachUserId: "jarrett-user" }), MSG);
    expect(sent).toEqual(["jarrett-user"]);
    expect(linked).not.toHaveBeenCalled();
  });

  it("falls back to the admins (and the linked login) when no coach is assigned", async () => {
    await pushNewMessage(fakeDb({ assignedCoachId: null, coachUserId: null }), MSG);
    expect(sent).toEqual(["owner-staff", "owner-personal"]);
  });

  it("falls back to the admins when the assigned coach has no login", async () => {
    await pushNewMessage(fakeDb({ assignedCoachId: "coach-row", coachUserId: null }), MSG);
    expect(sent).toEqual(["owner-staff", "owner-personal"]);
  });

  it("falls back to the admins when the assigned coach isn't active", async () => {
    await pushNewMessage(fakeDb({ assignedCoachId: "coach-row", coachUserId: "old-coach", coachStatus: "Archived" }), MSG);
    expect(sent).toEqual(["owner-staff", "owner-personal"]);
  });

  it("still tells the owner, and their linked login, about the owner's own clients", async () => {
    await pushNewMessage(fakeDb({ assignedCoachId: "owner-coach-row", coachUserId: "owner-staff" }), MSG);
    expect(sent).toEqual(["owner-staff", "owner-personal"]);
  });
});

import { isActiveCoach, otherActiveCoachIds, otherCoachesClientIds } from "@/lib/coach-chat-routing";

describe("coach-chat-routing: whose inbox a client's chat is in", () => {
  const coaches = [
    { id: "jared-coach", user_id: "jared", archived: false, status: "Active" },
    { id: "jarrett-coach", user_id: "jarrett", archived: false, status: "Active" },
    { id: "old-coach", user_id: null, archived: true, status: "Archived" },
    { id: "paused-coach", user_id: "paused", archived: false, status: "Inactive" },
  ];

  it("an active coach has a login, isn't archived and is Active", () => {
    expect(coaches.map(isActiveCoach)).toEqual([true, true, false, false]);
  });

  it("an admin's inbox leaves out only the other active coaches' clients", () => {
    expect(otherActiveCoachIds(coaches, "jared")).toEqual(["jarrett-coach"]);
    expect(otherActiveCoachIds(coaches, "jarrett")).toEqual(["jared-coach"]);
  });

  it("reads the other coaches' clients", async () => {
    const asked: any[] = [];
    const db = {
      from: (table: string) => {
        const b: any = {
          select: () => b,
          order: () => b,
          in: (_k: string, v: any) => { asked.push(v); return b; },
          range: async () => ({ data: table === "clients" ? [{ id: "matt" }] : [], error: null }),
          then: (resolve: any) => resolve({ data: coaches, error: null }),
        };
        return b;
      },
    };
    expect([...(await otherCoachesClientIds(db, "jared"))]).toEqual(["matt"]);
    expect(asked).toEqual([["jarrett-coach"]]);
  });
});
