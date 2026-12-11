import { describe, expect, it } from "vitest";
import { OLD_DELTA_PAGE, OLD_PROJECT_URL, oldDeltaPage } from "@/lib/backend-move/old-delta.server";

const W = { since: "2026-12-10T23:00:00+00:00", until: "2026-12-11T19:07:00+00:00" };

function fetcher(responses: Array<{ status: number; body: unknown }>) {
  const urls: string[] = [];
  const keys: string[] = [];
  return {
    urls,
    keys,
    f: async (url: string, init: RequestInit) => {
      urls.push(url);
      keys.push((init.headers as Record<string, string>).apikey);
      const r = responses.shift()!;
      return new Response(JSON.stringify(r.body), { status: r.status });
    },
  };
}

describe("reading the gap from the old database", () => {
  it("asks for rows created or updated inside the window, a page at a time", async () => {
    const x = fetcher([{ status: 200, body: [{ id: 1 }] }]);
    const out = await oldDeltaPage({ table: "pl_days", ...W, offset: 0 }, "old-key", x.f);
    expect(out).toEqual({ rows: [{ id: 1 }], done: true, stamp: "created_or_updated" });
    expect(x.urls[0].startsWith(`${OLD_PROJECT_URL}/rest/v1/pl_days?select=*&or=(and(created_at.gt.`)).toBe(true);
    expect(x.urls[0]).toContain("updated_at.lte.");
    expect(x.urls[0]).toContain(`&limit=${OLD_DELTA_PAGE}`);
    expect(x.keys).toEqual(["old-key"]);
  });

  it("falls back to created rows when the table has no updated_at", async () => {
    const x = fetcher([{ status: 400, body: { code: "42703" } }, { status: 200, body: [] }]);
    const out = await oldDeltaPage({ table: "messages", ...W }, "k", x.f);
    expect(out).toEqual({ rows: [], done: true, stamp: "created" });
    expect(x.urls[1]).toContain("select=*&created_at.gt.");
    expect(x.urls[1]).toContain("&created_at.lte.");
    expect(x.urls[1]).not.toContain("updated_at");
  });

  it("refuses anything but a plain table name and a real window", async () => {
    const x = fetcher([]);
    for (const table of ["pl_days;drop", "../x", "Users", "", 5]) {
      expect(await oldDeltaPage({ table, ...W }, "k", x.f)).toEqual({ error: "bad_table" });
    }
    expect(await oldDeltaPage({ table: "a", since: W.until, until: W.since }, "k", x.f)).toEqual({ error: "bad_window" });
    expect(await oldDeltaPage({ table: "a", since: "yesterday", until: W.until }, "k", x.f)).toEqual({ error: "bad_window" });
    expect(await oldDeltaPage({ table: "a", ...W, offset: -1 }, "k", x.f)).toEqual({ error: "bad_offset" });
    expect(x.urls).toEqual([]);
  });

  it("reports an API failure without rows", async () => {
    const x = fetcher([{ status: 401, body: {} }]);
    expect(await oldDeltaPage({ table: "a", ...W }, "k", x.f)).toEqual({ error: "old_api_401" });
  });
});
