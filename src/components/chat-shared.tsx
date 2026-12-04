import { chatAttachmentMime } from "@/lib/chat-attachment-mime";
import { Suspense, useMemo, useRef, useState, type ReactNode } from "react";
import { useVoiceCapture } from "@/hooks/use-voice-capture";
import type { VoiceMeter } from "@/lib/voice/voice-capture";
import { VoiceWaveform } from "@/components/voice/voice-waveform";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { useViewingAsClient } from "@/lib/client-impersonation";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { Button } from "@/components/ui/button";
import { ChatSoundCard } from "@/components/chat-sound-card";
import { SentMediaView } from "@/components/media/media-view";
import { PaymentRequestCard } from "@/components/payment-request-card";
import { AutoPaySetupCard } from "@/components/billing/auto-pay-setup-card";
import {
  FileText, Image as ImageIcon, Video, Link as LinkIcon, ExternalLink,
  Mic, File as FileIcon, Download, ChevronDown, ChevronUp, Play, Pause, Gauge,
} from "lucide-react";
import { ClipboardList, FileSignature, UtensilsCrossed, ChevronRight } from "lucide-react";
import { format, parseISO, isToday, isYesterday } from "date-fns";
import { ChatImageAttachment } from "@/components/chat-media-attachment";
import { CommunityPostChatCard } from "@/components/community/post-chat-card";
import { ChatVideoTile } from "@/components/chat-video-tile";
import { captureVideoPoster } from "@/lib/video-poster";
import type { VideoContext } from "@/lib/video-edit/limits";
import { looksLikeVideo, pickVideo, type PickedVideo, type TrimFn } from "@/lib/video-edit/pick";
import { createVideoSend, videoErrorMessage } from "@/lib/video-edit/pipeline";
import { toast } from "sonner";
import { chatUrlCache, useChatSignedUrl } from "@/hooks/use-chat-signed-urls";
import { keepChatVideo } from "@/lib/chat-video-store";
import { compressImage } from "@/lib/image-compress";
import { uploadLiftFileToStorage } from "@/lib/lift-video-storage-upload";
import { StaffInviteChatCard } from "@/components/staff-invite-chat-card";
import { BookingInviteCard } from "@/components/messages/booking-invite";

/* ------------------------------- Attachment Types (shared shape) ------------------------------- */

export type SharedAttachment = {
  type: "image" | "video" | "audio" | "pdf" | "file" | "link" | "drive" | "sheets" | "youtube";
  url: string;
  name?: string;
  size?: number;
  mime?: string;
  duration?: number;
  storage_path?: string;
  thumbnail_storage_path?: string;
  thumbnail_url?: string;
  /** Videos: how the upload went on the sender's phone (compressed or not, why, timings). */
  transfer?: Record<string, string | number | null>;
  width?: number;
  height?: number;
  peaks?: number[];
  kind?: "sound" | "gif" | "sticker" | "payment_request" | "auto_pay_setup" | "form_request" | "signature_request" | "recipe_share" | "community_post" | "staff_invite" | "booking_invite";
  fallback_emoji?: string;
  preview?: string | null;
  still?: string | null;
  // community_post: the post it opens (a reply from the post's Message button)
  post_id?: string;
  reply?: boolean;
  thumb_path?: string;
  category?: string;
  // payment_request fields (used when kind === "payment_request")
  purchase_id?: string;
  payment_url?: string;
  amount_cents?: number;
  currency?: string;
  title?: string;
  payment_structure?: string;
  status?: string;
  // chat request kinds:
  form_id?: string;
  competition_id?: string | null;
  template_id?: string;
  recipe_id?: string;
  agreement_ids?: string[];
  assignment_client_ids?: string[];
  agreement_client_map?: { client_id: string; agreement_id: string }[];
  request_title?: string;
  request_note?: string;
};

/* ------------------------------- Helpers ------------------------------- */

export function attachIcon(t: SharedAttachment["type"]) {
  if (t === "image") return ImageIcon;
  if (t === "video") return Video;
  if (t === "audio") return Mic;
  if (t === "pdf") return FileText;
  if (t === "file") return FileIcon;
  return LinkIcon;
}

export function fmtTime(iso: string) {
  const d = parseISO(iso);
  if (isToday(d)) return format(d, "h:mm a");
  if (isYesterday(d)) return `Yesterday ${format(d, "h:mm a")}`;
  return format(d, "MMM d, h:mm a");
}

export const LINK_RE = /\bhttps?:\/\/[^\s)]+/gi;

/** Matches Google Meet links (meet.google.com/abc-defg-hij or stream.meet.google.com/…). */
export const MEET_RE = /\bhttps?:\/\/(?:[a-z0-9-]+\.)*meet\.google\.com\/[A-Za-z0-9_\-?=&./]+/gi;

/** Strip trailing punctuation that often follows a pasted URL inside prose. */
function trimUrl(u: string) {
  return u.replace(/[)\].,;:!?]+$/, "");
}

