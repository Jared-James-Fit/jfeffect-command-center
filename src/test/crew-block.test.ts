import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { blockInviter } from "@/lib/crew-block.server";
import { OWNER_PERSONAL, OWNER_STAFF } from "@/lib/linked-owner";
import { FakeDb } from "./helpers/fake-supabase";

const group = "crew";
const recipient = "recipient";
const ok = (data: unknown) => ({ data, error: null });
const denied = { data: null, error: { message: "Chat not found" } };

function setup() {
  const rows = new FakeDb({
    chat_group_members: [{ group_id: group, user_id: recipient, status: "invited", invited_by: OWNER_PERSONAL }],
    community_profiles: [{ user_id: OWNER_STAFF, same_person_as: OWNER_PERSONAL }],
  });
  const state = { staff: false, coach: false, badge: true, eligible: true, kind: "crew", status: "invited", fail: false };
  const viewer = {
    from: (table: string) => rows.from(table),
    rpc: vi.fn(async (name: string) => {
      if (name === "chat_kind") return ok(state.kind);
      if (name === "chat_crew_status") return ok(state.status);
      if (name === "is_coach_or_admin") return ok(state.coach);
      if (name === "chat_community_ok") return ok(state.eligible);
      if (name === "crew_respond") return state.status === "invited" ? ok({ ok: true }) : denied;
      throw new Error(name);
    }),
  };
  const service = {
    from: (table: string) => rows.from(table),
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === "community_is_staff") return state.fail ? denied : ok(state.staff);
      if (name === "community_author") return ok({ user_id: OWNER_PERSONAL, is_coach: state.badge });
      if (name === "chat_set_person_block") {
        rows.rows("chat_user_blocks").push({ user_id: args._me, blocked_user_id: args._other });
        state.status = "closed";
        return ok(null);
      }
      throw new Error(name);
    }),
  };
  const block = () => blockInviter({ supabase: viewer as unknown as SupabaseClient, userId: recipient }, service as unknown as SupabaseClient, group);
  const writes = () => service.rpc.mock.calls.filter(([name]) => name === "chat_set_person_block");
  return { rows, state, viewer, block, writes };
}

describe("blocking the inviter on a private group invitation", () => {
  it("uses the actual recipient and inviter, and treats a lost response as a completed block", async () => {
    const { block, writes, viewer } = setup();
    await expect(block()).resolves.toEqual({ ok: true });
    await expect(block()).resolves.toEqual({ ok: true });
    expect(writes()).toEqual([["chat_set_person_block", { _me: recipient, _other: OWNER_PERSONAL, _on: true }]]);
    expect(viewer.rpc).not.toHaveBeenCalledWith("crew_respond", expect.anything());
  });

  it.each([
    { membership: { invited_by: "other member" } },
    { membership: { user_id: "other recipient" } },
    { membership: { group_id: "other group" } },
    { membership: { status: "joined" } },
    { state: { staff: true } },
    { state: { coach: true } },
    { state: { badge: false } },
    { state: { eligible: false } },
    { state: { kind: "direct" } },
    { link: { same_person_as: "someone else" } },
  ])("uses the authenticated crew response when an invitation or account does not match (%j)", async (change) => {
    const { rows, state, block, writes, viewer } = setup();
    Object.assign(rows.rows("chat_group_members")[0], change.membership);
    Object.assign(rows.rows("community_profiles")[0], change.link);
    Object.assign(state, change.state);
    await block();
    expect(viewer.rpc).toHaveBeenCalledWith("crew_respond", { _group_id: group, _action: "block", _reason: null });
    expect(writes()).toEqual([]);
  });

  it("rejects an expired invite without a previous person block and stops on failed verification", async () => {
    const { state, block, writes } = setup();
    state.status = "expired";
    await expect(block()).rejects.toThrow("Chat not found");
    state.status = "invited";
    state.fail = true;
    await expect(block()).rejects.toThrow("verify this invitation");
    expect(writes()).toEqual([]);
  });
});
