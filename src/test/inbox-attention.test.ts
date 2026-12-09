import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { badgeCount, countsTowardBadge, BADGE_FRESH_DAYS, BADGE_FRESH_DAYS_PERSONAL, type AttentionChat } from "@/lib/inbox-attention";
import { audienceOf, categoriesFor } from "@/lib/push/notification-categories";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
const { messagesBadge } = await import("@/hooks/use-admin-nav-badges");

const NOW = Date.parse("2026-12-09T12:00:00Z");
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const chat = (p: Partial<AttentionChat> = {}): AttentionChat => ({ kind: "client", unread: true, lastInboundAt: ago(1), ...p });

describe("what deserves the Messages badge", () => {
  it("a recent new client message counts", () => {
    expect(countsTowardBadge(chat(), { now: NOW })).toBe(true);
  });
  it("an old unread chat stays a blue dot but leaves the badge", () => {
    expect(countsTowardBadge(chat({ lastInboundAt: ago(BADGE_FRESH_DAYS + 1) }), { now: NOW })).toBe(false);
    expect(countsTowardBadge(chat({ lastInboundAt: ago(BADGE_FRESH_DAYS - 1) }), { now: NOW })).toBe(true);
  });
  it("personal 1:1s matter for less time than a client's chat", () => {
    expect(countsTowardBadge(chat({ kind: "direct", lastInboundAt: ago(BADGE_FRESH_DAYS_PERSONAL + 1) }), { now: NOW })).toBe(false);
  });
  it("group chats, muted, deleted, archived and Done chats never count", () => {
    for (const p of [{ kind: "group" as const }, { muted: true }, { hidden: true }, { archived: true }, { done: true }, { unread: false }]) {
      expect(countsTowardBadge(chat(p), { now: NOW }), JSON.stringify(p)).toBe(false);
    }
  });
  it("a missing date never hides a message", () => {
    expect(countsTowardBadge(chat({ lastInboundAt: null }), { now: NOW })).toBe(true);
  });
  it("counts each chat once", () => {
    expect(badgeCount([{ key: "a", chat: chat() }, { key: "a", chat: chat() }, { key: "b", chat: chat() }], { now: NOW })).toBe(2);
  });
});

describe("messagesBadge applies it to the inbox", () => {
  const rows = [
    { client_id: "fresh", unread: true, archived: false, last_inbound_at: ago(1) },
    { client_id: "stale", unread: true, archived: false, last_inbound_at: ago(30) },
    { client_id: "muted", unread: true, archived: false, last_inbound_at: ago(1) },
    { client_id: "done", unread: true, archived: false, last_inbound_at: ago(1), workflow_status: "done" },
  ];
  const prefs = new Map([["client:muted", { thread_key: "client:muted", muted: true, hidden_at: null, pinned_at: null, unread_at: null }]]) as any;
  it("36 unread chats no longer means 36 on the badge", () => {
    expect(messagesBadge(rows, [], 0, prefs, { now: NOW })).toBe(1);
  });
  it("groups stay off the badge unless asked for", () => {
    expect(messagesBadge([], [], 5, new Map(), { now: NOW })).toBe(0);
    expect(messagesBadge([], [], 5, new Map(), { now: NOW, includeGroups: true })).toBe(5);
  });
  it("a human-handled Support chat with a recent message counts, a closed one doesn't", () => {
    expect(messagesBadge([], [
      { id: "s1", unread_for_team: 2, status: "open", last_member_message_at: ago(1) },
      { id: "s2", unread_for_team: 2, status: "closed", last_member_message_at: ago(1) },
    ], 0, new Map(), { now: NOW })).toBe(1);
  });
});

describe("mark all read", () => {
  it("only moves my own read marker: no client Seen receipt, no workflow change", () => {
    const sql = readFileSync("supabase/migrations/20271211090000_staff_mark_all_read.sql", "utf8");
    expect(sql).toContain("conversation_staff_reads");
    expect(sql).not.toContain("read_by_admin_at =");
    expect(sql).not.toContain("workflow_status =");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.staff_mark_all_read() FROM PUBLIC, anon");
  });
  it("is in the inbox's ⋯ menu", () => {
    const page = readFileSync("src/route-pages/_authenticated/admin/messages.tsx", "utf8");
    expect(page).toContain("Mark all as read");
    expect(page).toContain("markAllCoachChatsRead");
  });
});

describe("each account sees its own notification settings", () => {
  it("roles map to audiences", () => {
    expect(audienceOf("admin")).toBe("admin");
    expect(audienceOf("coach")).toBe("coach");
    expect(audienceOf("client")).toBe("client");
    expect(audienceOf(null)).toBe("client");
  });
  const keys = (a: any) => categoriesFor(a).map((c) => c.key);
  it("applications are the admin's alone; recaps and wins are the client's", () => {
    expect(keys("admin")).toContain("coaching_apps");
    expect(keys("coach")).not.toContain("coaching_apps");
    expect(keys("client")).not.toContain("coaching_apps");
    expect(keys("client")).toContain("wins");
    expect(keys("coach")).not.toContain("wins");
    expect(keys("admin")).not.toContain("wins");
  });
  it("staff wording is about their clients, never 'your coach'", () => {
    for (const a of ["admin", "coach"]) for (const c of categoriesFor(a as any)) expect(`${c.label} ${c.help}`.toLowerCase()).not.toContain("your coach");
  });
});
