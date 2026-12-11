import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

const pushSpy = vi.fn(async () => ({ sent: 1, removed: 0, skipped: null }));
vi.mock("@/lib/push/push.server", () => ({ sendWebPushToUser: pushSpy }));

import { SMS_ENABLED, sendSms, prepareSmsText, requireSent, smsResultMessage, twilioFetch } from "@/lib/sms-gateway.server";
import {
  budgetLevel,
  bulkCostLine,
  fitOneSegment,
  kindForCategory,
  normalizePhone,
  redactSecrets,
  smartEncode,
  smsSegments,
} from "@/lib/sms-policy";

type Claim = Record<string, unknown> | null;

function fakeAdmin(claim: Claim, opts: { claimError?: string } = {}) {
  const rpcs: Array<[string, any]> = [];
  const updates: Array<{ table: string; patch: any; eq: [string, any][] }> = [];
  const admin = {
    rpc: async (name: string, args: any) => {
      rpcs.push([name, args]);
      if (name === "sms_claim") return opts.claimError ? { data: null, error: { message: opts.claimError } } : { data: claim, error: null };
      return { data: null, error: null };
    },
    from: (table: string) => {
      const eq: [string, any][] = [];
      const b: any = {
        select: () => b,
        eq: (k: string, v: any) => { eq.push([k, v]); return b; },
        update: (patch: any) => { const u = { table, patch, eq }; updates.push(u); return b; },
        then: (res: any) => Promise.resolve({ data: table === "user_roles" ? [{ user_id: "admin-1" }] : [], error: null }).then(res),
      };
      return b;
    },
  };
  return { admin, rpcs, updates };
}

let fetchSpy: ReturnType<typeof vi.fn>;
const TEST_SID = "AC" + "0".repeat(32);
beforeEach(() => {
  process.env.TWILIO_ACCOUNT_SID = TEST_SID;
  process.env.TWILIO_AUTH_TOKEN = "test-token";
  fetchSpy = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({ sid: "SM1" }) }));
  vi.stubGlobal("fetch", fetchSpy);
  pushSpy.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
});

const SEND = { decision: "send", id: "log-1", from: "+18145550100", crossed: null };

