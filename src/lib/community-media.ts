/**
 * Browser-side media prep + upload for community posts.
 *
 * Nothing here runs until the athlete actually picks a file (no camera or
 * library permission is requested up front). Uploads start as soon as
 * something is picked (the studio's slides, the composer's photo or clip),
 * so by the time the caption's written, Post only has to save.
 *
 *   photo → ≤1440px JPEG for the feed + ≤720px thumbnail (the feed only ever
 *           loads the thumbnail until a post is opened full-size).
 *   video → any recording up to 20 minutes can be picked; one longer than its
 *           place allows (a story 60 s, a workout recap 90 s, a post 3 min)
 *           opens the trimmer first. Only the selection is cut out and, when
 *           it pays, shrunk to 720p on the phone (video-edit/), then uploaded
 *           resumably and checked by the server. Plus a poster frame JPEG from
 *           the selection's first moment, so the feed never loads video bytes
 *           up front.
 */
import type { CompiledGrade } from "@/lib/media-grade";
import { compressImage } from "@/lib/image-compress";
import { uploadLiftFileToStorage } from "@/lib/lift-video-storage-upload";
import { supabase } from "@/integrations/supabase/client";
import { createSignedUrlCache, localSignedUrlStorage } from "@/lib/signed-url-cache";
import { checkMediaFile } from "@/lib/community";
import { fullAvatarPath } from "@/lib/photo-zoom";
import { captureVideoPoster } from "@/lib/video-poster";
import type { VideoContext } from "@/lib/video-edit/limits";
import { pickVideo, preloadVideoEngine, retrimVideo, type PickedVideo, type TrimFn } from "@/lib/video-edit/pick";
import { createVideoSend, videoErrorMessage, type VideoSend } from "@/lib/video-edit/pipeline";
import { canEncodeHd } from "@/lib/video-edit/probe";

export const COMMUNITY_BUCKET = "community-media" as const;
/** A post picture that ships with the app instead of living in the bucket ("app:community/x.jpg" → /community/x.jpg). */
export const APP_MEDIA = "app:";

export type PickedMedia = {
  kind: "image" | "video";
  file: File;
  /** Object URL for the local preview. Revoke with `releasePicked`. */
  previewUrl: string;
  /** Drawable for the share card (decoded image, or a video poster frame). */
  drawable: HTMLImageElement | HTMLCanvasElement;
  width: number;
  height: number;
  /** JPEG thumbnail (images: downscaled copy; videos: poster frame). May be null for videos. */
  thumb: Blob | null;
  /** A clip: what it is, where it's going and which part goes. */
  video?: PickedVideo & { context: VideoContext; grade?: CompiledGrade | null };
};

export function releasePicked(m: PickedMedia | null) {
  if (!m) return;
  URL.revokeObjectURL(m.previewUrl);
  // a clip's poster frame has its own local URL
  if (m.drawable instanceof HTMLImageElement && m.drawable.src.startsWith("blob:") && m.drawable.src !== m.previewUrl) URL.revokeObjectURL(m.drawable.src);
}

function loadImageEl(url: string): Promise<HTMLImageElement | null> {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = url;
  });
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
}

function blankPoster(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(2, Math.round(width / 8));
  c.height = Math.max(2, Math.round(height / 8));
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#111";
    ctx.fillRect(0, 0, c.width, c.height);
  }
  return c;
}

export type PickResult = { ok: true; media: PickedMedia } | { ok: false; reason: string; cancelled?: boolean };

export type PickOptions = {
  /** Where a clip is going (its length limit). Defaults to a post. */
  context?: VideoContext;
  /** Opens the trimmer (useVideoTrimmer().request); without it a clip that's too long is refused. */
  trim?: TrimFn;
  /** "Clip 2 of 3" in the trimmer when several were picked at once. */
  step?: { index: number; count: number };
};

