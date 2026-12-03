import { useEffect, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { REVIEW_SPEEDS, stepFrame } from "@/lib/form-media";
import { cn } from "@/lib/utils";

/**
 * Review controls for a video on a dark full-screen surface: playback speed
 * (slow motion first) and one frame back / forward. Shared by the app's global
 * video viewer and the forms media gallery, so every lift video reviews the
 * same way. Scrubbing is the video's own controls.
 */
export function ReviewControls({
  videoRef,
  speed,
  onSpeed,
  className,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  speed: number;
  onSpeed: (s: number) => void;
  className?: string;
}) {
  // keep the element on the chosen speed (a new source resets it to 1)
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const apply = () => { v.playbackRate = speed; };
    apply();
    v.addEventListener("loadedmetadata", apply);
    return () => v.removeEventListener("loadedmetadata", apply);
  }, [videoRef, speed]);

  const step = (dir: -1 | 1) => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = stepFrame(v.currentTime, dir, v.duration);
  };

  return (
    <div
      className={cn("flex items-center gap-1 rounded-full bg-black/70 p-1 text-white ring-1 ring-white/15 backdrop-blur-sm", className)}
      onClick={(e) => e.stopPropagation()}
      data-review-controls
    >
      <button type="button" onClick={() => step(-1)} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/15" aria-label="Back one frame" title="Back one frame (,)">
        <ChevronLeft className="h-4 w-4" />
      </button>
      {REVIEW_SPEEDS.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => onSpeed(s)}
          aria-pressed={speed === s}
          className={cn("h-9 min-w-[40px] rounded-full px-2 text-[13px] font-semibold tabular-nums", speed === s ? "bg-white text-black" : "hover:bg-white/15")}
        >
          {s === 1 ? "1×" : `${s}×`}
        </button>
      ))}
      <button type="button" onClick={() => step(1)} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/15" aria-label="Forward one frame" title="Forward one frame (.)">
        <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}

/** The review speed, remembered for the visit so the next clip opens on it. */
let visitSpeed = 1;
export function useReviewSpeed(): [number, (s: number) => void] {
  const [speed, setSpeed] = useState(visitSpeed);
  return [speed, (s: number) => { visitSpeed = s; setSpeed(s); }];
}

/** , and . step a frame, as in most video editors; ignored while typing. */
export function useFrameKeys(videoRef: RefObject<HTMLVideoElement | null>, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key !== "," && e.key !== ".") return;
      const v = videoRef.current;
      if (!v) return;
      e.preventDefault();
      v.pause();
      v.currentTime = stepFrame(v.currentTime, e.key === "," ? -1 : 1, v.duration);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [videoRef, enabled]);
}