describe("texts are switched off (Dec 2026)", () => {
  it("every text comes back sms_disabled, before the database or Twilio", async () => {
    expect(SMS_ENABLED).toBe(false);
    for (const category of ["session", "reminder", "manual", "bulk", "automation", "payment", "staff_alert", "test"] as const) {
      const { admin, rpcs } = fakeAdmin(SEND);
      const r = await sendSms(admin, { category, to: "2045551234", body: "hi", key: `k-${category}` });
      expect(r, category).toMatchObject({ status: "skipped", reason: "sms_disabled" });
      expect(rpcs, category).toEqual([]);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(() => requireSent({ status: "skipped", reason: "sms_disabled", segments: 1 })).toThrow("Texts are switched off");
  });

  it("security texts (two-step codes) go only through the account's own Twilio", async () => {
    // Without the account's own Twilio on the server, nothing is texted.
    delete process.env.TWILIO_ACCOUNT_SID;
    let t = fakeAdmin(SEND);
    expect(await sendSms(t.admin, { category: "security", to: "2045551234", body: "123456 is your code" })).toMatchObject({
      status: "skipped",
      reason: "sms_disabled",
    });
    expect(t.rpcs).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();

    // With it, the database still decides (sms_claim) and Twilio is called directly.
    process.env.TWILIO_ACCOUNT_SID = TEST_SID;
    t = fakeAdmin(SEND);
    const r = await sendSms(t.admin, { category: "security", to: "2045551234", body: "123456 is your code" });
    expect(r).toMatchObject({ status: "sent", sid: "SM1" });
    expect(t.rpcs.map(([n]) => n)).toEqual(["sms_claim", "sms_finish"]);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${TEST_SID}/Messages.json`);
    expect(init.headers.Authorization).toBe(`Basic ${btoa(`${TEST_SID}:test-token`)}`);

    const gateway = readFileSync("src/lib/sms-gateway.server.ts", "utf8");
    expect(gateway).toContain('const SENT_WHILE_DISABLED: readonly SmsCategory[] = ["security"];');
    expect(gateway).not.toContain("connector-gateway.lovable.dev");
    expect(gateway).not.toContain("LOVABLE_API_KEY");
    // Recovery, setup and invitation links stay on email; only two-step codes text.
    for (const f of [
      "src/lib/account-recovery.functions.ts",
      "src/lib/account-onboarding.server.ts",
      "src/lib/staff-invites.server.ts",
    ]) expect(readFileSync(f, "utf8"), f).not.toContain("sendSms");
  });

  it("says why texts are off, and a pasted value with quotes or spaces still counts", async () => {
    const { twilioConfigured, twilioProblem } = await import("@/lib/sms-gateway.server");
    // A slash or other URL character can't be an Account SID: not set, and Twilio is never called.
    process.env.TWILIO_ACCOUNT_SID = "AC/../x";
    expect(twilioConfigured()).toBe(false);
    expect(twilioProblem()).toContain("TWILIO_ACCOUNT_SID has characters");
    expect(await twilioFetch("/Messages.json", { form: { To: "+12045551234", Body: "hi" } })).toMatchObject({ ok: false, status: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();

    delete process.env.TWILIO_AUTH_TOKEN;
    process.env.TWILIO_ACCOUNT_SID = TEST_SID;
    expect(twilioProblem()).toBe("TWILIO_AUTH_TOKEN isn't set on the server.");
    delete process.env.TWILIO_ACCOUNT_SID;
    expect(twilioProblem()).toBe("TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN aren't set on the server.");

    // Pasted with quotes and a newline: still the account, and Twilio gets the clean values.
    process.env.TWILIO_ACCOUNT_SID = ` "${TEST_SID}"\n`;
    process.env.TWILIO_AUTH_TOKEN = "test-token\n";
    expect(twilioProblem()).toBeNull();
    await twilioFetch("/Messages.json", { form: { To: "+12045551234", Body: "hi" } });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${TEST_SID}/Messages.json`);
    expect(init.headers.Authorization).toBe(`Basic ${btoa(`${TEST_SID}:test-token`)}`);
  });

  it("an admin's Two-step card shows why texts are off", () => {
    expect(readFileSync("src/lib/two-step.server.ts", "utf8")).toContain('textsOff: roles.includes("admin") ? await textsOffReason() : null');
    expect(readFileSync("src/components/two-step/two-step-card.tsx", "utf8")).toContain("data-two-step-texts-off");
  });

  it("requireSent turns a stopped text into a readable error for the coach", () => {
    expect(() => requireSent({ status: "skipped", reason: "budget", segments: 1 })).toThrow("Monthly budget reached");
    expect(smsResultMessage({ status: "skipped", reason: "opted_out", segments: 1 })).toBe("Opted out of texts");
  });
});

