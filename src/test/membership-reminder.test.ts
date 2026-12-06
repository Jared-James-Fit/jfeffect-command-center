import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: db }));
const start = Date.UTC(2026, 11, 6, 18);
const month = 30 * 86_400_000;
const key = "membership-personal-use:";
type Row = { user_id: string; seen_at: string; feature_key: string };
const receipts = new Map<string, Row>();
const device = new Map<string, string>();

let api: typeof import("@/lib/membership-reminder");
let lookup = vi.fn();
let write = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(start);
  device.clear();
  receipts.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => device.get(k) ?? null,
    setItem: (k: string, value: string) => device.set(k, value),
  });
  lookup = vi.fn(async (userId: string, featureKey?: string) => {
    const latest = [...receipts.values()].filter((r) => r.user_id === userId && (!featureKey || r.feature_key === featureKey))
      .sort((a, b) => b.seen_at.localeCompare(a.seen_at))[0] ?? null;
    return { data: latest, error: null };
  });
  write = vi.fn(async (row: Row) => {
    const id = row.user_id + row.feature_key;
    if (receipts.has(id)) return { data: null, error: null };
    receipts.set(id, row);
    return { data: { seen_at: row.seen_at }, error: null };
  });
  db.from.mockImplementation((table) => {
    expect(table).toBe("feature_announcement_views");
    let owner = "";
    let featureKey: string | undefined;
    let inserted: Row | undefined;
    const query = {
      select: () => query,
      eq: (col: string, value: string) => {
        if (col === "user_id") owner = value;
        else if (col === "feature_key") featureKey = value;
        else throw new Error("Unexpected filter " + col);
        return query;
      },
      like: (col: string, value: string) => { expect([col, value]).toEqual(["feature_key", key + "v1:%"]); return query; },
      order: () => query,
      limit: () => query,
      abortSignal: () => query,
      maybeSingle: () => inserted ? write(inserted) : lookup(owner, featureKey),
      upsert: (row: Row, options: object) => {
        expect(options).toEqual({ onConflict: "user_id,feature_key", ignoreDuplicates: true });
        expect(row.feature_key).toMatch(/^membership-personal-use:v1:\d+$/);
        inserted = row;
        return query;
      },
    };
    return query;
  });
  api = await import("@/lib/membership-reminder");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("monthly membership reminder", () => {
  it("shows at launch, then exactly 30 days after the tap across devices", async () => {
    expect(await api.shouldShowMembershipReminder("member")).toBe(true);
    api.acknowledgeMembershipReminder("member");
    await vi.advanceTimersByTimeAsync(0);
    device.clear();
    vi.resetModules();
    api = await import("@/lib/membership-reminder");
    vi.setSystemTime(start + month - 1);
    expect(await api.shouldShowMembershipReminder("member")).toBe(false);
    vi.setSystemTime(start + month);
    expect(await api.shouldShowMembershipReminder("member")).toBe(true);
  });

  it("keeps every monthly acknowledgement in the account history, including a delayed offline receipt", async () => {
    write.mockRejectedValueOnce(new Error("offline"));
    api.acknowledgeMembershipReminder("member");
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(start + month);
    api.acknowledgeMembershipReminder("member");
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(start + 2 * month);
    api.acknowledgeMembershipReminder("member");
    await vi.advanceTimersByTimeAsync(0);
    expect([...receipts.values()].map((row) => [row.feature_key, row.seen_at])).toEqual(
      [0, 1, 2].map((n) => [key + "v1:" + (n + 1), new Date(start + n * month).toISOString()]),
    );
  });

  it("uses the first immutable receipt for two devices tapping the same cycle on different days", async () => {
    expect(await api.shouldShowMembershipReminder("member")).toBe(true);
    const stamp = new Date(start).toISOString();
    const featureKey = key + "v1:1";
    // The other device completed the same prompt after the current device checked.
    receipts.set("member" + featureKey, { user_id: "member", feature_key: featureKey, seen_at: stamp });
    vi.setSystemTime(start + 86_400_000);
    api.acknowledgeMembershipReminder("member");
    await vi.advanceTimersByTimeAsync(0);
    expect(receipts.size).toBe(1);
    expect(JSON.parse(device.get(key + "member")!)).toEqual([{ at: start, cycle: 1, pending: false }]);
    vi.setSystemTime(start + month);
    expect(await api.shouldShowMembershipReminder("member")).toBe(true);
  });

  it("keeps coach, member, and admin acknowledgements independent on a shared device", async () => {
    api.acknowledgeMembershipReminder("coach");
    expect(await api.shouldShowMembershipReminder("athlete")).toBe(true);
    expect(await api.shouldShowMembershipReminder("admin")).toBe(true);
    expect(await api.shouldShowMembershipReminder("coach")).toBe(false);
    expect(write.mock.calls.map(([row]) => row.user_id)).toEqual(["coach"]);
  });

  it("unlocks immediately during an unresponsive save and ignores double taps", async () => {
    write.mockReturnValueOnce(new Promise(() => {}));
    api.acknowledgeMembershipReminder("member");
    api.acknowledgeMembershipReminder("member");
    expect(await api.shouldShowMembershipReminder("member")).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    api.retryMembershipReminderSync("member");
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[0]).toEqual(write.mock.calls[1]);
  });

  it("retains an offline tap across reload and retries using the original time", async () => {
    write.mockRejectedValueOnce(new Error("offline"));
    api.acknowledgeMembershipReminder("member");
    await vi.advanceTimersByTimeAsync(0);
    expect(receipts.size).toBe(0);
    vi.resetModules();
    api = await import("@/lib/membership-reminder");
    vi.setSystemTime(start + 5 * 86_400_000);
    expect(await api.shouldShowMembershipReminder("member")).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect([...receipts.values()][0].seen_at).toBe(new Date(start).toISOString());
    expect(JSON.parse(device.get(key + "member")!)).toEqual([{ at: start, cycle: 1, pending: false }]);
  });

  it("retains the acknowledgement for the session if browser storage is denied", async () => {
    const denied = () => { throw new Error("Storage blocked"); };
    vi.stubGlobal("localStorage", { getItem: denied, setItem: denied });
    write.mockRejectedValue(new Error("Offline"));
    api.acknowledgeMembershipReminder("athlete");
    expect(await api.shouldShowMembershipReminder("athlete")).toBe(false);
  });

  it("skips the reminder if account history is unavailable or its lookup hangs", async () => {
    lookup.mockResolvedValueOnce({ data: null, error: new Error("Network error") });
    expect(await api.shouldShowMembershipReminder("athlete")).toBe(false);
    lookup.mockReturnValueOnce(new Promise(() => {}));
    const first = api.shouldShowMembershipReminder("athlete");
    const second = api.shouldShowMembershipReminder("athlete");
    expect(first).toBe(second);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await first).toBe(false);
    expect(await api.shouldShowMembershipReminder("athlete")).toBe(true);
  });

  it("respects acknowledgement in a second tab while a lookup is in flight", async () => {
    let resolve!: (value: object) => void;
    lookup.mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const showing = api.shouldShowMembershipReminder("member");
    device.set(key + "member", JSON.stringify([{ at: start, cycle: 1, pending: true }]));
    resolve({ data: null, error: null });
    expect(await showing).toBe(false);
  });
});