/** Standalone Google Meet call card. */
export function MeetCallCard({ url, mine }: { url: string; mine: boolean }) {
  const code = (() => {
    try {
      const p = new URL(url).pathname.replace(/^\/+/, "").split("/")[0];
      return p || "";
    } catch { return ""; }
  })();
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "mt-1 flex w-full max-w-[280px] items-center gap-3 rounded-2xl border p-3 transition hover:opacity-95",
        mine
          ? "border-primary-foreground/25 bg-primary-foreground/10"
          : "border-border bg-background/70",
      )}
    >
      <div className={cn(
        "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
        mine ? "bg-primary-foreground/20" : "bg-primary/10",
      )}>
        <Video className={cn("h-5 w-5", mine ? "text-primary-foreground" : "text-primary")} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold leading-tight">Google Meet Call</div>
        <div className={cn(
          "truncate text-[11px]",
          mine ? "text-primary-foreground/75" : "text-muted-foreground",
        )}>
          {code || "Join the video call"}
        </div>
        <div className={cn(
          "mt-1.5 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
          mine ? "bg-primary-foreground text-primary" : "bg-primary text-primary-foreground",
        )}>
          <Video className="h-3 w-3" />
          Join Google Meet
        </div>
      </div>
    </a>
  );
}

/**
 * Renders a message body, replacing any Google Meet URL with a clean call card
 * while preserving surrounding text.
 */
export function renderBodyWithMeet(body: string, mine: boolean) {
  if (!body) return null;
  const parts: Array<{ type: "text" | "meet"; value: string }> = [];
  let lastIdx = 0;
  const re = new RegExp(MEET_RE.source, MEET_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    if (m.index > lastIdx) parts.push({ type: "text", value: body.slice(lastIdx, m.index) });
    parts.push({ type: "meet", value: trimUrl(m[0]) });
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < body.length) parts.push({ type: "text", value: body.slice(lastIdx) });

  if (parts.length === 0 || !parts.some((p) => p.type === "meet")) {
    return <div className="whitespace-pre-wrap break-words">{body}</div>;
  }

  return (
    <div className="space-y-1.5">
      {parts.map((p, i) => {
        if (p.type === "text") {
          const trimmed = p.value.replace(/^\s+|\s+$/g, "");
          if (!trimmed) return null;
          return (
            <div key={i} className="whitespace-pre-wrap break-words">{trimmed}</div>
          );
        }
        return <MeetCallCard key={i} url={p.value} mine={mine} />;
      })}
    </div>
  );
}

export function fmtBytes(n?: number) {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtDuration(s?: number) {
  if (!s || !isFinite(s)) return "";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60).toString().padStart(2, "0");
  return `${m}:${sec}`;
}

export function fileToAttachmentType(file: File): SharedAttachment["type"] {
  const m = chatAttachmentMime(file);
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m === "application/pdf") return "pdf";
  return "file";
}

/** What was picked for each chat video, and which part goes (set by prepareChatFiles). */
const chatVideoPicks = new WeakMap<File, PickedVideo & { context: VideoContext }>();

/**
 * Before picked files become draft chips: read each video, and open the
 * trimmer for one longer than this chat allows (10 minutes with your coach,
 * 5 in a member chat) or than this phone can send. Returns the files to
 * send; a clip they backed out of is left out, one that can't go says why.
 */
export async function prepareChatFiles(files: File[], context: VideoContext, trim: TrimFn): Promise<File[]> {
  const out: File[] = [];
  const clips = files.filter((f) => looksLikeVideo(f));
  for (const f of files) {
    if (!looksLikeVideo(f)) {
      out.push(f);
      continue;
    }
    const at = clips.indexOf(f);
    const res = await pickVideo(f, context, { trim, step: clips.length > 1 ? { index: at + 1, count: clips.length } : undefined });
    if (!res.ok) {
      if (!res.cancelled) toast.error(res.reason);
      continue;
    }
    chatVideoPicks.set(f, { ...res.video, context });
    out.push(f);
  }
  return out;
}

/**
 * Upload one chat attachment into `message-attachments/<folder>/…`, shared by
 * 1:1 and group threads. Photos are shrunk first (a chat bubble never needs a
 * 12 MP original); everything goes through the progress/abort-aware uploader,
 * which streams small files in one request and uses resumable TUS for big videos.
 * A video sends only its trimmed part, shrunk on the phone when that pays
 * (video-edit/pipeline.ts), and is checked by the server before it can be sent.
 */
