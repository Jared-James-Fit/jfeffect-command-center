// Durable client-side queue for workout log writes that must survive
// network blips and page reloads. Wraps any async mutation in a retry
// envelope keyed by a stable id (so the same set/notes save is replaced
// instead of duplicated). Persisted to localStorage and replayed on mount,
// reconnect, and every 10s while items remain.
//
// On the 3rd consecutive failure for a single item, it fires an `onStuck`
// callback so the page can escalate (toast + support-alert report).

import { useSyncExternalStore } from "react";

export type QueueStatus = "idle" | "syncing" | "synced" | "failed" | "stuck";

type QueueItem = {
  id: string;
  label: string;
  /** Serialized payload — opaque to the queue; only the handler reads it. */
  payload: any;
  /** Handler key registered via `registerQueueHandler`. */
  handlerKey: string;
  attempts: number;
  lastError: string | null;
  enqueuedAt: number;
  lastTriedAt: number | null;
  notBefore?: number;
  background?: boolean;
};

const STORE_KEY = "lov:wo-queue:v1";
export const STUCK_AFTER = 3;
/** The finished-workout handler (offline/workout-completion-sync.ts): it runs last. */
const COMPLETION_HANDLER = "workout_completion_finish";

/** "defer": not ready to run yet (it waits for something else); not a failed try. */
export type QueueHandlerResult = void | "defer";
type Handler = (payload: any) => Promise<QueueHandlerResult>;
const handlers = new Map<string, Handler>();
const backgroundInFlight = new Set<string>();
let stuckListener: ((item: QueueItem) => void) | null = null;

let items: QueueItem[] = load();
let running = false;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

// Cached snapshot for useSyncExternalStore. We MUST return a stable
// reference whenever underlying state hasn't changed, otherwise React
// re-renders forever ("Maximum update depth exceeded").
type AggregateSnapshot = { status: QueueStatus; pending: number; stuck: QueueItem[] };
let cachedSnapshot: AggregateSnapshot | null = null;
let cachedItemsRef: QueueItem[] | null = null;
let cachedRunning = false;

function getAggregateSnapshot(): AggregateSnapshot {
  if (cachedSnapshot && cachedItemsRef === items && cachedRunning === running) {
    return cachedSnapshot;
  }
  cachedItemsRef = items;
  cachedRunning = running;
  cachedSnapshot = {
    status: getAggregateStatus(),
    pending: items.filter((item) => !item.background).length,
    stuck: items.filter((i) => !i.background && i.attempts >= STUCK_AFTER),
  };
  return cachedSnapshot;
}

const SERVER_SNAPSHOT: AggregateSnapshot = { status: "synced", pending: 0, stuck: [] };

function load(): QueueItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as QueueItem[]) : [];
  } catch {
    return [];
  }
}

function persist() {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

function notify() {
  // Invalidate cache so the next getSnapshot() recomputes once.
  cachedSnapshot = null;
  for (const l of listeners) l();
}

export function registerQueueHandler(key: string, fn: Handler) {
  handlers.set(key, fn);
}

export function setStuckListener(cb: ((item: QueueItem) => void) | null) {
  stuckListener = cb;
}

export function enqueueOfflineWrite(args: {
  id: string;
  label: string;
  handlerKey: string;
  payload: any;
  notBefore?: number;
  background?: boolean;
}) {
  const existing = items.findIndex((i) => i.id === args.id);
  const item: QueueItem = {
    id: args.id,
    label: args.label,
    handlerKey: args.handlerKey,
    payload: args.payload,
    attempts: existing >= 0 ? items[existing].attempts : 0,
    lastError: null,
    enqueuedAt: existing >= 0 ? items[existing].enqueuedAt : Date.now(),
    lastTriedAt: null,
    notBefore: args.notBefore,
    background: args.background,
  };
  if (existing >= 0) items[existing] = item;
  else items.push(item);
  const stored = persist();
  notify();
  void runQueue();
  return stored;
}

function schedulePending() {
  const pending = items.filter((item) => !backgroundInFlight.has(item.id));
  if (pending.length === 0) return;
  const earliest = Math.min(...pending.map((item) => item.notBefore ?? 0));
  scheduleRetry(Math.max(10_000, earliest - Date.now()));
}

async function runItem(item: QueueItem, handler: Handler) {
  item.attempts += 1;
  item.lastTriedAt = Date.now();
  persist();
  notify();
  try {
    if ((await handler(item.payload)) === "defer") {
      // waiting its turn: it stays, and the wait never counts toward "stuck"
      item.attempts = Math.max(0, item.attempts - 1);
      item.lastTriedAt = null;
      persist();
      notify();
      return;
    }
    items = items.filter((candidate) => candidate !== item);
    persist();
    notify();
  } catch (e: any) {
    item.lastError = (e?.message ?? String(e)).slice(0, 500);
    if (item.background) item.notBefore = Date.now() + 60_000;
    persist();
    notify();
    if (!item.background && item.attempts >= STUCK_AFTER) {
      try { stuckListener?.(item); } catch { /* the write still retries */ }
    }
  }
}

export async function runQueue() {
  if (running || items.length === 0) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    scheduleRetry(8000);
    return;
  }
  const now = Date.now();
  // A finished workout goes after the day's sets and notes waiting with it, so
  // it's scored on everything that was logged (stable order otherwise).
  const due = items
    .filter((item) => (item.notBefore ?? 0) <= now && !backgroundInFlight.has(item.id))
    .sort((a, b) => Number(a.handlerKey === COMPLETION_HANDLER) - Number(b.handlerKey === COMPLETION_HANDLER));
  if (due.length === 0) {
    schedulePending();
    return;
  }
  running = true;
  notify();
  try {
    for (const item of due) {
      const handler = handlers.get(item.handlerKey);
      if (!handler || !items.includes(item)) continue;
      if (item.background) {
        backgroundInFlight.add(item.id);
        void runItem(item, handler).finally(() => {
          backgroundInFlight.delete(item.id);
          schedulePending();
        });
      } else {
        await runItem(item, handler);
      }
    }
  } finally {
    running = false;
    notify();
    schedulePending();
  }
}

function scheduleRetry(ms: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void runQueue();
  }, ms);
}

/**
 * A newer save of the same thing landed: drop its queued (older) copy, which
 * would otherwise replay over it on the next run.
 */
export function supersedeOfflineWrite(id: string) {
  if (!items.some((i) => i.id === id)) return;
  items = items.filter((i) => i.id !== id);
  persist();
  notify();
}

export function clearStuckItem(id: string) {
  items = items.filter((i) => i.id !== id);
  persist();
  notify();
}

export function getQueueSnapshot() {
  return items.slice();
}

export function getAggregateStatus(): QueueStatus {
  const visible = items.filter((item) => !item.background);
  if (visible.length === 0) return "synced";
  if (running) return "syncing";
  if (visible.some((i) => i.attempts >= STUCK_AFTER)) return "stuck";
  if (visible.some((i) => i.attempts > 0)) return "failed";
  return "idle";
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => void runQueue());
  // Kick once on import so any pending items from the previous session try ASAP.
  setTimeout(() => void runQueue(), 1500);
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useQueueAggregateStatus(): {
  status: QueueStatus;
  pending: number;
  stuck: QueueItem[];
} {
  return useSyncExternalStore(
    subscribe,
    getAggregateSnapshot,
    () => SERVER_SNAPSHOT,
  );
}

export function retryAllNow() {
  // Reset attempt counters so stuck items get a fresh chance.
  items = items.map((i) => ({ ...i, attempts: 0, lastError: null }));
  persist();
  notify();
  void runQueue();
}