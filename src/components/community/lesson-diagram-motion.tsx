import { createContext, useContext, useEffect, useRef, type RefObject } from "react";
import { appAudioForeground, subscribeAppAudioForeground } from "@/lib/app-sounds";
import { useAuth } from "@/lib/auth";
import { readFinishStoryPreferences } from "@/lib/workouts/finish-story";
import { DIAGRAM_FEED_BOX, paintBodybuildingDiagram, type BodybuildingMechanism } from "@/lib/bodybuilding-diagrams";
import { autoplayAllowed } from "@/lib/autoplay-notice";

/** The selected lead slide of the feed's native swipe carousel. Thumbnails and exports have no provider. */
export const ActiveDiagramSlide = createContext(false);

const DEMO_MS = 4000;
const FRAME_MS = 1000 / 24;

/** One short demonstration when a reader reaches the diagram, followed by the card's still comparison. */
export function LessonDiagramMotion({ mechanism, host }: {
  mechanism: BodybuildingMechanism;
  host: RefObject<HTMLElement | null>;
}) {
  const active = useContext(ActiveDiagramSlide);
  const { user } = useAuth();
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const viewer = user?.id;
  useEffect(() => {
    const layer = canvas.current;
    const card = host.current;
    if (!active || !layer || !card || typeof IntersectionObserver === "undefined") return;
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let seen = false;
    let frame = 0;
    let completed = false;

    const stop = () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
      // Releasing the buffer uncovers the exact static diagram already painted underneath.
      layer.width = 0;
      layer.height = 0;
    };
    const visible = () => {
      const box = card.getBoundingClientRect();
      const x = (Math.max(0, box.left) + Math.min(window.innerWidth, box.right)) / 2;
      const y = (Math.max(0, box.top) + Math.min(window.innerHeight, box.bottom)) / 2;
      const front = document.elementFromPoint(x, y);
      return !!front && card.contains(front);
    };
    const sync = () => {
      if (!seen || !appAudioForeground() || !autoplayAllowed() || (viewer && readFinishStoryPreferences(viewer).still)) {
        stop();
        return;
      }
      if (frame || completed || !visible()) return;
      const context = layer.getContext("2d");
      if (!context) return;
      layer.width = 1080;
      layer.height = 1350;
      // The transparent canvas has the same intrinsic aspect and object-fit as the exported card.
      context.translate(DIAGRAM_FEED_BOX.x, DIAGRAM_FEED_BOX.y);
      const start = performance.now();
      let last = -Infinity;
      let checkedAt = start;
      const draw = (time: number) => {
        if (time - start >= DEMO_MS) {
          completed = true;
          stop();
          return;
        }
        // A sheet over this post may leave its geometry unchanged.
        if (time - checkedAt >= 250) {
          checkedAt = time;
          if (!visible()) { stop(); return; }
        }
        if (time - last >= FRAME_MS) {
          paintBodybuildingDiagram(context, mechanism, (time - start) / DEMO_MS);
          last = time;
        }
        frame = window.requestAnimationFrame(draw);
      };
      frame = window.requestAnimationFrame(draw);
    };
    const observer = new IntersectionObserver(([entry]) => {
      seen = entry.isIntersecting && entry.intersectionRatio >= 0.65;
      if (!seen) completed = false;
      sync();
    }, { threshold: [0, 0.65] });
    observer.observe(card);
    const foreground = subscribeAppAudioForeground(sync);
    media?.addEventListener?.("change", sync);
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("storage", sync);
    return () => {
      stop();
      observer.disconnect();
      foreground();
      media?.removeEventListener?.("change", sync);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("storage", sync);
    };
  }, [active, host, mechanism, viewer]);

  return active ? <canvas ref={canvas} width={0} height={0} aria-hidden="true" data-diagram-motion={mechanism}
    className="pointer-events-none absolute inset-0 h-full w-full object-cover" /> : null;
}
