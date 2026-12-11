import { hasCoachChat } from "@/lib/coach-chat-access";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  mergeByRecency, sortSupportChats, supportChat, supportInFilter, supportMatches, supportNewChats, supportPreview,
  supportLineFor, supportRowFor, supportSeenLine, wantsSupportChat, type SupportMsg,
  type SupportThreadRow,
} from "@/lib/member-support";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
const { messagesBadge } = await import("@/hooks/use-admin-nav-badges");
const { APP_EVENTS } = await import("@/lib/push/app-events.server");

const read = (p: string) => readFileSync(p, "utf8");
const row = (o: Partial<SupportThreadRow>): SupportThreadRow => ({
  thread_id: "t1", member_id: "m1", client_id: "c1", user_id: "u1", name: "Fionna", email: "f@x.com", avatar: null,
  service_tier: "self_serve", status: "open", unread_count: 0, last_body: "hi", last_sender_role: "member",
  last_at: "2026-11-14T10:00:00Z", ticket_number: 1000, ...o,
});

describe("a member's Support chat is a row in the coach's 1:1 Chats", () => {
  it("reads like a chat row: their last message, or yours after You:", () => {
    expect(supportChat(row({ last_body: "  App  froze\nagain " })).preview).toBe("App froze again");
    expect(supportChat(row({ last_body: "Fixed it", last_sender_role: "team" })).preview).toBe("You: Fixed it");
    expect(supportPreview(null, "member")).toBe("");
    expect(supportChat(row({ name: "  ", email: "only@x.com" })).name).toBe("only@x.com");
  });

  it("lives in the Support workspace, never mixed into the Inbox, Archived or a form filter", () => {
    const open = supportChat(row({}));
    const done = supportChat(row({ status: "closed" }));
    for (const f of ["Inbox", "Archived", "Weekly", "Nutrition", "To Review", "Overdue", "Pain", "Media", "Sessions"]) {
      expect(supportInFilter(open, f)).toBe(false);
      expect(supportInFilter(done, f)).toBe(false);
    }
    expect(supportChat(row({ last_body: "Try Account", last_sender_role: "cleo" })).preview).toBe("Cleo: Try Account");
  });

  it("is found by name or email", () => {
    const c = supportChat(row({}));
    expect(supportMatches(c, "fio")).toBe(true);
    expect(supportMatches(c, "F@X")).toBe(true);
    expect(supportMatches(c, "marc")).toBe(false);
    expect(supportMatches(c, "")).toBe(true);
  });

  it("one inbox, newest first: support rows land between coach chats by time", () => {
    const chats = [{ id: "a", at: "2026-11-14T12:00:00Z" }, { id: "b", at: "2026-11-14T08:00:00Z" }];
    const support = sortSupportChats([
      supportChat(row({ thread_id: "s-old", last_at: "2026-11-13T09:00:00Z" })),
      supportChat(row({ thread_id: "s-new", last_at: "2026-11-14 10:00:00.123456+00" })),
    ]);
    const merged = mergeByRecency(chats, (c) => c.at, support, (s) => s.at);
    expect(merged.map((m) => (m.kind === "chat" ? m.item.id : m.item.threadId))).toEqual(["a", "s-new", "b", "s-old"]);
  });

  it("a new message from a member counts on the Messages badge and the Inbox chip, once, never when Done", () => {
    expect(supportNewChats([supportChat(row({ unread_count: 3 })), supportChat(row({ thread_id: "t2", unread_count: 0 }))])).toBe(1);
    expect(supportNewChats([supportChat(row({ unread_count: 2, status: "closed" }))])).toBe(0);
    expect(messagesBadge(
      [{ client_id: "a", unread: true, archived: false }],
      [{ id: "t1", unread_for_team: 2, status: "open" }, { id: "t2", unread_for_team: 0, status: "open" }, { id: "t3", unread_for_team: 1, status: "closed" }],
    )).toBe(2);
  });
});

