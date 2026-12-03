/**
 * KLIPY, called from the person's own device (their requirement: no partner
 * server or proxy in between). Results are returned exactly as KLIPY sends
 * them, in their order: nothing inserted, removed or re-ranked.
 *
 * - The person is sent as an opaque, stable hash (never their id or email).
 * - Identical requests in flight share one call; React Query keeps pages for
 *   the session (in-memory on the device, not a partner cache).
 * - A 429 / outage backs off for a minute; the picker then shows the
 *   JF Effect library tab instead of an error.
 */
import { parseKlipy, type MediaItem, type MediaKind } from "@/lib/media/media";

export const KLIPY_BASE = "https://api.klipy.com/api/v1";
export const KLIPY_PER_PAGE = 30;

export type KlipyConfig = { klipyKey: string | null; contentFilter: string; locale: string };
export type KlipyPage = { items: MediaItem[]; hasNext: boolean };
export type KlipyStatus = "ok" | "rate_limited" | "error";

const inflight = new Map<string, Promise<KlipyPage>>();
let downUntil = 0;
let lastStatus: KlipyStatus = "ok";
export const klipyStatus = () => (Date.now() < downUntil ? "rate_limited" : lastStatus);

const idCache = new Map<string, Promise<string>>();
/** A stable, non-reversible id for this person (KLIPY's `customer_id`). */
export function customerId(userId: string): Promise<string> {
  let p = idCache.get(userId);
  if (!p) {
    p = (async () => {
      const bytes = new TextEncoder().encode(`jfeffect-media:${userId}`);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
    })();
    idCache.set(userId, p);
  }
  return p;
}

const path = (kind: MediaKind) => (kind === "sticker" ? "stickers" : "gifs");

export async function klipyBrowse(cfg: KlipyConfig, opts: { kind: MediaKind; q: string; page: number; userId: string }): Promise<KlipyPage> {
  if (!cfg.klipyKey) throw new Error("not_connected");
  if (Date.now() < downUntil) throw new Error("rate_limited");
  const q = opts.q.trim().slice(0, 80);
  const key = `${opts.kind}|${q.toLowerCase()}|${opts.page}`;
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      const params = new URLSearchParams({
        page: String(opts.page),
        per_page: String(KLIPY_PER_PAGE),
        customer_id: await customerId(opts.userId),
        locale: cfg.locale,
        content_filter: cfg.contentFilter,
      });
      if (q) params.set("q", q);
      const res = await fetch(`${KLIPY_BASE}/${encodeURIComponent(cfg.klipyKey!)}/${path(opts.kind)}/${q ? "search" : "trending"}?${params}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 429) {
        downUntil = Date.now() + 60_000;
        lastStatus = "rate_limited";
        throw new Error("rate_limited");
      }
      if (!res.ok) {
        lastStatus = "error";
        throw new Error(`klipy_${res.status}`);
      }
      lastStatus = "ok";
      return parseKlipy(await res.json(), opts.kind);
    })();
    inflight.set(key, p);
    p.finally(() => inflight.delete(key)).catch(() => {});
  }
  return p;
}

/** Tell KLIPY an item was sent (`q` only when it came from a search). Never throws. */
export async function klipyShare(cfg: KlipyConfig | null | undefined, opts: { kind: MediaKind; slug: string; q: string; userId: string }) {
  if (!cfg?.klipyKey) return;
  try {
    await fetch(`${KLIPY_BASE}/${encodeURIComponent(cfg.klipyKey)}/${path(opts.kind)}/share/${encodeURIComponent(opts.slug)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ customer_id: await customerId(opts.userId), q: opts.q.slice(0, 80) }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    /* best effort */
  }
}

/** For tests. */
export function __resetKlipy() {
  inflight.clear();
  idCache.clear();
  downUntil = 0;
  lastStatus = "ok";
}
