import { describe, expect, it } from "vitest";
import {
  emailsForHook,
  handleSendEmailHook,
  hookSecretBytes,
  signStandardWebhook,
  verifyStandardWebhook,
  type AuthEmailStore,
} from "@/lib/auth-email.server";

const SECRET_B64 = btoa("0123456789abcdef0123456789abcdef");
const SECRET = `v1,whsec_${SECRET_B64}`;
const SUPA = "https://abcd.supabase.co";
const NOW = 1_800_000_000;

async function signed(body: unknown, opts: { ts?: number; id?: string; secret?: string } = {}) {
  const text = JSON.stringify(body);
  const id = opts.id ?? "msg_1";
  const ts = String(opts.ts ?? NOW);
  const sig = await signStandardWebhook(hookSecretBytes(opts.secret ?? SECRET)!, id, ts, text);
  return new Request("https://jfeffect.com/api/public/hooks/auth-email", {
    method: "POST",
    headers: { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,bogus ${sig}` },
    body: text,
  });
}

function memoryStore(failEnqueue = false) {
  const logs: Record<string, unknown>[] = [];
  const queued: Record<string, unknown>[] = [];
  const store: AuthEmailStore = {
    from: () => ({
      insert: async (row) => {
        logs.push(row);
        return { error: null };
      },
    }),
    rpc: async (_fn, args) => {
      if (failEnqueue) return { error: new Error("boom") };
      queued.push({ queue: args.queue_name, ...args.payload });
      return { error: null };
    },
  };
  return { store, logs, queued };
}

const recovery = {
  user: { id: "u1", email: "client@example.com" },
  email_data: {
    token: "123456",
    token_hash: "abc123hash",
    redirect_to: "https://jfeffect.com/",
    email_action_type: "recovery",
    site_url: "https://jfeffect.com",
  },
};

describe("Standard Webhooks signature", () => {
  it("accepts a valid signature among several, rejects tampering and stale timestamps", async () => {
    const req = await signed(recovery);
    const body = await req.clone().text();
    expect(await verifyStandardWebhook(SECRET, req.headers, body, NOW)).toBe("ok");
    expect(await verifyStandardWebhook(SECRET, req.headers, body + " ", NOW)).toBe("bad_signature");
    expect(await verifyStandardWebhook(SECRET, req.headers, body, NOW + 301)).toBe("stale");
    const other = `v1,whsec_${btoa("fedcba9876543210fedcba9876543210")}`;
    expect(await verifyStandardWebhook(other, req.headers, body, NOW)).toBe("bad_signature");
    expect(await verifyStandardWebhook(undefined, req.headers, body, NOW)).toBe("bad_secret");
    expect(await verifyStandardWebhook(SECRET, new Headers(), body, NOW)).toBe("missing_headers");
  });
});

describe("emailsForHook", () => {
  it("builds Supabase's verify link for single-recipient emails", () => {
    const out = emailsForHook(recovery, SUPA);
    expect(Array.isArray(out) && out.length).toBe(1);
    const [e] = out as Exclude<typeof out, { error: string }>;
    expect(e.to).toBe("client@example.com");
    const u = new URL(e.verifyUrl!);
    expect(u.origin + u.pathname).toBe(`${SUPA}/auth/v1/verify`);
    expect(u.searchParams.get("token")).toBe("abc123hash");
    expect(u.searchParams.get("type")).toBe("recovery");
    expect(u.searchParams.get("redirect_to")).toBe("https://jfeffect.com/");
  });

  it("secure email change: current address gets token_hash_new, new address gets token_hash", () => {
    const out = emailsForHook(
      {
        user: { email: "old@example.com", new_email: "new@example.com" },
        email_data: {
          email_action_type: "email_change",
          token: "111111",
          token_hash_new: "hash-for-current",
          token_new: "222222",
          token_hash: "hash-for-new",
        },
      },
      SUPA,
    ) as { to: string; token: string; verifyUrl: string }[];
    expect(out.map((e) => e.to)).toEqual(["old@example.com", "new@example.com"]);
    expect(new URL(out[0].verifyUrl).searchParams.get("token")).toBe("hash-for-current");
    expect(out[0].token).toBe("111111");
    expect(new URL(out[1].verifyUrl).searchParams.get("token")).toBe("hash-for-new");
    expect(out[1].token).toBe("222222");
  });

  it("email change without secure change: one email to the new address", () => {
    const out = emailsForHook(
      {
        user: { email: "old@example.com", new_email: "new@example.com" },
        email_data: { email_action_type: "email_change", token: "1", token_hash: "h" },
      },
      SUPA,
    ) as { to: string }[];
    expect(out.map((e) => e.to)).toEqual(["new@example.com"]);
  });

  it("reauthentication is code only", () => {
    const out = emailsForHook(
      {
        user: { email: "a@example.com" },
        email_data: { email_action_type: "reauthentication", token: "654321" },
      },
      SUPA,
    ) as { verifyUrl: string | null; token: string }[];
    expect(out[0].verifyUrl).toBeNull();
    expect(out[0].token).toBe("654321");
  });
});

describe("handleSendEmailHook", () => {
  it("queues a scanner-safe recovery email on auth_emails and answers 200 {}", async () => {
    const { store, logs, queued } = memoryStore();
    const res = await handleSendEmailHook(await signed(recovery), {
      secret: SECRET,
      supabaseUrl: SUPA,
      store: () => store,
      nowSeconds: NOW,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
    expect(queued).toHaveLength(1);
    const q = queued[0] as Record<string, string>;
    expect(q.queue).toBe("auth_emails");
    expect(q.to).toBe("client@example.com");
    expect(q.label).toBe("recovery");
    expect(q.subject).toBe("Reset Your JF Effect Password");
    expect(q.html).toContain(
      "https://jfeffect.com/reset-password?token_hash=abc123hash&amp;type=recovery",
    );
    expect(q.html).not.toContain("/auth/v1/verify");
    expect(logs[0]).toMatchObject({ status: "pending", template_name: "recovery" });
  });

  it("refuses unsigned or forged calls without touching the store", async () => {
    let touched = false;
    const store = () => {
      touched = true;
      return memoryStore().store;
    };
    const forged = await signed(recovery, {
      secret: `v1,whsec_${btoa("ffffffffffffffffffffffffffffffff")}`,
    });
    const res = await handleSendEmailHook(forged, {
      secret: SECRET,
      supabaseUrl: SUPA,
      store,
      nowSeconds: NOW,
    });
    expect(res.status).toBe(401);
    const res2 = await handleSendEmailHook(await signed(recovery), {
      secret: undefined,
      supabaseUrl: SUPA,
      store,
      nowSeconds: NOW,
    });
    expect(res2.status).toBe(500);
    expect(touched).toBe(false);
  });

  it("fails the auth action (non-200) when the email can't be queued", async () => {
    const { store, logs } = memoryStore(true);
    const res = await handleSendEmailHook(await signed(recovery), {
      secret: SECRET,
      supabaseUrl: SUPA,
      store: () => store,
      nowSeconds: NOW,
    });
    expect(res.status).toBe(500);
    expect((await res.json()).error.http_code).toBe(500);
    expect(logs.map((l) => l.status)).toEqual(["pending", "failed"]);
  });

  it("acknowledges security notices without sending, rejects unknown types", async () => {
    const { store, queued } = memoryStore();
    const notice = {
      user: { email: "a@example.com" },
      email_data: { email_action_type: "password_changed_notification" },
    };
    const r1 = await handleSendEmailHook(await signed(notice), {
      secret: SECRET,
      supabaseUrl: SUPA,
      store: () => store,
      nowSeconds: NOW,
    });
    expect(r1.status).toBe(200);
    const unknown = {
      user: { email: "a@example.com" },
      email_data: { email_action_type: "carrier_pigeon" },
    };
    const r2 = await handleSendEmailHook(await signed(unknown), {
      secret: SECRET,
      supabaseUrl: SUPA,
      store: () => store,
      nowSeconds: NOW,
    });
    expect(r2.status).toBe(400);
    expect(queued).toHaveLength(0);
  });

  it("secure email change queues two emails", async () => {
    const { store, queued } = memoryStore();
    const res = await handleSendEmailHook(
      await signed({
        user: { email: "old@example.com", new_email: "new@example.com" },
        email_data: {
          email_action_type: "email_change",
          token: "1",
          token_hash_new: "hc",
          token_new: "2",
          token_hash: "hn",
          redirect_to: "https://jfeffect.com/",
        },
      }),
      { secret: SECRET, supabaseUrl: SUPA, store: () => store, nowSeconds: NOW },
    );
    expect(res.status).toBe(200);
    expect(queued.map((q) => (q as { to: string }).to)).toEqual([
      "old@example.com",
      "new@example.com",
    ]);
    expect((queued[0] as { html: string }).html).toContain("old@example.com");
    expect((queued[0] as { html: string }).html).toContain("new@example.com");
  });
});