describe("each side hears when the other writes", () => {
  it("a member's message pushes the team and opens their chat in Messages", () => {
    const e = APP_EVENTS.support_message;
    expect(e.to).toBe("staff");
    expect(e.category).toBe("messages");
    expect(e.title("Fionna Smith")).toBe("💬 Fionna Smith wrote to Support");
    expect(e.url("c1", "m1", "t1")).toBe("/admin/communication?tab=messages&support=t1");
    // content-free on the lockscreen
    expect(e.body("x")).not.toMatch(/froze|bug/i);
  });

  it("the team's reply pushes the person to the Support chat in their Messages", () => {
    const e = APP_EVENTS.support_reply;
    expect(e.to).toBe("client");
    expect(e.url("c1", "m1")).toBe("/portal/messages?chat=support");
    expect(e.body("Coach Jared")).toBe("Coach Jared replied to your message. Tap to read it.");
  });

  it("the server pushes after the message is saved, and a push can't fail the send", () => {
    const fns = read("src/lib/member-support.functions.ts");
    expect(fns).toContain('notifyAppEvent(p.admin, "support_message"');
    expect(fns).toContain('notifyAppEvent(admin, "support_reply"');
    expect(fns).toContain('console.warn("[support] push to team failed"');
  });

  it("opening Support never makes an empty chat (the old list filled with them)", () => {
    const fns = read("src/lib/member-support.functions.ts");
    const getMine = fns.slice(fns.indexOf("export const getMySupportThread"), fns.indexOf("export const sendSupportMessage"));
    expect(getMine).not.toContain(".insert(");
    const sql = read("supabase/migrations/20270320090000_member_support_in_messages.sql");
    // a thread shows only with a message in it, and only to an admin or the member's coach
    expect(sql).toContain("JOIN LATERAL (");
    expect(sql).toContain("WHERE is_admin OR public.is_assigned_coach_for_member(t.member_id)");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.staff_support_threads() FROM PUBLIC, anon;");
  });
});

describe("coach conversations survive plan changes", () => {
  it("retains prior messages or conversation state for self-serve accounts, without creating new coach chats", () => {
    const member = { id: "c1", service_tier: "self_serve" };
    const empty = new Map<string, unknown>();
    const history = new Map<string, unknown>([["c1", {}]]);
    expect(hasCoachChat(member, empty, empty)).toBe(false);
    expect(hasCoachChat(member, history, empty)).toBe(true);
    expect(hasCoachChat(member, empty, history)).toBe(true);
    expect(hasCoachChat({ ...member, service_tier: "coaching" }, empty, empty)).toBe(true);
    expect(hasCoachChat({ ...member, id: "other" }, history, history)).toBe(false);
  });
});

describe("Messages wiring", () => {
  const page = read("src/route-pages/_authenticated/admin/messages.tsx");
  const comm = read("src/routes/_authenticated/admin/communication.tsx");

  it("a member without coach history opens their personal chat, with Support separate", () => {
    expect(page).toContain("hasCoachChat(c, lastByClient, stateMap) &&");
    expect(page).toContain("clients.filter((c) => !otherCoachChats.has(c.id) && hasInboxCoachChat(c))");
    // an admin's inbox holds their own clients and those with no active coach
    expect(page).toContain('useOtherCoachChats(user?.id, role === "admin" && !coachPov)');
    expect(page).toContain("const selectedIsMember = !!selected && !hasInboxCoachChat(selected);");
    expect(page).toContain('const supportOpen = !!supportId;');
    expect(page).toContain('<DirectChatView key={openDirect.group_id}');
    expect(page).toContain('staffClientId={selected.id}');
    expect(page).toContain("<MemberSupportPane");
    expect(page).toContain('rpc("staff_support_threads")');
  });

  it("a push or an old Support-tab ticket link opens the chat in 1:1 Chats", () => {
    expect(comm).toContain('if (support) return { tab: "messages", support };');
    expect(comm).toContain("const ticket = /^t:(.+)$/.exec(sub ?? \"\")?.[1];");
    expect(comm).toContain('{ value: "support", label: "App alerts" }');
  });

  it("the Messages tab counts Support replies they haven't read", () => {
    const hook = read("src/hooks/use-client-nav-badges.ts");
    expect(hook).toContain("supportReplies: data.supportUnread ?? 0");
  });

  it("a coach previewing a member reads their chat and can't send as them", () => {
    const support = read("src/components/support/support-conversation.tsx");
    expect(support).toContain("fetchMine({ data: { pov: target.pov } })");
    expect(support).not.toContain("getMemberSupport");
    expect(support).toContain("toast(PREVIEW_ONLY_MESSAGE)");
    expect(support).toContain("if (previewing || !thread?.id");
  });
});