/** A picked clip, ready to preview: its poster from the first moment of the selection. */
async function clipMedia(file: File, video: PickedMedia["video"] & object): Promise<PickedMedia> {
  const previewUrl = URL.createObjectURL(file);
  // The poster the iPhone way (in the page, from a presented frame); a phone
  // that won't give a frame still gets the clip in, on a dark card.
  const poster = await captureVideoPoster(file, { maxDimension: 1080, timeoutMs: 10_000, at: video.trim?.start ?? null });
  const width = video.info.width || poster?.width || 0;
  const height = video.info.height || poster?.height || 0;
  let drawable: HTMLImageElement | HTMLCanvasElement = blankPoster(width || 720, height || 1280);
  if (poster) {
    const img = await loadImageEl(URL.createObjectURL(poster.blob));
    if (img) drawable = img;
  }
  return { kind: "video", file, previewUrl, drawable, width, height, thumb: poster?.blob ?? null, video };
}

/** Validate + decode a chosen file for preview (a clip that's too long opens the trimmer). Does not upload. */
export async function pickMedia(file: File, opts: PickOptions = {}): Promise<PickResult> {
  const check = checkMediaFile(file);
  if (!check.ok) return check;

  if (check.kind === "image") {
    const previewUrl = URL.createObjectURL(file);
    const img = await loadImageEl(previewUrl);
    if (!img) {
      URL.revokeObjectURL(previewUrl);
      return { ok: false, reason: "Couldn't read that photo. Try a JPEG or PNG." };
    }
    const thumbFile = await compressImage(file, { maxDimension: 720, quality: 0.78, skipUnder: 0 });
    return {
      ok: true,
      media: { kind: "image", file, previewUrl, drawable: img, width: img.naturalWidth, height: img.naturalHeight, thumb: thumbFile.type === "image/jpeg" ? thumbFile : null },
    };
  }

  const context = opts.context ?? "post";
  const picked = await pickVideo(file, context, { trim: opts.trim, step: opts.step });
  if (!picked.ok) return picked;
  return { ok: true, media: await clipMedia(file, { ...picked.video, context }) };
}

/**
 * Change which part of a picked clip goes (the trimmer opens on the current
 * selection). A new PickedMedia (its own poster) or null when they backed out;
 * the caller releases the old one.
 */
export async function retrimPicked(m: PickedMedia, trim: TrimFn, context: VideoContext = m.video?.context ?? "post"): Promise<PickedMedia | null> {
  if (!m.video) return null;
  const next = await retrimVideo(m.video, context, trim);
  if (!next) return null;
  const same = (next.trim?.start ?? 0) === (m.video.trim?.start ?? 0) && (next.trim?.end ?? m.video.info.duration) === (m.video.trim?.end ?? m.video.info.duration);
  if (same && context === m.video.context) return null;
  return clipMedia(m.file, { ...next, context });
}

/**
 * The same picked clip posted with or without its sound. A new PickedMedia
 * (so it gets its own upload) that shares the old one's preview and poster:
 * the caller drops the old one without releasing it, and nothing on screen
 * reloads. Null when it's already that way.
 */
export function withSound(m: PickedMedia, sound: boolean): PickedMedia | null {
  if (!m.video || !m.video.info.hasAudio || !m.video.muted === sound) return null;
  return { ...m, video: { ...m.video, muted: !sound } };
}

/**
 * The same picked clip with a filter baked into it (media-grade.ts), or none.
 * Like `withSound`: a new PickedMedia with its own upload, sharing the old
 * one's preview and poster (the caller drops the old one without releasing
 * it). Null when it's already that.
 */
export function withGrade(m: PickedMedia, grade: CompiledGrade | null): PickedMedia | null {
  if (!m.video) return null;
  const next = grade && !grade.identity ? grade : null;
  if ((m.video.grade ?? null) === next) return null;
  return { ...m, video: { ...m.video, grade: next } };
}

/** Seconds a picked clip will run once trimmed. */
export function pickedSeconds(m: PickedMedia | null | undefined): number | null {
  const v = m?.video;
  if (!v) return null;
  return v.trim ? v.trim.end - v.trim.start : v.info.duration;
}

/** Start loading the video tools while the picker is open (the first clip then doesn't wait on them). */
export function preloadMediaTools() {
  preloadVideoEngine();
}

export type UploadedMedia = {
  media_path: string;
  media_thumb_path: string | null;
  media_type: "image" | "video";
  media_width: number;
  media_height: number;
};

