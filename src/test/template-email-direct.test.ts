import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { sendTemplateEmail } from "@/lib/transactional-email.server";

/** A stand-in for the service-role client: records log rows and queue calls. */
function fakeDb() {
  const log: any[] = [];
  const rpc = vi.fn(async () => ({ error: null }));
  const db = {
    log,
    rpc,
    from(table: string) {
      const q: any = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () =>
          table === "email_unsubscribe_tokens" ? { data: { token: "tok", used_at: null } } : { data: null, error: null },
        insert: (row: any) => {
          if (table === "email_send_log") log.push(row);
          return {
            select: async () => ({ data: [row], error: null }),
            then: (r: any) => r({ error: null }),
          };
        },
        upsert: async () => ({ error: null }),
        delete: () => q,
      };
      return q;
    },
  };
  return db;
}

describe("sendTemplateEmail direct (sign-in codes)", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    process.env.RESEND_API_KEY = "re_test";
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    delete process.env.RESEND_API_KEY;
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("sends through Resend at once and never queues the code", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "r1" }), { status: 200 }));
    const db = fakeDb();
    const r = await sendTemplateEmail(db, {
      template: "two-step-code",
      to: "coach@example.com",
      data: { code: "123456" },
      idempotencyKey: "two_step:abc",
      sensitive: true,
      direct: true,
    });
    expect(r.sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers["Idempotency-Key"]).toBe("two_step:abc");
    expect(JSON.parse(init.body).to).toEqual(["coach@example.com"]);
    expect(db.rpc).not.toHaveBeenCalledWith("enqueue_email", expect.anything());
    expect(db.log.map((l) => l.status)).toEqual(["pending", "sent"]);
  });

  it("falls back to the queue when Resend refuses", async () => {
    fetchMock.mockResolvedValue(new Response("nope", { status: 500 }));
    const db = fakeDb();
    const r = await sendTemplateEmail(db, {
      template: "two-step-code",
      to: "coach@example.com",
      data: { code: "123456" },
      idempotencyKey: "two_step:def",
      sensitive: true,
      direct: true,
    });
    expect(r.sent).toBe(true);
    expect(db.rpc).toHaveBeenCalledWith("enqueue_email", expect.objectContaining({ queue_name: "transactional_emails" }));
  });

  it("queues as before without direct", async () => {
    const db = fakeDb();
    await sendTemplateEmail(db, { template: "two-step-code", to: "coach@example.com", data: { code: "1" } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.rpc).toHaveBeenCalledWith("enqueue_email", expect.anything());
  });

  it("both sign-in code paths send direct", () => {
    const src = readFileSync("src/lib/two-step.functions.ts", "utf8");
    expect(src.match(/template: "two-step-code",[\s\S]{0,200}?direct: true/g)?.length).toBe(2);
  });
});
