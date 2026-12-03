/**
 * Cleo's tasks end to end against an in-memory database (cleo-actions.server.ts,
 * cleo-verify.server.ts): a routine change asked for runs at once and is read
 * back; a change the database didn't keep is never called done; the same
 * change twice is one card; a sensitive card needs its second confirmation;
 * Undo takes back exactly what it did; a task that was cut off is read back
 * and recorded as it really ended.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const MARC = "00000000-0000-4000-8000-00000000c1e1";
const PURCHASE = "00000000-0000-4000-8000-0000000000b1";

let tables: Record<string, Row[]>;
let rpc: Record<string, (args: any) => any>;
/** Tables whose inserts the "database" silently drops (a write RLS swallowed). */
let swallow: Set<string>;

function fake() {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "insert" | "update" | "delete" = "select";
    let payload: any = null;
    let returning = false;
    let counting = false;
    let head = false;
    let one = false;
    const q: any = {
      select: (_c?: string, opts?: { count?: string; head?: boolean }) => { if (op !== "select") returning = true; counting = !!opts?.count; head = !!opts?.head; return q; },
      insert: (rows: any) => { op = "insert"; payload = rows; return q; },
      update: (patch: any) => { op = "update"; payload = patch; return q; },
      delete: () => { op = "delete"; return q; },
      eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: any) => { filters.push((r) => r[c] !== v); return q; },
      in: (c: string, vs: any[]) => { filters.push((r) => vs.includes(r[c])); return q; },
      is: (c: string, v: any) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      gte: (c: string, v: any) => { filters.push((r) => r[c] != null && r[c] >= v); return q; },
      not: (c: string, o: string, v: any) => { filters.push((r) => (o === "is" ? (r[c] ?? null) !== v : r[c] !== v)); return q; },
      order: () => q,
      limit: () => q,
      run() {
        const list = (tables[table] ??= []);
        if (op === "insert") {
          const rows = (Array.isArray(payload) ? payload : [payload]).map((r: Row) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...r }));
          if (!swallow.has(table)) list.push(...rows);
          return { data: rows, error: null };
        }
        const hit = list.filter((r) => filters.every((f) => f(r)));
        if (op === "update") {
          for (const r of hit) Object.assign(r, payload);
          return { data: returning ? hit : null, error: null };
        }
        if (op === "delete") {
          tables[table] = list.filter((r) => !hit.includes(r));
          return { data: returning ? hit : null, error: null };
        }
        return { data: head ? null : hit, error: null, ...(counting ? { count: hit.length } : {}) };
      },
      maybeSingle: async () => { one = true; const r = q.run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error }; },
      single: async () => { one = true; const r = q.run(); return { data: Array.isArray(r.data) ? r.data[0] : r.data, error: r.error }; },
      then: (ok: any, bad: any) => Promise.resolve(q.run()).then(ok, bad),
    };
    void one;
    return q;
  };
  return { from, rpc: async (name: string, args: any) => (rpc[name] ? { data: rpc[name](args), error: null } : { data: null, error: { code: "PGRST202", message: "missing" } }) };
}

const db = fake();
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/push/message-push.server", () => ({ pushNewMessage: async () => ({ results: [] }) }));
vi.mock("@/lib/push/push.server", () => ({ sendWebPushToUser: async () => ({ sent: 0 }) }));
const billing = vi.hoisted(() => ({ recordPayment: vi.fn() }));
vi.mock("@/lib/billing.functions", () => ({ recordPayment: billing.recordPayment }));

const admin = { isAdmin: true, isCoach: false, permissions: [] as string[] };
const actor = () => ({ supabase: db, db, userId: ADMIN });