/** Upload the picked media (and its thumbnail) under `${userId}/…`. */
export async function uploadPicked(m: PickedMedia, userId: string, onProgress?: (pct: number) => void, signal?: AbortSignal): Promise<UploadedMedia> {
  if (m.kind === "video") return uploadVideo(m, userId, onProgress, signal);
  let main: File | Blob = m.file;
  if (m.kind === "image") main = await compressImage(m.file, { maxDimension: 1440, quality: 0.84, skipUnder: 0 });
  const mainFile = main instanceof File ? main : new File([main], "photo.jpg", { type: main.type || "image/jpeg" });

  const up = await uploadLiftFileToStorage({
    file: mainFile,
    userId,
    bucket: COMMUNITY_BUCKET,
    onProgress: (p) => onProgress?.(m.thumb ? Math.round(p * 0.92) : p),
    signal,
  });

  let thumbPath: string | null = null;
  if (m.thumb) {
    try {
      const t = await uploadLiftFileToStorage({
        file: new File([m.thumb], "thumb.jpg", { type: "image/jpeg" }),
        userId,
        bucket: COMMUNITY_BUCKET,
      });
      thumbPath = t.path;
    } catch {
      thumbPath = null; // a missing thumbnail only costs feed speed — never fail the post
    }
  }
  onProgress?.(100);
  return { media_path: up.path, media_thumb_path: thumbPath, media_type: m.kind, media_width: m.width, media_height: m.height };
}

/** A JPEG with a filter on it (a filtered clip's poster); null when it can't be made here. */
async function gradedJpeg(b: Blob, grade: CompiledGrade): Promise<Blob | null> {
  if (typeof document === "undefined") return null;
  const url = URL.createObjectURL(b);
  try {
    const img = await loadImageEl(url);
    if (!img) return null;
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext("2d")?.drawImage(img, 0, 0);
    const { gradeCanvasInPlace } = await import("@/lib/media-grade-gl");
    gradeCanvasInPlace(c, grade);
    const out = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.88));
    c.width = 0;
    c.height = 0;
    return out;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** One send per picked clip: trying again carries on from what's done (cut, uploaded, checked). */
const clipSends = new WeakMap<PickedMedia, { userId: string; stem: string; send: VideoSend; poster: Promise<string | null> | null }>();

/**
 * A clip: the selection cut (and shrunk when it pays) on the phone, uploaded
 * resumably and checked by the server (video-edit/pipeline.ts). The poster
 * uploads alongside.
 */
async function uploadVideo(m: PickedMedia, userId: string, onProgress?: (pct: number) => void, signal?: AbortSignal): Promise<UploadedMedia> {
  const v = m.video;
  if (!v) throw new Error("Pick that clip again.");
  let entry = clipSends.get(m);
  if (!entry || entry.userId !== userId) {
    const stem = `${userId}/${Date.now()}-${crypto.randomUUID()}`;
    // a post's or story's clip keeps 1080p where this phone encodes it (a comment's stays 720p)
    const hd = v.canEncode && v.context !== "comment" && (await canEncodeHd(v.info.width, v.info.height).catch(() => false));
    const again = clipSends.get(m);
    if (again && again.userId === userId) entry = again;
    else {
      entry = { userId, stem, send: createVideoSend({ file: m.file, info: v.info, canEncode: v.canEncode, trim: v.trim, context: v.context, bucket: COMMUNITY_BUCKET, userId, stem, muted: v.muted, grade: v.grade ?? null, hd }), poster: null };
      clipSends.set(m, entry);
    }
  }
  const e = entry;
  // a missing poster only costs feed speed: never fails the post
  if (!e.poster && m.thumb) {
    const thumb = m.thumb;
    // a filtered clip's poster carries the filter too (what the feed shows before it plays)
    const posterFile = v.grade ? gradedJpeg(thumb, v.grade).then((b) => b ?? thumb) : Promise.resolve(thumb);
    e.poster = posterFile.then((b) => uploadLiftFileToStorage({ file: new File([b], "poster.jpg", { type: "image/jpeg" }), userId, bucket: COMMUNITY_BUCKET, path: `${e.stem}-poster.jpg` })).then((r) => r.path, () => {
      e.poster = null;
      return null;
    });
  }
  let sent;
  try {
    sent = await e.send.run((pct) => onProgress?.(Math.max(1, Math.min(99, pct))), signal);
  } catch (err) {
    // stopped on purpose (removed, re-trimmed, closed): its poster goes too
    if (signal?.aborted && e.poster) {
      const poster = e.poster;
      e.poster = null;
      void poster.then((p) => {
        if (p) void removeCommunityFiles([p]);
      });
    }
    throw new Error(videoErrorMessage(err));
  }
  const thumbPath = e.poster ? await e.poster : null;
  onProgress?.(100);
  return { media_path: sent.path, media_thumb_path: thumbPath, media_type: "video", media_width: m.width, media_height: m.height };
}

