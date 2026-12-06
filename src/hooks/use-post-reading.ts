import { useEffect, type RefObject } from "react";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { analyticsOffHere, optedOut } from "@/lib/app-pulse/pulse-rules";
import type { ReadingEvent } from "@/lib/post-reading";

const sent = new Set<string>();
const pending = new Map<string, Set<ReadingEvent>>();
const enabled = () => !document.hidden && !analyticsOffHere() && !optedOut(navigator, window as Window & { doNotTrack?: string });

function queue(account: string, post: string, event: ReadingEvent) {
  if (!enabled()) return;
  const key = `${account}|${post}`;
  if (sent.has(`${key}|${event}`)) return;
  sent.add(`${key}|${event}`);
  const existing = pending.get(key);
  if (existing) { existing.add(event); return; }
  const events = new Set([event]);
  pending.set(key, events);
  // Marks observed together (e.g. the caption and its More button) share a request.
  window.setTimeout(async () => {
    pending.delete(key);
    try {
      if (analyticsOffHere() || optedOut(navigator, window as Window & { doNotTrack?: string })) throw new Error("Opted out");
      const { recordPostReading } = await import("@/lib/post-reading.functions");
      await recordPostReading({ data: { account, post, events: [...events] } });
    } catch {
      for (const mark of events) sent.delete(`${key}|${mark}`);
    }
  }, 100);
}

/** Count a visible, settled slide or caption preview. A foreground view needs half a second. */
export function usePostReading(ref: RefObject<HTMLElement | null>, postId: string | undefined, event: ReadingEvent) {
  const { user, role, preview } = useAuth();
  const { isImpersonating } = useClientImpersonation();
  const account = !isImpersonating && !preview && (role === "client" || role === "member") ? user?.id : null;
  useEffect(() => {
    const el = ref.current;
    if (!el || !account || !postId || typeof IntersectionObserver === "undefined") return;
    let visible = false;
    let timer = 0;
    const check = () => {
      window.clearTimeout(timer);
      if (!visible || !enabled()) return;
      timer = window.setTimeout(() => {
        if (!enabled()) return;
        const bounds = el.getBoundingClientRect();
        const x = (Math.max(0, bounds.left) + Math.min(window.innerWidth, bounds.right)) / 2;
        const y = (Math.max(0, bounds.top) + Math.min(window.innerHeight, bounds.bottom)) / 2;
        const hit = document.elementFromPoint(x, y);
        if (hit && (el.contains(hit) || hit.contains(el))) queue(account, postId, event);
      }, 500);
    };
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
      check();
    }, { threshold: [0, 0.5] });
    io.observe(el);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      io.disconnect();
    };
  }, [ref, account, postId, event]);
  return () => { if (account && postId) queue(account, postId, "opened"); };
}
