import { useEffect, useState } from "react";
import { levelAngle } from "@/lib/media/capture";

const ENTER_LEVEL = 1.5;
const LEAVE_LEVEL = 2;
const STABLE_MS = 2000;

export function motionPermissionRequest(): (() => Promise<string>) | null {
  if (typeof DeviceMotionEvent === "undefined") return null;
  const api = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
  return typeof api.requestPermission === "function" ? () => api.requestPermission!() : null;
}

/** Independent viewfinder UI; no video or recording state is updated by motion. */
export function WorkoutCameraLevel({ onReading }: { onReading: () => void }) {
  const [reading, setReading] = useState<{ angle: number; aligned: boolean; dim: boolean } | null>(null);
  useEffect(() => {
    let frame = 0;
    let stale: ReturnType<typeof setTimeout> | undefined;
    let angle: number | null = null;
    let aligned = false;
    let stableAt = 0;
    let anchor = 0;
    let latest: number | null = null;
    let reported = false;
    const clear = () => { angle = null; aligned = false; stableAt = 0; setReading(null); };
    const update = () => {
      frame = 0;
      if (latest == null) { clear(); return; }
      const next = latest;
      angle = angle == null || Math.abs(next - angle) > 45 ? next : angle + (next - angle) * 0.25;
      const wasAligned = aligned;
      aligned = Math.abs(angle) <= (aligned ? LEAVE_LEVEL : ENTER_LEVEL);
      const now = performance.now();
      if (!aligned || !wasAligned || Math.abs(angle - anchor) > 0.35) { stableAt = now; anchor = angle; }
      setReading({ angle, aligned, dim: aligned && now - stableAt >= STABLE_MS });
    };
    const onMotion = (event: DeviceMotionEvent) => {
      const g = event.accelerationIncludingGravity;
      if (!g || g.x == null || g.y == null || !Number.isFinite(g.x) || !Number.isFinite(g.y)) return;
      if (!reported) { reported = true; onReading(); }
      latest = levelAngle(g.x, g.y);
      if (!frame) frame = requestAnimationFrame(update);
      if (stale) clearTimeout(stale);
      stale = setTimeout(() => { if (frame) cancelAnimationFrame(frame); frame = 0; clear(); }, 1500);
    };
    window.addEventListener("devicemotion", onMotion);
    return () => {
      window.removeEventListener("devicemotion", onMotion);
      if (frame) cancelAnimationFrame(frame);
      if (stale) clearTimeout(stale);
    };
  }, [onReading]);

  if (!reading) return null;
  const { angle, aligned, dim } = reading;
  return (
    <svg aria-hidden data-workout-camera-level={aligned ? "level" : "tilted"}
      className="pointer-events-none absolute left-1/2 top-1/2 h-8 w-[38%] max-w-[160px] -translate-x-1/2 -translate-y-1/2 overflow-visible transition-opacity duration-300 motion-reduce:transition-none"
      style={{ opacity: dim ? 0.4 : 1 }}
      viewBox="0 0 100 24" preserveAspectRatio="none" fill="none"
      stroke={aligned ? "#34D66B" : "rgba(255,255,255,0.85)"} strokeWidth="2.2" strokeLinecap="round">
      <path d="M2 12 H24 M76 12 H98" vectorEffect="non-scaling-stroke" />
      <path d={aligned ? "M24 12 H76" : "M29 12 H71"} vectorEffect="non-scaling-stroke"
        transform={aligned ? undefined : `rotate(${-angle} 50 12)`} />
    </svg>
  );
}
