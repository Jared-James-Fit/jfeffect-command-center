import { useEffect, useRef, type RefObject } from "react";
import { gridSwipeDirection, type GridDirection } from "@/lib/profile-post-navigation";

const CONTROLS = "button,a,input,textarea,select,[role=slider],[contenteditable=true],[data-video-scrubber]";
function onPost(target: EventTarget | null): target is Element {
  return target instanceof Element && !!target.closest("[data-post-screen]") && !target.closest(CONTROLS);
}

/** Let long text and other inner vertical scroll areas consume a gesture before paging. */
function canScroll(target: Element, direction: GridDirection) {
  for (let el: Element | null = target; el && !el.matches("[data-post-screen]"); el = el.parentElement) {
    if (!(el instanceof HTMLElement) || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
    const max = el.scrollHeight - el.clientHeight;
    if (max > 2 && (direction === 1 ? el.scrollTop < max - 2 : el.scrollTop > 2)) return true;
  }
  return false;
}

/** Vertical-only paging on a profile's post screen. Keep the native horizontal media carousel,
 * pinch zoom, video controls and sheet gestures independent. One move per swipe/wheel burst. */
export function useProfilePostSwipe(
  root: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  move: (direction: GridDirection, source?: "swipe") => void,
) {
  const moveRef = useRef(move);
  moveRef.current = move;
  useEffect(() => {
    const el = root.current;
    if (!el || !enabled) return;
    let start: { id: number; x: number; y: number; target: Element; axis: "pending" | "vertical" | "other" } | null = null;
    let wheelSum = 0;
    let wheelDone = false;
    let wheelTimer: number | undefined;
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || !onPost(event.target)) { start = null; return; }
      const touch = event.touches[0];
      start = { id: touch.identifier, x: touch.clientX, y: touch.clientY, target: event.target, axis: "pending" };
    };
    const onMove = (event: TouchEvent) => {
      if (!start) return;
      if (event.touches.length !== 1 || event.touches[0].identifier !== start.id) { start = null; return; }
      const touch = event.touches[0];
      const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
      if (start.axis === "pending" && Math.max(Math.abs(dx), Math.abs(dy)) >= 10) {
        const direction = gridSwipeDirection(dx, dy, 10);
        start.axis = direction && !canScroll(start.target, direction) ? "vertical" : "other";
      }
      if (start.axis === "vertical" && event.cancelable) event.preventDefault();
    };
    const onEnd = (event: TouchEvent) => {
      const gesture = start;
      start = null;
      if (!gesture || gesture.axis !== "vertical" || event.touches.length) return;
      const touch = Array.from(event.changedTouches).find((t) => t.identifier === gesture.id);
      if (!touch) return;
      const direction = gridSwipeDirection(touch.clientX - gesture.x, touch.clientY - gesture.y);
      if (direction) {
        if (event.cancelable) event.preventDefault();
        moveRef.current(direction, "swipe");
      }
    };
    const cancel = () => { start = null; };
    const onWheel = (event: WheelEvent) => {
      if (!onPost(event.target) || event.ctrlKey || event.metaKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX) * 1.25) return;
      const direction = event.deltaY > 0 ? 1 : -1;
      if (canScroll(event.target, direction)) return;
      if (event.cancelable) event.preventDefault();
      window.clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => { wheelSum = 0; wheelDone = false; }, 200);
      if (wheelDone) return;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1);
      wheelSum = Math.sign(delta) !== Math.sign(wheelSum) ? delta : wheelSum + delta;
      if (Math.abs(wheelSum) >= 56) {
        wheelDone = true;
        moveRef.current(wheelSum > 0 ? 1 : -1);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      if (event.target instanceof Element && event.target.closest(CONTROLS)) return;
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      const direction = event.key === "ArrowDown" ? 1 : -1;
      if (event.target instanceof Element && canScroll(event.target, direction)) return;
      event.preventDefault();
      moveRef.current(direction);
    };
    el.addEventListener("touchstart", onStart, { capture: true, passive: true });
    el.addEventListener("touchmove", onMove, { capture: true, passive: false });
    el.addEventListener("touchend", onEnd, { capture: true, passive: false });
    el.addEventListener("touchcancel", cancel, true);
    el.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("touchstart", onStart, true);
      el.removeEventListener("touchmove", onMove, true);
      el.removeEventListener("touchend", onEnd, true);
      el.removeEventListener("touchcancel", cancel, true);
      el.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(wheelTimer);
    };
  }, [root, enabled]);
}