/* ---- community profile photo -------------------------------------- */

/** Every face in the app (lists, the feed, stories) is drawn from this size. */
export const COMMUNITY_AVATAR_PX = 512;
/** The full-size copy only the photo viewer loads (the cropper's own export size). */
export const COMMUNITY_AVATAR_FULL_PX = 1080;

/**
 * Centre-crop a chosen photo to a square JPEG of at most `max` px. Lives in
 * the existing private `avatars` bucket under `<uid>/community-*`
 * (owner-write, signed-in read), separate from the account / identity photo.
 */
export async function prepareCommunityAvatar(file: File, max = COMMUNITY_AVATAR_PX): Promise<Blob> {
  return (await prepareCommunityAvatarSizes(file, [max]))[0]!;
}

/** The same square at each size, from one read of the photo (a size it doesn't have the pixels for is drawn at its own). */
async function prepareCommunityAvatarSizes(file: File, sizes: number[]): Promise<Blob[]> {
  if (!file.type.startsWith("image/")) throw new Error("Pick a photo");
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageEl(url);
    if (!img) throw new Error("Couldn't read that photo. Try a JPEG or PNG.");
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const out: Blob[] = [];
    for (const max of sizes) {
      const px = Math.min(max, side);
      const c = document.createElement("canvas");
      c.width = px;
      c.height = px;
      const ctx = c.getContext("2d")!;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, px, px);
      const blob = await canvasToJpeg(c, px > COMMUNITY_AVATAR_PX ? 0.88 : 0.86);
      c.width = c.height = 0;
      if (!blob) throw new Error("Couldn't prepare that photo");
      out.push(blob);
    }
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Saves a Crew photo twice: `community-<t>.jpg` at 512 px (what every face
 * loads) and, when the photo has the pixels, `community-<t>-full.jpg` at up
 * to 1080 px for the photo viewer (fullAvatarPath, photo-zoom.ts). The
 * full-size copy is best effort: the photo is saved without it, and the
 * viewer shows the 512 px one instead.
 */
export async function uploadCommunityAvatar(file: File, userId: string): Promise<string> {
  const [small, full] = await prepareCommunityAvatarSizes(file, [COMMUNITY_AVATAR_PX, COMMUNITY_AVATAR_FULL_PX]);
  const path = `${userId}/community-${Date.now()}.jpg`;
  const bucket = supabase.storage.from("avatars");
  const bigger = full && full.size > small!.size;
  const [{ error }] = await Promise.all([
    bucket.upload(path, small!, { contentType: "image/jpeg", upsert: false, cacheControl: "31536000" }),
    bigger
      ? bucket.upload(fullAvatarPath(path)!, full!, { contentType: "image/jpeg", upsert: false, cacheControl: "31536000" }).catch(() => null)
      : Promise.resolve(null),
  ]);
  if (error) {
    if (bigger) await bucket.remove([fullAvatarPath(path)!]).catch(() => {});
    throw error;
  }
  return path;
}

/** A Crew photo's files: the photo and its full-size copy (removing one that isn't there is harmless). */
export function communityAvatarFiles(path: string | null | undefined): string[] {
  if (!path) return [];
  const full = fullAvatarPath(path);
  return full ? [path, full] : [path];
}

