import { beforeEach, describe, expect, it, vi } from "vitest";

// A disposable PostgREST-shaped store with the production table constraints and coach trigger.
const fixture = vi.hoisted(() => {
  type Row = Record<string, any>;
  const tables: Record<string, Row[]> = {};
  const failures: { table: string; method: string }[] = [];
  const calls: string[] = [];
  const get = (row: Row, key: string) => key.split(/->>?/).reduce((v, k) => v?.[k], row);
  class Query {
    filters: Array<(r: Row) => boolean> = [];
    method = "select";
    payload: any;
    one = false;
    strict = false;
    constructor(readonly table: string) {}
    select() {
      return this;
    }
    eq(key: string, v: any) {
      this.filters.push((r) => get(r, key) === v);
      return this;
    }
    neq(key: string, v: any) {
      this.filters.push((r) => get(r, key) !== v);
      return this;
    }
    is(key: string, v: any) {
      this.filters.push((r) => (get(r, key) ?? null) === v);
      return this;
    }
    in(key: string, v: any[]) {
      this.filters.push((r) => v.includes(r[key]));
      return this;
    }
    like(key: string, v: string) {
      this.filters.push((r) => r[key]?.endsWith(v.slice(1)));
      return this;
    }
    or() {
      this.filters.push((r) => r.archived || r.status === "Archived");
      return this;
    }
    maybeSingle() {
      this.one = true;
      return this;
    }
    single() {
      this.one = true;
      this.strict = true;
      return this;
    }
    update(p: any) {
      this.method = "update";
      this.payload = p;
      return this;
    }
    insert(p: any) {
      this.method = "insert";
      this.payload = p;
      return this;
    }
    upsert(p: any) {
      this.method = "upsert";
      this.payload = p;
      return this;
    }
    delete() {
      this.method = "delete";
      return this;
    }
    then(resolve: any) {
      return Promise.resolve()
        .then(() => {
          const target = (tables[this.table] ??= []);
          const rows = target.filter((r) => this.filters.every((f) => f(r)));
          const failure = failures.findIndex(
            (f) => f.table === this.table && f.method === this.method,
          );
          if (failure >= 0) {
            failures.splice(failure, 1);
            return { data: null, error: { message: "temporary write failure" } };
          }
          calls.push(this.table + ":" + this.method);
          if (this.method === "insert" && target.some((r) => r.id === this.payload.id))
            return { data: null, error: { code: "23505", message: "duplicate" } };
          if (this.method === "insert") target.push(structuredClone(this.payload));
          if (this.method === "update")
            for (const r of rows) {
              const old = { ...r };
              Object.assign(r, structuredClone(this.payload));
              if (this.table === "staff_invites" && r.status !== "draft" && !r.email)
                throw new Error("invalid invite email");
              if (this.table === "coaches") {
                if (old.user_id && (r.archived || !r.user_id))
                  tables.user_roles = tables.user_roles.filter(
                    (x) => x.user_id !== old.user_id || x.role !== "coach",
                  );
                if (
                  r.user_id &&
                  r.status === "Active" &&
                  !r.archived &&
                  !tables.user_roles.some((x) => x.user_id === r.user_id && x.role === "coach")
                )
                  tables.user_roles.push({ user_id: r.user_id, role: "coach" });
              }
            }
          if (this.method === "upsert")
            for (const row of this.payload)
              if (!target.some((r) => r.user_id === row.user_id && r.role === row.role))
                target.push({ ...row });
          if (this.method === "delete")
            tables[this.table] = target.filter((r) => !rows.includes(r));
          if (this.strict && rows.length !== 1)
            return { data: null, error: { message: "row changed" } };
          return { data: structuredClone(this.one ? (rows[0] ?? null) : rows), error: null };
        })
        .then(resolve);
    }
  }
  const db = {
    from: (t: string) => new Query(t),
    rpc: (name: string) =>
      Promise.resolve({ data: name === "has_role" ? true : null, error: null }),
  };
  return { db, tables, failures, calls };
});
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: fixture.db }));
vi.mock("@/lib/permissions.server", () => ({ assertAdminView: async () => {} }));
vi.mock("@/lib/team-profile-photo.server", () => ({
  readDraftTeamPhotos: async () => new Map(),
  saveDraftTeamPhoto: async () => {},
}));
vi.mock("@/lib/account-onboarding.server", () => ({
  teamTestFor: async (_: unknown, r: any) => r.onboarding?.testLogin ?? null,
  retireTeamTestIdentity: async (ref: any) => {
    const r = fixture.tables.staff_invites.find((x) => x.id === ref.id)!;
    r.status = "draft";
    r.email = r.onboarding.testLogin.recipientEmail;
    r.onboarding = {};
    r.redeemed_user_id = null;
    fixture.tables.user_roles = fixture.tables.user_roles.filter((x) => x.user_id !== "tester");
  },
}));
import { changeLifecycle, listInactive } from "@/lib/team-lifecycle.server";
const ctx = { userId: "owner", supabase: fixture.db };
const coach = { kind: "coach" as const, id: "coach-1" };
const staff = { kind: "staff" as const, id: "draft" };
const member = { kind: "member" as const, id: "staff-id" };
beforeEach(() => {
  for (const key of Object.keys(fixture.tables)) delete fixture.tables[key];
  Object.assign(fixture.tables, {
    user_roles: [
      { user_id: "owner", role: "admin" },
      { user_id: "staff-id", role: "coach" },
      { user_id: "staff-id", role: "finance" },
      { user_id: "staff-id", role: "client" },
    ],
    business_owners: [{ user_id: "owner" }],
    profiles: [{ id: "staff-id", full_name: "Coach" }],
    coaches: [
      {
        id: "coach-1",
        user_id: "staff-id",
        full_name: "Coach",
        status: "Active",
        archived: false,
        onboarding: { activatedAt: "yesterday" },
      },
    ],
    clients: [{ id: "athlete", assigned_coach_id: "coach-1" }],
    staff_invites: [
      {
        id: "draft",
        email: null,
        first_name: "Draft",
        role: "finance",
        status: "draft",
        onboarding: { key: "old" },
      },
    ],
  });
  fixture.failures.length = 0;
  fixture.calls.length = 0;
});
describe("team record lifecycle", () => {
  it("archives the shared coach/member identity, retains assignments, then revokes assignments without restoring access", async () => {
    await changeLifecycle(ctx, member, "archive");
    expect(
      fixture.tables.user_roles.filter((x) => x.user_id === "staff-id").map((x) => x.role),
    ).toEqual(["client"]);
    expect(fixture.tables.clients[0].assigned_coach_id).toBe("coach-1");
    expect((await listInactive(ctx)).people).toMatchObject([{ id: "coach-1", state: "archived" }]);
    await changeLifecycle(ctx, coach, "remove");
    expect(fixture.tables.clients[0].assigned_coach_id).toBeNull();
    await changeLifecycle(ctx, coach, "restore");
    expect(
      fixture.tables.user_roles
        .filter((x) => x.user_id === "staff-id")
        .map((x) => x.role)
        .sort(),
    ).toEqual(["client", "coach", "finance"]);
    expect(fixture.tables.clients[0].assigned_coach_id).toBeNull();
  });
  it("recovers after deletion interrupted between anonymizing the coach and unassigning clients", async () => {
    fixture.failures.push({ table: "clients", method: "update" });
    await expect(changeLifecycle(ctx, member, "delete")).rejects.toThrow("temporary write");
    expect((await listInactive(ctx)).people).toMatchObject([
      { id: coach.id, pendingAction: "delete" },
    ]);
    await changeLifecycle(ctx, coach, "delete");
    expect(fixture.tables.coaches[0]).toMatchObject({
      status: "Deleted",
      email: null,
      user_id: null,
    });
    expect(fixture.tables.clients[0]).toMatchObject({ id: "athlete", assigned_coach_id: null });
    expect((await listInactive(ctx)).people).toHaveLength(0);
  });
  it("restores an email-less draft without restoring any old invitation", async () => {
    await changeLifecycle(ctx, staff, "archive");
    expect(fixture.tables.staff_invites[0]).toMatchObject({ status: "revoked", setup_token: null });
    await changeLifecycle(ctx, staff, "restore");
    expect(fixture.tables.staff_invites[0]).toMatchObject({
      email: null,
      status: "draft",
      onboarding: {},
      setup_token: null,
    });
  });
  it("retires the synthetic identity, preserves the actual recipient email and restores the draft only", async () => {
    Object.assign(fixture.tables.staff_invites[0], {
      status: "redeemed",
      email: "test-tester@staff.jfeffect.invalid",
      redeemed_user_id: "tester",
      onboarding: { testLogin: { userId: "tester", recipientEmail: "future@example.test" } },
    });
    fixture.tables.user_roles.push({ user_id: "tester", role: "finance" });
    await changeLifecycle(ctx, { kind: "member", id: "tester" }, "archive");
    await changeLifecycle(ctx, staff, "restore");
    expect(fixture.tables.staff_invites[0]).toMatchObject({
      email: "future@example.test",
      status: "draft",
      redeemed_user_id: null,
    });
    expect(fixture.tables.user_roles.some((r) => r.user_id === "tester")).toBe(false);
  });
  it("protects both the caller and the business owner", async () => {
    await expect(changeLifecycle(ctx, { kind: "member", id: "owner" }, "delete")).rejects.toThrow();
    fixture.tables.business_owners.push({ user_id: "staff-id" });
    await expect(changeLifecycle(ctx, member, "remove")).rejects.toThrow("business owner");
    expect(fixture.tables.clients[0].assigned_coach_id).toBe(coach.id);
  });
  it("lets a later explicit specialist grant start a new membership after deletion", async () => {
    fixture.tables.coaches = [];
    fixture.tables.user_roles = [
      { user_id: "owner", role: "admin" },
      { user_id: "staff-id", role: "finance" },
    ];
    await changeLifecycle(ctx, member, "delete");
    fixture.tables.user_roles.push({ user_id: "staff-id", role: "specialist" });
    fixture.tables.specialist_access = [{ specialist_user_id: "staff-id", status: "active" }];
    await changeLifecycle(ctx, member, "remove");
    expect(fixture.tables.specialist_access[0].status).toBe("revoked");
    expect((await listInactive(ctx)).people).toMatchObject([
      { state: "removed", roles: ["specialist"] },
    ]);
  });
  it("releases a pending action when a competing real account claimed the draft", async () => {
    fixture.failures.push({ table: "staff_invites", method: "update" });
    await expect(changeLifecycle(ctx, staff, "archive")).rejects.toThrow("temporary write");
    Object.assign(fixture.tables.staff_invites[0], {
      redeemed_user_id: "real-login",
      status: "redeemed",
      email: "real@example.test",
    });
    fixture.tables.user_roles.push({ user_id: "real-login", role: "finance" });
    await expect(changeLifecycle(ctx, staff, "archive")).rejects.toThrow("invite was claimed");
    expect((await listInactive(ctx)).people).toEqual([]);
    expect(fixture.tables.user_roles.some((x) => x.user_id === "real-login")).toBe(true);
  });
  it("never makes a pending legacy coach active during restore", async () => {
    Object.assign(fixture.tables.coaches[0], { status: "Pending Invite", onboarding: null });
    fixture.tables.user_roles = fixture.tables.user_roles.filter((x) => x.role !== "coach");
    await changeLifecycle(ctx, coach, "archive");
    await changeLifecycle(ctx, coach, "restore");
    expect(fixture.tables.coaches[0]).toMatchObject({ status: "Inactive", archived: false });
    expect(fixture.tables.user_roles.some((x) => x.role === "coach")).toBe(false);
  });
});
