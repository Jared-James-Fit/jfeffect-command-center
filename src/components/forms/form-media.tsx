import { useEffect, useMemo, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useQueries } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink, FileText, ImageIcon, Info, Loader2, Maximize2, Play, RotateCcw, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { getCachedRatio, setCachedRatio } from "@/components/media-viewer";
import { ReviewControls, useFrameKeys, useReviewSpeed } from "@/components/media/review-controls";
import {
  formatDuration,
  mediaKindOf,
  pathsByBucket,
  posterSrc,
  pullCloses,
  sourceKey,
  stepIndex,
  swipeDirection,
  type MediaItem,
} from "@/lib/form-media";
import { cn } from "@/lib/utils";

/**
 * Form attachments, reviewed in place (form-media.ts says what each file is):
 * a real frame of every video with its length and a play mark, one tap plays it
 * right there at its own shape, and the corner button opens every attachment of
 * the response full screen (swipe between them, slow motion, frame by frame, the
 * set's details in a caption that folds away). Private files are signed in one
 * request per bucket for the hour and kept for the visit; a video streams (the
 * storage serves byte ranges), it never downloads before it plays.
 */

const SIGN_SECONDS = 60 * 60;
const SIGN_STALE_MS = 50 * 60 * 1000;
/** How long each video is, learnt once per visit (the tiles show it before anything plays). */
const durations = new Map<string, number>();
/** One clip plays at a time: starting one pauses the last. */
let playingNow: HTMLVideoElement | null = null;

export function useMediaUrls(items: MediaItem[], enabled = true) {
  const buckets = useMemo(() => [...pathsByBucket(items).entries()].map(([bucket, paths]) => ({ bucket, paths: [...paths].sort() })), [items]);
  const refs = useMemo(() => items.filter((i) => "resolve" in i.source), [items]);
  const signed = useQueries({
    queries: buckets.map(({ bucket, paths }) => ({
      queryKey: ["form-media-urls", bucket, paths],
      enabled: enabled && paths.length > 0,
      staleTime: SIGN_STALE_MS,
      gcTime: SIGN_STALE_MS,
      queryFn: async () => {
        const { data, error } = await supabase.storage.from(bucket).createSignedUrls(paths, SIGN_SECONDS);
        if (error) throw error;
        // a path storage won't sign (gone, or not this caller's to read) comes back as "" so its tile says so
        const out: Record<string, string> = {};
        for (const p of paths) out[`${bucket}:${p}`] = "";
        for (const row of data ?? []) if (row.path && row.signedUrl) out[`${bucket}:${row.path}`] = row.signedUrl;
        return out;
      },
    })),
  });
  const resolved = useQueries({
    queries: refs.map((it) => {
      const src = it.source as Extract<MediaItem["source"], { resolve: () => Promise<string> }>;
      return {
        queryKey: ["form-media-ref", src.cacheKey],
        enabled,
        staleTime: SIGN_STALE_MS,
        gcTime: SIGN_STALE_MS,
        retry: 1,
        queryFn: async () => ({ [`ref:${src.cacheKey}`]: await src.resolve() }),
      };
    }),
  });
  const map: Record<string, string> = {};
  for (const q of [...signed, ...resolved]) if (q.data) Object.assign(map, q.data);
  const refFailed = new Set<string>();
  resolved.forEach((q, i) => { if (q.isError) refFailed.add(sourceKey(refs[i].source)); });
  const pending = [...signed, ...resolved].some((q) => q.isPending && q.fetchStatus !== "idle");
  const failed = signed.some((q) => q.isError);
  const retry = () => { for (const q of [...signed, ...resolved]) if (q.isError) void q.refetch(); };
  /** Sign everything again (a link that ran out while the tile stayed open, or one that failed). */
  const refresh = () => { for (const q of [...signed, ...resolved]) void q.refetch(); };
  return {
    urlOf: (it: MediaItem): string | null => map[sourceKey(it.source)] || null,
    /** Signing settled and this file has no link: show it as couldn't-load, never a spinner. */
    failedOf: (it: MediaItem): boolean => {
      const k = sourceKey(it.source);
      return map[k] === "" || refFailed.has(k);
    },
    pending,
    failed,
    retry,
    refresh,
  };
}

