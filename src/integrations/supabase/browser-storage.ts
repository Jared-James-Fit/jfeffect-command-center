/**
 * Where the browser keeps the sign-in session: localStorage, or nothing (the
 * session then lives in memory) when the browser blocks storage. This is what
 * Lovable's generated previewAuthStorage returned on every host but its own
 * framed editor previews, which JF Effect no longer uses.
 */
export function browserAuthStorage(): Storage | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const storage = window.localStorage;
    // Storage at its quota still holds a session to restore, so probe with a read.
    storage.getItem("__jf_storage_probe__");
    return storage;
  } catch {
    return undefined;
  }
}
