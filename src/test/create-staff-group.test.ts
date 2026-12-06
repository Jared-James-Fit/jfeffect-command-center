import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { createStaffGroup } from "@/lib/create-staff-group.server";

const admin = "00000000-0000-4000-8000-000000000001";
const member = "00000000-0000-4000-8000-000000000002";
const id = "00000000-0000-4000-8000-000000000003";
const draft = { request_id: id, name: "Locked in 🔒", permission_mode: "everyone" as const, member_user_ids: [member, admin, member] };
const group = { id, name: draft.name, created_by: admin, kind: "group", archived: false };
const ok = () => new Response(null, { status: 201 });
const json = (data: unknown, status = 200) => Response.json(data, { status });

function connect(...responses: Response[]) {
  const requests: Request[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    const response = responses.shift();
    if (!response) throw new Error("Unexpected database request");
    return response;
  });
  const client = createClient("https://example.test", "test-key", { global: { fetch }, auth: { persistSession: false } });
  return { client, requests };
}

describe("staff group creation under row visibility policies", () => {
  it("publishes a group only after adding the creator and selected members", async () => {
    const { client, requests } = connect(ok(), ok(), json([group]));
    expect(await createStaffGroup(client, admin, draft)).toEqual({ group_id: id, group });
    const [stage, members, finish] = requests;
    expect(stage.headers.get("Prefer") ?? "").not.toContain("return=representation");
    expect(await stage.json()).toMatchObject({ id, kind: "group", archived: true, name: "", created_by: admin });
    expect(await members.json()).toEqual([
      { group_id: id, user_id: admin, role: "admin", added_by: admin },
      { group_id: id, user_id: member, role: "member", added_by: admin },
    ]);
    expect(await finish.json()).toEqual({ name: draft.name, description: null, permission_mode: "everyone", archived: false });
    expect(finish.method).toBe("PATCH");
  });

  it("returns a completed retry without changing the membership or reopening an archived group", async () => {
    const archived = { ...group, archived: true };
    const { client, requests } = connect(json({ code: "23505" }, 409), json([archived]));
    expect(await createStaffGroup(client, admin, draft)).toEqual({ group_id: id, group: archived });
    expect(requests.map((r) => r.method)).toEqual(["POST", "GET"]);
  });

  it("keeps the draft unpublished on a member failure and explains an authorization denial", async () => {
    const failed = connect(ok(), json({ code: "23503" }, 409));
    await expect(createStaffGroup(failed.client, admin, draft)).rejects.toThrow("selected accounts");
    expect(failed.requests).toHaveLength(2);
    const denied = connect(json({ code: "42501" }, 403));
    await expect(createStaffGroup(denied.client, member, draft)).rejects.toThrow("coach or admin");
    expect(denied.requests).toHaveLength(1);
  });
});
