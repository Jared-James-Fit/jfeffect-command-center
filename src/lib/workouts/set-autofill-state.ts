/** Per-login cache. Old builds stored plain "on"/"off" as an explicit device choice. */
const prefix = "jf-workout-set-autofill:";
type Flag = "on" | "off";
type Entry = Flag | `saved-${Flag}` | `pending-${Flag}`;
const memory = new Map<string, string>();
const tab = Math.random().toString(36).slice(2);
let revision = 0;
const listeners = new Set<() => void>();
const saving = new Map<string, Promise<void>>();

function record(id: string | undefined): string | null {
  if (!id) return null;
  if (memory.has(id)) return memory.get(id)!;
  try { return window.localStorage.getItem(prefix + id); } catch { return null; }
}

export function cachedAutofill(id: string | undefined): Entry | null {
  const value = record(id)?.split("|", 1)[0];
  return value && /^(saved-|pending-)?(on|off)$/.test(value) ? value as Entry : null;
}

export function autofillValue(entry: Entry | null): boolean | undefined {
  return entry === null ? undefined : entry.endsWith("on");
}

export function ownAutofill(entry: Entry | null, remote: boolean | undefined, metadata: Record<string, unknown> | undefined): boolean {
  return autofillValue(entry) ?? remote ?? (!!metadata && metadata.workout_set_autofill !== false);
}

function remember(id: string, entry: Entry) {
  // The token distinguishes an intervening on → off → on in any tab.
  const value = `${entry}|${tab}:${++revision}`;
  try {
    window.localStorage.setItem(prefix + id, value);
    memory.delete(id);
  } catch {
    memory.set(id, value);
  }
  listeners.forEach((listener) => listener());
}

export function subscribeAutofill(listener: () => void) {
  listeners.add(listener);
  const changed = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(prefix)) listener();
  };
  window.addEventListener("storage", changed);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", changed);
  };
}

export function queueAutofill(id: string, enabled: boolean) {
  remember(id, enabled ? "pending-on" : "pending-off");
}

type Save = (enabled: boolean) => Promise<void>;

/** Coalesce rapid switches, retry a failed choice on the next sync. */
export function flushAutofill(id: string, save: Save): Promise<void> {
  const inFlight = saving.get(id);
  if (inFlight) return inFlight;
  if (!cachedAutofill(id)?.startsWith("pending-")) return Promise.resolve();
  const drain = async () => {
    let requested = cachedAutofill(id);
    while (requested?.startsWith("pending-")) {
      const enabled = autofillValue(requested)!;
      await save(enabled);
      const latest = cachedAutofill(id);
      if (latest === requested) {
        remember(id, enabled ? "saved-on" : "saved-off");
      } else if (latest && !latest.startsWith("pending-") && autofillValue(latest) !== enabled) {
        // Another tab saved a newer switch while this request was in flight.
        queueAutofill(id, autofillValue(latest)!);
      }
      requested = cachedAutofill(id);
    }
  };
  // Tabs share one writer, including an old tab catching up after losing its connection.
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  const draining = locks ? locks.request(prefix + id, drain) : drain();
  const task = Promise.resolve(draining).finally(() => saving.delete(id));
  saving.set(id, task);
  return task;
}

export async function syncAutofill(id: string, read: () => Promise<boolean | null>, save: Save) {
  await flushAutofill(id, save);
  const before = cachedAutofill(id);
  const start = record(id);
  const saved = await read();
  if (start !== record(id) || before?.startsWith("pending-")) return;
  if (saved === null && (before === "on" || before === "off")) {
    queueAutofill(id, before === "on");
    await flushAutofill(id, save);
  } else {
    remember(id, saved === false ? "saved-off" : "saved-on");
  }
}