// How a text goes out once texts are switched on again (SMS_ENABLED).
describe.skipIf(!SMS_ENABLED)("sendSms: the one way a text goes out", () => {
  it("asks the database first, then sends exactly what it logged, SmartEncoded", async () => {
    const { admin, rpcs } = fakeAdmin(SEND);
    const r = await sendSms(admin, { category: "test", to: "(204) 555-1234", body: "It’s “today” — see you", key: "k1", clientId: "c1" });
    expect(r).toMatchObject({ status: "sent", sid: "SM1", id: "log-1", segments: 1 });
    const claim = rpcs.find(([n]) => n === "sms_claim")![1];
    expect(claim).toMatchObject({ _category: "test", _kind: "test", _to: "+12045551234", _key: "k1", _client_id: "c1", _segments: 1 });
    const form = new URLSearchParams(fetchSpy.mock.calls[0][1].body);
    expect(form.get("To")).toBe("+12045551234");
    expect(form.get("From")).toBe("+18145550100");
    expect(form.get("Body")).toBe(`It's "today" - see you`);
    expect(form.get("SmartEncoded")).toBe("true");
    expect(rpcs.find(([n]) => n === "sms_finish")![1]).toMatchObject({ _id: "log-1", _sid: "SM1", _error: null });
  });

  it("never calls Twilio when the database says no (budget, duplicate, cap, switch, opt-out)", async () => {
    for (const reason of ["budget", "duplicate", "client_daily_cap", "sms_disabled", "opted_out", "hard_cap"]) {
      const { admin } = fakeAdmin({ decision: "blocked", reason, id: "log-x" });
      const r = await sendSms(admin, { category: "test", to: "2045551234", body: "hi" });
      expect(r).toMatchObject({ status: "skipped", reason });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("fails closed: if the guard can't answer, nothing is sent", async () => {
    const { admin } = fakeAdmin(null, { claimError: "function sms_claim does not exist" });
    const r = await sendSms(admin, { category: "test", to: "2045551234", body: "hi" });
    expect(r.status).toBe("failed");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("records a Twilio refusal (not billed) and marks a STOPped person opted out", async () => {
    fetchSpy.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ code: 21610, message: "Attempt to send to unsubscribed recipient" }) });
    const { admin, rpcs, updates } = fakeAdmin(SEND);
    const r = await sendSms(admin, { category: "test", to: "2045551234", body: "hi", clientId: "c1" });
    expect(r).toMatchObject({ status: "failed", code: 21610 });
    expect(rpcs.find(([n]) => n === "sms_finish")![1]).toMatchObject({ _id: "log-1", _sid: null, _error_code: 21610 });
    expect(updates).toContainEqual(expect.objectContaining({ table: "clients", patch: { sms_opt_out: true } }));
  });

  it("a network error is a failed send, never thrown at the caller", async () => {
    fetchSpy.mockRejectedValueOnce(new Error("socket hang up"));
    const { admin } = fakeAdmin(SEND);
    const r = await sendSms(admin, { category: "test", to: "2045551234", body: "hi" });
    expect(r).toMatchObject({ status: "failed", error: "socket hang up" });
  });

  it("security texts keep sign-in links out of the log", async () => {
    const { admin, rpcs } = fakeAdmin(SEND);
    await sendSms(admin, { category: "security", to: "2045551234", body: "Tap to set up: https://jfeffect.com/setup?invite=abc.def" });
    const logged = rpcs.find(([n]) => n === "sms_claim")![1]._body;
    expect(logged).not.toContain("abc.def");
    expect(logged).toContain("[link]");
    // ...while the person still gets the real link.
    expect(new URLSearchParams(fetchSpy.mock.calls[0][1].body).get("Body")).toContain("invite=abc.def");
  });

  it("tells every admin once when a send crosses 80% / 100% of the budget", async () => {
    const { admin } = fakeAdmin({ ...SEND, crossed: 80 });
    await sendSms(admin, { category: "test", to: "2045551234", body: "hi" });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect((pushSpy.mock.calls[0] as any[])[3]).toMatchObject({ eventKey: expect.stringMatching(/^sms_budget:\d{4}-\d{2}:80$/) });
    pushSpy.mockClear();
    const { admin: a50 } = fakeAdmin({ ...SEND, crossed: 50 });
    await sendSms(a50, { category: "test", to: "2045551234", body: "hi" });
    expect(pushSpy).not.toHaveBeenCalled(); // 50% is a warning on the dashboard only
  });
});

describe("text shaping and money", () => {
  it("normalizes phones and refuses junk", () => {
    expect(normalizePhone("204-555-1234")).toBe("+12045551234");
    expect(normalizePhone("1 (204) 555-1234")).toBe("+12045551234");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
    expect(normalizePhone("12345")).toBeNull();
    expect(normalizePhone("")).toBeNull();
  });

  it("keeps texts in the cheap encoding", () => {
    expect(smartEncode("It’s “ok” — really…")).toBe(`It's "ok" - really...`);
    expect(smsSegments("a".repeat(160))).toBe(1);
    expect(smsSegments("a".repeat(161))).toBe(2);
    expect(smsSegments("💪" + "a".repeat(80))).toBeGreaterThan(1);
  });

  it("adds the slow-link heads-up only to app links", () => {
    expect(prepareSmsText("Open https://jfeffect.com/portal")).toContain("The link can take up to a minute to load.");
    expect(prepareSmsText("Join https://meet.google.com/abc")).not.toContain("minute to load");
    expect(prepareSmsText("Open https://jfeffect.com/portal", false)).not.toContain("minute to load");
  });

  it("redacts sign-in and reset links", () => {
    expect(redactSecrets("Reset: https://jfeffect.com/reset?rt=SECRET now")).toBe("Reset: [link] now");
    expect(redactSecrets("Calendar: jfeffect.com/portal/calendar")).toBe("Calendar: jfeffect.com/portal/calendar");
  });

  it("picks the friendliest wording that fits one segment", () => {
    const long = "x".repeat(170);
    expect(fitOneSegment([long, "short and sweet"])).toBe("short and sweet");
    expect(fitOneSegment([long, "y".repeat(165)])).toBe("y".repeat(165)); // nothing fits: the shortest
  });

  it("reads the budget the way the dashboard shows it", () => {
    expect(budgetLevel(2, 10).level).toBe("ok");
    expect(budgetLevel(5, 10).level).toBe("warn");
    expect(budgetLevel(8, 10).level).toBe("alert");
    expect(budgetLevel(10, 10).level).toBe("stopped");
    expect(budgetLevel(20, 10).level).toBe("hard_stop");
  });

  it("prices a bulk send before it goes", () => {
    expect(bulkCostLine(10, "Hi there", { price_per_segment_usd: 0.0161, usd_to_cad: 1.38 })).toBe("10 SMS segments billed, about $0.22 CAD.");
  });

  it("maps categories onto the log's kinds (the kind check allows each)", () => {
    const sql = readFileSync("supabase/migrations/20270316090000_sms_cost_guard.sql", "utf8");
    for (const c of ["security", "session", "manual", "test", "reminder", "payment", "automation", "staff_alert", "bulk"] as const) {
      expect(sql).toContain(`'${kindForCategory(c)}'`);
    }
  });
});

describe("database guard contract", () => {
  const sql = readFileSync("supabase/migrations/20270316090000_sms_cost_guard.sql", "utf8");

  it("serializes every claim and makes one key send once", () => {
    expect(sql).toContain("pg_advisory_xact_lock(hashtext('public.sms_claim'))");
    expect(sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS sms_log_idempotency_key_uniq");
    expect(sql).toMatch(/idempotency_key = CASE WHEN _sid IS NOT NULL THEN idempotency_key END/);
  });

  it("stops nonessential texts at the budget, everything but security at 2x, and caps security per number", () => {
    expect(sql).toContain("v_essential boolean := _category IN ('security', 'session', 'manual', 'test')");
    expect(sql).toMatch(/v_spent \+ v_cost > v_budget \* 2 THEN\s+v_reason := 'hard_cap'/);
    expect(sql).toMatch(/NOT v_essential AND v_spent \+ v_cost > v_budget THEN\s+v_reason := 'budget'/);
    expect(sql).toContain("v_reason := 'security_daily_cap'");
  });

  it("only the server can claim or finish a send; the dashboard is admin-only", () => {
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.sms_claim\([^)]*\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.sms_finish\([^)]*\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toContain("RAISE EXCEPTION 'Admin only'");
  });
});

describe("the SMS tick fits in the cron's 5 seconds", () => {
  it("stops starting Twilio look-ups at its deadline, and Twilio reads time out", async () => {
    const { pollSmsStatuses, TWILIO_READ_TIMEOUT_MS } = await import("@/lib/sms-status.server");
    const rows = [{ id: "a", twilio_sid: "SMa", status_checks: 0 }, { id: "b", twilio_sid: "SMb", status_checks: 0 }];
    const b: any = {
      update: () => b, eq: () => b, lt: () => b, not: () => b, gte: () => b, lte: () => b, or: () => b, order: () => b,
      select: () => b,
      limit: async () => ({ data: rows, error: null }),
      then: (res: any) => Promise.resolve({ data: [], error: null }).then(res),
    };
    const admin = { from: () => b };
    const past = await pollSmsStatuses(admin, 20, { deadline: Date.now() - 1 });
    expect(past.checked).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockResolvedValue({ ok: true, status: 200, json: async () => ({ status: "delivered", price: "-0.0079", price_unit: "USD", num_segments: "1" }) });
    const open = await pollSmsStatuses(admin, 20, { deadline: Date.now() + 60_000 });
    expect(open).toMatchObject({ checked: 2, updated: 2 });
    expect(fetchSpy.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(TWILIO_READ_TIMEOUT_MS).toBeLessThanOrEqual(2_500);
  });

  it("a send is never given a timeout (a timed-out send may have gone out)", async () => {
    // Asked straight (texts are off, so sendSms never gets this far): even a timeout given to a send is ignored.
    await twilioFetch("/Messages.json", { form: { To: "+12045551234", Body: "hi" }, timeoutMs: 5 });
    expect(fetchSpy.mock.calls[0][1].signal).toBeUndefined();
  });
});
