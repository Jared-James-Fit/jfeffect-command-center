import { beforeEach, describe, expect, it, vi } from "vitest";
import { createReferral } from "@/lib/membership-referrals.server";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  email: vi.fn(),
  sms: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: mocks.from, rpc: mocks.rpc },
}));
vi.mock("@/lib/transactional-email.server", () => ({ sendTemplateEmail: mocks.email }));
vi.mock("@/lib/sms-gateway.server", () => ({ sendSms: mocks.sms }));

const details = {
  firstName: "Alex",
  contact: "alex@example.org",
  channel: "email",
  requested: true,
} as const;
const rows = new Map<string, any>();
let staff: boolean;
let consent: boolean;
let suppressed: boolean;

function table(name: string) {
  let result: any;
  switch (name) {
    case "profiles":
      result = { data: { full_name: "Jamie Example" } };
      break;
    case "user_roles":
      result = { data: staff ? [{ role: "coach" }] : [] };
      break;
    case "legal_acceptances":
      result = { data: consent ? [{ id: "agreement" }] : [] };
      break;
    case "sms_log":
      result = { data: suppressed ? [{ id: "prior-opt-out" }] : [] };
      break;
    default:
      result = { data: [] };
  }
  let patch: any;
  const query: any = {
    select: () => query,
    is: () => query,
    not: () => query,
    in: () => query,
    gte: () => query,
    limit: () => query,
    maybeSingle: () => query,
    eq(key: string, value: string) {
      if (patch && key === "key") Object.assign(rows.get(value), patch);
      return query;
    },
    update(value: unknown) {
      patch = value;
      return query;
    },
    insert(row: any) {
      if (rows.has(row.key)) return Promise.resolve({ error: { code: "23505" } });
      rows.set(row.key, row);
      return Promise.resolve({ error: null });
    },
    then(resolve: (value: unknown) => void) {
      resolve(result);
    },
  };
  return query;
}
describe("direct membership invitations", () => {
  beforeEach(() => {
    rows.clear();
    staff = true;
    consent = false;
    suppressed = false;
    vi.clearAllMocks();
    mocks.from.mockImplementation(table);
    mocks.rpc.mockResolvedValue({ data: true });
    mocks.sms.mockResolvedValue({ status: "sent" });
    mocks.email.mockResolvedValue({ sent: true });
  });
  it("allows a coach, writes the contact and basis first, and queues one email for concurrent retries", async () => {
    const outcomes = await Promise.all([
      createReferral("coach", details),
      createReferral("coach", details),
    ]);
    expect(outcomes.map((o) => o.state).sort()).toEqual(["duplicate", "queued"]);
    expect(mocks.email).toHaveBeenCalledTimes(1);
    expect([...rows.values()][0].metadata).toMatchObject({
      contact: details.contact,
      userId: "coach",
      status: "queued",
      relationship: "team",
    });
    expect(mocks.email.mock.calls[0][1].requireUnsubscribeLink).toBe(true);
  });
  it("keeps a failed provider response unconfirmed and never resends on another member's retry", async () => {
    mocks.email.mockRejectedValue(new Error("timeout"));
    expect((await createReferral("one", details)).state).toBe("unconfirmed");
    expect((await createReferral("two", details)).state).toBe("duplicate");
    expect(mocks.email).toHaveBeenCalledTimes(1);
  });
  it("checks a documented relationship for non-staff and honours SMS opt-outs", async () => {
    staff = false;
    await expect(createReferral("member", details)).rejects.toThrow("Share your invite link");
    expect(rows.size).toBe(0);
    consent = true;
    suppressed = true;
    expect(
      (await createReferral("member", { ...details, channel: "sms", contact: "+12045550142" }))
        .state,
    ).toBe("unsent");
    expect(mocks.sms).not.toHaveBeenCalled();
  });
  it("sends one text when eligible and never sends when the limiter is down", async () => {
    const sms = { ...details, channel: "sms", contact: "+12045550142" } as const;
    mocks.rpc.mockResolvedValueOnce({ error: "offline" });
    await expect(createReferral("coach", sms)).rejects.toThrow("unavailable");
    expect(rows.size).toBe(0);
    expect((await createReferral("coach", sms)).state).toBe("sent");
    expect(mocks.sms.mock.calls[0][1]).toMatchObject({
      to: sms.contact,
      category: "automation",
      maxAttempts: 1,
    });
    expect(mocks.sms.mock.calls[0][1].body).toContain("Reply STOP");
  });
});
