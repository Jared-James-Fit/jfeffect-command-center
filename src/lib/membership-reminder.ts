import { supabase } from "@/integrations/supabase/client";

import { MEMBERSHIP_REMINDER_RECEIPT_PREFIX } from "@/lib/membership-reminder-policy";
export { MEMBERSHIP_REMINDER_RECEIPT_PREFIX } from "@/lib/membership-reminder-policy";
const VERSION = "v1:";
const INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;

type Receipt = { at: number; cycle: number; pending: boolean };
const memory = new Map<string, Map<number, Receipt>>();
const reading = new Map<string, Promise<boolean>>();
const writing = new Set<string>();

function merge(history: Map<number, Receipt>, receipt: Receipt) {
  const current = history.get(receipt.cycle);
  if (!current || (current.pending && !receipt.pending)
    || (current.pending && receipt.pending && receipt.at < current.at)) {
    history.set(receipt.cycle, receipt);
  }
}

function historyFor(userId: string): Map<number, Receipt> {
  let history = memory.get(userId);
  if (!history) {
    history = new Map();
    memory.set(userId, history);
  }
  try {
    const raw = localStorage.getItem(MEMBERSHIP_REMINDER_RECEIPT_PREFIX + userId);
    if (raw) {
      const records: unknown = JSON.parse(raw);
      if (Array.isArray(records)) {
        for (const r of records) {
          if (r && Number.isSafeInteger(r.at) && r.at > 0 && Number.isSafeInteger(r.cycle)
            && r.cycle > 0 && typeof r.pending === "boolean") merge(history, r);
        }
      }
    }
  } catch { /* A blocked or unavailable storage must never prevent entry. */ }
  return history;
}

function remember(userId: string, receipt: Receipt) {
  const history = historyFor(userId);
  merge(history, receipt);
  try { localStorage.setItem(MEMBERSHIP_REMINDER_RECEIPT_PREFIX + userId, JSON.stringify([...history.values()])); } catch { /* memory still works */ }
}

function latestReceipt(userId: string): Receipt | undefined {
  let latest: Receipt | undefined;
  for (const r of historyFor(userId).values()) if (!latest || r.cycle > latest.cycle) latest = r;
  return latest;
}

export function hasRecentMembershipAcknowledgement(userId: string): boolean {
  const latest = latestReceipt(userId);
  return !!latest && Date.now() - latest.at < INTERVAL_MS;
}

/** Bound the check even if obtaining an auth token stalls before fetch starts. */
async function withDeadline<T>(task: (signal: AbortSignal) => PromiseLike<T>, ms: number): Promise<T | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => { resolve(undefined); controller.abort(); }, ms);
      }),
      task(controller.signal),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function checkAccount(userId: string): Promise<boolean> {
  try {
    const result = await withDeadline((signal) => supabase
      .from("feature_announcement_views")
      .select("seen_at,feature_key")
      .eq("user_id", userId)
      .like("feature_key", MEMBERSHIP_REMINDER_RECEIPT_PREFIX + VERSION + "%")
      .order("seen_at", { ascending: false })
      .limit(1)
      .abortSignal(signal)
      .maybeSingle(), 1500);
    if (!result || result.error) return false;
    if (result.data) {
      const at = Date.parse(result.data.seen_at);
      const cycle = Number(result.data.feature_key.slice((MEMBERSHIP_REMINDER_RECEIPT_PREFIX + VERSION).length));
      if (!Number.isFinite(at) || !Number.isSafeInteger(cycle) || cycle < 1) return false;
      remember(userId, { at, cycle, pending: false });
    }
    // A tap in another tab (or while this read was pending) also wins.
    return !hasRecentMembershipAcknowledgement(userId);
  } catch {
    return false;
  }
}

/** Call at signed-in entry, scoped to the authenticated account and never a viewed profile. */
export function shouldShowMembershipReminder(userId: string): Promise<boolean> {
  retryMembershipReminderSync(userId);
  if (hasRecentMembershipAcknowledgement(userId)) return Promise.resolve(false);
  const existing = reading.get(userId);
  if (existing) return existing;
  const check = checkAccount(userId).finally(() => { reading.delete(userId); });
  reading.set(userId, check);
  return check;
}

async function flushReceipts(userId: string) {
  if (writing.has(userId)) return;
  writing.add(userId);
  try {
    for (const receipt of historyFor(userId).values()) {
      if (!receipt.pending) continue;
      const featureKey = MEMBERSHIP_REMINDER_RECEIPT_PREFIX + VERSION + receipt.cycle;
      // Both devices base the cycle on the preceding receipt, including if their taps
      // straddle midnight. The primary key lets only the first tap create the row.
      const result = await withDeadline((signal) => supabase.from("feature_announcement_views").upsert(
        { user_id: userId, feature_key: featureKey, seen_at: new Date(receipt.at).toISOString() },
        { onConflict: "user_id,feature_key", ignoreDuplicates: true },
      ).select("seen_at").abortSignal(signal).maybeSingle(), 5000);
      if (!result || result.error) return;
      let stamp = result.data?.seen_at;
      if (!stamp) {
        // A retry or a second device lost the insert race. Keep the original tap time.
        const existing = await withDeadline((signal) => supabase.from("feature_announcement_views")
          .select("seen_at").eq("user_id", userId).eq("feature_key", featureKey)
          .abortSignal(signal).maybeSingle(), 5000);
        if (!existing || existing.error || !existing.data) return;
        stamp = existing.data.seen_at;
      }
      const at = Date.parse(stamp);
      if (!Number.isFinite(at)) return;
      remember(userId, { at, cycle: receipt.cycle, pending: false });
    }
  } catch { /* Retry the complete queue on a later entry or when connectivity returns. */ }
  finally { writing.delete(userId); }
}

export function retryMembershipReminderSync(userId: string): void {
  void flushReceipts(userId);
}

/** Return immediately. The member's ability to use the app never waits on the database. */
export function acknowledgeMembershipReminder(userId: string): void {
  if (!hasRecentMembershipAcknowledgement(userId)) {
    const previous = latestReceipt(userId);
    remember(userId, { at: Date.now(), cycle: (previous?.cycle ?? 0) + 1, pending: true });
  }
  retryMembershipReminderSync(userId);
}
