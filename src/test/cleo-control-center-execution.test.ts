/**
 * The Control Center's say on Cleo's cards, end to end against an in-memory
 * database (cleo-actions.server.ts, cleo-verify.server.ts, cleo-config.server.ts):
 * a capability switched off is never set up; "always ask first" and the
 * routine switch only ever take the run-now away; the new kinds (edit a task,
 * remember, forget, change Cleo's own settings) are read back and undone like
 * every other card; "Run all" stops at the first step that doesn't finish.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const TASK = "00000000-0000-4000-8000-0000000000d1";

let tables: Record<string, Row[]>;
let rpc: Record<string, (args: any) => any>;

function fake() {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "insert" | "update" | "delete" = "select";
    let payload: any = null;
    let returning = false;
    let counting = false;
    let head = false;
    const q: any = {
      select: (_c?: string, opts?: { count?: string; head?: boolean }) => { if (op !== "select") returning = true; counting = !!opts?.count; head = !!opts?.head; return q; },
      insert: (rows: any) => { op = "insert"; payload = rows; return q; },
      update: (patch: any) => { op = "update"; payload = patch; return q; },
      delete: () => { op = "delete"; return q; },
      eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return q; },
      neq: (c: string, v: any) => { filters.push((r) => r[c] !== v); return q; },
      in: (c: string, vs: any[]) => { filters.push((r) => vs.includes(r[c])); return q; },
      is: (c: string, v: any) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      gt: (c: string, v: any) => { filters.push((r) => r[c] != null && r[c] > v); return q; },
      gte: (c: string, v: any) => { filters.push((r) => r[c] != null && r[c] >= v); return q; },
      ilike: (c: string, v: string) => { filters.push((r) => String(r[c] ?? "").toLowerCase() === v.replace(/\\([%_])/g, "$1").toLowerCase()); return q; },
      not: (c: string, o: string, v: any) => { filters.push((r) => (o === "is" ? (r[c] ?? null) !== v : r[c] !== v)); return q; },
      order: () => q,
      limit: () => q,
      run() {
        const list = (tables[table] ??= []);
        if (op === "insert") {
          const rows = (Array.isArray(payload) ? payload : [payload]).map((r: Row) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...r }));
          list.push(...rows);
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
      maybeSingle: async () => { const r = q.run(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error }; },
      single: async () => { const r = q.run(); return { data: Array.isArray(r.data) ? r.data[0] : r.data, error: r.error }; },
      then: (ok: any, bad: any) => Promise.resolve(q.run()).then(ok, bad),
    };
    return q;
  };
  return {
    from,
    rpc: async (name: string, args: any) => {
      if (!rpc[name]) return { data: null, error: { code: "PGRST202", message: "missing" } };
      try {
        return { data: rpc[name](args), error: null };
      } catch (e: any) {
        return { data: null, error: { message: e.message } };
      }
    },
  };
}

const db = fake();
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/push/message-push.server", () => ({ pushNewMessage: async () => ({ results: [] }) }));
vi.mock("@/lib/push/push.server", () => ({ sendWebPushToUser: async () => ({ sent: 0 }) }));

const admin = { isAdmin: true, isCoach: false, permissions: [] as string[] };
const actor = () => ({ supabase: db, db, userId: ADMIN });

/** cleo_config_save, as the migration does it: one transaction, refuses a stale save. */
function configSave(a: any) {
  const cur = tables.cleo_config[0];
  if (a._expected != null && a._expected !== cur.version) throw new Error("stale: settings changed since they were read");
  const version = cur.version + 1;
  Object.assign(cur, { config: a._config, version, updated_by: a._by, updated_at: new Date().toISOString() });
  tables.cleo_config_versions.push({ id: crypto.randomUUID(), version, config: a._config, changes: a._changes, note: a._note, source: a._source, changed_by: a._by, cleo_action_id: a._action, restored_from: a._restored_from, created_at: new Date().toISOString() });
  return version;
}

async function setConfig(config: Row) {
  tables.cleo_config = [{ id: "main", config, version: 1, updated_at: new Date().toISOString(), updated_by: ADMIN }];
  // every saved version has its row (the migration's cleo_config_save writes both)
  tables.cleo_config_versions = [{ id: crypto.randomUUID(), version: 1, config, changes: [], source: "admin", changed_by: ADMIN, created_at: new Date(Date.now() - 60_000).toISOString() }];
  (await import("@/lib/cleo-config.server")).clearCleoConfigCache();
}

