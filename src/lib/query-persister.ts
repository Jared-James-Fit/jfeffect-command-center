import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import type { Persister } from "@tanstack/react-query-persist-client";
import { readStoredSession } from "@/lib/session-hint";
import { getCoachPovBoot } from "@/lib/pov/coach-pov-browser";

// Bumping the buster invalidates all previously persisted caches across
// every browser/PWA. Bump when the persisted query shapes change in a
// breaking way.
// Bumped to v4 to evict existing persisted exercise-library lists. Exercise
// data is mutable operational data; rehydrating a disk snapshot can hide a
// newly created exercise until the stale snapshot expires.
// v5 evicts persisted task lists (shared across devices, see below).
// v6 evicts persisted unread/thread lists that could light stale nav badges.
// v7 evicts every saved copy after a phone's admin app kept failing on a
// snapshot from an older build (a fresh browser loaded the same pages fine).
// v8 evicts saved copies holding expired signed photo links (the "?" boxes).
// v9 evicts saved Maps that came back as `{}` (the Hall of Strength's "T?.get is not a function").
// v10 refreshes persisted short names on Crew and Rankings.
export const QUERY_PERSIST_BUSTER = "v10";
export const QUERY_PERSIST_KEY = "jfeffect-rq-cache";
// Whose cache that is (a user id). Kept through sign-out on purpose: queries
// still running while signing out can save a little of the old account back,
// and the next person to sign in here must never see it.
export const QUERY_PERSIST_OWNER_KEY = "jfeffect-rq-cache-owner";
export const QUERY_PERSIST_MAX_AGE = 24 * 60 * 60 * 1000; // 24h

// Query keys we never want to persist to disk. These are either large,
// sensitive, or change too often for a cached copy to be useful.
const DO_NOT_PERSIST_PREFIXES = [
  // Private client POV results are short-lived and must never be restored from disk.
  "pov-crew",
  // The full exercise lists are mutable operational data. Rehydrating a disk
  // snapshot can hide exercises created in another tab or device, including
  // immediately after a successful save. Always obtain these lists fresh.
  "exercises",
  "exercises-min",
  "exercise-search-pool-lite",
  // AI reads of a described exercise: a session's worth, never worth a disk copy.
  "exercise-identify",
  // A program being imported: its file's text can be large and its status moves on the server.
  "program-import",
  // A set video's stored body read: tens of KB of packed landmarks, and the server can read it again.
  "lift-analysis-pose",
  // Two-step sign-in: whether this session is confirmed, its ways and trusted
  // devices are the server's answer every launch (a saved "confirmed" from
  // before the owner reset someone, or a device forgotten elsewhere, must
  // never be painted).
  "two-step-",
  // Tasks are edited from several devices at once. A 24h-old disk snapshot
  // made the phone show an outdated (or empty) list after a desktop edit.
  "tasks",
  "messages",
  "messenger-checkin",
  "messenger-your-week",
  "checkin-plan",
  "thread",
  // Unread state behind the nav badges. Keys aren't per-user and a disk
  // snapshot is up to 24h old, so a restored copy could light a badge for
  // another account on the same phone or for chats already read.
  "direct-threads",
  "crew-threads",
  "community-activity",
  // Who you follow: per person, and the keys aren't per-user.
  "community-follows",
  // Find athletes: who to suggest moves with every follow; searches are throwaway.
  "community-suggestions",
  "community-follow-back",
  "community-people-search",
  "community-username-check",
  "client-nav-badges",
  "conversation",
  "notifications",
  "event-popup-",
  "form-popup-",
  "setup-prompts-",
  "broadcasts-",
  // Agreement status gates a mandatory popup: a stale "unsigned" snapshot must never
  // flash on the phone after the client has signed.
  "coaching-agreement",
  "admin-agreement-form-",
  "admin-legal-form-evidence",
  "staff-form-requirements",
  "membership-agreement",
  "legal-status",
  "legal-history",
  // One-time "What's new" popups: seen state must always come fresh from the
  // server, never from a stale on-device snapshot.
  "feature-announcement",
  "admin-",
  "chat-gif-favorites",
  "chat-sound-favorites",
  // React Query's sync-storage persister uses JSON.stringify, which
  // silently turns Set/Map values into `{}`. This query stores a
  // `Set<string>` of favorite exercise ids; if we persist it, the next
  // page load rehydrates `favs` as a plain object and `favs.has(...)`
  // throws "h.has is not a function" during the program-builder render,
  // which the block editor's error boundary surfaces as
  // "Couldn't open this block". Keep it out of disk cache; the in-hook
  // localStorage fallback (writeFavCache) already provides instant load.
  "pl-exercise-favorites",
  // Exercise library pools must never be rehydrated from disk on a new
  // session: a stale snapshot can hide an exercise created on another
  // device/tab until the pool refetches. They're cheap to refetch.
  "exercise-search-pool",
  "quick-swap-suggestions",
  // The training report's data is every block, set and note a client has
  // (megabytes for a long-term client): read when the sheet opens, never
  // written to the phone's storage, where it would crowd out the pages' copies.
  "training-report-",
  // Booking pages and personal booking links: whether a time is still open or a link
  // already has its booking must come from the server, never a disk copy (a reload
  // after booking showed the times again), and a coach's minted link (its token)
  // never sits in the phone's storage.
  "booking-",
  "schedule-sheet-",
  "account-invitation",
  "account-onboarding",
  // Money is always read fresh, never painted from a disk copy up to a day old:
  // a balance, a payment, a sale's status or the books shown from yesterday's
  // copy reads as fact (a client already paid showing "Overdue", the books
  // missing this morning's payment), and none of it belongs in a phone's storage
  // after the screen closes. Each still caches in memory for the visit, so going
  // back to a money screen is instant (`moneyQueryPrefixes`).
  ...moneyQueryPrefixes(),
];

