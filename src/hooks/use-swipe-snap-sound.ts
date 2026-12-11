import { useEffect, useRef, type RefObject } from "react";
import { feedback } from "@/lib/feedback";

/** A real single-finger gesture, not a tap, pinch or movement on the other axis. */
export function snapSwipeDirection(axis: "x" | "y", dx: number, dy: number): -1 | 0 | 1 {
  const along = axis === "x" ? dx : dy;
  const across = axis === "x" ? dy : dx;
  if (Math.abs(along) < 24 || Math.abs(along) < Math.abs(across) * 1.35) return 0;
  return along < 0 ? 1 : -1;
}

const CONTROL = "button,a,input,textarea,select,[contenteditable],[role=slider],[data-video-scrubber],[data-no-swipe]";
function nestedScroll(target: Element, root: HTMLElement, axis: "x" | "y") {
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue;
    const css = getComputedStyle(el);
    const canScroll = axis === "x"
      ? el.scrollWidth > el.clientWidth + 2 && /auto|scroll/.test(css.overflowX)
      : el.scrollHeight > el.clientHeight + 2 && /auto|scroll/.test(css.overflowY);
    if (canScroll) return true;
  }
  return false;
}

/**
 * ONLY on explicit one-page-at-a-time snap surfaces. A native touch scroll is
 * used to move them, but its scroll events never create sounds on their own:
 * a qualifying touch release must precede a changed, settled page in the
 * same direction. Ordinary lists, wheel, programmatic moves and snap-backs
 * stay silent. At most one cue per completed gesture, even on a long flick.
 */
export function useSwipeSnapSound(
  root: RefObject<HTMLDivElement | null>,
  axis: "x" | "y",
  readPage: (el: HTMLDivElement) => number,
  windowPager = false,
) {
  const read = useRef(readPage);
  read.current = readPage;
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const scroller = windowPager ? window : el;
    const offset = () => windowPager ? (axis === "x" ? window.scrollX : window.scrollY) : (axis === "x" ? el.scrollLeft : el.scrollTop);
    let touch: { id: number; x: number; y: number; page: number; offset: number } | null = null;
    let pending: { page: number; offset: number; dir: -1 | 1 } | null = null;
    let timer = 0;
    let expiry = 0;
    const clear = () => {
      touch = null; pending = null;
      window.clearTimeout(timer);
      window.clearTimeout(expiry);
    };
    const finish = () => {
      if (!pending) return;
      const p = pending;
      clear();
      if (!el.isConnected || document.hidden) return;
      const page = read.current(el);
      if (page >= 0 && (page - p.page) * p.dir > 0 && (offset() - p.offset) * p.dir > 8) feedback("swipe");
    };
    const schedule = () => {
      if (!pending) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(finish, 150);
    };
    const start = (e: TouchEvent) => {
      clear();
      if (e.touches.length !== 1 || !(e.target instanceof Element) || e.target.closest(CONTROL) || nestedScroll(e.target, el, axis)) return;
      const t = e.touches[0], page = read.current(el);
      if (page < 0) return;
      touch = { id: t.identifier, x: t.clientX, y: t.clientY, page, offset: offset() };
    };
    const move = (e: TouchEvent) => { if (e.touches.length !== 1) clear(); };
    const end = (e: TouchEvent) => {
      const start = touch;
      touch = null;
      if (!start || e.touches.length) return;
      const t = Array.from(e.changedTouches).find(t => t.identifier === start.id);
      if (!t) return;
      const dir = snapSwipeDirection(axis, t.clientX - start.x, t.clientY - start.y);
      if (!dir) return;
      pending = { page: start.page, offset: start.offset, dir };
      schedule();
      expiry = window.setTimeout(clear, 2500);
    };
    const opts = { passive: true, capture: true } as const;
    el.addEventListener("touchstart", start, opts);
    el.addEventListener("touchmove", move, opts);
    el.addEventListener("touchend", end, opts);
    el.addEventListener("touchcancel", clear, opts);
    scroller.addEventListener("scroll", schedule, { passive: true });
    scroller.addEventListener("scrollend", finish);
    window.addEventListener("wheel", clear, opts);
    window.addEventListener("keydown", clear, opts);
    window.addEventListener("pagehide", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      clear();
      el.removeEventListener("touchstart", start, true);
      el.removeEventListener("touchmove", move, true);
      el.removeEventListener("touchend", end, true);
      el.removeEventListener("touchcancel", clear, true);
      scroller.removeEventListener("scroll", schedule);
      scroller.removeEventListener("scrollend", finish);
      window.removeEventListener("wheel", clear, true);
      window.removeEventListener("keydown", clear, true);
      window.removeEventListener("pagehide", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [root, axis, windowPager]);
}