beforeEach(async () => {
  tables = {
    user_roles: [{ user_id: ADMIN, role: "admin" }],
    role_permissions: [],
    business_owners: [{ user_id: ADMIN }],
    profiles: [{ id: ADMIN, full_name: "Jared Owner" }],
    clients: [{ id: "00000000-0000-4000-8000-00000000c1e1", full_name: "Marc Asugui", email: "m@example.com", phone: "+12045550000" }],
    client_file_notes: [],
    tasks: [{ id: TASK, title: "Call Marc", notes: null, due_at: null, status: "todo", archived_at: null }],
    cleo_actions: [],
    pl_program_versions: [],
    cleo_config: [],
    cleo_memories: [],
  };
  rpc = { is_business_owner: ({ _uid }) => _uid === ADMIN, cleo_action_target_allowed: () => true, has_role: ({ _user_id, _role }) => _user_id === ADMIN && _role === "admin", cleo_config_save: configSave };
  await setConfig({});
});

describe("the Control Center decides what's offered and what runs now", () => {
  it("a capability switched off is never set up", async () => {
    await setConfig({ capabilities: { disabled: ["create_task"] } });
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    await expect(proposeAction(actor(), admin, "create_task", { title: "x" }, undefined, { requested: true })).rejects.toThrow(/switched off/);
    expect(tables.cleo_actions).toHaveLength(0);
  });

  it("'always ask first' keeps a routine change waiting for a tap, even when asked for", async () => {
    await setConfig({ approvals: { alwaysConfirm: ["create_task"] } });
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    const r = await proposeAction(actor(), admin, "create_task", { title: "Book the gym" }, undefined, { requested: true });
    expect(r.ran).toBeNull();
    expect(tables.cleo_actions[0].status).toBe("proposed");
    expect(tables.tasks).toHaveLength(1);
  });

  it("with the routine switch off, nothing runs without a tap", async () => {
    await setConfig({ approvals: { runRoutineNow: false } });
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    const r = await proposeAction(actor(), admin, "add_client_note", { client_id: "00000000-0000-4000-8000-00000000c1e1", title: "Knee", body: "Sore" }, undefined, { requested: true });
    expect(r.ran).toBeNull();
  });

  it("long-term memory switched off refuses remember", async () => {
    await setConfig({ memory: { enabled: false } });
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    await expect(proposeAction(actor(), admin, "remember", { body: "We never discount." })).rejects.toThrow(/memory is switched off/);
  });
});

