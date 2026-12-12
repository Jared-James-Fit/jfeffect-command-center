import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");

/* A localStorage for the chat store (the tests run in node). */
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

const rpcCalls: Array<Record<string, unknown>> = [];
let rpcAnswers: Array<{ data: unknown; error: unknown }> = [];
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (_name: string, args: Record<string, unknown>) => {
      rpcCalls.push(args);
      return rpcAnswers.shift() ?? { data: { id: "p1" }, error: null };
    },
  },
}));

import { UNSENT_KEEP_MS, clearUnsent, forgetUnsent, rememberUnsent, takeUnsent, unsentScope } from "@/lib/chat-unsent";

beforeEach(() => {
  store.clear();
  rpcCalls.length = 0;
  rpcAnswers = [];
});

describe("a chat message's words survive the app closing", () => {
  const scope = unsentScope(["me", "messages", "client-1", "client"]);
  const none = { inThread: () => false, inOutbox: () => false, oldestLoaded: null };

  it("brings back the words of a send that never landed, once", () => {
    rememberUnsent(scope, "m1", "Squats felt heavy today", 1000);
    expect(takeUnsent(scope, { ...none, now: 2000 })).toEqual([{ id: "m1", scope, text: "Squats felt heavy today", at: 1000 }]);
    // taken: not again
    expect(takeUnsent(scope, { ...none, now: 3000 })).toEqual([]);
  });

  it("never brings back a message that landed, is still sending, or belongs to another thread", () => {
    rememberUnsent(scope, "landed", "a", 1000);
    rememberUnsent(scope, "sending", "b", 1000);
    rememberUnsent(unsentScope(["me", "messages", "client-2", "client"]), "other", "c", 1000);
    const back = takeUnsent(scope, { inThread: (id) => id === "landed", inOutbox: (id) => id === "sending", oldestLoaded: null, now: 2000 });
    expect(back).toEqual([]);
    // the one still sending and the other thread's are kept for later
    expect(takeUnsent(scope, { ...none, now: 2000 }).map((m) => m.id)).toEqual(["sending"]);
  });

  it("only judges what the loaded history reaches back to, and lets old words go", () => {
    rememberUnsent(scope, "old", "older than the page", 1000);
    expect(takeUnsent(scope, { ...none, oldestLoaded: 5000, now: 6000 })).toEqual([]);
    expect(takeUnsent(scope, { ...none, oldestLoaded: null, now: 1000 + UNSENT_KEEP_MS })).toEqual([]);
  });

  it("forgets a send once it lands or is discarded, and everything on sign-out", () => {
    rememberUnsent(scope, "m1", "x", 1000);
    forgetUnsent("m1");
    expect(takeUnsent(scope, { ...none, now: 2000 })).toEqual([]);
    rememberUnsent(scope, "m2", "y", 1000);
    clearUnsent();
    expect(store.size).toBe(0);
    expect(read("src/lib/pwa/register-sw.ts")).toContain('import("@/lib/chat-unsent").then((m) => m.clearUnsent())');
  });

  it("is wired into both chats: remembered at send, forgotten when it lands or is discarded", () => {
    for (const file of ["src/components/message-thread.tsx", "src/components/group-message-thread.tsx"]) {
      const src = read(file);
      expect(src).toContain("rememberUnsent(unsentKey, id, text)");
      expect(src).toContain("forgetUnsent(id);");
      expect(src).toMatch(/onDiscard=\{\(\) => \{ forgetUnsent\((pending|entry)\.id\);/);
      expect(src).toContain("const back = takeUnsent(unsentKey, {");
      expect(src).toContain("It's back in the box.");
    }
  });
});

describe("a Crew post goes up once", () => {
  it("sends one id for every try and retries only a lost connection", async () => {
    const { createPostOnce } = await import("@/lib/community.queries");
    rpcAnswers = [
      { data: null, error: { message: "TypeError: Failed to fetch" } },
      { data: { id: "p1", existing: true }, error: null },
    ];
    const res = await createPostOnce({ _caption: "PR day" });
    expect(res.data).toEqual({ id: "p1", existing: true });
    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[0]._client_id).toBeTruthy();
    expect(rpcCalls[1]._client_id).toBe(rpcCalls[0]._client_id);
  });

  it("a refusal isn't retried, and before the database change it posts as before", async () => {
    const { createPostOnce } = await import("@/lib/community.queries");
    rpcAnswers = [{ data: null, error: { message: "That's a lot of posts today. Try again tomorrow." } }];
    expect((await createPostOnce({ _caption: "x" })).error.message).toContain("a lot of posts");
    expect(rpcCalls).toHaveLength(1);
    rpcCalls.length = 0;
    rpcAnswers = [{ data: null, error: { code: "PGRST202", message: "Could not find the function" } }, { data: { id: "p2" }, error: null }];
    expect((await createPostOnce({ _caption: "x" })).data).toEqual({ id: "p2" });
    expect(rpcCalls[1]).not.toHaveProperty("_client_id");
  });

  it("the database returns the poster's own post for a repeated id, even when two tries race", () => {
    const sql = read("drizzle/migrations/0064_crew_post_once.sql");
    expect(sql).toContain("DROP FUNCTION IF EXISTS public.community_create_post(text, jsonb, text, boolean, uuid);");
    expect(sql).toContain("_shared_post_id uuid DEFAULT NULL, _client_id uuid DEFAULT NULL)");
    expect(sql).toContain("WHERE p.id = _client_id AND p.author_user_id = public.community_main_account(uid);");
    expect(sql).toContain("VALUES (coalesce(_client_id, gen_random_uuid()), v_author,");
    expect(sql).toContain("EXCEPTION WHEN unique_violation THEN");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.community_create_post(text, jsonb, text, boolean, uuid, uuid) TO authenticated, service_role;");
    // the rest of the function is unchanged: the daily limit and media still apply
    expect(sql).toContain(">= 25 THEN");
    expect(sql).toContain("PERFORM public.community_apply_media(v_id, v_media);");
    const journal = JSON.parse(read("drizzle/migrations/meta/_journal.json"));
    expect(journal.entries.map((e: { tag: string }) => e.tag)).toContain("0064_crew_post_once");
  });
});

describe("the coach block editor", () => {
  const src = read("src/routes/_authenticated/admin/blocks.$blockId.tsx");

  it("adds a new exercise once even when a save is retried after a lost answer", () => {
    expect(src).toContain("if (!cr._newId) cr._newId = crypto.randomUUID();");
    expect(src).toContain(".insert({ id: cr._newId, day_id: cd._dbId, ...desired })");
    expect(src).toContain('if (error.code !== "23505") throw error;');
    // a copied row never shares a new row's id
    expect(src).toContain("if (r._dbId || (r._newId && seenNew.has(r._newId))) delete r._newId;");
  });

  it("offers unsaved changes back only onto the block exactly as they left it", () => {
    expect(src).toContain("const autosaveValue = useMemo(() => ({ name, payload, base: baseFpRef.current }), [name, payload]);");
    expect(src).toContain("equals: (a, b) => a.name === b.name && JSON.stringify(a.payload) === JSON.stringify(b.payload),");
    expect(src).toContain("if (d && differs && d.value.base && d.value.base === baseFpRef.current) setLeftover(");
    expect(src).toContain("data-draft-recovery");
  });
});
