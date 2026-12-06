import { describe, expect, it, vi } from "vitest";
import { PROGRAM_ROADMAP_REQUEST } from "./extension-roadmap";
import { EXPERT_REVIEW_ASK } from "./expert-review-asks";
import { getPlanningParentThread } from "./planning-threads.server";
import { askProgramAiFn, latestProgramAiThreadFn, programAiThreadFn } from "./program-ai.functions";

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const fn = { middleware: () => fn, inputValidator: () => fn, handler: (handler: unknown) => handler };
    return fn;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/ai-consent/consent.server", () => ({ clientAllowsAi: vi.fn() }));

type Row = Record<string, any>;
const client = { kind: "client", clientId: "athlete", focusBlockId: "b1" };
const template = { kind: "template", templateId: "template", personalizeClientId: "athlete" };

function editor(target = client as typeof client | typeof template) {
  const rows: Row[] = [];
  const db = {
    async rpc() { return { data: true }; },
    from(table: string) {
      expect(table).toBe("program_ai_edits");
      const filters: ((row: Row) => boolean)[] = [];
      const sort: { field: string; descending: boolean }[] = [];
      let count = Infinity;
      let insert: Row | undefined;
      function read() {
        return rows.filter(r => filters.every(fn => fn(r))).sort((a,b) => {
          for (const { field, descending } of sort) {
            const delta = String(a[field]).localeCompare(String(b[field]));
            if (delta) return descending ? -delta : delta;
          }
          return 0;
        }).slice(0, count).map(r => ({ ...r, planning_only: r.result?.planningOnly ? "true" : null }));
      }
      const query = {
        select() { return query; },
        insert(value: Row) { insert = value; return query; },
        eq(key: string, value: unknown) { filters.push(row => row[key] === value); return query; },
        is(key: string, value: unknown) { return query.eq(key, value); },
        or(expr: string) {
          const arms = expr.split(",").map(arm => arm.split(".eq."));
          filters.push(row => arms.some(([field, value]) => row[field] === value));
          return query;
        },
        order(field: string, options?: { ascending: boolean }) { sort.push({field, descending: options?.ascending === false}); return query; },
        limit(n: number) { count = n; return query; },
        async maybeSingle() { return { data: read()[0] ?? null }; },
        async single() {
          if (!insert) throw Error("expected INSERT");
          const id = String(rows.length + 1);
          const timestamp = new Date(Date.now() - 60_000 + rows.length * 1000).toISOString();
          const row = { ...insert, id, thread_id: insert.thread_id ?? id, created_at: timestamp, updated_at: timestamp };
          rows.push(row);
          return {data: row};
        },
        then(resolve: (v: unknown) => unknown, reject: (err: unknown) => unknown) { return Promise.resolve({data: read()}).then(resolve, reject); },
      };
      return query;
    },
  };
  const context = { supabase: db, userId: "coach" };
  const ask = (instruction: string, threadId?: string, forTarget = target) => (askProgramAiFn as any)({context, data:{target:forTarget, instruction, threadId, internal:true, rejected:[]}});
  const latest = () => (latestProgramAiThreadFn as any)({context, data:{target}});
  const read = (threadId: string) => (programAiThreadFn as any)({context, data:{threadId}});
  return { db, rows, ask, latest, read };
}

describe("roadmaps and proposals on the existing database threads", () => {
  it.each([client, template])("keeps the earlier $kind edit applicable while an outline runs and after it is saved", async target => {
    const { db, rows, ask, latest, read } = editor(target);
    const original = await ask("Adjust the existing squat cue");
    rows[0].status = "ready";
    rows[0].result = { changes: [{id:"c1"}] };
    const outline = await ask(PROGRAM_ROADMAP_REQUEST, original.threadId);
    const side = rows[1];
    expect(side.thread_id).toBe(outline.editId);
    expect(side.thread_id).not.toBe(original.threadId);
    expect(side.parent_id).toBe(original.threadId);
    expect(await latest()).toEqual({threadId: outline.threadId});
    expect((await read(outline.threadId)).turns).toMatchObject([{id:original.editId, planningSideTurn:false}, {id:side.id, planningSideTurn:true}]);
    await expect(ask("Refine it", outline.threadId)).rejects.toThrow("Still working");
    const stale = () => rows.some(r => r.thread_id === original.threadId && r.created_at > rows[0].created_at && ["pending","running","ready","applied"].includes(r.status));
    expect(stale()).toBe(false);
    Object.assign(side, {thread_id: await getPlanningParentThread(db, side), status:"superseded", result:{planningOnly:true, answer:"Build through week 8"}});
    expect(stale()).toBe(false);
    expect((await read(outline.threadId)).turns.map((turn: Row) => turn.id)).toEqual([original.editId,side.id]);
    expect(await latest()).toEqual({threadId: original.threadId});
    const next = await ask("Refine the original squat cue", outline.threadId);
    expect(next.threadId).toBe(original.threadId);
    expect(rows[2].parent_id).toBe(side.id);
    expect(stale()).toBe(true);
  });

  it("resumes a genuine template specialist proposal separately and refines that proposal", async () => {
    const {rows, ask, latest, read} = editor(template);
    const original = await ask("Review my opening cue");
    rows[0].status = "ready";
    const specialist = await ask(EXPERT_REVIEW_ASK.bodybuilding, original.threadId);
    Object.assign(rows[1], {status:"ready", parent_id:null, result:{changes:[{id:"c1"}]}});
    expect(await latest()).toEqual({threadId:specialist.threadId});
    expect((await read(specialist.threadId)).turns).toMatchObject([{id:specialist.editId, planningSideTurn:false}]);
    const followup = await ask("Adjust the suggested wording", specialist.threadId);
    expect(followup.threadId).toBe(specialist.threadId);
    expect((await read(original.threadId)).turns.map((t:Row) => t.id)).toEqual([original.editId]);
  });

  it("keeps failed planning side turns separate and does not reopen a discarded proposal after its first-block brief", async () => {
    const {db, rows, ask, latest, read} = editor();
    const original = await ask("Adjust the rest");
    rows[0].status = "ready";
    await ask("Optimize this program", original.threadId);
    rows[1].status = "error";
    expect((await read(original.threadId)).turns[1].planningSideTurn).toBe(true);
    await ask("Optimize this program", original.threadId);
    Object.assign(rows[2], {thread_id:await getPlanningParentThread(db, rows[2]), status:"superseded", result:{planningOnly:true}});
    rows[0].status = "discarded";
    expect(await latest()).toEqual({threadId:null});
  });

  it("rejects a forged link to a different target or personalization", async () => {
    const {db, rows, ask, read} = editor(template);
    const original = await ask("Adjust this cue");
    rows[0].status = "ready";
    await expect(ask(PROGRAM_ROADMAP_REQUEST, original.threadId, {...template, personalizeClientId:"other"})).rejects.toThrow("another program");
    await ask(PROGRAM_ROADMAP_REQUEST, original.threadId);
    rows[1].personalize_client_id = "other";
    expect(await getPlanningParentThread(db, rows[1])).toBeNull();
    expect((await read(original.threadId)).turns).toHaveLength(1);
    rows[1].thread_id = original.threadId;
    await expect(read(rows[1].id)).rejects.toThrow("another program");
  });
});