describe("the new kinds are read back and undone like every card", () => {
  it("editing a task runs when asked, says before → after, and Undo puts it back", async () => {
    const { proposeAction, undoAction } = await import("@/lib/cleo-actions.server");
    const r = await proposeAction(actor(), admin, "update_task", { task_id: TASK, title: "Call Marc about Friday", due_date: "2026-12-04" }, undefined, { requested: true });
    expect(r.ran?.status).toBe("done");
    expect(r.ran?.verification?.status).toBe("verified");
    expect(tables.tasks[0].title).toBe("Call Marc about Friday");
    const row = tables.cleo_actions[0];
    expect(row.undo).toMatchObject({ type: "restore_task", id: TASK, title: "Call Marc" });
    await undoAction(actor(), row.id);
    expect(tables.tasks[0]).toMatchObject({ title: "Call Marc", due_at: null });
  });

  it("a task changed again since is never rolled back blind", async () => {
    const { proposeAction, undoAction } = await import("@/lib/cleo-actions.server");
    await proposeAction(actor(), admin, "update_task", { task_id: TASK, title: "Call Marc today" }, undefined, { requested: true });
    tables.tasks[0].title = "Someone else's edit";
    await expect(undoAction(actor(), tables.cleo_actions[0].id)).rejects.toThrow(/changed again/);
    expect(tables.tasks[0].title).toBe("Someone else's edit");
  });

  it("remember and forget always wait for a tap (even when asked), then save, archive and undo", async () => {
    const { proposeAction, confirmAction, undoAction } = await import("@/lib/cleo-actions.server");
    const a = await proposeAction(actor(), admin, "remember", { body: "Deloads only when earned.", kind: "rule" }, undefined, { requested: true });
    expect(a.ran).toBeNull();
    expect(tables.cleo_memories).toHaveLength(0);
    const ra: any = await confirmAction(actor(), a.id);
    expect(ra.status).toBe("done");
    expect(tables.cleo_memories).toHaveLength(1);
    const id = tables.cleo_memories[0].id;
    const f = await proposeAction(actor(), admin, "forget_memory", { memory_id: id }, undefined, { requested: true });
    expect(f.ran).toBeNull();
    expect((await confirmAction(actor(), f.id) as any).status).toBe("done");
    expect(tables.cleo_memories[0].status).toBe("archived");
    await undoAction(actor(), f.id);
    expect(tables.cleo_memories[0].status).toBe("active");
  });

  it("remembering words already remembered is one memory, checked, with nothing to take back", async () => {
    const { proposeAction, confirmAction } = await import("@/lib/cleo-actions.server");
    tables.cleo_memories.push({ id: "m-old", body: "We never discount.", kind: "rule", status: "active", source: "admin", created_at: new Date(Date.now() - 86_400_000).toISOString() });
    const a = await proposeAction(actor(), admin, "remember", { body: "We never discount.", kind: "rule" });
    const r: any = await confirmAction(actor(), a.id);
    expect(r.status).toBe("done");
    expect(tables.cleo_memories).toHaveLength(1);
    expect(tables.cleo_actions[0].undo).toBeNull();
  });

  it("Cleo changing its own settings waits for Confirm, saves a version as 'cleo', and Undo restores the one before", async () => {
    const { proposeAction, confirmAction, undoAction } = await import("@/lib/cleo-actions.server");
    const card = await proposeAction(actor(), admin, "update_cleo_settings", { style: { length: "detailed" }, knowledge_add: [{ title: "Pricing", body: "Coaching is $130 a month.", audience: "everyone" }], note: "asked for more detail" }, undefined, { requested: true });
    expect(card.ran).toBeNull();
    expect(card.summary).toContain("Answer length: Brief → Detailed");
    // the card shows the knowledge in full and who reads it
    expect(card.summary).toContain("Coaching is $130 a month.");
    expect(card.summary).toMatch(/every Cleo reads it/);
    const out: any = await confirmAction(actor(), card.id);
    expect(out.status).toBe("done");
    expect(tables.cleo_config[0].config.style.length).toBe("detailed");
    const v = tables.cleo_config_versions.at(-1)!;
    expect(v).toMatchObject({ source: "cleo", changed_by: ADMIN, cleo_action_id: card.id });
    const row = tables.cleo_actions[0];
    expect(row.verification.status).toBe("verified");
    expect(row.undo).toMatchObject({ type: "restore_cleo_settings", version: 2, previous: 1 });
    await undoAction(actor(), row.id);
    expect(tables.cleo_config[0].config.knowledge ?? []).toEqual([]);
    expect(tables.cleo_config[0].config.style?.length ?? "brief").toBe("brief");
    expect(tables.cleo_config_versions.at(-1)!.source).toBe("restore");
  });

  it("undo finds this card's own version: another admin save in between is refused, never rolled back", async () => {
    const { proposeAction, confirmAction, undoAction } = await import("@/lib/cleo-actions.server");
    const card = await proposeAction(actor(), admin, "update_cleo_settings", { style: { emoji: "never" } });
    await confirmAction(actor(), card.id);
    expect(tables.cleo_actions[0].undo).toMatchObject({ type: "restore_cleo_settings", version: 2, previous: 1 });
    configSave({ _config: { ...tables.cleo_config[0].config, style: { length: "detailed", emoji: "never" } }, _changes: ["x"], _source: "admin", _by: ADMIN, _expected: 2 });
    await expect(undoAction(actor(), card.id)).rejects.toThrow(/changed since/i);
    expect(tables.cleo_config[0].version).toBe(3);
    expect(tables.cleo_config[0].config.style.length).toBe("detailed");
  });

  it("switched off after the card was offered: Confirm cancels it instead of running it", async () => {
    const { proposeAction, confirmAction } = await import("@/lib/cleo-actions.server");
    const card = await proposeAction(actor(), admin, "create_task", { title: "Later" });
    tables.cleo_config[0].config = { capabilities: { disabled: ["create_task"] } };
    (await import("@/lib/cleo-config.server")).clearCleoConfigCache();
    await expect(confirmAction(actor(), card.id)).rejects.toThrow(/switched off/);
    expect(tables.cleo_actions[0].status).toBe("cancelled");
    expect(tables.tasks).toHaveLength(1);
  });

  it("an unreadable Control Center falls back to the last settings read, with nothing running without a tap", async () => {
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    await (await import("@/lib/cleo-config.server")).loadCleoConfig({ fresh: true }); // the last read: everything on, run-now on
    const realFrom = db.from;
    (db as any).from = (t: string) => (t === "cleo_config" ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: "57014", message: "statement timeout" } }) }) }) } : realFrom(t));
    (await import("@/lib/cleo-config.server")).clearCleoConfigCache();
    try {
      const r = await proposeAction(actor(), admin, "create_task", { title: "Asked for" }, undefined, { requested: true });
      expect(r.ran).toBeNull();
      expect(tables.tasks).toHaveLength(1);
    } finally {
      (db as any).from = realFrom;
    }
  });

  it("after a save, a failed read falls back to what was just saved, never the settings from before it", async () => {
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    const m = await import("@/lib/cleo-config.server");
    await m.loadCleoConfig({ fresh: true }); // read: everything on
    await m.saveCleoConfig({ next: { capabilities: { disabled: ["create_task"] } }, by: ADMIN, source: "admin", expected: 1 });
    const realFrom = db.from;
    (db as any).from = (t: string) => (t === "cleo_config" ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: "57014", message: "statement timeout" } }) }) }) } : realFrom(t));
    m.clearCleoConfigCache();
    try {
      await expect(proposeAction(actor(), admin, "create_task", { title: "x" })).rejects.toThrow(/switched off/);
    } finally {
      (db as any).from = realFrom;
    }
  });

  it("a capability switched off since the cached read never runs without a tap", async () => {
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    await (await import("@/lib/cleo-config.server")).loadCleoConfig(); // cached: create_task on, run-now on
    tables.cleo_config[0].config = { capabilities: { disabled: ["create_task"] } }; // switched off on another instance
    const r = await proposeAction(actor(), admin, "create_task", { title: "Asked for" }, undefined, { requested: true });
    expect(r.ran).toBeNull();
    expect(tables.tasks).toHaveLength(1);
  });

  it("with nothing ever read and the row unreadable, nothing is set up at all", async () => {
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    const realFrom = db.from;
    (db as any).from = (t: string) => (t === "cleo_config" ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: "57014", message: "statement timeout" } }) }) }) } : realFrom(t));
    (await import("@/lib/cleo-config.server")).clearCleoConfigCache({ all: true });
    try {
      await expect(proposeAction(actor(), admin, "send_message", { client_id: "00000000-0000-4000-8000-00000000c1e1", body: "Hi" })).rejects.toThrow(/Couldn't read Cleo's settings/);
      expect(tables.cleo_actions).toHaveLength(0);
    } finally {
      (db as any).from = realFrom;
    }
  });

  it("run-now is decided on a fresh read, never a cached one from before the admin turned it off", async () => {
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    const { loadCleoConfig } = await import("@/lib/cleo-config.server");
    await loadCleoConfig(); // cached: routine changes run when asked
    tables.cleo_config[0].config = { approvals: { runRoutineNow: false } }; // saved on another server instance
    const r = await proposeAction(actor(), admin, "create_task", { title: "Asked for" }, undefined, { requested: true });
    expect(r.ran).toBeNull();
    expect(tables.tasks).toHaveLength(1);
  });

  it("with self-edit switched off, Cleo can't change its settings", async () => {
    await setConfig({ capabilities: { selfEdit: false } });
    const { proposeAction } = await import("@/lib/cleo-actions.server");
    await expect(proposeAction(actor(), admin, "update_cleo_settings", { style: { emoji: "never" } })).rejects.toThrow(/switched off/);
  });
});

describe("Run all", () => {
  it("runs the plan in order and stops at the first step that doesn't finish", async () => {
    const { proposeAction, runActions } = await import("@/lib/cleo-actions.server");
    const a = await proposeAction(actor(), admin, "create_task", { title: "First" });
    const b = await proposeAction(actor(), admin, "update_task", { task_id: "00000000-0000-4000-8000-0000000000ff", title: "Missing" }).catch(() => null);
    expect(b).toBeNull(); // a task that isn't there is never even set up
    const c = await proposeAction(actor(), admin, "create_task", { title: "Second" });
    const out = await runActions(actor(), [a.id, c.id]);
    expect(out).toMatchObject({ done: 2, total: 2, stopped: null });
    expect(tables.tasks.map((t) => t.title)).toEqual(expect.arrayContaining(["First", "Second"]));
  });

  it("never runs someone else's cards", async () => {
    const { proposeAction, runActions } = await import("@/lib/cleo-actions.server");
    const a = await proposeAction(actor(), admin, "create_task", { title: "Mine" });
    tables.cleo_actions[0].requested_by = "someone-else";
    const out = await runActions(actor(), [a.id]);
    expect(out.done).toBe(0);
    expect(out.stopped?.error).toMatch(/Only the person/);
  });
});
