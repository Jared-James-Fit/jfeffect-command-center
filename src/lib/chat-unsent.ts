// The words of a chat message that hasn't landed yet, kept on the phone.
//
// A sent message clears the composer at once and lives in the in-memory outbox
// (use-chat-outbox.ts) until the insert lands. Closing the app while it was
// still sending, or after it failed, lost the words for good. Each send is
// remembered here (by its own message id, which the insert uses as the row's
// key) and forgotten once it lands or is discarded. When the thread opens
// again and the message isn't in it, the words go back into the composer:
// never re-sent by themselves, so nothing old goes out unseen.

export type UnsentMessage = { id: string; scope: string; text: string; at: number };

const KEY = "jf-chat-unsent-v1";
/** Older than this, the words are no longer worth bringing back. */
export const UNSENT_KEEP_MS = 3 * 24 * 60 * 60_000;
const MAX = 50;

function read(): UnsentMessage[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(parsed) ? (parsed as UnsentMessage[]).filter((m) => m && typeof m.id === "string" && typeof m.text === "string") : [];
  } catch {
    return [];
  }
}

function write(list: UnsentMessage[]) {
  if (typeof localStorage === "undefined") return;
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
    else localStorage.removeItem(KEY);
  } catch { /* full or private mode: memory only, as before */ }
}

/** The thread's key for these (who is signed in + which thread). */
export function unsentScope(parts: readonly unknown[]): string {
  return JSON.stringify(parts);
}

export function rememberUnsent(scope: string, id: string, text: string, now = Date.now()) {
  if (!text.trim()) return;
  write([...read().filter((m) => m.id !== id && now - m.at < UNSENT_KEEP_MS), { id, scope, text, at: now }]);
}

export function forgetUnsent(id: string) {
  const list = read();
  if (list.some((m) => m.id === id)) write(list.filter((m) => m.id !== id));
}

/**
 * The words to bring back for this thread: remembered sends that aren't in the
 * thread (by id) and aren't still in this session's outbox. Taken: forgotten
 * here once returned. Only those the loaded history reaches back to are
 * judged (`oldestLoaded`), so a landed message is never mistaken for a lost one.
 */
export function takeUnsent(
  scope: string,
  opts: { inThread: (id: string) => boolean; inOutbox: (id: string) => boolean; oldestLoaded: number | null; now?: number },
): UnsentMessage[] {
  const now = opts.now ?? Date.now();
  const list = read();
  const back: UnsentMessage[] = [];
  const keep: UnsentMessage[] = [];
  for (const m of list) {
    if (now - m.at >= UNSENT_KEEP_MS) continue;
    if (m.scope !== scope || opts.inOutbox(m.id)) { keep.push(m); continue; }
    if (opts.inThread(m.id)) continue; // it landed
    if (opts.oldestLoaded != null && m.at < opts.oldestLoaded) { keep.push(m); continue; }
    back.push(m);
  }
  if (back.length || keep.length !== list.length) write(keep);
  return back.sort((a, b) => a.at - b.at);
}

/** Signed out: their words go with them. */
export function clearUnsent() {
  write([]);
}
