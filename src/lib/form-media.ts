/**
 * What a form attachment is and how it's shown (pure, tested in form-media.test.ts).
 * The components (components/forms/form-media.tsx) read these so the responses
 * viewer, the Final Prep lift review, the client's own form and the chat card
 * all treat a file the same way.
 */

export type MediaKind = "video" | "image" | "pdf" | "file";

/** Where a file lives: a private bucket path signed in a batch, or a resolver for anything else (a set video by ref). */
export type MediaSource =
  | { bucket: string; path: string }
  | { resolve: () => Promise<string>; cacheKey: string };

export type MediaCaption = {
  /** The headline: the question, or the exercise. */
  title: string;
  /** One quiet line each: the set ("140 kg × 3 @ RPE 8"), the date, the client's note. */
  lines: string[];
};

export type MediaItem = {
  /** Stable for the item (the file row's id, or the clip ref). */
  key: string;
  kind: MediaKind;
  name: string;
  source: MediaSource;
  caption: MediaCaption;
};

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|ogv|3gp|avi|mkv)$/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|heic|heif|avif|bmp)$/i;

/** What a file is, from its type, else its name (a phone sometimes sends no type). */
export function mediaKindOf(mime: string | null | undefined, name: string | null | undefined): MediaKind {
  const m = (mime ?? "").toLowerCase();
  const n = name ?? "";
  if (m.startsWith("video/") || (!m && VIDEO_EXT.test(n)) || (m === "application/octet-stream" && VIDEO_EXT.test(n))) return "video";
  if (m.startsWith("image/") || (!m && IMAGE_EXT.test(n)) || (m === "application/octet-stream" && IMAGE_EXT.test(n))) return "image";
  if (m === "application/pdf" || /\.pdf$/i.test(n)) return "pdf";
  // a video question with an odd type is still a video
  if (VIDEO_EXT.test(n)) return "video";
  if (IMAGE_EXT.test(n)) return "image";
  return "file";
}

/** "0:42", "12:05", "1:02:09"; null when it isn't known yet. */
export function formatDuration(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const ss = String(r).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Playback speeds offered for review: slow motion first. */
export const REVIEW_SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const;

/** One frame of a typical phone clip (30 fps): frame stepping moves this far. */
export const FRAME_SECONDS = 1 / 30;

/** The time one frame forward or back, kept inside the clip. */
export function stepFrame(current: number, direction: -1 | 1, duration: number | null | undefined, fps = 30): number {
  const next = current + direction / fps;
  const end = duration && Number.isFinite(duration) ? Math.max(0, duration - 0.001) : Number.POSITIVE_INFINITY;
  return Math.min(Math.max(0, next), end);
}

/** The next item when swiping or pressing an arrow; it stops at the ends (no wrap, so the last tap never jumps to the first). */
export function stepIndex(index: number, direction: -1 | 1, count: number): number {
  if (count <= 0) return 0;
  return Math.min(Math.max(0, index + direction), count - 1);
}

/** A horizontal swipe that moves to the next / previous item, or null (a vertical pull or a tap). */
export function swipeDirection(dx: number, dy: number, ms: number): -1 | 1 | null {
  const ax = Math.abs(dx);
  if (ax < 48 || ax < Math.abs(dy) * 1.4) return null;
  if (ms > 900 && ax < 120) return null;
  return dx < 0 ? 1 : -1;
}

/** A downward pull that closes the full-screen viewer. */
export function pullCloses(dx: number, dy: number, ms: number): boolean {
  return dy > 90 && Math.abs(dx) < dy * 0.6 && ms < 900;
}

/** The poster-frame trick: a #t fragment makes iOS Safari and Chrome paint a real frame with preload="metadata". */
export function posterSrc(url: string): string {
  if (!url) return url;
  return url.includes("#") ? url : `${url}#t=0.1`;
}

/** Group bucket paths so each bucket is signed in one request. */
export function pathsByBucket(items: MediaItem[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const it of items) {
    if (!("bucket" in it.source)) continue;
    const list = out.get(it.source.bucket) ?? [];
    if (!list.includes(it.source.path)) list.push(it.source.path);
    out.set(it.source.bucket, list);
  }
  return out;
}

/** The cache key for an item's signed address (bucket + path, or the resolver's own key). */
export function sourceKey(src: MediaSource): string {
  return "bucket" in src ? `${src.bucket}:${src.path}` : `ref:${src.cacheKey}`;
}

/** A lift's set in one line: "140 kg × 3 @ RPE 8". Empty when nothing was entered. */
export function setLine(weight: number | null | undefined, unit: string | null | undefined, reps: number | null | undefined, rpe: number | null | undefined): string {
  const parts: string[] = [];
  if (weight != null && Number.isFinite(weight)) parts.push(`${weight}${unit ? ` ${unit}` : ""}`);
  if (reps != null && Number.isFinite(reps)) parts.push(parts.length ? `× ${reps}` : `${reps} reps`);
  let out = parts.join(" ");
  if (rpe != null && Number.isFinite(rpe)) out = out ? `${out} @ RPE ${rpe}` : `RPE ${rpe}`;
  return out;
}

/** A file size in words: "4.2 MB". */
export function formatBytes(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
