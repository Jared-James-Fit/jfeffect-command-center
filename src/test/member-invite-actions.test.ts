import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  approveMemberApplication,
  getMemberActivationLink,
  reopenMemberApplication,
  resendMemberInvite,
  submitMembershipApplication,
} from "@/lib/membership-applications.functions";
import { FakeDb } from "./helpers/plan-fakes";

const { state, queue } = vi.hoisted(() => ({
  state: { db: null as unknown as FakeDb },
  queue: vi.fn(),
}));
vi.mock("@/lib/transactional-email.server", () => ({ sendTemplateEmail: queue }));
vi.mock("@/lib/pt-session-gcal.server", () => ({ appOrigin: () => "https://example.invalid" }));
vi.mock("@/lib/membership-activation.server", () => ({
  signActivation: () => "test-link",
  emailProof: () => "test-proof",
  ipHash: () => null,
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return state.db;
  },
}));
vi.mock("@/lib/permissions.server", () => ({ assertAdminView: vi.fn() }));
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeader: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const builder = {
      middleware: () => builder,
      inputValidator: () => builder,
      handler: (fn: unknown) => fn,
    };
    return builder;
  },
}));

const args = {
  context: { userId: "admin", supabase: { rpc: async () => ({ data: true }) } },
  data: { id: "application" },
};
const current = () => state.db.rows("membership_applications")[0];

beforeEach(() => {
  state.db = new FakeDb({
    membership_applications: [
      {
        id: "application",
        full_name: "Test Member",
        email: "member@example.invalid",
        status: "pending",
        activated_at: null,
        client_id: null,
        existing_account: false,
        decided_at: null,
        invite_count: 0,
        invite_sent_at: null,
      },
    ],
  });
  queue.mockReset().mockResolvedValue({ sent: true, messageId: "mock-queued" });
});

describe("member approval and invitations", () => {
  it("does not offer a membership link or email for a coach-created client", async () => {
    state.db
      .rows("clients")
      .push({
        id: "client",
        normalized_email: current().email,
        status: "New Client",
        user_id: null,
      });
    expect(await (approveMemberApplication as any)(args)).toEqual({
      kind: "coach_record",
      clientId: "client",
    });
    expect(current()).toMatchObject({ status: "approved", client_id: "client", invite_count: 0 });
    await expect((getMemberActivationLink as any)(args)).rejects.toThrow(/setup link/);
    await expect((resendMemberInvite as any)(args)).rejects.toThrow(/setup link/);
    expect(queue).not.toHaveBeenCalled();
  });

  it("remembers only the current decision's send time and retries the unqueued invite", async () => {
    expect(await (approveMemberApplication as any)(args)).toMatchObject({
      kind: "invited",
      emailed: true,
    });
    expect(current()).toMatchObject({
      status: "approved",
      invite_count: 1,
      invite_sent_at: expect.any(String),
    });
    await (reopenMemberApplication as any)(args);
    expect(current()).toMatchObject({ status: "pending", invite_count: 1, invite_sent_at: null });
    await expect((getMemberActivationLink as any)(args)).rejects.toThrow(/Approve them first/);
    queue.mockResolvedValueOnce({ sent: false, reason: "suppressed" });
    expect(await (approveMemberApplication as any)(args)).toMatchObject({
      kind: "invited",
      emailed: false,
    });
    expect(current()).toMatchObject({ status: "approved", invite_count: 1, invite_sent_at: null });
    await (resendMemberInvite as any)(args);
    expect(current()).toMatchObject({ invite_count: 2, invite_sent_at: expect.any(String) });
  });

  it("gives the same public direction for an unqueued invite and a client who needs coach setup", async () => {
    current().status = "approved";
    const data = {
      goal: "build_muscle",
      experience: "new",
      full_name: "Test Member",
      contact_method: "email",
      email: current().email,
      elapsed_ms: 5000,
      consent: true,
    };
    queue.mockResolvedValueOnce({ sent: false, reason: "failed" });
    const result = await (submitMembershipApplication as any)({ data });
    expect(result).toMatchObject({ status: "already_approved", emailed: false });
    state.db
      .rows("clients")
      .push({ id: "coached", normalized_email: data.email, status: "New Client", user_id: null });
    expect(await (submitMembershipApplication as any)({ data })).toEqual(result);
    expect(queue).toHaveBeenCalledTimes(1);
  });

  it("a late receipt cannot revive an invite cleared by reopening the application", async () => {
    queue.mockImplementationOnce(async () => {
      await (reopenMemberApplication as any)(args);
      return { sent: true, messageId: "late" };
    });
    await (approveMemberApplication as any)(args);
    expect(current()).toMatchObject({ status: "pending", invite_count: 0, invite_sent_at: null });
  });

  it("stops before queuing an email when the decision write fails", async () => {
    vi.spyOn(state.db, "violates").mockReturnValue("simulated failure");
    await expect((approveMemberApplication as any)(args)).rejects.toThrow("simulated failure");
    expect(current().status).toBe("pending");
    expect(queue).not.toHaveBeenCalled();
  });
});

it("a suppressed invitation can use the same key after delivery is enabled", async () => {
  const { sendTemplateEmail } = await vi.importActual<
    typeof import("@/lib/transactional-email.server")
  >("@/lib/transactional-email.server");
  const email = "test@example.invalid";
  const db = new FakeDb({
    suppressed_emails: [{ id: "suppression", email }],
    email_unsubscribe_tokens: [{ email, token: "test", used_at: null }],
  });
  const enqueue = vi.spyOn(db, "rpc").mockResolvedValue({ data: null, error: null } as any);
  const opts = {
    template: "membership-approved",
    to: email,
    idempotencyKey: "test-invite",
    data: { first_name: "Test", activate_url: "https://example.invalid/activate" },
  };
  expect(await sendTemplateEmail(db, opts)).toEqual({ sent: false, reason: "suppressed" });
  expect(db.rows("notification_dedupe")).toHaveLength(0);
  expect(enqueue).not.toHaveBeenCalled();
  db.t.suppressed_emails = [];
  expect(await sendTemplateEmail(db, opts)).toMatchObject({ sent: true });
  expect(enqueue).toHaveBeenCalledTimes(1);
  expect(db.rows("notification_dedupe")).toHaveLength(1);
});