beforeEach(() => {
  swallow = new Set();
  billing.recordPayment.mockReset();
  tables = {
    user_roles: [{ user_id: ADMIN, role: "admin" }],
    role_permissions: [],
    business_owners: [{ user_id: ADMIN }],
    profiles: [{ id: ADMIN, full_name: "Jared Owner" }],
    coaches: [{ id: "coach-1", user_id: ADMIN }],
    clients: [{ id: MARC, full_name: "Marc Asugui", email: "m@example.com", phone: "+12045550000" }],
    tasks: [],
    client_file_notes: [],
    messages: [],
    conversation_state: [],
    cleo_actions: [],
    pl_program_versions: [],
  };
  rpc = { is_business_owner: ({ _uid }) => _uid === ADMIN, cleo_action_target_allowed: () => true };
});

describe("a routine change asked for", () => {
  it("runs at once, is read back, records what changed and can be undone", async () => {
    const { proposeAction, undoAction } = await import("@/lib/cleo-actions.server");
    const r = await proposeAction(actor(), admin, "create_task", { title: "Call Marc about his knee" }, undefined, { requested: true });
    expect(r.ran?.status).toBe("done");
    expect(r.ran?.verification?.status).toBe("verified");
    expect(tables.tasks).toHaveLength(1);
    const row = tables.cleo_actions[0];
    expect(row).toMatchObject({ status: "done", auto_run: true, risk: "routine", undo: { type: "delete_task", id: tables.tasks[0].id } });
    expect(row.steps.map((s: Row) => s.state)).toEqual(["done", "done", "done", "done"]);
    expect(row.changes).toEqual([{ kind: "added", label: "Task", after: "Call Marc about his knee" }]);
    expect(row.verified_at).toBeTruthy();
    await undoAction(actor(), row.id);
    expect(tables.tasks).toHaveLength(0);
    expect(row.undone_at).toBeTruthy();
    await expect(undoAction(actor(), row.id)).rejects.toThrow(/already undone/);
  });

  it("waits for a tap when the person didn't ask for exactly it", async () => {
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    const r = await proposeAction(actor(), admin, "create_task", { title: "Maybe later" });
    expect(r.ran).toBeNull();
    expect(tables.tasks).toHaveLength(0);
    expect(tables.cleo_actions[0].status).toBe("proposed");
  });

  it("never runs a significant change on its own, even when asked", async () => {
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    const r = await proposeAction(actor(), admin, "send_message", { client_id: MARC, body: "Nice work" }, undefined, { requested: true });
    expect(r.ran).toBeNull();
    expect(tables.messages).toHaveLength(0);
  });

  it("the same change asked for twice is one card and runs once", async () => {
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    const a = await proposeAction(actor(), admin, "add_client_note", { client_id: MARC, title: "Knee", body: "Sore after squats" }, undefined, { requested: true });
    const b = await proposeAction(actor(), admin, "add_client_note", { client_id: MARC, title: "Knee", body: "Sore after squats" }, undefined, { requested: true });
    expect(b.id).toBe(a.id);
    expect(b.duplicate).toBe(true);
    expect(b.ran?.status).toBe("done");
    expect(tables.client_file_notes).toHaveLength(1);
    expect(tables.cleo_actions).toHaveLength(1);
  });
});

