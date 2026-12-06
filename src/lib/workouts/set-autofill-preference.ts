import { useCallback, useSyncExternalStore } from "react";

const prefix = "jf-workout-set-autofill:";
const listeners = new Set<() => void>();
// A browser may allow reads while refusing writes. Keep a choice made there
// for the current session, still isolated to the person using the logger.
const sessionOnly = new Map<string, boolean>();

export function readSetAutofill(userId: string | undefined): boolean {
  if (!userId) return true;
  const fallback = sessionOnly.get(userId);
  if (fallback !== undefined) return fallback;
  try {
    return window.localStorage.getItem(prefix + userId) !== "off";
  } catch {
    return true;
  }
}

export function writeSetAutofill(userId: string | undefined, enabled: boolean) {
  if (!userId) return;
  try {
    window.localStorage.setItem(prefix + userId, enabled ? "on" : "off");
    sessionOnly.delete(userId);
  } catch {
    sessionOnly.set(userId, enabled);
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(prefix)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** One choice per account on this device, shared by List and Focus. */
export function useSetAutofill(userId: string | undefined) {
  const enabled = useSyncExternalStore(subscribe, () => readSetAutofill(userId), () => true);
  const setEnabled = useCallback((next: boolean) => writeSetAutofill(userId, next), [userId]);
  return [enabled, setEnabled] as const;
}
