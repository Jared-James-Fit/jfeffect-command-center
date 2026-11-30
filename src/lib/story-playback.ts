/** Static story playback. Video playback is driven by the media itself. */
export function storyFrameDurationMs(kind: "media" | "words" | "lesson" | "win", text = ""): number {
  if (kind !== "words" && kind !== "lesson") return 7000;
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  // Allow time to orient and read at roughly 200 words/min, without holding the feed indefinitely.
  const readingMs = 2000 + words * 300;
  return Math.min(15000, Math.max(kind === "lesson" ? 10000 : 7000, Math.ceil(readingMs / 1000) * 1000));
}