describe("done means saved", () => {
  it("a write the database didn't keep is never called done", async () => {
    const { proposeAction, confirmAction } = await import("@/lib/cleo-actions.server");
    swallow.add("messages");
    const card = await proposeAction(actor(), admin, "send_message", { client_id: MARC, body: "See you Monday" });
    const out = await confirmAction(actor(), card.id);
    expect(out).toMatchObject({ status: "failed", error: expect.stringMatching(/wasn't saved/) });
    expect(tables.cleo_actions[0].verification.status).toBe("failed");
    expect(tables.cleo_actions[0].steps.some((s: Row) => s.state === "failed")).toBe(true);
  });

  it("a confirmed message that saved is done and checked", async () => {
    const { proposeAction, confirmAction } = await import("@/lib/cleo-actions.server");
    const card = await proposeAction(actor(), admin, "send_message", { client_id: MARC, body: "See you Monday" });
    expect(card.risk).toBe("significant");
    const out = await confirmAction(actor(), card.id);
    expect(out).toMatchObject({ status: "done", verification: { status: "verified" } });
    // a second tap can't run it again
    await expect(confirmAction(actor(), card.id)).rejects.toThrow(/already handled/);
    expect(tables.messages).toHaveLength(1);
  });
});

describe("a sensitive change", () => {
  it("needs its second confirmation on the server; one tap never runs it", async () => {
    const { proposeAction, confirmAction } = await import("@/lib/cleo-actions.server");
    tables.purchase_records = [{ id: PURCHASE, client_id: MARC, offer_name: "Package 4", payment_status: "Unpaid", archived_at: null }];
    tables.payment_ledger = [];
    billing.recordPayment.mockImplementation(async ({ data }: any) => {
      tables.payment_ledger.push({ id: "led-1", purchase_id: data.purchase_id, amount_minor: data.amount_minor, txn_type: "payment", voided: false, created_at: new Date().toISOString() });
      return {};
    });
    const card = await proposeAction(actor(), admin, "record_payment", { purchase_id: PURCHASE, amount: 672, method: "etransfer", date: "2026-12-01" }, undefined, { requested: true });
    expect(card.risk).toBe("sensitive");
    expect(card.ran).toBeNull();
    await expect(confirmAction(actor(), card.id)).rejects.toThrow(/second confirmation/);
    expect(billing.recordPayment).not.toHaveBeenCalled();
    const out = await confirmAction(actor(), card.id, { strong: true });
    expect(out).toMatchObject({ status: "done", verification: { status: "verified" } });
    expect(billing.recordPayment).toHaveBeenCalledTimes(1);
  });
});

describe("a task that was cut off", () => {
  it("is read back: saved is done (said so), nothing saved is failed", async () => {
    const { listActions } = await import("@/lib/cleo-actions.server");
    const old = new Date(Date.now() - 20 * 60_000).toISOString();
    const started = new Date(Date.now() - 21 * 60_000).toISOString();
    tables.client_file_notes.push({ id: "n1", client_id: MARC, author_id: ADMIN, title: "Saved one", created_at: new Date(Date.now() - 20.5 * 60_000).toISOString() });
    tables.cleo_actions.push(
      { id: "a-saved", requested_by: ADMIN, kind: "add_client_note", params: { client_id: MARC, title: "Saved one", body: "x" }, summary: "Add a note", permission: "client", status: "running", created_at: started, started_at: started, updated_at: old, steps: null, before: {} },
      { id: "a-lost", requested_by: ADMIN, kind: "add_client_note", params: { client_id: MARC, title: "Lost one", body: "x" }, summary: "Add a note", permission: "client", status: "running", created_at: started, started_at: started, updated_at: old, steps: null, before: {} },
    );
    const { actions } = await listActions(actor());
    const saved = actions.find((a) => a.id === "a-saved")!;
    const lost = actions.find((a) => a.id === "a-lost")!;
    expect(saved.status).toBe("done");
    expect(saved.result).toMatch(/checked after the connection dropped/);
    expect(saved.verification?.status).toBe("verified");
    expect(lost.status).toBe("failed");
    expect(lost.error).toMatch(/Interrupted/);
  });

  it("a task still reporting is left alone", async () => {
    const { listActions } = await import("@/lib/cleo-actions.server");
    const now = new Date().toISOString();
    tables.cleo_actions.push({ id: "a-live", requested_by: ADMIN, kind: "create_task", params: { title: "x" }, summary: "x", permission: "tasks", status: "running", created_at: now, started_at: now, updated_at: now, steps: [{ key: "apply", label: "Making the change", state: "working" }] });
    const { actions } = await listActions(actor());
    expect(actions[0]).toMatchObject({ status: "running", steps: [{ key: "apply", state: "working" }] });
  });
});