/** Mounts its media only once it's within a screen of view (a long list never asks for every video at once). */
function useNear<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setNear(true); io.disconnect(); }
    }, { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return [ref, near];
}

/**
 * A response's attachments in place. One video shows large at its own shape;
 * several sit in a row that scrolls sideways. A tap on a video plays it there;
 * the corner button (or a tap on a photo or document) opens the gallery.
 */
export function FormMediaStrip({ items, className, compact = false }: { items: MediaItem[]; className?: string; compact?: boolean }) {
  const [openAt, setOpenAt] = useState<number | null>(null);
  const urls = useMediaUrls(items);
  if (!items.length) return null;
  const single = items.length === 1 && !compact;
  return (
    <div className={className} data-form-media>
      {urls.failed && (
        <button type="button" onClick={urls.retry} className="mb-2 inline-flex items-center gap-1.5 text-[13px] text-destructive" data-form-media-retry>
          <RotateCcw className="h-3.5 w-3.5" /> Couldn't open the files · Try again
        </button>
      )}
      <div className={cn(single ? "" : "-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]")}>
        {items.map((it, i) => (
          <MediaTile key={it.key} item={it} url={urls.urlOf(it)} unavailable={urls.failedOf(it)} onRefresh={urls.refresh} large={single} onExpand={() => setOpenAt(i)} />
        ))}
      </div>
      {openAt != null && (
        <FormMediaGallery items={items} urlOf={urls.urlOf} failedOf={urls.failedOf} onRefresh={urls.refresh} index={openAt} onIndex={setOpenAt} onClose={() => setOpenAt(null)} />
      )}
    </div>
  );
}

type TileProps = { item: MediaItem; url: string | null; unavailable: boolean; onRefresh: () => void; large: boolean; onExpand: () => void };

function Unavailable({ onRefresh, className }: { onRefresh: () => void; className?: string }) {
  return (
    <button type="button" onClick={onRefresh} className={cn("flex flex-col items-center justify-center gap-1.5 rounded-xl bg-muted px-3 text-center text-[13px] text-muted-foreground", className)} data-form-media-unavailable>
      <RotateCcw className="h-5 w-5" /> Couldn't load · Try again
    </button>
  );
}

function MediaTile({ item, url, unavailable, onRefresh, large, onExpand }: TileProps) {
  if (unavailable && !url) return <Unavailable onRefresh={onRefresh} className={large ? "min-h-[120px] w-full max-w-md" : "h-[168px] w-[132px] shrink-0"} />;
  if (item.kind === "video") return <VideoTile item={item} url={url} unavailable={unavailable} onRefresh={onRefresh} large={large} onExpand={onExpand} />;
  const key = sourceKey(item.source);
  const tile = large ? "w-full max-w-md" : "h-[168px] w-[132px] shrink-0";
  if (item.kind === "image") {
    const ratio = getCachedRatio(key);
    return (
      <button
        type="button"
        onClick={onExpand}
        className={cn("relative overflow-hidden rounded-xl bg-muted", large ? "block" : tile)}
        style={large ? { aspectRatio: ratio ?? 4 / 3, width: `min(100%, calc(60vh * ${ratio ?? 4 / 3}))` } : undefined}
        aria-label={`Open ${item.caption.title || item.name}`}
        data-form-media-image
      >
        {url ? (
          <img
            src={url}
            alt={item.caption.title || item.name}
            loading="lazy"
            decoding="async"
            onLoad={(e) => { const im = e.currentTarget; if (im.naturalWidth && im.naturalHeight) setCachedRatio(key, im.naturalWidth / im.naturalHeight); }}
            className={cn("h-full w-full", large ? "object-contain" : "object-cover")}
          />
        ) : (
          <span className="jf-skeleton absolute inset-0" />
        )}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onExpand}
      className={cn(
        "flex items-center gap-3 rounded-xl border border-border bg-card px-3 text-left",
        large ? "min-h-[60px] w-full" : "h-[168px] w-[132px] shrink-0 flex-col justify-center text-center",
      )}
      aria-label={`Open ${item.name}`}
      data-form-media-doc
    >
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-muted"><FileText className="h-5 w-5 text-muted-foreground" /></span>
      <span className="min-w-0">
        <span className={cn("block text-[14px] font-medium", large ? "truncate" : "line-clamp-3 break-all")}>{item.name}</span>
        <span className="block text-[12px] text-muted-foreground">{item.kind === "pdf" ? "PDF" : "File"} · Open</span>
      </span>
    </button>
  );
}