export async function uploadChatAttachment(
  folder: string,
  file: File,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
  videoContext: VideoContext = "dm",
  linked?: { uploader: typeof uploadLiftFileToStorage; userId: string; groupId?: string; support?: boolean },
): Promise<SharedAttachment> {
  onProgress?.(1);
  const mime = chatAttachmentMime(file);
  let uploadFile = mime === file.type || !mime
    ? file : new File([file], file.name, { type: mime, lastModified: file.lastModified });
  if (file.type.startsWith("image/") && file.type !== "image/gif") {
    try {
      const compressed = await compressImage(file, {
        maxDimension: 1600,
        quality: 0.82,
        skipUnder: 300 * 1024,
      });
      if (compressed instanceof File) uploadFile = compressed;
      else if (compressed !== file) {
        uploadFile = new File(
          [compressed],
          file.name.replace(/\.[^.]+$/, "") + ".jpg",
          { type: "image/jpeg" },
        );
      }
    } catch {
      // Keep the original if compression isn't supported on this device.
    }
  }
  if (signal?.aborted) throw new Error("Upload cancelled.");

  const isVideo = fileToAttachmentType(file) === "video";
  const stem = linked
    ? `${folder}/linked-${linked.userId}-${crypto.randomUUID()}`
    : `${folder}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const extOf = (f: File) => {
    const ext = f.name.includes(".") ? f.name.split(".").pop() : "";
    return linked && !/^[0-9a-z]{1,12}$/i.test(ext ?? "") ? "bin" : ext;
  };
  const pathFor = (f: File) => {
    const ext = extOf(f);
    return `${stem}${ext ? "." + ext : ""}`;
  };
  const put = (f: File, path: string, progress?: (pct: number) => void, sig?: AbortSignal) =>
    (linked?.uploader ?? uploadLiftFileToStorage)({ file: f, userId: folder, bucket: "message-attachments", path, onProgress: progress, signal: sig });

  if (!isVideo) {
    onProgress?.(3);
    const path = pathFor(uploadFile);
    const result = await put(uploadFile, path, (pct) => onProgress?.(Math.round(3 + (pct * 97) / 100)), signal);
    const att: SharedAttachment = {
      type: fileToAttachmentType(uploadFile),
      url: "",
      storage_path: path,
      name: file.name,
      size: uploadFile.size,
      mime: result.mimeType,
    };
    if (!linked && att.type === "image" && typeof URL !== "undefined") {
      // The sender sees their picture without waiting for a signed URL.
      chatUrlCache.seed(path, URL.createObjectURL(uploadFile));
    }
    return att;
  }

  // Videos: the poster (the first moment of what's sent) uploads while the clip is cut, shrunk and sent.
  const startedAt = Date.now();
  let picked = chatVideoPicks.get(file);
  if (!picked) {
    // not read when it was picked (another way in): read it now; too long can't be trimmed from here
    const res = await pickVideo(file, videoContext);
    if (!res.ok) throw new Error(res.reason || "That video's too long to send here.");
    picked = { ...res.video, context: videoContext };
  }
  const thumbPath = `${stem}-poster.jpg`;
  const posterP = captureVideoPoster(file, { at: picked.trim?.start ?? null });
  const posterUpload = posterP.then(async (poster) => {
    if (!poster) return null;
    try {
      await put(new File([poster.blob], "poster.jpg", { type: "image/jpeg" }), thumbPath, undefined, signal);
      // The sender's own bubble shows it instantly, no signing round trip.
      if (!linked) chatUrlCache.seed(thumbPath, URL.createObjectURL(poster.blob));
      return poster;
    } catch {
      return null; // no poster: the bubble falls back to loading the video frame
    }
  });

  const send = createVideoSend({ file, info: picked.info, canEncode: picked.canEncode, trim: picked.trim, context: picked.context, bucket: "message-attachments", userId: folder, stem, upload: linked?.uploader, linkedWorkClientId: linked && !linked.groupId && !linked.support ? folder : undefined, linkedDirectGroupId: linked?.groupId, supportUpload: linked?.support });
  let sent;
  try {
    sent = await send.run((pct) => onProgress?.(Math.max(2, Math.min(99, pct))), signal);
  } catch (e) {
    if (signal?.aborted) throw new Error("Upload cancelled.");
    throw new Error(videoErrorMessage(e));
  }

  const att: SharedAttachment = {
    type: "video",
    url: "",
    storage_path: sent.path,
    name: file.name,
    size: sent.file.size,
    mime: sent.file.type || file.type,
    duration: Math.round(sent.check.duration * 10) / 10,
  };
  // The sender already has the clip: keep it on the phone so it plays (and replays) without downloading.
  keepChatVideo(sent.path, sent.file);

  // Don't wait long: the poster is a nicety, the message must go out.
  const poster = await Promise.race([posterUpload, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
  if (poster) {
    att.thumbnail_storage_path = thumbPath;
    att.width = poster.width;
    att.height = poster.height;
  } else if (sent.check.width && sent.check.height) {
    att.width = sent.check.width;
    att.height = sent.check.height;
  }
  // What actually happened on this phone. Stored with the message so slow
  // sends can be diagnosed from real devices (no message text involved).
  const mb = (n: number) => Math.round((n / 1048576) * 10) / 10;
  const sel = picked.trim ? picked.trim.end - picked.trim.start : picked.info.duration;
  att.transfer = {
    v: 2,
    mode: sent.render.mode,
    why: sent.render.reason,
    prep_ms: sent.render.ms,
    src_s: Math.round(picked.info.duration * 10) / 10,
    sel_s: Math.round(sel * 10) / 10,
    orig_mb: mb(file.size),
    sent_mb: mb(sent.file.size),
    total_ms: Date.now() - startedAt,
    poster: poster ? "ok" : "none",
    ua: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 160) : null,
  };
  return att;
}

/* ------------------------------- Signed URLs ------------------------------- */

export function useSignedUrl(path?: string) {
  return useChatSignedUrl(path);
}

/* ------------------------------- Waveforms ------------------------------- */

export function fakePeaks(n = 40, seed = 1) {
  const out: number[] = [];
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 9301 + 49297) % 233280;
    out.push(0.25 + (x / 233280) * 0.75);
  }
  return out;
}

export function WaveformBars({
  peaks, progress, onSeek, mine,
}: {
  peaks: number[];
  progress: number;
  onSeek?: (ratio: number) => void;
  mine: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  return (
    <div
      ref={ref}
      className={cn("flex h-7 cursor-pointer items-center gap-[2px]", onSeek ? "" : "cursor-default")}
      onClick={(e) => {
        if (!onSeek || !ref.current) return;
        const r = ref.current.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width;
        onSeek(Math.max(0, Math.min(1, x)));
      }}
    >
      {peaks.map((p, i) => {
        const played = i / peaks.length <= progress;
        return (
          <span
            key={i}
            className={cn(
              "w-[2.5px] flex-1 rounded-full transition-colors",
              played
                ? mine ? "bg-primary-foreground" : "bg-primary"
                : mine ? "bg-primary-foreground/35" : "bg-foreground/25",
            )}
            style={{ height: `${Math.max(10, p * 100)}%` }}
          />
        );
      })}
    </div>
  );
}

/** A recording's live waveform: the app's one (components/voice), from the mic's real loudness. */
export function LiveWaveform({ meter, className }: { meter: VoiceMeter; className?: string }) {
  return <VoiceWaveform meter={meter} height={32} className={cn("flex-1 text-foreground", className)} />;
}

/* ------------------------------- Voice Recorder Hook ------------------------------- */

export type RecordedVoiceTake = { blob: Blob; duration: number; peaks: number[] };

/**
 * A voice message (coach chat, group / 1:1 chats, Crew voice memos): the
 * app's one recorder (useVoiceCapture: the mic held by one recorder at a
 * time, let go on stop, unmount or the app backgrounded) with the plain mic
 * (`getMicStream(true)`, the call processing on: speech into a mic). Unlike
 * dictation the recording is kept: it's what gets sent. `stop()` hands over
 * the take; a take that ended by itself (the cap, backgrounding, a call)
 * arrives through `onAutoStop`, never lost.
 */
export function useVoiceRecorder(opts: { maxSeconds?: number; onAutoStop?: (take: RecordedVoiceTake) => void } = {}) {
  const autoRef = useRef(opts.onAutoStop);
  autoRef.current = opts.onAutoStop;
  const doneRef = useRef<Promise<RecordedVoiceTake | null> | null>(null);
  const userEnded = useRef(false);
  const capture = useVoiceCapture({ maxMs: (opts.maxSeconds ?? 300) * 1000, constraints: true });

  const start = async () => {
    userEnded.current = false;
    const { done } = await capture.begin();
    const take = done.then((t) => (t ? { blob: t.blob, duration: t.durationMs / 1000, peaks: t.peaks } : null));
    doneRef.current = take;
    void take.then((t) => {
      if (doneRef.current === take) doneRef.current = null;
      if (t && !userEnded.current) autoRef.current?.(t);
    });
  };

  const stop = async (): Promise<RecordedVoiceTake | null> => {
    const take = doneRef.current;
    if (!take) return null;
    userEnded.current = true;
    capture.stop();
    return await take;
  };

  const cancel = () => {
    userEnded.current = true;
    capture.cancel();
  };

  return {
    recording: capture.state !== "ready",
    state: capture.state,
    meter: capture.meter,
    start,
    stop,
    cancel,
  };
}

/* ------------------------------- Attachment renderers ------------------------------- */

function ImageAttachment({ att, messageId }: { att: SharedAttachment; messageId?: string }) {
  const signed = useSignedUrl(att.storage_path);
  return <ChatImageAttachment att={att} messageId={messageId} initialSignedUrl={signed} />;
}

function VideoAttachment({ att }: { att: SharedAttachment }) {
  const signed = useSignedUrl(att.storage_path);
  const signedPoster = useSignedUrl(att.thumbnail_storage_path);
  const poster = signedPoster ?? att.thumbnail_url;
  const src = att.storage_path ? signed : att.url;
  return (
    <ChatVideoTile
      src={src}
      poster={poster}
      expectPoster={!!(att.thumbnail_storage_path || att.thumbnail_url)}
      width={att.width}
      height={att.height}
      duration={att.duration}
      cacheKey={att.storage_path}
      path={att.storage_path}
      size={att.size}
      name={att.name}
    />
  );
}

function AudioAttachment({
  att, mine, transcript, transcriptStatus,
}: {
  att: SharedAttachment;
  mine: boolean;
  transcript?: string | null;
  transcriptStatus?: string | null;
}) {
  const signed = useSignedUrl(att.storage_path);
  const src = att.storage_path ? signed : att.url;
  const ref = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(att.duration ?? 0);
  const [rate, setRate] = useState(1);
  const [showTx, setShowTx] = useState(false);

  const peaks = useMemo(
    () => (att.peaks && att.peaks.length ? att.peaks : fakePeaks(48, (att.duration ?? 1) * 13 + (att.size ?? 1))),
    [att.peaks, att.duration, att.size],
  );

  if (!src) return <div className="text-xs opacity-70">Loading voice message…</div>;

  const ratio = duration > 0 ? progress / duration : 0;
  const hasTranscript = transcriptStatus !== undefined && transcriptStatus !== null;

  return (
    <div className={cn(
      "w-full max-w-[260px] rounded-2xl p-2",
      mine ? "bg-primary-foreground/10" : "bg-background/60",
    )}>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={mine ? "secondary" : "default"}
          className="h-9 w-9 shrink-0 rounded-full p-0"
          onClick={() => {
            const a = ref.current; if (!a) return;
            if (a.paused) { a.play(); setPlaying(true); } else { a.pause(); setPlaying(false); }
          }}
        >
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-[1px]" />}
        </Button>
        <div className="flex-1">
          <WaveformBars
            peaks={peaks}
            progress={ratio}
            mine={mine}
            onSeek={(r) => {
              const a = ref.current; if (!a || !duration) return;
              a.currentTime = r * duration;
              setProgress(r * duration);
            }}
          />
          <div className="mt-1 flex items-center justify-between text-[10px] opacity-80">
            <span>{fmtDuration(progress)} / {fmtDuration(duration)}</span>
            <button
              type="button"
              className="inline-flex items-center gap-0.5 hover:underline"
              onClick={() => {
                const speeds = [1, 1.25, 1.5, 2];
                const next = speeds[(speeds.indexOf(rate) + 1) % speeds.length];
                setRate(next);
                if (ref.current) ref.current.playbackRate = next;
              }}
            >
              <Gauge className="h-2.5 w-2.5" />{rate}x
            </button>
          </div>
        </div>
      </div>

      {hasTranscript && (
        <div className="mt-1.5 border-t border-current/10 pt-1.5">
          <button
            type="button"
            onClick={() => setShowTx((s) => !s)}
            className="flex w-full items-center gap-1 text-[10px] opacity-80 hover:opacity-100"
          >
            <FileText className="h-3 w-3" />
            <span>
              {transcriptStatus === "processing" || transcriptStatus === null || transcriptStatus === undefined
                ? "Transcript processing…"
                : transcriptStatus === "failed"
                ? "Transcript unavailable"
                : transcriptStatus === "empty"
                ? "No speech detected"
                : showTx ? "Hide transcript" : "View transcript"}
            </span>
            {transcriptStatus === "ready" && (showTx ? <ChevronUp className="ml-auto h-3 w-3" /> : <ChevronDown className="ml-auto h-3 w-3" />)}
          </button>
          {showTx && transcriptStatus === "ready" && transcript && (
            <div className="mt-1 rounded-md bg-background/40 p-1.5 text-[11px] leading-snug whitespace-pre-wrap">
              {transcript}
            </div>
          )}
        </div>
      )}

      <audio
        ref={ref} src={src} preload="metadata"
        onLoadedMetadata={(e) => { const d = (e.currentTarget.duration); if (isFinite(d)) setDuration(d); }}
        onTimeUpdate={(e) => setProgress(e.currentTarget.currentTime)}
        onPause={() => setPlaying(false)}
        onPlay={() => setPlaying(true)}
        onEnded={() => { setPlaying(false); setProgress(0); }}
      />
    </div>
  );
}

function FileAttachment({ att, mine }: { att: SharedAttachment; mine: boolean }) {
  const signed = useSignedUrl(att.storage_path);
  const src = att.storage_path ? signed : att.url;
  const Icon = attachIcon(att.type);
  const name = att.name || "Attachment";
  let download = src;
  if (src && /^https?:/i.test(src)) {
    try {
      const url = new URL(src);
      if (url.pathname.includes("/storage/v1/object/sign/") && url.searchParams.has("token")) {
        url.searchParams.set("download", name);
        download = url.toString();
      }
    } catch {
      download = undefined;
    }
  }
  return (
    <div className={cn(
      "flex max-w-[280px] items-center gap-1 rounded-md border text-xs",
      mine ? "border-primary-foreground/30" : "border-border bg-background/60",
    )}>
      <a href={src || undefined} target="_blank" rel="noreferrer" aria-disabled={!src}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-foreground/5">
        <Icon className="h-4 w-4 shrink-0" />
        <div className="min-w-0">
          <div className="truncate font-medium">{name}</div>
          <div className="text-[10px] opacity-70">{att.type.toUpperCase()}{att.size ? ` · ${fmtBytes(att.size)}` : ""}</div>
        </div>
      </a>
      {download && (
        <a href={download} target="_blank" rel="noreferrer" download={name} aria-label={`Download ${name}`}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-md opacity-70 hover:bg-foreground/5">
          <Download className="h-3 w-3" />
        </a>
      )}
    </div>
  );
}

function LinkAttachment({ att, mine }: { att: SharedAttachment; mine: boolean }) {
  const Icon = attachIcon(att.type);
  return (
    <a href={att.url} target="_blank" rel="noreferrer"
      className={cn(
        "flex max-w-[280px] items-center gap-1.5 rounded-md border px-2 py-1.5 text-xs hover:bg-foreground/5",
        mine ? "border-primary-foreground/30" : "border-border bg-background/60",
      )}>
      <Icon className="h-3 w-3 shrink-0" />
      <span className="truncate">{att.name ?? att.url}</span>
      <ExternalLink className="h-3 w-3 shrink-0 opacity-70" />
    </a>
  );
}

export function AttachmentView({
  att, mine, transcript, transcriptStatus, messageId,
}: {
  att: SharedAttachment;
  mine: boolean;
  transcript?: string | null;
  transcriptStatus?: string | null;
  messageId?: string | null;
}) {
  if (att.kind === "payment_request") {
    return <PaymentRequestCard att={att} mine={mine} />;
  }
  if (att.kind === "auto_pay_setup") {
    return <AutoPaySetupCard att={att as any} staff={mine} />;
  }
  if (att.kind === "form_request") {
    return <FormRequestCard att={att} mine={mine} />;
  }
  if (att.kind === "signature_request") {
    return <SignatureRequestCard att={att} mine={mine} />;
  }
  if (att.kind === "recipe_share") {
    return <RecipeShareCard att={att} mine={mine} />;
  }
  if (att.kind === "community_post" && att.post_id) {
    return <PostCardInChat att={att} mine={mine} />;
  }
  if (att.kind === "staff_invite") {
    return <StaffInviteChatCard att={att as any} mine={mine} />;
  }
  if (att.kind === "booking_invite") {
    return <BookingInviteCard att={att as any} mine={mine} />;
  }
  if (att.kind === "sound") {
    return (
      <ChatSoundCard
        url={att.url}
        title={att.name ?? "Sound Effect"}
        durationMs={att.duration ? Math.round(att.duration * 1000) : null}
        mine={mine}
      />
    );
  }
  if (att.kind === "gif" || att.kind === "sticker") {
    // a GIF / sticker: its own shape, no link-out (a tap shouldn't leave the chat)
    return <SentMediaView m={att as any} max={220} className={att.kind === "gif" ? "border border-border" : undefined} />;
  }
  if (att.type === "image") return <ImageAttachment att={att} messageId={messageId ?? undefined} />;
  if (att.type === "video") return <VideoAttachment att={att} />;
  if (att.type === "audio") return <AudioAttachment att={att} mine={mine} transcript={transcript} transcriptStatus={transcriptStatus} />;
  if (att.type === "pdf" || att.type === "file") return <FileAttachment att={att} mine={mine} />;
  return <LinkAttachment att={att} mine={mine} />;
}

function PostCardInChat({ att, mine }: { att: SharedAttachment; mine: boolean }) {
  const { role } = useAuth();
  return <CommunityPostChatCard att={att} mine={mine} staff={role === "admin" || role === "coach"} />;
}

/* ============================ Chat Request Cards ============================ */

function statusTone(label: string) {
  const l = label.toLowerCase();
  if (l.includes("submit") || l.includes("sign") || l.includes("verifi") || l.includes("complete")) {
    return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
  }
  if (l.includes("open") || l.includes("progress")) {
    return "bg-amber-500/15 text-amber-300 border-amber-500/30";
  }
  if (l.includes("error") || l.includes("declin") || l.includes("expired") || l.includes("cancel")) {
    return "bg-destructive/15 text-destructive border-destructive/30";
  }
  return "bg-secondary/40 text-muted-foreground border-border";
}

function useClientNames(ids: string[]) {
  return useQuery({
    queryKey: ["chat-req-client-names", ids.slice().sort().join(",")],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients").select("id, full_name").in("id", ids);
      if (error) throw error;
      const map = new Map<string, string>();
      for (const r of (data ?? []) as any[]) map.set(r.id as string, (r.full_name as string) ?? "Client");
      return map;
    },
    staleTime: 60_000,
  });
}

function RequestShell({
  icon: Icon, title, subtitle, chip, mine, children, onOpen,
}: {
  icon: any; title: string; subtitle?: string;
  chip?: { label: string; tone?: string };
  mine: boolean; children?: ReactNode; onOpen?: () => void;
}) {
  return (
    <div
      className={cn(
        "w-[260px] max-w-full overflow-hidden rounded-xl border bg-card text-card-foreground shadow-sm",
        mine ? "border-primary/30" : "border-border",
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-start gap-2.5 p-3 text-left hover:bg-accent/40 transition-colors"
      >
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
          <Icon className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{title}</div>
          {subtitle && <div className="truncate text-[11px] text-muted-foreground">{subtitle}</div>}
          {chip && (
            <div className={cn("mt-1.5 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium", chip.tone ?? statusTone(chip.label))}>
              {chip.label}
            </div>
          )}
        </div>
        {onOpen && <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />}
      </button>
      {children}
    </div>
  );
}

function PerClientRows({
  clientIds, rowFor,
}: {
  clientIds: string[];
  rowFor: (clientId: string, name: string) => { label: string; tone?: string };
}) {
  const { data: names } = useClientNames(clientIds);
  const [open, setOpen] = useState(false);
  if (clientIds.length <= 1) return null;
  return (
    <div className="border-t border-border/60">
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
        className="flex w-full items-center justify-between px-3 py-1.5 text-[11px] text-muted-foreground hover:bg-accent/40"
      >
        <span>{clientIds.length} recipients</span>
        {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
      </button>
      {open && (
        <ul className="max-h-40 overflow-y-auto px-3 pb-2 pt-0.5 text-[11px]">
          {clientIds.map((cid) => {
            const name = names?.get(cid) ?? "Client";
            const r = rowFor(cid, name);
            return (
              <li key={cid} className="flex items-center justify-between gap-2 py-1">
                <span className="truncate">{name}</span>
                <span className={cn("rounded-full border px-1.5 py-0.5 text-[10px]", r.tone ?? statusTone(r.label))}>{r.label}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* -------- Form request -------- */

const ChatClientFormSheet = lazyWithRetry(() =>
  import("@/components/forms/client-form-sheet").then((m) => ({ default: m.ClientFormSheet })),
);
const ChatFormResponsesSheet = lazyWithRetry(() =>
  import("@/components/forms/form-responses").then((m) => ({ default: m.FormResponsesSheet })),
);

function FormRequestCard({ att, mine }: { att: SharedAttachment; mine: boolean }) {
  const formId = att.form_id;
  const clientIds = att.assignment_client_ids ?? [];
  // A directly assigned form must open from chat even when the member's
  // general check-ins page is restricted. The renderer still enforces account,
  // assignment and preview-only permissions; never grant access via the card.
  const { role } = useAuth();
  const viewingAsClient = useViewingAsClient();
  const isStaff = !viewingAsClient && (role === "admin" || role === "coach" || role === "media_manager");
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const { data: form } = useQuery({
    queryKey: ["chat-req-form", formId],
    enabled: !!formId,
    queryFn: async () => {
      const { data } = await supabase.from("nf_forms").select("id, title, settings").eq("id", formId!).maybeSingle();
      return data as { id: string; title: string; settings: { lift_request?: boolean } | null } | null;
    },
    staleTime: 60_000,
  });
  const { data: subs, isLoading: loadingSubs, isError: statusError } = useQuery({
    queryKey: ["chat-req-form-status", formId, clientIds.slice().sort().join(","), att.competition_id === undefined ? "default" : att.competition_id],
    enabled: !!formId && clientIds.length > 0,
    refetchInterval: 300_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      let query = supabase
        .from("nf_submissions")
        .select("id, client_id, status, submitted_at, started_at, updated_at, reviewed_at")
        .eq("form_id", formId!)
        .in("client_id", clientIds);
      if (att.competition_id !== undefined) {
        // competition_id exists in the prep-form migration but is not yet in the generated client types.
        query = att.competition_id ? query.filter("competition_id", "eq", att.competition_id) : query.filter("competition_id", "is", null);
      }
      const { data, error } = await query;
      if (error) throw error;
      const map = new Map<string, any>();
      for (const r of (data ?? []) as any[]) {
        const prev = map.get(r.client_id);
        if (!prev || new Date(r.updated_at) > new Date(prev.updated_at)) map.set(r.client_id, r);
      }
      return map;
    },
  });

  function statusFor(cid: string): { label: string; tone?: string } {
    const s = subs?.get(cid);
    if (!s) return { label: "Sent" };
    if (s.status === "reviewed" || s.reviewed_at) return { label: "Reviewed", tone: statusTone("Submitted") };
    if (s.status === "submitted" || s.status === "pending_review") return { label: "Submitted" };
    if (s.status === "in_progress") return { label: "In progress" };
    return { label: "Sent" };
  }

  const total = clientIds.length;
  const done = clientIds.filter((c) => ["Submitted", "Reviewed"].includes(statusFor(c).label)).length;
  const onlyClient = total === 1 ? clientIds[0] : null;
  const selected = onlyClient ? subs?.get(onlyClient) : null;
  const selectedSubmissionId = selected && ["submitted", "pending_review", "reviewed"].includes(selected.status) ? selected.id as string : null;
  const rollup =
    total <= 1
      ? statusFor(clientIds[0] ?? "").label
      : done === total
        ? "All submitted"
        : `${done}/${total} submitted`;

  const title = att.request_title ?? form?.title ?? "Form request";
  const openRequest = () => {
    if (isStaff) {
      if (formId) setOpen(true);
      return;
    }
    if (formId) {
      setOpen(true);
      return;
    }
    if (att.url) window.open(att.url, "_blank");
  };

  return (
    <>
      <RequestShell
        icon={ClipboardList}
        title={title}
        subtitle={att.request_note || (form?.settings?.lift_request ? (isStaff && done > 0 ? "Submitted lifts and videos" : "Add your lifts and videos") : "Form to fill")}
        chip={{ label: loadingSubs ? "Loading…" : statusError ? "Status unavailable" : rollup }}
        mine={mine}
        onOpen={openRequest}
      >
        {!isStaff && formId && (
          <div className="px-3 pb-3">
            <Button type="button" className="h-10 w-full font-semibold" onClick={openRequest} data-open-chat-form>
              {form?.settings?.lift_request ? "Open lift review" : "Open form"} <ChevronRight className="ml-1 h-4 w-4" />
            </Button>
          </div>
        )}
        {isStaff && formId && (
          <div className="px-3 pb-3">
            <Button type="button" className="h-10 w-full font-semibold" onClick={openRequest} data-review-chat-form>
              {total > 1 ? "View responses" : selectedSubmissionId ? (form?.settings?.lift_request ? "Review lifts & videos" : "View full response") : "View form status"} <ChevronRight className="ml-1 h-4 w-4" />
            </Button>
          </div>
        )}
        {isStaff && <PerClientRows clientIds={clientIds} rowFor={(cid) => statusFor(cid)} />}
      </RequestShell>
      {isStaff && formId && open && (
        <Suspense fallback={<p className="px-2 py-1 text-xs" role="status">Opening responses…</p>}>
          <ChatFormResponsesSheet
            formId={formId}
            title={title}
            clientId={onlyClient}
            submissionId={selectedSubmissionId}
            initialView={onlyClient ? "individual" : "summary"}
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) {
                void qc.invalidateQueries({ queryKey: ["chat-req-form-status", formId] });
                void qc.invalidateQueries({ queryKey: ["chat-form-request-status", formId] });
              }
            }}
          />
        </Suspense>
      )}
      {!isStaff && formId && open && (
        <Suspense fallback={<p className="px-2 py-1 text-xs" role="status">Opening form…</p>}>
          <ChatClientFormSheet
            formId={formId}
            competitionId={att.competition_id}
            title={title}
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) {
                void qc.invalidateQueries({ queryKey: ["chat-req-form-status", formId] });
                void qc.invalidateQueries({ queryKey: ["chat-form-request-status", formId] });
                void qc.invalidateQueries({ queryKey: ["form-readiness"] });
              }
            }}
          />
        </Suspense>
      )}
    </>
  );
}

/* -------- Signature request -------- */

function SignatureRequestCard({ att, mine }: { att: SharedAttachment; mine: boolean }) {
  const map = att.agreement_client_map ?? [];
  const ids = (att.agreement_ids ?? map.map((m) => m.agreement_id)).filter(Boolean);
  const clientIds = map.map((m) => m.client_id);

  const { data: agreements } = useQuery({
    queryKey: ["chat-req-agreements", ids.slice().sort().join(",")],
    enabled: ids.length > 0,
    refetchInterval: 300_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data } = await supabase
        .from("agreements")
        .select("id, status, verification_status, signed_at, signnow_signing_link, template_name, client_id")
        .in("id", ids);
      const m = new Map<string, any>();
      for (const r of (data ?? []) as any[]) m.set(r.id as string, r);
      return m;
    },
  });

  function labelFor(a: any): string {
    if (!a) return "Sent";
    if (a.status === "Verified" || a.verification_status === "Manually Verified" || a.verification_status === "Auto-Matched") return "Verified";
    if (a.status === "Signed" || a.status === "Completed" || !!a.signed_at) return "Signed";
    if (a.status === "Opened") return "Opened";
    if (a.status === "Declined" || a.status === "Expired" || a.status === "Cancelled") return a.status;
    return "Sent";
  }

  const allAgreements = ids.map((id) => agreements?.get(id));
  const labels = allAgreements.map(labelFor);
  const done = labels.filter((l) => l === "Signed" || l === "Verified").length;
  const rollup =
    ids.length <= 1
      ? labels[0] ?? "Sent"
      : done === ids.length
        ? "All signed"
        : `${done}/${ids.length} signed`;

  const first = allAgreements[0];
  const single = ids.length === 1;

  return (
    <RequestShell
      icon={FileSignature}
      title={att.request_title ?? first?.template_name ?? "Signature request"}
      subtitle={att.request_note || "Tap to open and sign"}
      chip={{ label: rollup }}
      mine={mine}
      onOpen={() => {
        if (single && first?.signnow_signing_link) window.open(first.signnow_signing_link, "_blank");
        else if (first?.id) window.open(`/admin/agreements`, "_blank");
      }}
    >
      <PerClientRows
        clientIds={clientIds}
        rowFor={(cid) => {
          const a = map.find((m) => m.client_id === cid);
          const ag = a ? agreements?.get(a.agreement_id) : null;
          return { label: labelFor(ag) };
        }}
      />
    </RequestShell>
  );
}

/* -------- Recipe share -------- */

function RecipeShareCard({ att, mine }: { att: SharedAttachment; mine: boolean }) {
  const id = att.recipe_id;
  const { data: recipe } = useQuery({
    queryKey: ["chat-req-recipe", id],
    enabled: !!id,
    queryFn: async () => {
      const { data } = await supabase.from("recipes").select("id, title, category").eq("id", id!).maybeSingle();
      return data as { id: string; title: string; category: string } | null;
    },
    staleTime: 5 * 60_000,
  });
  return (
    <RequestShell
      icon={UtensilsCrossed}
      title={att.request_title ?? recipe?.title ?? "Recipe"}
      subtitle={recipe?.category ?? "Shared recipe"}
      chip={{ label: "Shared" }}
      mine={mine}
      onOpen={() => id && window.open(`/portal/recipes/${id}`, "_blank")}
    />
  );
}