describe("JF Effect Support in everyone's Messages", () => {
  const m = (o: Partial<SupportMsg>): SupportMsg => ({ id: "x", sender_role: "member", body: "Hi", created_at: "2026-11-25T10:00:00Z", ...o });

  it("the row says what was said last, and a reply they haven't read lights it", () => {
    expect(supportRowFor([], 0)).toEqual({ preview: "Questions about the app or your account", at: null, unread: false });
    expect(supportRowFor([m({ body: "App  froze" })], 0)).toMatchObject({ preview: "You: App froze", unread: false });
    expect(supportRowFor([m({}), m({ id: "y", sender_role: "team", body: "Fixed", read_at: null })], 0)).toMatchObject({ preview: "Fixed", unread: true });
    expect(supportRowFor([m({}), m({ id: "y", sender_role: "team", body: "Fixed", read_at: "2026-11-25T11:00:00Z" })], 0).unread).toBe(false);
    expect(supportRowFor([m({})], 2).unread).toBe(true);
  });

  it("Seen sits under their own last message once the team read it, never under a reply or a pending one", () => {
    expect(supportSeenLine([m({ read_at: "t" })])?.id).toBe("x");
    expect(supportSeenLine([m({ read_at: null })])).toBeNull();
    expect(supportSeenLine([m({ read_at: "t" }), m({ id: "y", sender_role: "team" })])).toBeNull();
    expect(supportSeenLine([m({ read_at: "t", pending: true })])).toBeNull();
  });

  it("a link with ?chat=support opens it, and a client's row says it isn't their coaching chat", () => {
    expect(wantsSupportChat("?chat=support")).toBe(true);
    expect(wantsSupportChat("?tab=groups")).toBe(false);
    expect(wantsSupportChat(null)).toBe(false);
    expect(supportLineFor("coaching")).toBe("Client · JF Effect Support");
    expect(supportLineFor("self_serve")).toBe("JF member · Support");
    expect(supportChat(row({ service_tier: "coaching" })).line).toBe("Client · JF Effect Support");
  });

  it("members have Messages (with Support pinned) and coaching clients get Support beside their coach", () => {
    const page = read("src/routes/_authenticated/portal/messages.tsx");
    expect(page).toContain("const hasCoachChat = !isSelfServe || !!coachLast;");
    expect(page).toContain("hasCoachChat ? [pinned, supportPin] : [supportPin]");
    expect(page).toContain("tierLoading || coachChatLoading ? []");
    const sql = read("supabase/migrations/20270527106000_support_conversation_for_everyone.sql");
    expect(sql).toContain("CHECK (member_id IS NOT NULL OR client_id IS NOT NULL)");
    expect(sql).toContain("USING (thread_id IN (SELECT public.support_own_thread_ids()))");
  });
});

describe("Support workspace", () => {
  it("is a row in the Coaching workspace that opens every support chat and can message anyone", () => {
    const fs = require("node:fs") as typeof import("node:fs");
    const page = fs.readFileSync("src/route-pages/_authenticated/admin/messages.tsx", "utf8");
    const ws = fs.readFileSync("src/components/support/support-workspace.tsx", "utf8");
    expect(page).toContain("<SupportInboxRow rows={supportRows} />");
    expect(ws).toContain("MemberSupportPane");
    expect(ws).toContain("data-support-new");
    expect(ws).toContain("SUPPORT_QUEUE_FILTERS");
  });
});