/** Best-effort cleanup of files no post points at any more. */
export async function removeCommunityFiles(paths: (string | null | undefined)[]) {
  // a picture shipped with the app isn't in the bucket
  const list = paths.filter((p): p is string => !!p && !p.startsWith(APP_MEDIA) && !/^https?:\/\//.test(p));
  if (!list.length) return;
  try {
    await supabase.storage.from(COMMUNITY_BUCKET).remove(list);
  } catch {
    /* orphaned files are harmless and private */
  }
}

/* ---- signed URLs (batched, kept on the phone for a day) ---------------- */

/**
 * Crew's links last a day and are kept across app launches (like the chat's,
 * use-chat-signed-urls.ts): Crew is the screen every launch opens on, and a
 * new signed link is a new address to the phone's HTTP cache, so re-signing
 * on every open downloaded every photo, poster and clip in the feed again,
 * and the first post's picture waited on a signing round trip before it could
 * even start. Refreshed an hour before they expire; cleared on sign-out.
 */
export const CREW_SIGN_SECONDS = 24 * 3600;
const CREW_REUSE_MS = (CREW_SIGN_SECONDS - 3600) * 1000;
export const CREW_URLS_STORAGE_KEY = "jf-crew-signed-urls-v1";
/** Links kept on the phone: about a week of a busy feed (each ~400 characters). */
const CREW_URLS_STORED = 600;

export const crewUrlCache = createSignedUrlCache(
  async (paths) => {
    const { data, error } = await supabase.storage.from(COMMUNITY_BUCKET).createSignedUrls(paths, CREW_SIGN_SECONDS);
    if (error) throw error;
    const out: Record<string, string> = {};
    for (const row of data ?? []) if (row?.path && row.signedUrl) out[row.path] = row.signedUrl;
    return out;
  },
  { ttlMs: CREW_REUSE_MS, storage: localSignedUrlStorage(CREW_URLS_STORAGE_KEY), maxStored: CREW_URLS_STORED },
);

/** Signed-in user changed (sign-out): forget every link, in memory and on disk. */
export function clearCrewSignedUrls() {
  crewUrlCache.clear();
}

/** A path that needs no signing: a picture shipped with the app, or a link that's already public. */
function unsignedUrl(p: string): string | null {
  // "app:<file>": a picture that ships with the app (public/)
  if (p.startsWith(APP_MEDIA)) return `/${p.slice(APP_MEDIA.length)}`;
  // a GIF from the library is already a public link
  if (/^https:\/\//.test(p)) return p;
  return null;
}

/**
 * Every link for these paths already on the phone, or undefined when one is
 * missing: what the feed paints with on its first frame (no round trip).
 */
export function cachedCommunityUrls(paths: (string | null | undefined)[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const p of new Set(paths.filter((x): x is string => !!x))) {
    const u = unsignedUrl(p) ?? crewUrlCache.get(p);
    if (!u) return undefined;
    out[p] = u;
  }
  return Object.keys(out).length ? out : undefined;
}

/** One round trip for every path on a feed page that has no link yet. */
export async function signCommunityPaths(paths: (string | null | undefined)[]): Promise<Record<string, string>> {
  const wanted = Array.from(new Set(paths.filter((p): p is string => !!p)));
  const out: Record<string, string> = {};
  const toSign: string[] = [];
  for (const p of wanted) {
    const u = unsignedUrl(p);
    if (u) out[p] = u;
    else toSign.push(p);
  }
  if (toSign.length) {
    const need = crewUrlCache.missing(toSign);
    if (need.length) {
      await crewUrlCache.ensure(need);
      // nothing came back (the batch failed): throw, so the query retries instead of caching blank photos
      if (crewUrlCache.missing(need).length === need.length) throw new Error("Couldn't load the pictures. Pull to refresh.");
    }
    Object.assign(out, crewUrlCache.snapshot(toSign));
  }
  return out;
}

/** Voice memos are kept short: two minutes at most. */
export const VOICE_MAX_SECONDS = 120;

/** Upload a voice memo under `${userId}/…` in the community bucket. */
export async function uploadVoiceMemo(blob: Blob, userId: string, onProgress?: (pct: number) => void): Promise<string> {
  const ext = blob.type.includes("mp4") || blob.type.includes("m4a") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
  const file = new File([blob], `voice-${Date.now()}.${ext}`, { type: blob.type || "audio/webm" });
  const up = await uploadLiftFileToStorage({ file, userId, bucket: COMMUNITY_BUCKET, onProgress });
  return up.path;
}
