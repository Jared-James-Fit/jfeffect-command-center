import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { optionalStep, readCompleteRoster, retryRead, isRetryableReadError, unwrap } from "@/lib/clients-directory-resilience";
import { directoryListView, directoryRetry } from "@/lib/directory-query";
import { loadErrorKind, shouldRetryQuery } from "@/lib/loading/load-state";
import { shouldPersistQuery } from "@/lib/query-persister";

describe("the lists keep their rows when a refresh fails", () => {
  it("shows the error card only with nothing to show", () => {
    expect(directoryListView({ hasData: false, isError: true, isFetching: false })).toEqual({ view: "error", refreshFailed: false });
    expect(directoryListView({ hasData: false, isError: false, isFetching: true })).toEqual({ view: "loading", refreshFailed: false });
    expect(directoryListView({ hasData: true, isError: true, isFetching: false })).toEqual({ view: "rows", refreshFailed: true });
    expect(directoryListView({ hasData: true, isError: true, isFetching: true })).toEqual({ view: "rows", refreshFailed: false });
    expect(directoryListView({ hasData: true, isError: false, isFetching: false })).toEqual({ view: "rows", refreshFailed: false });
  });

  it("a list that loaded, then failed to refresh, still has its rows and asks for a quiet note", async () => {
    let calls = 0;
    const read = async () => {
      calls += 1;
      if (calls > 1) throw new Error("remaining connection slots are reserved");
      return { rows: ["Marc", "Devin"] };
    };
    const client = new QueryClient();
    const observer = new QueryObserver(client, { queryKey: ["clients-directory", "t"], queryFn: read, retry: false });
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBeTruthy());
    await observer.refetch();
    const q = observer.getCurrentResult();
    stop();
    expect(q.isError).toBe(true);
    expect(q.data?.rows).toEqual(["Marc", "Devin"]);
    expect(directoryListView({ hasData: !!q.data, isError: q.isError, isFetching: q.isFetching })).toEqual({ view: "rows", refreshFailed: true });
  });

  it("both pages read the shared rule and settings", () => {
    for (const file of ["src/routes/_authenticated/admin/clients.index.tsx", "src/components/members/members-directory.tsx"]) {
      const src = readFileSync(file, "utf8");
      expect(src).toContain("directoryListView(");
      expect(src).toContain("RefreshFailedNote");
      expect(src).toContain("retry: directoryRetry");
      expect(src).toContain("staleTime: DIRECTORY_STALE_MS");
      expect(src).not.toMatch(/\{isError \? \(/);
    }
  });
});

describe("the server keeps the core rows when an extra lookup fails", () => {
  it("an enrichment failure is logged and its fallback used", async () => {
    const log = vi.fn();
    const rows = [{ id: "a" }, { id: "b" }];
    const photos = await optionalStep("photos", async () => { throw new Error("permission denied for table community_profiles"); }, [] as unknown[], log);
    const grouping = await optionalStep("service grouping", async () => { throw new Error("boom"); }, new Map<string, unknown>(), log);
    const out = rows.map((r, i) => ({ ...r, photo: (photos[i] as any)?.avatar_url ?? null, org: grouping.get(r.id) ?? null }));
    expect(out).toEqual([{ id: "a", photo: null, org: null }, { id: "b", photo: null, org: null }]);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("the server function wraps every extra lookup and no longer refuses a roster that moved", () => {
    const src = readFileSync("src/lib/clients-directory.functions.ts", "utf8");
    for (const step of ["handlingOverrideClientIds(db)", "readAdditionalMemberRows(context", "fillStaffAvatars(db"]) {
      const at = src.indexOf(step, src.indexOf(".handler("));
      expect(src.slice(Math.max(0, at - 260), at)).toContain("optionalStep");
    }
    expect(src).toContain('optionalStep<Awaited<ReturnType<typeof loadServiceOrganizations>>>("service grouping"');
    expect(src).not.toContain("Couldn't read the complete client roster");
    expect(src).toContain("readCompleteRoster(");
  });

  it("a roster that changed between page reads is read once more, then returned", async () => {
    const answers = [{ rows: [1, 2], total: 3 }, { rows: [1, 2, 3], total: 3 }];
    const read = vi.fn(async () => answers.shift()!);
    expect(await readCompleteRoster(read)).toEqual([1, 2, 3]);
    expect(read).toHaveBeenCalledTimes(2);
    const still = vi.fn(async () => ({ rows: [1, 2], total: 3 }));
    expect(await readCompleteRoster(still)).toEqual([1, 2]);
    expect(still).toHaveBeenCalledTimes(2);
    let n = 0;
    const flaky = async () => { if (n++) throw new Error("x"); return { rows: [1], total: 2 }; };
    expect(await readCompleteRoster(flaky)).toEqual([1]);
  });

  it("the core read is tried again when the database is busy, never after a refusal", async () => {
    const sleep = vi.fn(async () => {});
    let n = 0;
    expect(await retryRead(async () => { if (!n++) throw new Error("remaining connection slots are reserved"); return "ok"; }, { sleep })).toBe("ok");
    const refused = vi.fn(async () => { throw Object.assign(new Error("permission denied for function x"), { code: "42501" }); });
    await expect(retryRead(refused, { sleep })).rejects.toThrow("permission denied");
    expect(refused).toHaveBeenCalledTimes(1);
    expect(isRetryableReadError(new Error("not authenticated"))).toBe(false);
    expect(() => unwrap({ data: null, error: { message: "nope", code: "57014" } })).toThrow("nope");
    expect(unwrap({ data: 5, error: null })).toBe(5);
  });
});

describe("retries and the saved copy", () => {
  it("a busy database, a timeout or a dropped connection gets two more tries", () => {
    for (const msg of ["remaining connection slots are reserved for roles with the SUPERUSER attribute", "canceling statement due to statement timeout", "Failed to fetch", "Internal Server Error"]) {
      const err = msg === "Failed to fetch" ? new TypeError(msg) : new Error(msg);
      expect(shouldRetryQuery(0, err)).toBe(true);
      expect(shouldRetryQuery(1, err)).toBe(true);
      expect(shouldRetryQuery(2, err)).toBe(false);
      expect(directoryRetry(1, err)).toBe(true);
    }
    expect(loadErrorKind(new Error("remaining connection slots are reserved"))).toBe("server");
    expect(directoryRetry(1, new Error("something unexpected"))).toBe(true);
    expect(directoryRetry(2, new Error("something unexpected"))).toBe(false);
    expect(directoryRetry(0, { status: 403, message: "Forbidden" })).toBe(false);
  });

  it("a roster read while viewing as a coach is never saved on the device", () => {
    const q = { queryKey: ["clients-directory", "u1", null], state: { status: "success", data: { rows: [] } } };
    expect(shouldPersistQuery(q)).toBe(true);
    expect(shouldPersistQuery({ ...q, meta: { persist: false } })).toBe(false);
    expect(shouldPersistQuery({ queryKey: ["admin-account-directory"], state: { status: "success", data: { rows: [] } } })).toBe(true);
  });
});