function VideoTile({ item, url, onRefresh, large, onExpand }: TileProps) {
  const key = sourceKey(item.source);
  const [box, near] = useNear<HTMLDivElement>();
  const ref = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState<number>(() => getCachedRatio(key) ?? 9 / 16);
  const [duration, setDuration] = useState<number | null>(() => durations.get(key) ?? null);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(0);
  const [retry, setRetry] = useState(0);
  const label = item.caption.title || item.name;

  const play = () => {
    const v = ref.current;
    if (!v) return;
    if (playingNow && playingNow !== v) playingNow.pause();
    playingNow = v;
    v.muted = false;
    v.controls = true;
    setPlaying(true);
    void v.play().catch(() => {
      // sound refused: play muted, the controls can turn it on
      v.muted = true;
      void v.play().catch(() => {});
    });
  };

  // never leave a stream running behind an unmounted tile
  useEffect(() => () => { const v = ref.current; if (v) { try { v.pause(); } catch { /* noop */ } if (playingNow === v) playingNow = null; } }, []);

  const size = large
    ? { aspectRatio: ratio, width: `min(100%, calc(62vh * ${ratio}))` }
    : { aspectRatio: ratio, height: 168 };
  const dur = formatDuration(duration);
  const src = url && near ? posterSrc(retry ? `${url}${url.includes("?") ? "&" : "?"}r=${retry}` : url) : null;

  return (
    <div ref={box} className={cn("relative shrink-0 overflow-hidden rounded-xl bg-black", large && "max-w-full")} style={size} data-form-media-video>
      {src && failed <= retry ? (
        <video
          key={src}
          ref={ref}
          src={src}
          preload="metadata"
          playsInline
          muted
          // the native controls appear once it's playing (the tile's own tap starts it)
          controls={playing}
          className="absolute inset-0 h-full w-full object-contain"
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth && v.videoHeight) {
              const r = v.videoWidth / v.videoHeight;
              setRatio(r);
              setCachedRatio(key, r);
            }
            if (Number.isFinite(v.duration)) { durations.set(key, v.duration); setDuration(v.duration); }
          }}
          onLoadedData={() => setReady(true)}
          onPlay={() => setPlaying(true)}
          onError={() => setFailed(retry + 1)}
          aria-label={label}
        />
      ) : null}
      {(!src || (!ready && failed <= retry)) && <span className="jf-skeleton absolute inset-0 opacity-30" aria-hidden />}
      {failed > retry && (
        <button type="button" onClick={() => { onRefresh(); setRetry((r) => r + 1); }} className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-[13px] text-white/85" data-form-media-video-retry>
          <RotateCcw className="h-5 w-5" /> Couldn't load · Try again
        </button>
      )}
      {!playing && failed <= retry && (
        <button
          type="button"
          onClick={play}
          disabled={!src}
          className="absolute inset-0 flex items-center justify-center"
          aria-label={`Play ${label}`}
          data-form-media-play
        >
          <span className="grid h-12 w-12 place-items-center rounded-full bg-black/55 text-white ring-1 ring-white/25 backdrop-blur-sm">
            {src ? <Play className="ml-0.5 h-5 w-5 fill-current" /> : <Loader2 className="h-5 w-5 animate-spin" />}
          </span>
        </button>
      )}
      {!playing && dur && (
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-md bg-black/60 px-1.5 py-0.5 text-[12px] font-semibold tabular-nums text-white" data-form-media-duration>
          {dur}
        </span>
      )}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); ref.current?.pause(); onExpand(); }}
        className="absolute right-1.5 top-1.5 grid h-9 w-9 place-items-center rounded-full bg-black/55 text-white ring-1 ring-white/20"
        aria-label={`Open ${label} full screen`}
        data-form-media-expand
      >
        <Maximize2 className="h-4 w-4" />
      </button>
    </div>
  );
}