/** Query keys that hold money (balances, payments, sales, the books): memory only, never the phone's storage. */
export function moneyQueryPrefixes(): string[] {
  return [
    "books-",
    "client-billing",
    "clients-billing",
    "billing-dashboard",
    "client-purchases",
    "purchase-",
    "offer-purchases",
    "pt-pack-purchases",
    "pt-payment-ledger",
    "pt-client-ledger",
    "member-ledger",
    "my-billing",
    "my-jf-billing",
    "jf-billing-",
    "my-session-purchase",
    "session-sale-id",
    "sale-live",
    "auto-pay-",
    "payment-",
    "pp-overview-",
    "discount-codes",
    "quick-sell-active-discounts",
    "ai-credits-overview",
    "membership-cal-billing",
  ];
}

/**
 * Exact keys saved although their prefix ("admin-") is kept off the device: the
 * Members list and the coach list the Clients page needs before it knows whose
 * clients to show, so both lists paint at once on open (Dec 10 2026). The saved
 * cache belongs to one login (`claimPersistedCacheFor`) and is cleared on sign-out.
 */
const PERSIST_ANYWAY = new Set(["admin-account-directory", "admin-coaches-mini"]);

export function shouldPersistQueryKey(queryKey: readonly unknown[]): boolean {
  const first = queryKey[0];
  if (typeof first !== "string") return false;
  if (PERSIST_ANYWAY.has(first)) return true;
  return !DO_NOT_PERSIST_PREFIXES.some((p) => first.startsWith(p));
}

// Signed storage links (photos, videos, files) expire after about an hour, but the
// disk copy lives 24h: a restored one paints a dead link (iOS shows a "?" box)
// before the refetch lands. Any query holding one is kept in memory only.
const SIGNED_URL_MARK = "/storage/v1/object/sign/";

/**
 * JSON.stringify turns a Map or Set into `{}`, so a restored copy would come
 * back as a plain object and `.get` / `.has` would throw on the next render
 * (the League tab's Hall of Strength crashed exactly like that: "T?.get is not
 * a function"). Any query holding one stays in memory only. Shallow enough to
 * be cheap: the shapes that matter put the Map at the top or one level down.
 */
export function holdsMapOrSet(v: unknown, depth = 0): boolean {
  if (v instanceof Map || v instanceof Set) return true;
  if (depth >= 3 || v === null || typeof v !== "object") return false;
  const vals = Array.isArray(v) ? v.slice(0, 50) : Object.values(v as Record<string, unknown>).slice(0, 50);
  return vals.some((x) => holdsMapOrSet(x, depth + 1));
}

/** What goes to disk: an allowed key, nothing JSON can't round-trip, and no signed link anywhere in its data. */
export function shouldPersistQuery(q: { queryKey: readonly unknown[]; state: { status: string; data: unknown }; meta?: Record<string, unknown> }): boolean {
  if (q.state.status !== "success" || !shouldPersistQueryKey(q.queryKey)) return false;
  // A query can keep itself in memory only (`meta: { persist: false }`): a roster read while viewing as a coach.
  if (q.meta?.persist === false) return false;
  if (holdsMapOrSet(q.state.data)) return false;
  try {
    return !JSON.stringify(q.state.data ?? null).includes(SIGNED_URL_MARK);
  } catch {
    return false;
  }
}

/**
 * The saved cache belongs to one person. Many query keys aren't per-user, and a
 * restored copy paints before any refetch, so a cache saved by someone else on
 * this device is dropped instead of shown (one account's screens flashing in
 * another's). Returns true when it dropped one; the caller clears memory too.
 */
export function claimPersistedCacheFor(userId: string): boolean {
  if (typeof window === "undefined" || !userId) return false;
  try {
    const owner = window.localStorage.getItem(QUERY_PERSIST_OWNER_KEY);
    if (owner !== userId) window.localStorage.setItem(QUERY_PERSIST_OWNER_KEY, userId);
    if (owner && owner !== userId) {
      window.localStorage.removeItem(QUERY_PERSIST_KEY);
      return true;
    }
  } catch { /* best-effort */ }
  return false;
}

export function createQueryPersister(): Persister | null {
  if (typeof window === "undefined" || getCoachPovBoot()) return null;
  // Before anything is restored: only this device's signed-in person's cache.
  const stored = readStoredSession();
  if (stored) claimPersistedCacheFor(stored.userId);
  try {
    return createSyncStoragePersister({
      storage: window.localStorage,
      key: QUERY_PERSIST_KEY,
      throttleTime: 1000,
    });
  } catch {
    return null;
  }
}

export function clearPersistedQueryCache() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(QUERY_PERSIST_KEY);
  } catch { /* best-effort */ }
}