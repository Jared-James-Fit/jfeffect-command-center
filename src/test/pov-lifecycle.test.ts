import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { readTargetLifecycleStatus } from "@/lib/pov/pov-lifecycle.server";
import type { Database } from "@/integrations/supabase/types";

const uid = "00000000-0000-4000-8000-000000000001";

function reader(deletion: Record<string, unknown> | null, client: Record<string, unknown> | null, fail = false) {
  const requested: URL[] = [];
  const db = createClient<Database>("https://fixture.example", "test", { global: { fetch: async (input) => {
    const url = new URL(String(input));
    requested.push(url);
    const table = url.pathname.split("/").at(-1);
    const row = table === "account_deletions" ? deletion : table === "clients" ? client : { full_name: "Assigned Coach" };
    if (fail && table === "clients") return new Response(JSON.stringify({ message: "read failed" }), { status: 500 });
    return new Response(JSON.stringify(row ? [row] : []), { headers: {"Content-Type": "application/json"} });
  } } });
  return { read: () => readTargetLifecycleStatus(db, uid), requested };
}

describe("the viewed account's lifecycle uses the holder's SQL conditions", () => {
  it("reports pending deletion and the first paused/scheduled client for just this login", async () => {
    const deletion = { id: "d", requested_at: "2026-12-01", purge_after: "2026-12-31", source: "self" };
    const row = { id: "c", status: "Deactivated", deactivation_source: null, deactivated_at: "2026-12-01", deactivate_at: null, service_tier: "coaching", assigned_coach_id: "coach" };
    const fixture = reader(deletion, row);
    expect(await fixture.read()).toEqual({ deletion, deactivation: {
      client_id: "c", state: "deactivated", source: "staff", since: row.deactivated_at, at: null, tier: "coaching", coach: "Assigned",
    } });
    const byTable = Object.fromEntries(fixture.requested.map((url) => [url.pathname.split("/").at(-1)!, url.searchParams]));
    expect(byTable.account_deletions.get("user_id")).toBe("eq." + uid);
    expect(byTable.account_deletions.get("status")).toBe("eq.pending");
    expect(byTable.clients.get("user_id")).toBe("eq." + uid);
    expect(byTable.clients.get("or")).toBe("(status.eq.Deactivated,deactivate_at.not.is.null)");
    expect(byTable.clients.get("order")).toBe("created_at.asc");
    expect(byTable.clients.get("limit")).toBe("1");
    expect(byTable.coaches.get("id")).toBe("eq.coach");
  });
  it("keeps scheduled deactivation separate from a current block and retains the source", async () => {
    const { read } = reader(null, { id: "c", status: "Member", deactivation_source: "self", deactivated_at: null, deactivate_at: "2027-01-01", service_tier: "self_serve" });
    expect(await read()).toMatchObject({ deletion: null, deactivation: { state: "scheduled", source: "self", at: "2027-01-01", coach: null } });
  });
  it("distinguishes an active account from a failed lookup", async () => {
    expect(await reader(null, null).read()).toEqual({ deletion: null, deactivation: null });
    await expect(reader(null, null, true).read()).rejects.toThrow("read failed");
  });
});