/**
 * Every attachment of a response full screen: swipe (or ← →) between them,
 * slow motion and frame by frame on a video, the set's details at the top in
 * a caption that folds away. A Radix dialog, so it sits over the responses
 * sheet and takes its own taps.
 */
export function FormMediaGallery({
  items,
  urlOf,
  failedOf,
  onRefresh,
  index,
  onIndex,
  onClose,
}: {
  items: MediaItem[];
  urlOf: (it: MediaItem) => string | null;
  failedOf?: (it: MediaItem) => boolean;
  onRefresh?: () => void;
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const item = items[Math.min(index, items.length - 1)];
  const url = item ? urlOf(item) : null;
  const videoRef = useRef<HTMLVideoElement>(null);
  const [speed, setSpeed] = useReviewSpeed();
  const [captionOpen, setCaptionOpen] = useState(true);
  const touch = useRef<{ x: number; y: number; t: number; bottom: boolean } | null>(null);
  useFrameKeys(videoRef, item?.kind === "video");
  const go = (d: -1 | 1) => onIndex(stepIndex(index, d, items.length));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  if (!item) return null;
  const hasCaption = !!(item.caption.title || item.caption.lines.length);

  return (
    <DialogPrimitive.Root open onOpenChange={(o) => !o && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[300] bg-black" />
        <DialogPrimitive.Content
          className="fixed inset-0 z-[301] flex flex-col bg-black text-white outline-none"
          style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
          aria-describedby={undefined}
          data-form-media-gallery
          onTouchStart={(e) => {
            const t = e.touches[0];
            // the bottom of the screen is the video's own scrubber: never a swipe
            touch.current = { x: t.clientX, y: t.clientY, t: Date.now(), bottom: t.clientY > window.innerHeight - 96 };
          }}
          onTouchEnd={(e) => {
            const s = touch.current;
            touch.current = null;
            if (!s || s.bottom || e.touches.length) return;
            const t = e.changedTouches[0];
            const dx = t.clientX - s.x;
            const dy = t.clientY - s.y;
            const ms = Date.now() - s.t;
            const d = swipeDirection(dx, dy, ms);
            if (d) go(d);
            else if (pullCloses(dx, dy, ms)) onClose();
          }}
        >
          <DialogPrimitive.Title className="sr-only">{item.caption.title || item.name}</DialogPrimitive.Title>
          <div className="flex items-center gap-2 px-3 py-2">
            <DialogPrimitive.Close className="grid h-11 w-11 place-items-center rounded-full bg-white/10 hover:bg-white/20" aria-label="Close">
              <X className="h-5 w-5" />
            </DialogPrimitive.Close>
            <span className="text-[14px] font-medium tabular-nums text-white/80">{items.length > 1 ? `${index + 1} / ${items.length}` : ""}</span>
            <span className="flex-1" />
            {hasCaption && (
              <button
                type="button"
                onClick={() => setCaptionOpen((v) => !v)}
                aria-expanded={captionOpen}
                className="grid h-11 w-11 place-items-center rounded-full bg-white/10 hover:bg-white/20"
                aria-label={captionOpen ? "Hide details" : "Show details"}
                data-form-media-caption-toggle
              >
                <Info className="h-5 w-5" />
              </button>
            )}
            {url && (item.kind === "pdf" || item.kind === "file") && (
              <a href={url} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center gap-1.5 rounded-full bg-white/10 px-4 text-[14px] font-semibold hover:bg-white/20">
                <ExternalLink className="h-4 w-4" /> Open
              </a>
            )}
          </div>

          {hasCaption && captionOpen && (
            <button type="button" onClick={() => setCaptionOpen(false)} className="mx-3 mb-2 rounded-xl bg-white/10 px-3 py-2 text-left" data-form-media-caption>
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0">
                  {item.caption.title && <span className="block text-[15px] font-semibold leading-snug">{item.caption.title}</span>}
                  {item.caption.lines.map((l, i) => (
                    <span key={i} className="block whitespace-pre-wrap break-words text-[13px] leading-snug text-white/75">{l}</span>
                  ))}
                </span>
                <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-white/60" />
              </span>
            </button>
          )}

          <div className="relative flex min-h-0 flex-1 items-center justify-center">
            {!url && failedOf?.(item) ? (
              <button type="button" onClick={() => onRefresh?.()} className="flex flex-col items-center gap-2 text-[14px] text-white/80" data-form-media-unavailable>
                <RotateCcw className="h-6 w-6" /> Couldn't load this file · Try again
              </button>
            ) : !url ? (
              <Loader2 className="h-6 w-6 animate-spin text-white/70" />
            ) : item.kind === "video" ? (
              <video
                key={url}
                ref={videoRef}
                src={url}
                controls
                autoPlay
                playsInline
                preload="auto"
                className="max-h-full max-w-full object-contain"
                onLoadedMetadata={(e) => { e.currentTarget.playbackRate = speed; void e.currentTarget.play().catch(() => {}); }}
              />
            ) : item.kind === "image" ? (
              <img src={url} alt={item.caption.title || item.name} className="max-h-full max-w-full object-contain" />
            ) : (
              <div className="flex flex-col items-center gap-3 px-6 text-center">
                {item.kind === "pdf" ? <FileText className="h-10 w-10 text-white/70" /> : <ImageIcon className="h-10 w-10 text-white/70" />}
                <p className="max-w-xs break-all text-[15px]">{item.name}</p>
                <a href={url} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center gap-1.5 rounded-full bg-white px-5 text-[15px] font-semibold text-black">
                  <ExternalLink className="h-4 w-4" /> Open {item.kind === "pdf" ? "PDF" : "file"}
                </a>
              </div>
            )}
            {items.length > 1 && (
              <>
                <button type="button" onClick={() => go(-1)} disabled={index === 0} className="absolute left-2 top-1/2 hidden h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30 sm:grid" aria-label="Previous">
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <button type="button" onClick={() => go(1)} disabled={index === items.length - 1} className="absolute right-2 top-1/2 hidden h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30 sm:grid" aria-label="Next">
                  <ChevronRight className="h-5 w-5" />
                </button>
              </>
            )}
          </div>

          {item.kind === "video" && url && (
            <div className="flex justify-center px-3 pb-2 pt-2">
              <ReviewControls videoRef={videoRef} speed={speed} onSpeed={setSpeed} />
            </div>
          )}
          {items.length > 1 && (
            <div className="flex justify-center gap-1.5 pb-2" aria-hidden>
              {items.map((it, i) => (
                <span key={it.key} className={cn("h-1.5 rounded-full transition-all", i === index ? "w-4 bg-white" : "w-1.5 bg-white/35")} />
              ))}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** The files of a submission (nf_files) as media items, captioned by their question. */
export function formFileItems(
  files: Array<{ id: string; question_id: string; storage_path: string; original_name: string | null; mime_type: string | null; created_at?: string | null }>,
  labelOf: (questionId: string) => string,
  extra?: (questionId: string) => string[],
  kindOf?: (f: { mime_type: string | null; original_name: string | null }) => MediaItem["kind"],
): MediaItem[] {
  return files.map((f) => ({
    key: f.id,
    kind: kindOf ? kindOf(f) : mediaKindOf(f.mime_type, f.original_name),
    name: f.original_name || "File",
    source: { bucket: "form-uploads", path: f.storage_path },
    caption: { title: labelOf(f.question_id), lines: [...(extra?.(f.question_id) ?? [])] },
  }));
}
