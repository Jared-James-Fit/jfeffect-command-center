import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

/**
 * The workspace Google Calendar is reached through the owner's own Google
 * sign-in once they've made one (a refresh token on their connection row),
 * and through Lovable's connector until then (a row marked connected but with
 * no token is not a sign-in). Neither: not connected.
 */

let db: FakeDb;
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return db;
  },
}));

import {
  GATEWAY_BASE,
  GOOGLE_API_BASE,
  calendarAccess,
  resetCalendarAccessCache,
  workspaceCalendarConfigured,
} from "@/lib/google-cal.server";

const OWNER = "00000000-0000-4000-8000-000000000001";
const COACH = "00000000-0000-4000-8000-0000000000bb";
const FULL = "https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/calendar.events openid";
const env = { ...process.env };
let tokenCalls: string[] = [];

function seed(connections: Record<string, any>[], extra: Record<string, any[]> = {}) {
  db = new FakeDb({
    business_owners: [{ user_id: "u-owner" }],
    coaches: [
      { id: OWNER, user_id: "u-owner" },
      { id: COACH, user_id: "u-coach" },
    ],
    user_roles: [{ user_id: "u-owner", role: "admin" }],
    google_calendar_connections: connections,
    ...extra,
  });
}

/** Today's production row: marked connected, a calendar picked, no token. */
const tokenless = { coach_id: OWNER, user_id: "u-owner", status: "connected", selected_calendar_id: "jf@group", access_token: null, refresh_token: null };
const signedIn = (x: Record<string, any> = {}) => ({
  ...tokenless,
  access_token: "owner-at",
  refresh_token: "owner-rt",
  token_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  scopes: FULL,
  ...x,
});

beforeEach(() => {
  resetCalendarAccessCache();
  tokenCalls = [];
  process.env.LOVABLE_API_KEY = "lov-key";
  process.env.GOOGLE_CALENDAR_API_KEY = "cal-key";
  process.env.GOOGLE_OAUTH_CLIENT_ID = "1-abc.apps.googleusercontent.com";
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "secret";
  vi.stubGlobal("fetch", async (url: string, init: any = {}) => {
    if (String(url) === "https://oauth2.googleapis.com/token") {
      tokenCalls.push(String(init.body));
      return new Response(JSON.stringify({ access_token: "refreshed-at", expires_in: 3600 }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
});
afterEach(() => {
  process.env = { ...env };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("calendarAccess", () => {
  it("uses the connector while the owner's row has no token (today's state)", async () => {
    seed([tokenless]);
    const a = await calendarAccess(OWNER);
    expect(a?.via).toBe("connector");
    expect(a?.base).toBe(GATEWAY_BASE);
    expect(a?.calendarId).toBe("jf@group");
    expect(a?.headers({ "Content-Type": "application/json" })).toEqual({
      Authorization: "Bearer lov-key",
      "X-Connection-Api-Key": "cal-key",
      "Content-Type": "application/json",
    });
    expect(await workspaceCalendarConfigured()).toBe(true);
  });

  it("uses the owner's own Google sign-in once there's a token, connector or not", async () => {
    seed([signedIn()]);
    const a = await calendarAccess(null);
    expect(a?.via).toBe("oauth");
    expect(a?.base).toBe(GOOGLE_API_BASE);
    expect(a?.calendarId).toBe("primary");
    expect(a?.accountCoachId).toBe(OWNER);
    expect(a?.headers()).toEqual({ Authorization: "Bearer owner-at" });
    expect(tokenCalls).toHaveLength(0);

    delete process.env.LOVABLE_API_KEY;
    delete process.env.GOOGLE_CALENDAR_API_KEY;
    resetCalendarAccessCache();
    expect((await calendarAccess(OWNER))?.via).toBe("oauth");
    expect((await calendarAccess(OWNER))?.calendarId).toBe("jf@group");
    expect(await workspaceCalendarConfigured()).toBe(true);
  });

  it("refreshes an expired token and keeps the new one on the row", async () => {
    seed([signedIn({ access_token: "old", token_expires_at: new Date(Date.now() - 60_000).toISOString() })]);
    const a = await calendarAccess();
    expect(a?.via).toBe("oauth");
    expect(a?.headers()).toEqual({ Authorization: "Bearer refreshed-at" });
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0]).toContain("refresh_token=owner-rt");
    const row = db.rows("google_calendar_connections")[0];
    expect(row.access_token).toBe("refreshed-at");
    expect(Date.parse(row.token_expires_at)).toBeGreaterThan(Date.now() + 3_000_000);
  });

  it("falls back to the connector when the token won't refresh, and says so on the row", async () => {
    seed([signedIn({ token_expires_at: new Date(Date.now() - 60_000).toISOString() })]);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));
    expect((await calendarAccess())?.via).toBe("connector");
    expect(db.rows("google_calendar_connections")[0].last_error).toMatch(/invalid_grant/);
  });

  it("never uses another coach's own Google as the workspace", async () => {
    seed([tokenless, signedIn({ coach_id: COACH, user_id: "u-coach", access_token: "coach-at" })]);
    expect((await calendarAccess())?.via).toBe("connector");
  });

  it("a sign-in without the full calendar scope doesn't stand in for the workspace", async () => {
    seed([signedIn({ scopes: "https://www.googleapis.com/auth/calendar.events openid" })]);
    expect((await calendarAccess())?.via).toBe("connector");
  });

  it("with no owner on file, an admin's sign-in is the workspace", async () => {
    seed([signedIn({ coach_id: COACH, user_id: "u-coach", access_token: "coach-at" })], {
      business_owners: [],
      user_roles: [{ user_id: "u-coach", role: "admin" }],
    });
    const a = await calendarAccess();
    expect(a?.via).toBe("oauth");
    expect(a?.accountCoachId).toBe(COACH);
  });

  it("is null when there's neither a token nor the connector", async () => {
    seed([tokenless]);
    delete process.env.LOVABLE_API_KEY;
    delete process.env.GOOGLE_CALENDAR_API_KEY;
    expect(await calendarAccess(OWNER)).toBeNull();
    expect(await workspaceCalendarConfigured()).toBe(false);
  });
});
