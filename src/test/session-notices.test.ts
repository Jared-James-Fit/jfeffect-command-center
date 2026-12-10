import { describe, expect, it, vi, beforeEach } from "vitest";
import { wallTimeToUtc } from "@/lib/schedule-time";

/*
 * Session texts became push + email in Dec 2026 (texts switched off): the
 * evening-before reminder and the last-minute change notice each go once per
 * event and recipient, by the key the text had, and never through Twilio.
 */

const push = vi.fn(async () => ({ sent: 1, removed: 0, skipped: null }));
const email = vi.fn(async () => ({ sent: true, messageId: "e1" }));
const sms = vi.fn();
vi.mock("@/lib/push/push.server", () => ({ sendWebPushToUser: push }));
vi.mock("@/lib/transactional-email.server", () => ({ sendTemplateEmail: email }));
vi.mock("@/lib/sms-gateway.server", () => ({ sendSms: sms }));

const TZ = "America/Winnipeg";
const START = wallTimeToUtc("2026-10-12", "11:00", TZ).toISOString();
const SESSION = {
  id: "s1", client_id: "c1", title: "Training", status: "Scheduled", reminders_enabled: true, visible_to_client: true,
  reminder_24h_sent_at: null, starts_at: START, session_date: "2026-10-12", timezone: TZ, time_set_at: "2026-10-01T00:00:00Z",
  location: "800 Vaughan Ave Unit 404, Selkirk",
};
const CLIENT = { id: "c1", user_id: "u1", email: "sam@example.com", first_name: "Sam", full_name: "Sam Lee" };

/** Just enough of the Supabase client for these two paths. */
function fakeDb(o: { prefs?: any; subs?: number } = {}) {
  const updates: any[] = [];
  const db = {
    from(table: string) {
      let op = "select";
      let patch: any = null;
      const b: any = {
        select: () => b, eq: () => b, is: () => b, gt: () => b, lt: () => b, in: () => b, order: () => b,
        update: (p: any) => { op = "update"; patch = p; updates.push({ table, patch: p }); return b; },
        limit: async () => ({ data: table === "pt_sessions" ? [SESSION] : [], error: null }),
        maybeSingle: async () => {
          if (table === "pt_sessions") return { data: SESSION };
          if (table === "clients") return { data: CLIENT };
          if (table === "push_notification_preferences") return { data: o.prefs ?? null };
          return { data: null };
        },
        then: (res: any) => {
          if (table === "clients") return Promise.resolve({ data: [CLIENT], error: null }).then(res);
          if (table === "pt_sessions" && op === "update" && patch?.reminder_24h_sent_at) return Promise.resolve({ data: [SESSION], error: null }).then(res);
          if (table === "push_subscriptions") return Promise.resolve({ count: o.subs ?? 0 }).then(res);
          return Promise.resolve({ data: [], error: null }).then(res);
        },
      };
      return b;
    },
  };
  return { db, updates };
}

beforeEach(() => {
  push.mockClear();
  email.mockClear();
  sms.mockClear();
});

describe("evening-before session reminder", () => {
  it("claims the session, then one push and one email by the text's old key; no text", async () => {
    const { runPtSessionReminders } = await import("@/lib/pt-session-reminders.server");
    const { db, updates } = fakeDb();
    const r = await runPtSessionReminders(db as any, new Date("2026-10-11T23:30:00Z")); // 6:30 PM the evening before
    expect(r).toMatchObject({ sent: 1, failed: 0 });
    expect(updates[0]).toMatchObject({ table: "pt_sessions", patch: { reminder_24h_sent_at: expect.any(String) } });
    const key = `session_reminder:s1:${START}`;
    expect(push).toHaveBeenCalledTimes(1);
    expect((push.mock.calls[0] as any[])[1]).toBe("u1");
    expect((push.mock.calls[0] as any[])[2]).toMatchObject({ title: "Training tomorrow at 11:00 AM", url: "/portal/calendar", tag: "rem:pt_session:s1" });
    expect((push.mock.calls[0] as any[])[3]).toMatchObject({ eventKey: key });
    expect(email).toHaveBeenCalledTimes(1);
    expect((email.mock.calls[0] as any[])[1]).toMatchObject({
      template: "client-notice",
      to: "sam@example.com",
      idempotencyKey: key,
      data: { first_name: "Sam", headline: "Reminder: Training tomorrow (Mon Oct 12) at 11:00 AM" },
    });
    expect(sms).not.toHaveBeenCalled();
  });

  it("honours a client who turned the day-before reminder off: email only", async () => {
    const { runPtSessionReminders } = await import("@/lib/pt-session-reminders.server");
    const { db } = fakeDb({ prefs: { session_reminders: { day: false } } });
    await runPtSessionReminders(db as any, new Date("2026-10-11T23:30:00Z"));
    expect(push).not.toHaveBeenCalled();
    expect(email).toHaveBeenCalledTimes(1);
  });
});

describe("last-minute change notice", () => {
  it("a session moved to tomorrow: one push and one email, keyed by session, kind and time", async () => {
    const { textSessionChange } = await import("@/lib/pt-session-reminders.server");
    const { db } = fakeDb({ subs: 0 });
    const r = await textSessionChange(db as any, "s1", "moved", new Date("2026-10-11T15:00:00Z"));
    expect(r).toEqual({ notified: true });
    const key = `session_change:s1:moved:${START}`;
    expect((push.mock.calls[0] as any[])[3]).toMatchObject({ eventKey: key });
    expect((push.mock.calls[0] as any[])[2]).toMatchObject({ title: "Session moved" });
    expect((email.mock.calls[0] as any[])[1]).toMatchObject({ idempotencyKey: key, data: { headline: "Your Training moved to Mon Oct 12 at 11:00 AM" } });
    expect(sms).not.toHaveBeenCalled();
  });

  it("nothing extra for a change a week out (the chat message is enough)", async () => {
    const { textSessionChange } = await import("@/lib/pt-session-reminders.server");
    const { db } = fakeDb({ subs: 0 });
    const r = await textSessionChange(db as any, "s1", "cancelled", new Date("2026-10-05T15:00:00Z"));
    expect(r).toEqual({ notified: false, reason: "not_last_minute" });
    expect(push).not.toHaveBeenCalled();
    expect(email).not.toHaveBeenCalled();
  });
});
