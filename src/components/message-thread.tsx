import { useChatOutbox } from "@/hooks/use-chat-outbox";
import { forgetUnsent, rememberUnsent, takeUnsent, unsentScope } from "@/lib/chat-unsent";
import { chatDeliveryError } from "@/lib/chat-delivery";
import { FailedMessageActions } from "@/components/messages/failed-message-actions";
import { flushSync } from "react-dom";
import { ErrorState, OfflineState } from "@/components/loading";
import { queryView } from "@/lib/loading/load-state";
import { guardNativeHold } from "@/lib/hold-guard";
import { MessageEditRow, type MessageEditRowHandle } from "@/components/message-edit-row";
import React, { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SessionRequestCard } from "@/components/schedule/session-request-card";
import { SessionChangeCard } from "@/components/schedule/session-change-card";
import { SessionBookedCard } from "@/components/schedule/session-booked-card";
import { SessionConfirmCard } from "@/components/schedule/session-confirm-card";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { recordWeeklyCheckin } from "@/lib/app-pulse/telemetry";
import { refreshReviewQueries } from "@/lib/checkin-review";
import { supabase } from "@/integrations/supabase/client";
import {
  listMessages, sendMessage, markRead, dismissMessageBadges, setConversationStatus, setConversationPriority,
  detectAttachmentType, MESSAGE_TYPES, PRIORITIES, QUICK_REPLIES, priorityTone,
  editMessage, deleteMessageForEveryone, adminDeleteMessages, replyMediaFor,
  makeReplyPreview, replyPreviewText, mediaAttachments, keepReplyClip,
  listReactions, toggleReaction, REACTION_EMOJIS,
  listOlderMessages, listMessageHistory, listMessagesBetween, getMessageStamp,
  type Message, type MessageAttachment, type SenderRole, type ConversationState,
  type MessageReaction,
} from "@/lib/messages";
import {
  changeLinkedWorkMessage, listLinkedWorkReactions, markLinkedWorkRead, readLinkedWorkChat,
  sendLinkedWorkMessage, setLinkedWorkReaction, signLinkedWorkMedia, signLinkedWorkUpload,
} from "@/lib/linked-inbox.functions";
import { uploadLiftFileToStorage } from "@/lib/lift-video-storage-upload";
import { replyToRetainedCoachChat } from "@/lib/retained-coach-chat.functions";
import { OWNER_STAFF } from "@/lib/message-inboxes";
import { notifyNewMessage } from "@/lib/push/events.functions";
import type { SharedAttachment } from "@/components/chat-shared";
import { transcribeVoiceMessage } from "@/lib/voice-transcribe.functions";
import { Button } from "@/components/ui/button";
import { ChatImageAttachment } from "@/components/chat-media-attachment";
import { AutoGrowTextarea, focusComposerAtEnd } from "@/components/ui/auto-grow-textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { UserAvatar } from "@/components/user-avatar";
import { PaymentRequestCard } from "@/components/payment-request-card";
import { AutoPaySetupCard } from "@/components/billing/auto-pay-setup-card";
import { NutritionPlanChatCard } from "@/components/messages/nutrition-plan-chat-card";
import { CardioPlanChatCard } from "@/components/messages/cardio-plan-chat-card";
import { AutopilotUpdateChatCard } from "@/components/messages/autopilot-update-chat-card";
import { CompetitionUpdateChatCard, type CompetitionUpdateAttachment } from "@/components/messages/competition-update-chat-card";
import type { CardioMessageAttachment } from "@/lib/cardio/plan-message";
import type { PlanMessageAttachment } from "@/lib/nutrition-targets/plan-message";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription,
} from "@/components/ui/sheet";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { shouldSendOnEnter } from "@/lib/enter-to-send";
import { formatReadReceipt, formatReceiptStamp } from "@/lib/read-receipt";
import { getChatSettings, DEFAULT_REACTION } from "@/lib/chat-settings";
import { SentMediaView } from "@/components/media/media-view";
import { isPickedMedia, mediaAttachment } from "@/lib/media/attachment";
import { markRecent as markSoundRecent } from "@/lib/chat-sounds";
import { ChatSoundCard } from "@/components/chat-sound-card";
import { ScheduledStrip } from "@/components/messages/scheduled-strip";
import { DeletedMessagesStrip, deletionsQueryKey } from "@/components/messages/deleted-messages-strip";
import { ScheduleButton } from "@/components/messages/schedule-button";
import { prepareChatFiles, renderBodyWithMeet, uploadChatAttachment, useVoiceRecorder, type RecordedVoiceTake } from "@/components/chat-shared";
import { VoiceRecordingBar } from "@/components/voice/voice-recorder";
import { micErrorMessage } from "@/lib/voice/voice-meter";
import { useVideoTrimmer } from "@/components/video-trimmer";
import { CommunityPostChatCard, PostReplyText, postReplyCard, type PostCardAttachment } from "@/components/community/post-chat-card";
import { WorkoutNoteCard } from "@/components/messages/workout-note-card";
import type { WorkoutNoteCardAttachment } from "@/lib/workout-notes";
import { ComposerPlusMenu } from "@/components/composer-plus-menu";
import {
  Paperclip, Send, X, FileText, Image as ImageIcon, Video, Link as LinkIcon, ExternalLink,
  Mic, Trash2, Play, Pause, Camera, File as FileIcon, Flag, AlertCircle, AlertTriangle,
  Gauge, Download, ChevronDown, ChevronUp, Square, Loader2, MoreHorizontal, Pencil, Check,
  CheckCircle2, Circle, CheckSquare, Copy, Reply, ArrowDownToLine, Eye, EyeOff, Lock,
} from "lucide-react";
import { format, parseISO, isToday, isYesterday } from "date-fns";
import { runJob } from "@/lib/progress-jobs";
import { toast } from "sonner";
import { doubleTapAdds, useLikePops } from "@/lib/message-like";
import { useUnsavedWarning } from "@/hooks/use-unsaved-warning";
import { useDraftUploads, releaseDraft, type DraftUpload } from "@/hooks/use-draft-uploads";
import { useChatSignedUrls } from "@/hooks/use-chat-signed-urls";
import { visibleCoachMessage } from "@/lib/coach-chat-access";
import { usePortalUserId, useViewingAsClient } from "@/lib/client-impersonation";
import { usePovSendGuard } from "@/components/pov/pov-send-guard";
import { belongsInInbox, resolveOptimistic, upsertRow } from "@/lib/inbox-cache";
import { useResyncOnResume, onRealtimeRejoin } from "@/hooks/use-resync-on-resume";
import { ChatPhotoShortcut } from "@/components/messages/chat-photo-shortcut";
import { DraftUploadChips, DraftUploadStatus } from "@/components/messages/draft-upload-chips";
import { ChatVideoTile } from "@/components/chat-video-tile";
import { FilmNoteOpen, LiftAnalysisEntry } from "@/components/lift-analysis/lift-analysis-entry";
import { LinkedVideoContext } from "@/lib/lift-analysis/linked-video";
import { BarPathOverlay } from "@/components/lift-analysis/bar-path-overlay";
import {
  ChatLiftOffer,
  ChatLiftOnSet,
  ChatLiftPlace,
  type ChatSetVideo,
} from "@/components/lift-analysis/chat-lift-line";
import { isRead, useSetVideoAnalyses } from "@/lib/lift-analysis/queries";
import { ReplyThumb } from "@/components/messages/reply-thumb";
import { COMPOSER_INSERT_EVENT, takeQueuedComposerInsert, type ComposerInsertDetail } from "@/lib/composer-insert";
import {
  FormHistoryGroup,
  FormHistoryRow,
  MessengerCheckinRequestCard,
  FormRequestChatCard,
  MessengerCheckinSubmissionCard,
} from "@/components/messages/messenger-checkin-card";
import { groupFormHistory, planFormMessages } from "@/lib/form-message-presentation";
import { registerOpenThread } from "@/lib/app-sounds";
import { ensureDueMessengerCheckins } from "@/lib/messenger-checkins.functions";
import { StaffInviteChatCard } from "@/components/staff-invite-chat-card";
import { listenChannel } from "@/lib/realtime-channel";
import { SaveMediaButton, useSaveMedia } from "@/components/messages/save-media";
import { saveItemsOf, saveLabel, warmSave } from "@/lib/save-media";
import { useFilmCamera } from "@/components/camera/use-film-camera";
import { videoLimit } from "@/lib/video-edit/limits";
import { feedback } from "@/lib/feedback";
import { HapticTap } from "@/components/haptic-tap";

function attachIcon(t: MessageAttachment["type"]) {
  if (t === "image") return ImageIcon;
  if (t === "video") return Video;
  if (t === "audio") return Mic;
  if (t === "pdf") return FileText;
  if (t === "file") return FileIcon;
  return LinkIcon;
}

function fmtTime(iso: string) {
  const d = parseISO(iso);
  if (isToday(d)) return format(d, "h:mm a");
  if (isYesterday(d)) return `Yesterday ${format(d, "h:mm a")}`;
  return format(d, "MMM d, h:mm a");
}

const LINK_RE = /\bhttps?:\/\/[^\s)]+/gi;

function fmtBytes(n?: number) {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fmtDuration(s?: number) {
  if (!s || !isFinite(s)) return "";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60).toString().padStart(2, "0");
  return `${m}:${sec}`;
}

function uploadAttachment(
  clientId: string,
  file: File,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<MessageAttachment> {
  // a coach thread: videos up to 10 minutes
  return uploadChatAttachment(clientId, file, onProgress, signal, "coach") as Promise<MessageAttachment>;
}

/* ------------------------------- Signed URLs ------------------------------- */

// Signed URLs come from the shared cache (src/hooks/use-chat-signed-urls.ts):
// signed once per path, one batched call for whatever is missing, and the same
// URL string for the life of the path, so media never reloads when other
// messages arrive.
const EMPTY_URL_RECORD: Record<string, string> = {};

const SignedUrlContext = createContext<{ urls: Record<string, string>; pending: boolean; linkedWork?: boolean }>({
  urls: EMPTY_URL_RECORD,
  pending: false,
});

function useSignedUrlFor(path?: string): string | undefined {
  return useContext(SignedUrlContext).urls[path ?? ""];
}

/* ------------------------------- Attachment Renderers ------------------------------- */

function ImageAttachment({ att, messageId, mine }: { att: MessageAttachment; messageId?: string; mine?: boolean }) {
  const signed = useSignedUrlFor(att.storage_path);
  const { pending } = useContext(SignedUrlContext);
  // While the shared batch is in flight, don't let every image sign itself too.
  const img = <ChatImageAttachment att={att} messageId={messageId} initialSignedUrl={signed} deferSign={!signed && pending} />;
  // a film note: the marked frame, and the clip opened on it
  if (!att.film_note?.set_video_id) return img;
  return (
    <div className="space-y-1">
      {img}
      <FilmNoteOpen note={att.film_note} className={mine ? "text-current hover:text-current" : undefined} />
    </div>
  );
}

function VideoAttachment(props: VideoAttachmentProps) {
  const { att, message, clientId } = props;
  const videoId = att.set_video?.id;
  const linked = useContext(SignedUrlContext).linkedWork;
  const access = linked && videoId && clientId && message
    ? { clientId, messageId: message.id, videoId }
    : null;
  return (
    <LinkedVideoContext.Provider value={access}>
      <VideoAttachmentBody {...props} />
    </LinkedVideoContext.Provider>
  );
}

type VideoAttachmentProps = {
  att: MessageAttachment;
  mine?: boolean;
  message?: Message;
  role?: SenderRole;
  clientId?: string;
};

function VideoAttachmentBody({ att, mine, message, role, clientId }: VideoAttachmentProps) {
  const { linkedWork } = useContext(SignedUrlContext);
  const signed = useSignedUrlFor(att.storage_path);
  const poster = useSignedUrlFor(att.thumbnail_storage_path);
  const src = att.storage_path ? signed : att.url;
  const sv = (att.set_video ?? null) as ChatSetVideo | null;
  // a read lift video: its bar path drawn on the still, nothing else
  const { data: reads } = useSetVideoAnalyses(sv?.id ? [sv.id] : []);
  const stored = sv?.id ? reads?.[sv.id] : null;
  const read = isRead(stored) ? stored : null;
  const tile = (
    <ChatVideoTile
      src={src}
      poster={poster}
      expectPoster={!!att.thumbnail_storage_path}
      width={att.width}
      height={att.height}
      duration={att.duration}
      cacheKey={att.storage_path}
      path={att.storage_path}
      size={att.size}
      name={att.name}
      overlay={read ? <BarPathOverlay analysis={read.result} /> : undefined}
    />
  );
  // One tap plays it full screen. The tile shows (and reserves room for) the poster
  // immediately, even while the video's own link is still being signed.
  // A client's video that isn't read yet (a lift sent in chat): read it, quietly.
  if (!sv?.id) {
    const fromClient = message?.sender_role === "client" && !message.deleted_at;
    if (linkedWork || !fromClient || !att.storage_path || !clientId || !message || message.id.startsWith("optimistic-"))
      return tile;
    return (
      <div className="space-y-1">
        {tile}
        <ChatLiftOffer
          message={message}
          storagePath={att.storage_path}
          clientId={clientId}
          staff={role === "admin"}
          className={mine ? "text-current hover:text-current" : undefined}
        />
      </div>
    );
  }
  // A set video (or a lift sent in chat): its bar path & speed one line under it.
  const chat = sv.origin === "chat";
  return (
    <div className="space-y-1">
      {tile}
      <LiftAnalysisEntry
        setVideoId={sv.id}
        src={src}
        poster={poster}
        exerciseName={sv.exercise ?? (chat ? "Barbell lift" : "Set video")}
        setLabel={(att.set_video as { label?: string } | undefined)?.label}
        className={mine ? "text-current hover:text-current" : undefined}
      />
      {!linkedWork && chat && message && att.storage_path && clientId && (
        sv.linked ? (
          <ChatLiftOnSet sv={sv} message={message} storagePath={att.storage_path} clientId={clientId} />
        ) : (
          <ChatLiftPlace sv={sv} message={message} storagePath={att.storage_path} clientId={clientId} />
        )
      )}
    </div>
  );
}

function fakePeaks(n = 40, seed = 1) {
  const out: number[] = [];
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 9301 + 49297) % 233280;
    out.push(0.25 + (x / 233280) * 0.75);
  }
  return out;
}

function WaveformBars({
  peaks,
  progress,
  onSeek,
  mine,
}: {
  peaks: number[];
  progress: number; // 0..1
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

function AudioAttachment({
  att, mine, message,
}: {
  att: MessageAttachment;
  mine: boolean;
  message?: Message;
}) {
  const signed = useSignedUrlFor(att.storage_path);
  const initialSrc = att.storage_path ? signed : att.url;
  const [freshSrc, setFreshSrc] = useState<string | null>(null);
  const src = freshSrc || initialSrc;
  const ref = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(att.duration ?? 0);
  const [rate, setRate] = useState(1);
  const [showTx, setShowTx] = useState(false);
  const [playError, setPlayError] = useState(false);

  const playOutLoud = async () => {
    const a = ref.current;
    if (!a) return;
    setPlayError(false);
    try {
      // Voice playback on iOS/PWA must begin inside the original tap. Waiting
      // for a network request first can consume the user activation and leave
      // the player advancing with no useful audible output.
      const audioSession = (navigator as any).audioSession;
      if (audioSession && "type" in audioSession) audioSession.type = "playback";
    } catch {}
    a.muted = false;
    a.volume = 1;
    a.playbackRate = rate;

    // First use the already-resolved signed URL immediately, preserving the
    // user's gesture so iOS routes this as normal media playback.
    try {
      await a.play();
      return;
    } catch {}

    // If that URL is stale, refresh it and retry. This path is intentionally
    // fallback-only; most taps never cross an async network boundary.
    try {
      if (att.storage_path) {
        const { data, error } = await supabase.storage
          .from("message-attachments")
          .createSignedUrl(att.storage_path, 3600);
        if (error) throw error;
        if (!data?.signedUrl) throw new Error("No audio URL returned");
        setFreshSrc(data.signedUrl);
        a.pause();
        a.src = data.signedUrl;
        a.load();
      } else if (src) {
        a.pause();
        a.src = src;
        a.load();
      }
      a.muted = false;
      a.volume = 1;
      a.playbackRate = rate;
      await a.play();
    } catch {
      setPlaying(false);
      setPlayError(true);
      toast.error("Voice message couldn't play. Tap Retry audio.");
    }
  };

  const peaks = useMemo(
    () => (att.peaks && att.peaks.length ? att.peaks : fakePeaks(48, (att.duration ?? 1) * 13 + (att.size ?? 1))),
    [att.peaks, att.duration, att.size],
  );

  if (!src) return <div className="text-xs opacity-70">Loading voice message…</div>;

  const safeProgress = duration > 0 ? Math.min(progress, duration) : progress;
  const ratio = duration > 0 ? safeProgress / duration : 0;
  const txStatus = message?.transcript_status;
  const txText = message?.transcript;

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
            if (a.paused) {
              void playOutLoud();
            } else {
              a.pause();
              setPlaying(false);
            }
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
            <span>{fmtDuration(safeProgress)} / {fmtDuration(duration)}</span>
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

      {message && (
        <div className="mt-1.5 border-t border-current/10 pt-1.5">
          <button
            type="button"
            onClick={() => setShowTx((s) => !s)}
            className="flex w-full items-center gap-1 text-[10px] opacity-80 hover:opacity-100"
          >
            <FileText className="h-3 w-3" />
            <span>
              {txStatus === "processing" || txStatus === null || txStatus === undefined
                ? "Transcript processing…"
                : txStatus === "failed"
                ? "Transcript unavailable"
                : txStatus === "empty"
                ? "No speech detected"
                : showTx ? "Hide transcript" : "View transcript"}
            </span>
            {txStatus === "ready" && (showTx ? <ChevronUp className="ml-auto h-3 w-3" /> : <ChevronDown className="ml-auto h-3 w-3" />)}
          </button>
          {showTx && txStatus === "ready" && txText && (
            <div className="mt-1 rounded-md bg-background/40 p-1.5 text-[11px] leading-snug whitespace-pre-wrap">
              {txText}
            </div>
          )}
        </div>
      )}

      {playError && (
        <button type="button" onClick={() => void playOutLoud()} className="mt-1.5 text-[10px] font-semibold underline underline-offset-2">
          Retry audio
        </button>
      )}
      <audio
        ref={ref} src={src} preload="metadata" playsInline
        onLoadedMetadata={(e) => { const d = e.currentTarget.duration; if (isFinite(d) && d > 0) setDuration(d); }}
        onDurationChange={(e) => { const d = e.currentTarget.duration; if (isFinite(d) && d > 0) setDuration(d); }}
        onCanPlay={() => setPlayError(false)}
        onTimeUpdate={(e) => setProgress(e.currentTarget.currentTime)}
        onPause={() => setPlaying(false)}
        onPlay={() => { setPlaying(true); setPlayError(false); }}
        onEnded={() => { setPlaying(false); setProgress(0); }}
        onError={() => { setPlaying(false); setPlayError(true); }}
      />
    </div>
  );
}

function FileAttachment({ att, mine }: { att: MessageAttachment; mine: boolean }) {
  const signed = useSignedUrlFor(att.storage_path);
  const src = att.storage_path ? signed : att.url;
  const Icon = attachIcon(att.type);
  return (
    <a href={src} target="_blank" rel="noreferrer" download={att.name}
      className={cn(
        "flex max-w-[280px] items-center gap-2 rounded-md border px-2 py-1.5 text-xs hover:bg-foreground/5",
        mine ? "border-primary-foreground/30" : "border-border bg-background/60",
      )}>
      <Icon className="h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{att.name ?? att.url}</div>
        <div className="text-[10px] opacity-70">{att.type.toUpperCase()}{att.size ? ` · ${fmtBytes(att.size)}` : ""}</div>
      </div>
      <Download className="h-3 w-3 shrink-0 opacity-70" />
    </a>
  );
}

function LinkAttachment({ att, mine }: { att: MessageAttachment; mine: boolean }) {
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

/**
 * A community post shared in the chat (e.g. the coach's birthday post): one
 * tap opens it in the community, right in the app.
 */
function AttachmentView({
  att,
  mine,
  message,
  role,
  clientId,
  onUseReply,
}: {
  att: MessageAttachment;
  mine: boolean;
  message: Message;
  role: SenderRole;
  clientId: string;
  onUseReply?: (text: string) => void;
}) {
  const { linkedWork } = useContext(SignedUrlContext);
  // what an athlete told their coach in a workout (pain, a review note, an exercise note)
  if (att.kind === "workout_note" && message) {
    return <WorkoutNoteCard att={att as unknown as WorkoutNoteCardAttachment} messageId={message.id} role={role === "client" ? "client" : "admin"} clientId={clientId} version={message.updated_at ?? null} snapshotOnly={linkedWork} />;
  }
  if (att.kind === "community_post" && att.post_id) {
    return <CommunityPostChatCard att={att as PostCardAttachment} mine={mine} staff={role !== "client"} />;
  }
  if (att.kind === "session_request" && att.session_request_id) {
    return <SessionRequestCard requestId={att.session_request_id} staff={role !== "client"} clientId={clientId} />;
  }
  if (att.kind === "session_change" && att.change_request_id) {
    return <SessionChangeCard requestId={att.change_request_id} staff={role !== "client"} clientId={clientId} />;
  }
  if (att.kind === "session_booked" && att.session_ids?.length) {
    return <SessionBookedCard ids={att.session_ids} staff={role !== "client"} clientId={clientId} bookedByClient={att.booked_by === "client"} />;
  }
  if (att.kind === "session_confirm" && att.pt_session_id) {
    return <SessionConfirmCard ptSessionId={att.pt_session_id} staff={role !== "client"} clientId={clientId} askConfirm={att.ask_confirm !== false} />;
  }
  if (att.kind === "staff_invite") {
    return <StaffInviteChatCard att={att as any} mine={mine} />;
  }
  if (att.kind === "checkin_request" && att.checkin_submission_id && att.checkin_task_type) {
    return (
      <MessengerCheckinRequestCard
        submissionId={att.checkin_submission_id}
        taskType={att.checkin_task_type}
        role={role}
        clientId={clientId}
        linkedWorkClientId={linkedWork ? clientId : undefined}
        linkedWorkMessageId={linkedWork ? message.id : undefined}
      />
    );
  }
  if (att.kind === "checkin_submission" && att.checkin_submission_id && att.checkin_task_type) {
    return (
      <MessengerCheckinSubmissionCard
        submissionId={att.checkin_submission_id}
        taskType={att.checkin_task_type}
        role={role}
        linkedWorkClientId={linkedWork ? clientId : undefined}
        linkedWorkMessageId={linkedWork ? message.id : undefined}
        onUseReply={role === "admin" ? onUseReply : undefined}
      />
    );
  }
  if (att.kind === "form_request" && (att as any).form_id) {
    const a = att as any;
    return (
      <FormRequestChatCard
        formId={a.form_id}
        competitionId={a.competition_id}
        competitionName={a.competition_name}
        competitionDate={a.competition_date}
        title={a.request_title ?? null}
        note={a.request_note ?? null}
        clientId={clientId}
        role={role === "client" ? "client" : "admin"}
        sentAt={(message as any)?.sent_at ?? (message as any)?.created_at ?? null}
      />
    );
  }
  if (att.kind === "payment_request") {
    return <PaymentRequestCard att={att as unknown as SharedAttachment} mine={mine} staff={role !== "client"} />;
  }
  if ((att as any).kind === "auto_pay_setup") {
    return <AutoPaySetupCard att={att as any} staff={role !== "client"} />;
  }
  // a recovery reply automation wrote: the words are the message; this only says how it went out
  if ((att as any).kind === "recovery_auto" || (att as any).kind === "goal_update") {
    if (!(att as any).automatic) return null;
    return (
      <p className={cn("px-0.5 text-[11px] opacity-70", mine ? "text-right" : "text-left")} data-recovery-auto>
        Sent automatically
      </p>
    );
  }
  if ((att as any).kind === "competition_update") {
    return <CompetitionUpdateChatCard att={att as unknown as CompetitionUpdateAttachment} staff={role !== "client"} clientId={clientId} />;
  }
  if ((att as any).kind === "autopilot_update") {
    return <AutopilotUpdateChatCard att={att as any} staff={role !== "client"} clientId={clientId} />;
  }
  if ((att as any).kind === "cardio_plan") {
    return <CardioPlanChatCard att={att as unknown as CardioMessageAttachment} staff={role !== "client"} clientId={clientId} snapshotOnly={linkedWork} />;
  }
  if (att.kind === "nutrition_plan") {
    return <NutritionPlanChatCard att={att as unknown as PlanMessageAttachment} staff={role !== "client"} clientId={clientId} snapshotOnly={linkedWork} />;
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
  if (att.type === "image") return <ImageAttachment att={att} messageId={message?.id} mine={mine} />;
  if (att.type === "video")
    return <VideoAttachment att={att} mine={mine} message={message} role={role} clientId={clientId} />;
  if (att.type === "audio") return <AudioAttachment att={att} mine={mine} message={message} />;
  if (att.type === "pdf" || att.type === "file") return <FileAttachment att={att} mine={mine} />;
  return <LinkAttachment att={att} mine={mine} />;
}

/** A message the chat was opened on (or a reply's source): highlighted for a moment. */
const FLASH_ROW = "bg-primary/10 ring-2 ring-primary/25 ring-offset-2 ring-offset-background";

/**
 * Query options for a 1:1 thread's latest page. Shared with the inbox so a
 * row can prefetch on press and the thread opens with history already there.
 */
export function threadMessagesQuery(clientId: string, role: SenderRole) {
  return {
    queryKey: ["messages", clientId, role] as const,
    enabled: !!clientId,
    staleTime: 0,              // Always fetch fresh on mount for latest messages
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnMount: true,
    queryFn: () => listMessages(clientId, { includeInternal: role === "admin", limit: 25 }),
  };
}

/**
 * A form card already shows its title, so the message's own words when they're
 * only that ("Shared a form: …", the title) would say it twice; a note the coach
 * wrote is the message's words and shows above the card (the card no longer
 * repeats it).
 */
export function formCardSaysIt(body: string | null | undefined, att: any): boolean {
  if (att?.kind !== "form_request") return false;
  const norm = (x: unknown) => String(x ?? "").trim().toLowerCase();
  const b = norm(body);
  if (!b) return true;
  const title = norm(att.request_title);
  return !!title && (b === title || b === `shared a form: ${title}`);
}

export function MessageThread({
  clientId,
  role,
  conversationState,
  hideControls = false,
  fullBleed = false,
  peerName,
  peerAvatarPath,
  focusMessageId = null,
  linkedWork = false,
  retainedMemberChat = false,
}: {
  clientId: string;
  role: SenderRole;
  /**
   * Open on this message instead of the latest: loaded back to if it's older
   * than what's on screen, centred and highlighted (a check-in opened from the
   * dashboard or Forms, `?msg=`).
   */
  focusMessageId?: string | null;
  conversationState?: ConversationState | null;
  hideControls?: boolean;
  linkedWork?: boolean;
  retainedMemberChat?: boolean;
  /** When true, render as full-height chat (no card border) and let the
   *  parent control overall height. Composer sits flush at the bottom. */
  fullBleed?: boolean;
  /** Other participant (for avatar next to incoming bubbles). */
  peerName?: string | null;
  peerAvatarPath?: string | null;
}) {
  const { user, role: appRole } = useAuth();
  const viewingAsClient = useViewingAsClient();
  const povClient = role === "client" && viewingAsClient;
  const targetUserId = usePortalUserId();
  const actorId = povClient ? targetUserId : linkedWork ? OWNER_STAFF : user?.id;
  const threadKey = ["messages", clientId, role, ...(linkedWork ? [user?.id, "linked-work"] : [])] as const;
  const reactionKey = ["message-reactions", clientId, ...(linkedWork ? [user?.id, "linked-work"] : [])] as const;
  const readLinked = useServerFn(readLinkedWorkChat);
  const markLinked = useServerFn(markLinkedWorkRead);
  const reactLinked = useServerFn(setLinkedWorkReaction);
  const listLinkedReactions = useServerFn(listLinkedWorkReactions);
  const sendLinked = useServerFn(sendLinkedWorkMessage);
  const sendMemberReply = useServerFn(replyToRetainedCoachChat);
  const changeLinked = useServerFn(changeLinkedWorkMessage);
  const signLinked = useServerFn(signLinkedWorkMedia);
  const notify = useServerFn(notifyNewMessage);
  const signUpload = useServerFn(signLinkedWorkUpload);
  const upload = (file: File, onProgress?: (progress: number) => void, signal?: AbortSignal) => {
    if (!linkedWork || !user) return uploadAttachment(clientId, file, onProgress, signal);
    return uploadChatAttachment(clientId, file, onProgress, signal, "coach", {
      userId: user.id,
      uploader: async (input) => {
        if (!input.path) throw new Error("Missing attachment path");
        const uploadSignature = await signUpload({ data: { clientId, path: input.path } });
        return uploadLiftFileToStorage({ ...input, uploadSignature });
      },
    }) as Promise<MessageAttachment>;
  };
  const send = async (input: Parameters<typeof sendMessage>[0]) => {
    if (!linkedWork && !retainedMemberChat) return sendMessage(input);
    const content = {
      id: input.id, clientId, body: input.body,
      attachments: input.attachments ?? [],
      replyTo: input.replyToMessageId,
      attachmentIndex: input.replyPreview?.attachment_index,
      messageType: input.messageType,
    };
    const saved = linkedWork
      ? await sendLinked({ data: { ...content, internal: input.isInternalNote, priority: input.priority } })
      : await sendMemberReply({ data: content });
    void notify({ data: { messageId: saved.id } }).catch(() => {});
    return saved;
  };
  const remove = (messageId: string) => povClient ? Promise.resolve() : linkedWork
    ? changeLinked({ data: { clientId, messageId, body: null } })
    : deleteMessageForEveryone(messageId);
  // A coach viewing as this client: look, but leave no trace (no read receipts,
  // no "online", no typing, no auto-created check-ins).
  // Coach "View as client": confirm before anything goes out under the client's name.
  const povGuard = usePovSendGuard();
  // Admins (not coaches) can silently delete any message in the chat, and see
  // what a deleted or edited one said before (never in "View as client").
  const isAdmin = role === "admin" && appRole === "admin";
  // Which kept versions the admin has opened: `${id}:deleted` / `${id}:edits`.
  const [shownHistory, setShownHistory] = useState<Set<string>>(() => new Set());
  const toggleHistory = useCallback((key: string) => {
    setShownHistory((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  // What the composer is replying to: a message, or one photo/video of it
  // (`att` = index in its attachments) when several were sent at once.
  const [reply, setReply] = useState<{ to: Message; att: number | null } | null>(null);
  const replyingTo = reply?.to ?? null;
  const replyAtt = reply?.att ?? null;
  const [flashMessageId, setFlashMessageId] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  // Picked photos/videos/files upload in the background; Send never waits on them.
  const uploads = useDraftUploads<MessageAttachment>();
  const outbox = useChatOutbox<Message>([user?.id, ...threadKey]);
  // Words of a send that never landed (the app closed while it was sending, or
  // after it failed) come back into the composer when the thread opens again.
  const unsentKey = unsentScope([user?.id, ...threadKey]);
  // a video longer than 10 minutes opens the trimmer before it becomes a chip
  const trimmer = useVideoTrimmer();
  // the + menu's Video: filmed in the app's own camera, then sent like a picked video (Library inside it)
  const filmCamera = useFilmCamera({
    maxSeconds: videoLimit("coach"),
    onClip: (f) => void onPickFiles([f]),
    onLibrary: () => photoInputRef.current?.click(),
  });
  // the + menu's Camera: the app's own camera (a tap for a photo, a hold for a video), the shared capture layer's chat defaults
  const chatCamera = useFilmCamera({
    purpose: "chat",
    maxSeconds: videoLimit("coach"),
    onClip: (f) => void onPickFiles([f]),
    onLibrary: () => photoInputRef.current?.click(),
  });
  // Messages already sent from the composer but still waiting on their media.
  const [messageType, setMessageType] = useState("General");
  const [internalNote, setInternalNote] = useState(false);
  const [priority, setPriority] = useState<string>("Normal");
  // Peer typing indicator (iMessage-style). Set via Realtime broadcast.
  const [peerTyping, setPeerTyping] = useState(false);
  const peerTypingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const lastTypingSentRef = useRef(0);
  // Dedupe reaction toggles: touch double-tap + synthesized dblclick can both
  // fire, flipping the reaction off immediately after adding it. This ref
  // ignores repeat toggles on the same message within ~600ms.
  const lastReactionAtRef = useRef<Map<string, number>>(new Map());
  const likePops = useLikePops();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  // a take that ended by itself (the 5-minute cap, the app backgrounded, a call) still opens its preview
  const showPreviewRef = useRef<(take: RecordedVoiceTake) => void>(() => {});
  const recorder = useVoiceRecorder({ onAutoStop: (take) => showPreviewRef.current(take) });
  const transcribeFn = useServerFn(transcribeVoiceMessage);
  const ensureCheckinsFn = useServerFn(ensureDueMessengerCheckins);
  // Defer PWA updates while there's an in-flight composer draft. No unload prompt
  // — chat threads navigate freely and the draft is short-lived.
  useUnsavedWarning(
    body.trim().length > 0 || !!replyingTo || uploads.drafts.length > 0 || outbox.entries.some((entry) => entry.status === "sending"),
    { warnOnUnload: false },
  );
  const [preview, setPreview] = useState<{
    blob: Blob; url: string; duration: number; peaks: number[];
  } | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const editRowRef = useRef<MessageEditRowHandle | null>(null);
  const [actionsForId, setActionsForId] = useState<string | null>(null);
  // Mobile/tablet long-press action sheet + iMessage-style selection mode.
  const [sheetForId, setSheetForId] = useState<string | null>(null);
  // The photo/video that was long-pressed to open the sheet, if any.
  const [sheetClip, setSheetClip] = useState<number | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<{ ids: string[]; label: string } | null>(null);
  // Long-press: the bubble sinks a little while held (so it's clear the hold
  // registered) and the actions open after ~450ms without movement.
  const longPressRef = useRef<{
    id: string; t: any; press: any; x: number; y: number; el: HTMLElement | null; fired: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  // iMessage-style swipe-left to reveal exact per-message timestamps.
  const [swipeX, setSwipeX] = useState(0);
  const swipeRef = useRef<{ x: number; y: number; decided: boolean; horizontal: boolean; replyId?: string; dx?: number } | null>(null);

  // Safety net for the well-known Radix Dialog/Sheet quirk on iOS where
  // `body { pointer-events: none }` (and stale aria-hidden) can stick after
  // a fast open→close. Whenever our action sheet or dropdown closes, we
  // proactively clear those so the chat is never frozen.
  useEffect(() => {
    if (sheetForId || actionsForId) return;
    const t = window.setTimeout(() => {
      try {
        if (document.body.style.pointerEvents === "none") {
          document.body.style.pointerEvents = "";
        }
        if (document.documentElement.getAttribute("data-messenger-scroll-locked") !== "true") {
          document.body.style.removeProperty("overflow");
          document.body.removeAttribute("data-scroll-locked");
        }
      } catch {}
    }, 350);
    return () => window.clearTimeout(t);
  }, [sheetForId, actionsForId]);

  // Recurring check-ins arrive as real chat requests instead of Home-page
  // form cards. Client opens are an idempotent safety trigger for due reminders.
  useEffect(() => {
    if (role !== "client" || !clientId || povClient) return;
    void ensureCheckinsFn({ data: { clientId } })
      .then((res) => {
        if (res?.created) {
          qc.invalidateQueries({ queryKey: threadKey });
        }
      })
      .catch(() => {});
  }, [role, clientId, ensureCheckinsFn, qc, povClient]);

  const messagesQ = useQuery({
    ...threadMessagesQuery(clientId, role),
    queryKey: threadKey,
    queryFn: linkedWork
      ? () => readLinked({ data: { clientId, limit: 25 } })
      : () => listMessages(clientId, { includeInternal: role === "admin", limit: 25 }),
    refetchInterval: linkedWork ? 15_000 : false,
  });
  const messages = useMemo(() => linkedWork && messagesQ.isError ? [] : messagesQ.data ?? [], [linkedWork, messagesQ.isError, messagesQ.data]);
  const restoredUnsentFor = useRef<string | null>(null);
  useEffect(() => {
    if (!user?.id || povClient || !messagesQ.isSuccess || restoredUnsentFor.current === unsentKey) return;
    restoredUnsentFor.current = unsentKey;
    const loaded = messagesQ.data ?? [];
    const ids = new Set(loaded.map((m) => m.id));
    const times = loaded.map((m) => Date.parse(m.created_at)).filter(Number.isFinite);
    const back = takeUnsent(unsentKey, {
      inThread: (id) => ids.has(id),
      inOutbox: (id) => outbox.entries.some((e) => e.id === id),
      // only what the loaded history reaches back to can be told apart from a landed message
      oldestLoaded: times.length ? Math.min(...times) : null,
    });
    if (!back.length) return;
    setBody((b) => [b.trim(), ...back.map((m) => m.text)].filter(Boolean).join("\n"));
    toast(back.length === 1 ? "Your message didn't send. It's back in the box." : "Your messages didn't send. They're back in the box.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, povClient, messagesQ.isSuccess, unsentKey]);
  // The history's state: a failed or offline first read is said as such, never "No messages yet"
  const messagesState = queryView(messagesQ as any).kind;
  const messagesPending = messagesState === "loading";

  const [olderMessages, setOlderMessages] = useState<Message[]>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // Set once a page of older messages comes back short: that's the first
  // message ever sent, so "Load earlier messages" gives way to the start.
  const [reachedStart, setReachedStart] = useState(false);
  // Reset the older-messages buffer when switching conversations or roles.
  // Composer media also resets: an upload picked for one client must never
  // ride along into the next conversation.
  const resetUploads = uploads.reset;
  useEffect(() => {
    setOlderMessages([]);
    setReachedStart(false);
    setReply(null);
    setFlashMessageId(null);
    setAttachments([]);
    resetUploads();
  }, [clientId, role, resetUploads]);

  const allMessages = useMemo(() => {
    const seen = new Set(messages.map((m) => m.id));
    const uniqueOlder = olderMessages.filter((m) => !seen.has(m.id));
    const pending = messagesQ.isError && linkedWork ? [] : outbox.entries
      .filter((entry) => !seen.has(entry.id))
      .map((entry) => ({ ...entry.message, delivery_status: entry.status }));
    const combined = [...uniqueOlder, ...messages, ...pending];

    // A completed messenger check-in creates a client submission bubble. Once
    // that exists, the original coach request should no longer render as a
    // second check-in card (and especially must not keep saying “Waiting for
    // client”). Keep only the completed submission in the visible timeline.
    const submittedIds = new Set<string>();
    for (const message of combined) {
      for (const att of message.attachments ?? []) {
        if (att?.kind === "checkin_submission" && att.checkin_submission_id) {
          submittedIds.add(att.checkin_submission_id);
        }
      }
    }

    if (submittedIds.size === 0) return combined;
    return combined.filter((message) => {
      const atts = message.attachments ?? [];
      const completedRequest = atts.some(
        (att) =>
          att?.kind === "checkin_request" &&
          !!att.checkin_submission_id &&
          submittedIds.has(att.checkin_submission_id),
      );
      return !completedRequest;
    });
  }, [olderMessages, messages, outbox.entries, messagesQ.isError, linkedWork]);

  const OLDER_PAGE = 50;
  // The first page is the latest 25; fewer means it's the whole history.
  const canLoadOlder = !reachedStart && messages.length >= 25;

  const messageById = useMemo(() => new Map(allMessages.map((x) => [x.id, x])), [allMessages]);

  // Replies to photos/videos sent before previews carried a storage path, whose
  // original is older than the loaded window: fetch just those attachments once
  // so the quote still gets a thumbnail.
  const unresolvedReplyIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of allMessages) {
      const rp = m.reply_preview;
      if (!m.reply_to_message_id || !rp) continue;
      if (rp.attachment_type !== "image" && rp.attachment_type !== "video") continue;
      if (rp.attachment_path || rp.attachment_url || messageById.has(m.reply_to_message_id)) continue;
      ids.add(m.reply_to_message_id);
    }
    return Array.from(ids).sort();
  }, [allMessages, messageById]);
  const { data: replySources } = useQuery({
    queryKey: ["reply-sources", clientId, role, unresolvedReplyIds.join("|"), linkedWork ? user?.id : null],
    enabled: unresolvedReplyIds.length > 0,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      if (linkedWork) {
        const sources = await readLinked({ data: { clientId, ids: unresolvedReplyIds.slice(0, 400), limit: 400 } });
        return new Map(sources.map((source) => [source.id, source]));
      }
      let originals = supabase.from("messages").select("id, attachments")
        .eq("client_id", clientId).is("deleted_at", null).in("delivery_status", ["sent", "sending"]).in("id", unresolvedReplyIds);
      if (role === "client") originals = originals.eq("is_internal_note", false);
      const { data, error } = await originals;
      if (error) throw error;
      return new Map(((data ?? []) as unknown as Array<Pick<Message, "id" | "attachments">>).map((r) => [r.id, r]));
    },
  });
  const replySourceFor = (id?: string | null) => (id ? messageById.get(id) ?? replySources?.get(id) ?? null : null);

  // Admins only: what deleted and edited messages here said before. Read only
  // while the chat has one, and again when one is deleted or edited ("messages"
  // keys never go to the phone's saved cache).
  const historyKey = useMemo(
    () => (isAdmin
      ? allMessages
          .filter((m) => !m.id.startsWith("optimistic-") && (m.deleted_at || m.edited_at))
          .map((m) => `${m.id}:${m.deleted_at ? "d" : m.edited_at}`)
          .join(",")
      : ""),
    [isAdmin, allMessages],
  );
  const { data: history } = useQuery({
    queryKey: ["messages-history", clientId, historyKey],
    enabled: isAdmin && !!clientId && historyKey !== "",
    staleTime: 30_000,
    placeholderData: (prev) => prev,
    queryFn: () => listMessageHistory(clientId),
  });

  // Collect every attachment storage_path across visible messages so we can
  // resolve them in one batched createSignedUrls() call instead of N.
  const attachmentPaths = useMemo(() => {
    const out: string[] = [];
    // A deleted message's photos and videos, once the admin opens it.
    for (const key of shownHistory) {
      if (!key.endsWith(":deleted")) continue;
      for (const a of history?.deleted[key.slice(0, -":deleted".length)]?.attachments ?? []) {
        if (a?.storage_path) out.push(a.storage_path);
        if (a?.thumbnail_storage_path) out.push(a.thumbnail_storage_path);
      }
    }
    for (const m of allMessages) {
      const atts = m.attachments;
      if (!atts?.length) continue;
      for (const a of atts) {
        if (a?.storage_path) out.push(a.storage_path);
        if (a?.thumbnail_storage_path) out.push(a.thumbnail_storage_path);
      }
    }
    // Replies to media whose original isn't loaded still show a thumbnail.
    for (const m of allMessages) {
      const rp = m.reply_preview?.attachment_path;
      if (rp) out.push(rp);
      const poster = m.reply_preview?.attachment_poster_path;
      if (poster) out.push(poster);
    }
    for (const r of replySources?.values() ?? []) {
      for (const a of r.attachments ?? []) {
        if (a?.storage_path) out.push(a.storage_path);
        if (a?.thumbnail_storage_path) out.push(a.thumbnail_storage_path);
      }
    }
    return out;
  }, [allMessages, replySources, shownHistory, history]);
  const standardUrls = useChatSignedUrls(linkedWork ? [] : attachmentPaths);
  const paths = [...new Set(attachmentPaths)].sort();
  const linkedUrls = useQuery({
    queryKey: ["messages-linked-media", user?.id, clientId, paths],
    enabled: linkedWork && paths.length > 0,
    staleTime: 12 * 60_000,
    refetchInterval: 12 * 60_000,
    queryFn: async () => {
      const batches = Array.from({ length: Math.ceil(paths.length / 150) }, (_, i) =>
        signLinked({ data: { clientId, paths: paths.slice(i * 150, (i + 1) * 150) } }),
      );
      return Object.assign({}, ...await Promise.all(batches)) as Record<string, string>;
    },
  });
  const signedUrls = linkedWork
    ? { urls: linkedUrls.isError ? EMPTY_URL_RECORD : linkedUrls.data ?? EMPTY_URL_RECORD, pending: linkedUrls.isFetching, linkedWork: true }
    : standardUrls;
  const signedUrlMap = signedUrls.urls;

  const loadOlder = async () => {
    if (loadingOlder) return;
    // The oldest message actually loaded, not the oldest shown (the timeline
    // hides superseded form cards, which would page from the wrong place).
    const earliest = olderMessages[0] ?? messages[0];
    if (!earliest) return;
    // Capture current scroll geometry so we can restore the exact viewport
    // once older messages have been prepended (prevents jump-to-top).
    const el = scrollerRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    setLoadingOlder(true);
    try {
      const older = linkedWork
        ? await readLinked({ data: { clientId, before: earliest.created_at, beforeId: earliest.id, limit: OLDER_PAGE } })
        : await listOlderMessages(clientId, earliest.created_at, OLDER_PAGE, {
            includeInternal: role === "admin",
            beforeId: earliest.id,
          });
      if (older.length < OLDER_PAGE) setReachedStart(true);
      if (older.length) {
        setOlderMessages((prev) => {
          const seen = new Set([...prev, ...messages].map((m) => m.id));
          const fresh = older.filter((m) => !seen.has(m.id));
          return [...fresh, ...prev];
        });
        // After layout with the newly prepended rows, keep the user anchored
        // to what they were reading by preserving (scrollHeight - scrollTop).
        requestAnimationFrame(() => {
          const node = scrollerRef.current;
          if (!node) return;
          const delta = node.scrollHeight - prevHeight;
          node.scrollTop = prevTop + delta;
        });
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Could not load earlier messages");
    } finally {
      setLoadingOlder(false);
    }
  };

  const { data: reactions = [] } = useQuery({
    queryKey: reactionKey,
    enabled: !!clientId,
    queryFn: async () => {
      if (!linkedWork) return listReactions(clientId);
      const ids = allMessages.filter((message) => !message.id.startsWith("optimistic-")).map((message) => message.id);
      const batches = Array.from({ length: Math.ceil(ids.length / 250) }, (_, i) =>
        listLinkedReactions({ data: { clientId, ids: ids.slice(i * 250, (i + 1) * 250) } }),
      );
      return (await Promise.all(batches)).flat();
    },
    refetchInterval: linkedWork ? 15_000 : false,
  });

  const { data: chatSettings } = useQuery({
    queryKey: ["chat-settings"],
    queryFn: getChatSettings,
    staleTime: 60_000,
  });
  const defaultReaction = chatSettings?.defaultReaction || DEFAULT_REACTION;
  const canSendGifs =
    role === "admin"
      ? true
      : role === "client"
      ? !!chatSettings?.clientsCanSendGifs
      : true;
  const canSendSounds =
    role === "admin"
      ? true
      : role === "client"
      ? !!chatSettings?.clientsCanSendSounds
      : true;

  // Group reactions by message id for fast lookup.
  const reactionsByMsg = useMemo(() => {
    const map = new Map<string, MessageReaction[]>();
    for (const r of reactions) {
      const list = map.get(r.message_id) ?? [];
      list.push(r);
      map.set(r.message_id, list);
    }
    return map;
  }, [reactions]);

  const myReactions = useMemo(
    () => reactions.filter((r) => r.user_id === actorId),
    [reactions, actorId],
  );

  // Optimistic, non-blocking reaction toggle. Enforces one reaction per user
  // per message: same emoji removes; different emoji replaces; none adds.
  const onToggleReaction = (messageId: string, emoji: string) => {
    if (povClient || !actorId) return;
    // Ignore rapid duplicate toggles (touchend double-tap + synthesized
    // dblclick, accidental repeat taps). The UI still feels instant because
    // the first tap already applied the optimistic update.
    const nowTs = Date.now();
    const lastTs = lastReactionAtRef.current.get(messageId) ?? 0;
    if (nowTs - lastTs < 600) return;
    lastReactionAtRef.current.set(messageId, nowTs);
    const key = reactionKey;
    const prev = qc.getQueryData<MessageReaction[]>(key) ?? reactions;

    const mineOnMsg = prev.filter((r) => r.user_id === actorId && r.message_id === messageId);
    const samePicked = mineOnMsg.find((r) => r.emoji === emoji);

    let next: MessageReaction[];
    if (samePicked) {
      next = prev.filter((r) => r.id !== samePicked.id);
    } else {
      const mineIds = new Set(mineOnMsg.map((r) => r.id));
      next = prev.filter((r) => !mineIds.has(r.id));
      next.push({
        // temp id — gets replaced on next refetch
        id: `optimistic-${messageId}-${actorId}-${Date.now()}`,
        message_id: messageId,
        user_id: actorId,
        emoji,
        created_at: new Date().toISOString(),
      });
    }
    qc.setQueryData(key, next);

    // Fire to server in background; revert on failure. Never blocks the UI.
    void (async () => {
      try {
        if (linkedWork) {
          await reactLinked({ data: { clientId, messageId, emoji: samePicked ? null : emoji } });
        } else {
          await toggleReaction(messageId, actorId, emoji, mineOnMsg);
        }
        // Quietly sync with server truth (real ids, etc.).
        qc.invalidateQueries({ queryKey: key });
      } catch (e: any) {
        qc.setQueryData(key, prev);
        toast.error(e?.message ?? "Reaction failed. Try again.");
      }
    })();
  };

  // Double-tap likes it with the heart, Instagram style: it springs in, and a
  // double-tap never takes it back (tap the heart under the message for that).
  const onDoubleTapLike = (messageId: string) => {
    if (povClient || !user || !likePops.pop(messageId)) return;
    feedback("like");
    const mine = (qc.getQueryData<MessageReaction[]>(reactionKey) ?? reactions).filter(
      (r) => r.user_id === actorId && r.message_id === messageId,
    );
    if (doubleTapAdds(mine, defaultReaction)) onToggleReaction(messageId, defaultReaction);
  };

  // Realtime
  const messageIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    messageIdsRef.current = new Set(allMessages.map((m) => m.id));
  }, [allMessages]);

  // This thread plays its own message sounds; keep the global listener quiet.
  useEffect(() => (clientId ? registerOpenThread(clientId) : undefined), [clientId]);

  // Pull anything that arrived while the app was backgrounded / offline.
  const resyncThread = useCallback(() => {
    if (!clientId) return;
    qc.invalidateQueries({ queryKey: threadKey });
    qc.invalidateQueries({ queryKey: reactionKey });
  }, [clientId, role, qc]);
  useResyncOnResume(resyncThread, !!clientId);

  useEffect(() => {
    if (!clientId) return;
    const key = threadKey;
    const ch = listenChannel(`messages-${clientId}-${role}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `client_id=eq.${clientId}` }, (payload: any) => {
        // Append the new message directly to the cache — no full refetch needed.
        // This is the primary performance fix: instead of invalidating the entire
        // query (which triggers a 25-message DB fetch), we splice the new row in.
        const newMsg = payload.new as Message;
        if (!newMsg?.id || !visibleCoachMessage(newMsg, role)) return;
        qc.setQueryData(key, (prev: Message[] | undefined) => {
          const existing = prev ?? [];
          // Deduplicate: skip if already in cache (e.g. our own optimistic send)
          if (existing.some((m) => m.id === newMsg.id)) return existing;
          return [...existing, newMsg];
        });
        if (!povClient && newMsg.sender_role !== role && !(newMsg as any).is_internal_note) feedback("message");
        // Still update conversation state and notification counts. If this is
        // a submitted messenger check-in, also refresh its shared check-in
        // query immediately so an already-open request card never stays in a
        // stale "Waiting for client" state.
        qc.invalidateQueries({ queryKey: ["conversation-states"] });
        qc.invalidateQueries({ queryKey: ["notifications"] });
        for (const att of newMsg.attachments ?? []) {
          if (att?.kind === "checkin_submission" && att.checkin_submission_id) {
            qc.invalidateQueries({ queryKey: ["messenger-checkin", att.checkin_submission_id] });
          }
        }
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages", filter: `client_id=eq.${clientId}` }, (payload: any) => {
        // For edits/deletes, patch the specific message in cache
        const updated = payload.new as Message;
        if (!updated?.id) return;
        if (!visibleCoachMessage(updated, role)) {
          qc.setQueryData(key, (prev: Message[] | undefined) => prev?.filter((m) => m.id !== updated.id));
          setOlderMessages((prev) => prev.filter((m) => m.id !== updated.id));
          return;
        }
        qc.setQueryData(key, (prev: Message[] | undefined) =>
          (prev ?? []).map((m) => m.id === updated.id ? updated : m)
        );
      })
      // DELETE events can't be filtered server-side (only the id is sent),
      // so listen to all and drop the row if it's in this thread.
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "messages" }, (payload: any) => {
        const deletedId = payload.old?.id;
        if (!deletedId) return;
        qc.setQueryData(key, (prev: Message[] | undefined) =>
          prev && prev.some((m) => m.id === deletedId) ? prev.filter((m) => m.id !== deletedId) : prev
        );
        setOlderMessages((prev) => (prev.some((m) => m.id === deletedId) ? prev.filter((m) => m.id !== deletedId) : prev));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "message_reactions" }, (payload: any) => {
        const msgId = payload.new?.message_id ?? payload.old?.message_id;
        if (msgId && messageIdsRef.current.has(msgId)) {
          qc.invalidateQueries({ queryKey: reactionKey });
        }
      })
      // A form the client is filling in, sends or updates (a checklist they keep packing):
      // its card says where it stands without a refresh.
      .on("postgres_changes", { event: "*", schema: "public", table: "nf_submissions", filter: `client_id=eq.${clientId}` }, (payload: any) => {
        const subId = payload.new?.id ?? payload.old?.id;
        qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "chat-form-request-status" && q.queryKey[2] === clientId });
        if (subId) {
          qc.invalidateQueries({ queryKey: ["form-readiness", subId] });
          qc.invalidateQueries({ queryKey: ["chat-form-answers", subId] });
        }
      })
      .subscribe(onRealtimeRejoin(resyncThread));
    return () => { supabase.removeChannel(ch); };
  }, [clientId, role, qc, resyncThread]);

  // ---------- Realtime typing indicator (iMessage-style) ----------
  // Uses Supabase Realtime broadcast (ephemeral, no DB writes). Peer typing
  // auto-clears after 3s of silence, or immediately on send.
  useEffect(() => {
    if (!clientId || !user?.id) return;
    const ch = supabase.channel(`typing-${clientId}`, {
      config: { broadcast: { self: false } },
    });
    ch.on("broadcast", { event: "typing" }, (payload: any) => {
      const from = payload?.payload?.senderId as string | undefined;
      const fromRole = payload?.payload?.role as SenderRole | undefined;
      const stopped = !!payload?.payload?.stopped;
      if (!from || from === user.id) return;
      if (fromRole === role) return; // ignore same-role echoes
      if (peerTypingTimerRef.current) clearTimeout(peerTypingTimerRef.current);
      if (stopped) { setPeerTyping(false); return; }
      setPeerTyping(true);
      peerTypingTimerRef.current = setTimeout(() => setPeerTyping(false), 3200);
    }).subscribe();
    typingChannelRef.current = ch;
    return () => {
      if (peerTypingTimerRef.current) clearTimeout(peerTypingTimerRef.current);
      supabase.removeChannel(ch);
      typingChannelRef.current = null;
    };
  }, [clientId, user?.id, role]);

  const broadcastTyping = (stopped = false) => {
    if (povClient) return;
    const ch = typingChannelRef.current;
    if (!ch || !user?.id) return;
    const now = Date.now();
    // Throttle to at most one event per ~1.5s while actively typing.
    if (!stopped && now - lastTypingSentRef.current < 1500) return;
    lastTypingSentRef.current = now;
    void ch.send({
      type: "broadcast",
      event: "typing",
      payload: { senderId: user.id, role, stopped },
    });
  };

  // Mark read when the thread opens AND whenever a new message arrives while
  // this thread is open. Previously the effect could fire before messages
  // loaded, return early, and never retry until the conversation was reopened.
  const latestMessageId = messages[messages.length - 1]?.id ?? null;
  // Read receipts must reflect a person actually looking at this thread, so
  // a thread mounted in a hidden/backgrounded tab waits until it is visible.
  useEffect(() => {
    if (!clientId || !latestMessageId || povClient) return;
    let cancelled = false;
    const run = () => {
      if (linkedWork && messagesQ.isError) return;
      const reading = linkedWork
        ? markLinked({ data: { clientId } }).then(() => dismissMessageBadges(clientId))
        : markRead(clientId, role);
      void reading.then(() => {
        if (cancelled) return;
        qc.invalidateQueries({ queryKey: ["conversation-states"] });
        qc.invalidateQueries({ queryKey: ["staff-inbox-state"] });
        qc.invalidateQueries({ queryKey: ["last-messages"] });
        qc.invalidateQueries({ queryKey: ["admin-nav-badges"] });
        qc.invalidateQueries({ queryKey: ["notifications"] });
        if (linkedWork) qc.invalidateQueries({ queryKey: ["messages-linked-work-chats", user?.id] });
      }).catch(() => {});
    };
    if (typeof document === "undefined" || document.visibilityState === "visible") {
      run();
      return () => { cancelled = true; };
    }
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", onVisible);
      run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => { cancelled = true; document.removeEventListener("visibilitychange", onVisible); };
  }, [clientId, role, qc, latestMessageId, povClient, linkedWork, markLinked, user?.id, messagesQ.isError]);

  // Bottom-pinning, done without visible jumps:
  //  - the first scroll to the latest message runs in a layout effect, i.e.
  //    before the browser paints, so the thread never flashes at the top first;
  //  - `pinnedRef` tracks whether the reader is at the bottom; while they are,
  //    anything that makes the thread taller (an image or video poster loading,
  //    a reaction appearing, the keyboard opening) keeps them there, and the
  //    moment they scroll up we stop touching their position.
  const initialScrollDoneRef = React.useRef<string | null>(null);
  const pinnedRef = useRef(true);
  const onThreadScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }, []);

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el || !messages.length) return;
    if (initialScrollDoneRef.current !== clientId) {
      initialScrollDoneRef.current = clientId ?? null;
      pinnedRef.current = true;
      el.scrollTop = el.scrollHeight;
      return;
    }
    // New message: follow it only if the reader was already at the bottom.
    if (pinnedRef.current || el.scrollHeight - el.scrollTop - el.clientHeight < 200) {
      el.scrollTop = el.scrollHeight;
      pinnedRef.current = true;
    }
  }, [messages.length, clientId]);

  // Watch the thread's content (not just the scroller's own box) so late-loading
  // media can't push the latest message out of view.
  const contentCount = allMessages.length;
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (pinnedRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [clientId, contentCount]);

  const visibleMessages = useMemo(() => {
    const base = role === "admin"
      ? allMessages
      : allMessages.filter((m) => !m.is_internal_note);

    // A messenger check-in has two persisted timeline events by design:
    // the coach request and the client's completed submission. Once the
    // submission exists, showing both cards makes it look like the coach sent
    // a second check-in. Keep the DB audit trail, but collapse the completed
    // pair to the submission/recap card in the visible chat. Pending requests
    // still render normally until the client actually submits.
    const submittedIds = new Set<string>();
    for (const message of base) {
      for (const att of message.attachments ?? []) {
        if (att?.kind === "checkin_submission" && att.checkin_submission_id) {
          submittedIds.add(att.checkin_submission_id);
        }
      }
    }
    if (submittedIds.size === 0) return base;

    return base.filter((message) => !(message.attachments ?? []).some((att) =>
      att?.kind === "checkin_request" &&
      !!att.checkin_submission_id &&
      submittedIds.has(att.checkin_submission_id),
    ));
  }, [allMessages, role]);

  // Recurring chat forms: only the current one of each type renders as a big
  // card; older / finished ones become compact history rows. Decided up front
  // from the loaded messages so nothing renders expanded and then collapses.
  // Built from the raw list (requests included) so completed units keep their
  // original sent/read timestamps even though the request bubble is hidden.
  const formPlan = useMemo(
    () => planFormMessages([...olderMessages, ...messages], role === "admin" ? "admin" : "client"),
    [olderMessages, messages, role],
  );
  // Older units of each form type collapse into one "history" row with
  // filled / missed counts instead of one row per old request.
  const formHistory = useMemo(
    () => groupFormHistory(formPlan, visibleMessages.map((m) => m.id)),
    [formPlan, visibleMessages],
  );

  // Opened on one message (?msg=): load back to it when it's older than what's
  // on screen, then centre and highlight it. Once per message per chat; the
  // reader scrolling takes over (no re-centring after that).
  const focusRef = useRef<{ key: string; loaded: boolean; done: boolean } | null>(null);
  useEffect(() => {
    if (!focusMessageId || messagesPending || !messages.length) return;
    const key = `${clientId}:${focusMessageId}`;
    if (focusRef.current?.key !== key) focusRef.current = { key, loaded: false, done: false };
    const f = focusRef.current;
    if (f.done) return;
    if (messageById.has(focusMessageId)) {
      f.done = true;
      landOnMessage(focusMessageId);
      return;
    }
    if (f.loaded) {
      f.done = true;
      toast.message("Couldn't find that message in this chat.");
      return;
    }
    f.loaded = true;
    const earliest = olderMessages[0] ?? messages[0];
    void (async () => {
      try {
        const stamp = linkedWork
          ? (await readLinked({ data: { clientId, ids: [focusMessageId], limit: 1 } }))[0]
          : await getMessageStamp(focusMessageId);
        if (focusRef.current?.key !== key) return;
        if (!stamp || stamp.client_id !== clientId) {
          f.done = true;
          toast.message("That message isn't in this chat any more.");
          return;
        }
        const between = linkedWork
          ? await readLinked({ data: { clientId, from: stamp.created_at, before: earliest.created_at, limit: 400 } })
          : await listMessagesBetween(clientId, stamp.created_at, earliest.created_at, { includeInternal: role === "admin" });
        if (focusRef.current?.key !== key) return;
        const range = linkedWork && !between.some((message) => message.id === focusMessageId) && "body" in stamp
          ? [stamp as Message, ...between]
          : between;
        if (!range.length) {
          f.done = true;
          toast.message("Couldn't find that message in this chat.");
          return;
        }
        // Prepended like "Load earlier messages"; the effect runs again and lands on it.
        setOlderMessages((prev) => {
          const seen = new Set([...prev, ...messages].map((m) => m.id));
          return [...range.filter((m) => !seen.has(m.id)), ...prev];
        });
      } catch {
        f.done = true;
        toast.message("Couldn't load that message.");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusMessageId, clientId, messagesPending, messageById]);

  /** The row a message shows as: itself, its check-in's visible card, or the history row it's folded into. */
  const shownRowFor = (id: string): string => {
    const visible = new Set(visibleMessages.map((m) => m.id));
    if (visible.has(id) && !formHistory.hidden.has(id)) return id;
    const unit = formPlan.get(id)?.submissionId;
    if (unit) {
      const twin = visibleMessages.find((m) => m.id !== id && formPlan.get(m.id)?.submissionId === unit);
      if (twin && !formHistory.hidden.has(twin.id)) return twin.id;
      for (const [leader, group] of formHistory.leaders) {
        if (group.units.some((u) => u.submissionId === unit)) return leader;
      }
    }
    return id;
  };

  const landOnMessage = (id: string) => {
    const rowId = shownRowFor(id);
    // Stop following the bottom: the reader is here for this message.
    pinnedRef.current = false;
    requestAnimationFrame(() => {
      const el = scrollerRef.current;
      const node = document.getElementById(`message-${rowId}`);
      if (!el || !node) {
        toast.message("Couldn't find that message in this chat.");
        return;
      }
      node.scrollIntoView({ block: "center", behavior: "auto" });
      pinnedRef.current = false;
      setFlashMessageId(rowId);
      window.setTimeout(() => setFlashMessageId((cur) => (cur === rowId ? null : cur)), 2600);
      // Photos above it can still be loading and push it down: centre it again,
      // unless the reader has scrolled since.
      let setTop = el.scrollTop;
      for (const ms of [250, 700, 1400]) {
        window.setTimeout(() => {
          const n = document.getElementById(`message-${rowId}`);
          if (!n || Math.abs(el.scrollTop - setTop) > 2) return;
          n.scrollIntoView({ block: "center", behavior: "auto" });
          pinnedRef.current = false;
          setTop = el.scrollTop;
        }, ms);
      }
    });
  };

  // Id of the latest message I sent (for inline "Read/Sent" receipt).
  const lastOwnMessageId = useMemo(() => {
    for (let i = visibleMessages.length - 1; i >= 0; i--) {
      const m = visibleMessages[i];
      if (m.sender_role === role && !m.is_internal_note && !m.deleted_at) return m.id;
    }
    return null;
  }, [visibleMessages, role]);

  // Holding a message with photos / videos puts Save on offer: get the cheap
  // ones (photos, clips already on the phone) in hand so its tap opens the
  // share sheet at once.
  const saveMedia = useSaveMedia();
  useEffect(() => {
    if (!sheetForId) return;
    const m = visibleMessages.find((x) => x.id === sheetForId);
    if (!m || m.deleted_at) return;
    warmSave(saveItemsOf(m.attachments, { at: m.created_at, signed: signedUrlMap }), { cheap: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetForId]);

  // Both sides: the latest message of mine the other side has actually read,
  // so "Read 6:01 PM" stays visible even after newer unread messages go out.
  // Clients see the coach's read time exactly the way the coach sees theirs.
  const lastReadOwnMessageId = useMemo(() => {
    for (let i = visibleMessages.length - 1; i >= 0; i--) {
      const m = visibleMessages[i];
      const readByThem = role === "admin" ? m.read_by_client_at : m.read_by_admin_at;
      if (m.sender_role === role && !m.is_internal_note && !m.deleted_at && readByThem) return m.id;
    }
    return null;
  }, [visibleMessages, role]);

  // First incoming message that was unread when this thread opened — used
  // to render an iMessage-style "New messages" divider so unread items are
  // still distinguishable after the auto mark-read fires.
  const initialUnreadFirstIdRef = useRef<string | null>(null);
  const initialUnreadCapturedRef = useRef(false);
  useEffect(() => {
    if (initialUnreadCapturedRef.current) return;
    if (!visibleMessages.length) return;
    initialUnreadCapturedRef.current = true;
    const oppRole: SenderRole = role === "admin" ? "client" : "admin";
    const first = visibleMessages.find((m) =>
      m.sender_role === oppRole &&
      !m.is_internal_note &&
      !(role === "admin" ? m.read_by_admin_at : m.read_by_client_at),
    );
    initialUnreadFirstIdRef.current = first?.id ?? null;
  }, [visibleMessages, role]);
  // Reset divider when switching conversations.
  useEffect(() => {
    initialUnreadCapturedRef.current = false;
    initialUnreadFirstIdRef.current = null;
  }, [clientId]);

  // Composer grew/shrank: if the reader was at the latest message, keep it
  // glued above the composer like iMessage instead of letting it slide under.
  const keepLatestVisible = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }, []);

  const useSuggestedReply = useCallback((text: string, message: Message) => {
    if (body.trim() && body.trim() !== text.trim()) {
      toast("The composer already has a draft. Send or clear it first.");
      return;
    }
    setReply({ to: message, att: null });
    setBody(text);
    // Focus inside the tap so iOS opens the keyboard; the composer sizes
    // itself to the inserted text on the next layout pass.
    focusComposerAtEnd(composerRef.current);
  }, [body]);

  // "Reply about this workout" (coach's workout peek) drops a lead-in into this
  // client's composer, after whatever is already typed.
  useEffect(() => {
    const onInsert = (e: Event) => {
      const d = (e as CustomEvent<ComposerInsertDetail>).detail;
      if (!d || d.clientId !== clientId || !d.text) return;
      setBody((b) => (b.trim() ? `${b.trimEnd()}\n${d.text}` : d.text));
      // After the sheet has closed, so its focus trap doesn't pull focus back.
      window.setTimeout(() => focusComposerAtEnd(composerRef.current), 350);
    };
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert);
    // a reply drafted elsewhere (the pain sheet on Home) waiting for this chat
    const queued = role === "admin" ? takeQueuedComposerInsert(clientId) : null;
    if (queued) {
      setBody((b) => (b.trim() ? `${b.trimEnd()}\n${queued}` : queued));
      window.setTimeout(() => focusComposerAtEnd(composerRef.current), 350);
    }
    return () => window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert);
  }, [clientId]);

  const startReply = (message: Message, att: number | null = null) => {
    if (message.deleted_at || message.is_internal_note || message.id.startsWith("optimistic-")) return;
    // Close the hold sheet synchronously so its focus trap is gone, then focus
    // the composer inside this same tap: iOS only raises the keyboard for a
    // focus() that happens during the user's gesture (a timer doesn't count).
    flushSync(() => {
      setReply({ to: message, att });
      setSheetForId(null);
      setSheetClip(null);
      setActionsForId(null);
    });
    const box = composerRef.current;
    box?.focus({ preventScroll: true });
    // Fallback (desktop menus that hand focus back as they close).
    window.setTimeout(() => {
      if (composerRef.current && document.activeElement !== composerRef.current) composerRef.current.focus({ preventScroll: true });
    }, 160);
  };

  // Edit in place, iMessage style. Closing the hold sheet synchronously first
  // lets the editor take focus inside this tap, so iOS raises the keyboard.
  const startEdit = (message: Message) => {
    if (povClient) return;
    flushSync(() => {
      setSheetForId(null);
      setSheetClip(null);
      setActionsForId(null);
      setReply(null);
      setEditingId(message.id);
      setEditingBody(message.body ?? "");
    });
    editRowRef.current?.focus();
  };
  const cancelEdit = () => { setEditingId(null); setEditSaving(false); };
  const saveEdit = async (message: Message) => {
    if (povClient) return;
    const next = editingBody.trim();
    if (!next || next === (message.body ?? "").trim()) { cancelEdit(); return; }
    setEditSaving(true);
    try {
      if (linkedWork) await changeLinked({ data: { clientId, messageId: message.id, body: next } });
      else await editMessage(message.id, next);
      // Show it straight away; the refetch confirms.
      qc.setQueriesData<Message[]>({ queryKey: threadKey }, (prev) =>
        Array.isArray(prev) ? prev.map((x) => (x.id === message.id ? { ...x, body: next, edited_at: new Date().toISOString() } : x)) : prev);
      cancelEdit();
      qc.invalidateQueries({ queryKey: threadKey });
    } catch (err: any) {
      setEditSaving(false);
      toast.error(err?.message ?? "Couldn't save the edit");
    }
  };

  const jumpToReplySource = (messageId?: string | null, att?: number | null) => {
    if (!messageId) return;
    // A reply about one clip lands on (and highlights) that clip.
    const clipNode = att != null ? document.getElementById(`att-${messageId}-${att}`) : null;
    const node = clipNode ?? document.getElementById(`message-${messageId}`);
    if (!node) {
      toast.message("Original message is outside the loaded history.");
      return;
    }
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    const flashKey = clipNode ? `${messageId}#${att}` : messageId;
    setFlashMessageId(flashKey);
    window.setTimeout(() => {
      setFlashMessageId((current) => current === flashKey ? null : current);
    }, 1400);
  };

  // Sheets/dialogs opened from a message (check-ins, forms, payment cards)
  // are portaled to <body> but still bubble React events through the
  // message bubble. Bubble gestures must ignore those, or a resting finger in
  // the sheet starts a long-press / double-tap that swallows the next tap.
  const fromPortal = (e: React.SyntheticEvent) =>
    !(e.currentTarget as Node).contains(e.target as Node);

  // ---------- Long-press + selection helpers ----------
  const releasePress = (el: HTMLElement | null) => {
    if (!el) return;
    el.style.transform = "";
  };
  const startLongPress = (
    id: string, x: number, y: number, clip: number | null = null, el: HTMLElement | null = null,
  ) => {
    cancelLongPress();
    // Direct style change, not state, so a hold never re-renders the whole thread.
    const press = setTimeout(() => {
      if (!el) return;
      el.style.transition = "transform 280ms cubic-bezier(.2,.8,.2,1)";
      el.style.transform = "scale(0.96)";
    }, 140);
    const t = setTimeout(() => {
      const lp = longPressRef.current;
      if (lp) lp.fired = true;
      releasePress(el);
      // The finger is still down: its release must not also tap whatever is under it (e.g. play a video).
      suppressClickRef.current = true;
      feedback("press");
      if (selectionMode) toggleSelected(id);
      else { setSheetClip(clip); setSheetForId(id); }
    }, 450);
    longPressRef.current = { id, t, press, x, y, el, fired: false };
  };
  const cancelLongPress = () => {
    const lp = longPressRef.current;
    if (!lp) return;
    clearTimeout(lp.t);
    clearTimeout(lp.press);
    releasePress(lp.el);
    longPressRef.current = null;
  };
  const onPointerMoveDuringHold = (e: React.PointerEvent) => {
    const lp = longPressRef.current;
    if (!lp) return;
    if (Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) cancelLongPress();
  };
  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const exitSelection = () => { setSelectionMode(false); setSelectedIds(new Set()); };

  // Horizontal-swipe gesture: when user drags left, slide bubbles to reveal
  // exact timestamps on the right edge. Vertical scroll wins ties so the
  // chat keeps scrolling naturally; back-gesture (right-edge swipe) is left
  // alone because we only react to leftward dx.
  const onSwipeTouchStart = (e: React.TouchEvent) => {
    if (fromPortal(e)) return;
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("textarea,input,select,audio,video[controls],[data-swipe-ignore]")) return;
    const replyId = t.clientX > 24 && t.clientX < window.innerWidth - 24
      ? target?.closest<HTMLElement>("[data-swipe-reply]")?.dataset.swipeReply : undefined;
    swipeRef.current = { x: t.clientX, y: t.clientY, decided: false, horizontal: false, replyId };
  };
  const onSwipeTouchMove = (e: React.TouchEvent) => {
    const s = swipeRef.current;
    if (!s || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (!s.decided) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      // The hold already opened the actions: a drift of the finger isn't a swipe.
      if (longPressRef.current?.fired) { swipeRef.current = null; return; }
      // Only activate for a clear leftward horizontal drag.
      s.horizontal = (dx < -6 || (!!s.replyId && dx > 6)) && Math.abs(dx) > Math.abs(dy) * 1.4;
      s.decided = true;
      if (s.horizontal) { cancelLongPress(); suppressClickRef.current = true; }
    }
    if (s.horizontal) {
      s.dx = dx;
      const clamped = Math.max(-72, Math.min(s.replyId ? 64 : 0, dx));
      setSwipeX(clamped);
    }
  };
  const onSwipeTouchEnd = () => {
    const gesture = swipeRef.current;
    if (!gesture) return;
    swipeRef.current = null;
    setSwipeX(0);
    if (gesture.horizontal && gesture.replyId && (gesture.dx ?? 0) > 48) {
      const source = visibleMessages.find((m) => m.id === gesture.replyId);
      if (source) startReply(source);
    }
  };

  const canDeleteMessage = useCallback(
    (m: Message) =>
      !m.id.startsWith("optimistic-") && (isAdmin || (m.sender_role === role && !m.deleted_at && (!linkedWork || m.sender_id === actorId))),
    [isAdmin, role, linkedWork, actorId],
  );
  const myIds = useMemo(
    () => new Set(visibleMessages.filter(canDeleteMessage).map((m) => m.id)),
    [visibleMessages, canDeleteMessage],
  );
  const selectedDeletable = useMemo(
    () => Array.from(selectedIds).filter((id) => myIds.has(id)),
    [selectedIds, myIds],
  );
  const allMineSelected = myIds.size > 0 && Array.from(myIds).every((id) => selectedIds.has(id));

  /** Admin silent delete: gone for everyone, no placeholder. */
  const performAdminDelete = async (ids: string[]) => {
    const gone = new Set(ids);
    try {
      await adminDeleteMessages(ids);
      qc.setQueryData(threadKey, (prev: Message[] | undefined) => (prev ?? []).filter((m) => !gone.has(m.id)));
      setOlderMessages((prev) => prev.filter((m) => !gone.has(m.id)));
      qc.invalidateQueries({ queryKey: threadKey });
      qc.invalidateQueries({ queryKey: deletionsQueryKey({ clientId }) });
      qc.invalidateQueries({ queryKey: ["conversation-states"] });
      toast.success(`${ids.length} message${ids.length === 1 ? "" : "s"} deleted`);
    } catch (err: any) {
      toast.error(err?.message ?? "Failed to delete");
    }
    exitSelection();
  };

  const performBulkDelete = async (ids: string[]) => {
    if (isAdmin) return performAdminDelete(ids);
    let failed = 0;
    for (const id of ids) {
      try { await remove(id); }
      catch { failed++; }
    }
    qc.invalidateQueries({ queryKey: threadKey });
    if (failed) toast.error(`${failed} message${failed === 1 ? "" : "s"} could not be deleted`);
    else toast.success(`${ids.length} message${ids.length === 1 ? "" : "s"} deleted`);
    exitSelection();
  };

  const onPickFiles = async (files: FileList | File[] | null) => {
    if (!files || !files.length) return;
    // (read now: the input is cleared right after this is called)
    const list = await prepareChatFiles(Array.from(files), "coach", trimmer.request);
    if (!list.length) return;
    uploads.add(
      list,
      upload,
      (_draft, error) => toast.error(chatDeliveryError("upload", error)),
    );
  };

  const showPreview = (result: RecordedVoiceTake) => {
    if (result.duration < 0.5) { toast.message("Voice message too short"); return; }
    const url = URL.createObjectURL(result.blob);
    setPreview({ blob: result.blob, url, duration: result.duration, peaks: result.peaks });
  };
  showPreviewRef.current = showPreview;

  const stopForPreview = async () => {
    const result = await recorder.stop();
    if (result) showPreview(result);
  };

  const discardPreview = () => {
    if (preview) URL.revokeObjectURL(preview.url);
    setPreview(null);
    setPreviewPlaying(false);
  };

  const voiceSending = useRef(false);
  const sendPreview = async () => {
    if (povClient || !preview || !user || voiceSending.current) return;
    voiceSending.current = true;
    const confirmed = await povGuard.confirm("Voice message").catch(() => false);
    voiceSending.current = false;
    if (!confirmed) return;
    const take = preview;
    const ext = take.blob.type.includes("mp4") ? "m4a" : "webm";
    const file = new File([take.blob], `voice-${Date.now()}.${ext}`, { type: take.blob.type });
    const draft = uploads.create(file, async (file, onProgress, signal) => ({
      ...await upload(file, onProgress, signal), type: "audio", duration: take.duration, peaks: take.peaks,
    }));
    discardPreview();
    await doSend({ body: "", pickedDrafts: [draft], mediaOnly: true, povConfirmed: true, voiceMime: take.blob.type });
  };

  const composerSendingRef = useRef(false);
  const doSend = async (opts?: {
    body?: string;
    extraAttachments?: MessageAttachment[];
    pickedDrafts?: DraftUpload<MessageAttachment>[];
    voiceMime?: string;
    withDrafts?: boolean;
    povConfirmed?: boolean;
    /**
     * A card sent from the + menu (a form, a booking link): it goes on its own,
     * never as an internal note or a reply, and whatever the coach was typing
     * stays in the composer.
     */
    standalone?: boolean;
    /**
     * A GIF / sticker from the picker: sent on its own like a card (the box's
     * words and files stay put) but still as a reply / note when one is set.
     */
    mediaOnly?: boolean;
    messageType?: string;
  }) => {
    if (!user || povClient) return null;
    const mediaOnly = !!opts?.mediaOnly;
    // standalone (and mediaOnly) never touch the composer's words or files
    const standalone = !!opts?.standalone || mediaOnly;
    const cardOnly = !!opts?.standalone;
    const text = (opts?.body ?? body).trim();
    const atts = standalone ? [...(opts?.extraAttachments ?? [])] : [...attachments, ...(opts?.extraAttachments ?? [])];
    const sendType = (opts?.messageType ?? messageType) as typeof messageType;
    const asNote = role === "admin" && !cardOnly ? internalNote : false;
    if (!text && atts.length === 0 && !opts?.pickedDrafts?.length && !(opts?.withDrafts && uploads.drafts.length)) return null;
    // One composer send at a time until the composer has cleared: an Enter that
    // repeats or a double tap before the re-render would read the same words and
    // send them twice. Cards from the + menu (standalone) never touch the composer.
    if (!standalone) {
      if (composerSendingRef.current) return null;
      composerSendingRef.current = true;
    }
    const releaseComposer = () => {
      if (!standalone) composerSendingRef.current = false;
    };
    // View-as-client: ask first. Declining leaves the composer exactly as it was.
    if (!opts?.povConfirmed) {
      const mediaCount = atts.length + (opts?.withDrafts ? uploads.drafts.length : 0);
      let ok = false;
      try {
        ok = await povGuard.confirm(text || (mediaCount ? `${mediaCount} attachment${mediaCount === 1 ? "" : "s"}` : ""));
      } catch {
        ok = false;
      }
      if (!ok) {
        releaseComposer();
        return null;
      }
    }
    // Media still uploading goes out with this message: the bubble shows
    // local previews + progress now, the insert happens once uploads land.
    const drafts = opts?.pickedDrafts ?? (opts?.withDrafts ? uploads.take() : []);
    const draftPreviews: MessageAttachment[] = drafts.map((d) => ({
      type: d.kind,
      url: d.previewUrl ?? "",
      name: d.name,
      size: d.file.size,
      mime: d.file.type,
    }));
    const replyTarget = !cardOnly && replyingTo && !replyingTo.deleted_at && !replyingTo.is_internal_note && !replyingTo.id.startsWith("optimistic-")
      ? replyingTo
      : null;
    const replyClip = replyTarget ? replyAtt : null;
    const replyPreview = replyTarget ? makeReplyPreview(replyTarget, replyClip) : null;

    const linkAtts: MessageAttachment[] = [];
    const matches = text.match(LINK_RE);
    if (matches) {
      for (const u of matches.slice(0, 3)) {
        if (atts.some((a) => a.url === u)) continue;
        linkAtts.push({ type: detectAttachmentType(u), url: u });
      }
    }
    // ---------- Optimistic send (iMessage-style) ----------
    // Immediately append a temporary bubble so the composer clears and the
    // message appears with no server round-trip. Replace with the real row
    // when the insert resolves; mark failed on error.
    const id = crypto.randomUUID();
    const tempId = `optimistic-${id}`;
    const nowIso = new Date().toISOString();
    const key = threadKey;
    const optimistic: Message = {
      id: tempId,
      client_id: clientId,
      sender_id: actorId ?? user.id,
      sender_role: role,
      body: text,
      attachments: [...atts, ...draftPreviews, ...linkAtts],
      message_type: sendType,
      priority: role === "admin" ? priority : null,
      is_internal_note: asNote,
      read_by_admin_at: role === "admin" ? nowIso : null,
      read_by_client_at: role === "client" ? nowIso : null,
      created_at: nowIso,
      updated_at: nowIso,
      reply_to_message_id: replyTarget?.id ?? null,
      reply_preview: replyPreview,
      delivery_status: "sending",
    } as Message;
    // Coach side: the inbox row (preview, time, order) reflects this send at once.
    const patchInbox = (fn: (prev: Message[] | undefined) => Message[] | undefined) => {
      if (role === "admin") qc.setQueryData<Message[] | undefined>(["last-messages"], fn);
    };
    if (belongsInInbox(optimistic)) patchInbox((prev) => (prev ? upsertRow(prev, optimistic) : prev));
    if (!standalone) {
      setBody("");
      setAttachments([]);
      setReply(null);
      setInternalNote(false);
      // the composer is clear once this has rendered (a frame on): the next send reads fresh words
      window.requestAnimationFrame(() => window.setTimeout(releaseComposer, 0));
    }
    if (mediaOnly && replyTarget) setReply(null);
    broadcastTyping(true);
    let delivered: Message | null = null;
    if (!standalone && text) rememberUnsent(unsentKey, id, text);
    await outbox.enqueue({
      id,
      message: optimistic,
      uploadIds: drafts.map((draft) => draft.id),
      progress: uploads.store,
      dispose: () => window.setTimeout(() => drafts.forEach(releaseDraft), 5000),
      run: async (atStage) => {
        let uploaded: MessageAttachment[];
        let sent: Message;
        try {
          uploaded = await Promise.all(drafts.map((draft) => draft.retry()));
          await atStage("send");
          sent = await send({
            id, clientId, senderId: user.id, senderRole: role, body: text,
            attachments: [...atts, ...uploaded, ...linkAtts], messageType: sendType,
            isInternalNote: asNote, priority: role === "admin" ? priority : undefined,
            replyToMessageId: replyTarget?.id ?? null, replyPreview,
          });
        } catch (error) {
          patchInbox((prev) => resolveOptimistic(prev, tempId, null));
          feedback("error");
          throw error;
        }
        delivered = sent;
        forgetUnsent(id);
        // sent: the quick "sent" tick and a light tap, once
        feedback("send");
        if (role === "admin" && !asNote && sent.id && replyTarget) {
          const checkinId = replyTarget.attachments?.find((a) => a.kind === "checkin_submission")?.checkin_submission_id;
          if (checkinId) {
            refreshReviewQueries(qc, checkinId);
            if (sent.delivery_status === "sent") recordWeeklyCheckin("response_sent", "messenger");
          }
        }
        patchInbox((prev) => resolveOptimistic(prev, tempId, sent));
        // Swap the optimistic row for the persisted row (dedupe if realtime
        // already delivered it via INSERT).
        qc.setQueryData<Message[]>(key, (prev) => {
          const list = prev ?? [];
          const withoutTemp = list.filter((m) => m.id !== tempId);
          // Realtime may have delivered the row first; the send's copy has the
          // final quote (which clip was replied to).
          if (withoutTemp.some((m) => m.id === sent.id)) {
            return withoutTemp.map((m) => (m.id === sent.id ? keepReplyClip(m, sent) : m));
          }
          return [...withoutTemp, sent];
        });
        const voicePath = opts?.voiceMime && uploaded[0]?.storage_path;
        if (voicePath && opts?.voiceMime && !linkedWork) {
          void transcribeFn({ data: { messageId: sent.id, storagePath: voicePath, mime: opts.voiceMime } })
            .then(() => qc.invalidateQueries({ queryKey: key })).catch(() => {});
        }
        // a client's video to their coach: read as a lift in the background (the file itself when it
        // went as it was, else its link), never holding up the chat
        if (role === "client") {
          uploaded.forEach((a, i) => {
            if (a.type !== "video" || !a.storage_path) return;
            const d = drafts[i];
            const same = d && a.size != null && d.file.size === a.size;
            void import("@/lib/lift-analysis/chat-lift-run")
              .then((m) =>
                m.queueChatLift({
                  messageId: sent.id,
                  storagePath: a.storage_path!,
                  clientId,
                  caption: text,
                  sentAt: sent.created_at ?? new Date().toISOString(),
                  source: same ? d.file : undefined,
                  by: "athlete",
                }),
              )
              .then(() => qc.invalidateQueries({ queryKey: ["messages", clientId] }))
              .catch(() => {});
          });
        }
      },
    });
    return delivered as Message | null;
  };

  const onSend = () => doSend({ withDrafts: true });

  const priorityIconTone =
    priority === "High Priority" ? "text-destructive"
    : priority === "Important" ? "text-warning"
    : "text-muted-foreground";

  return (
    <SignedUrlContext.Provider value={signedUrls}>
    {povGuard.dialog}
    <div className={cn(
      "flex min-w-0 max-w-full flex-col",
      fullBleed
        ? "relative isolate h-full min-h-0 flex-1 overflow-hidden bg-background"
        : "h-[min(80vh,640px)] rounded-md border border-border bg-card",
    )}>
      {/* Admin status/priority controls intentionally removed — kept simple like the client thread.
          Status/priority are managed from the inbox list. */}

      <div
        ref={scrollerRef}
        className={cn(
          "flex-1 min-h-0 min-w-0 max-w-full space-y-3 overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch]",
          fullBleed ? "px-3 py-4 sm:px-6" : "p-3 sm:p-4",
        )}
        data-editing-thread={editingId ? "" : undefined}
        onClick={() => { if (editingId && !editSaving) cancelEdit(); }}
        onScroll={onThreadScroll}
        onTouchStart={onSwipeTouchStart}
        onTouchMove={onSwipeTouchMove}
        onTouchEnd={onSwipeTouchEnd}
        onTouchCancel={() => { swipeRef.current = null; setSwipeX(0); }}
      >
        {!canLoadOlder && visibleMessages.length > 0 && allMessages[0] && (
          // Nothing older exists: say so, instead of a button that loads nothing.
          <div className="flex justify-center pb-2 pt-1" data-thread-start>
            <span className="rounded-full bg-secondary/60 px-3 py-1 text-[11px] text-muted-foreground">
              Start of conversation · {format(parseISO(allMessages[0].created_at), "MMM d, yyyy")}
            </span>
          </div>
        )}
        {canLoadOlder && (
          <div className="flex justify-center pb-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 rounded-full px-3 text-xs text-muted-foreground"
              onClick={loadOlder}
              disabled={loadingOlder}
            >
              {loadingOlder ? (
                <><Loader2 className="mr-1.5 h-3 w-3 animate-spin" /> Loading…</>
              ) : (
                "Load earlier messages"
              )}
            </Button>
          </div>
        )}
        {visibleMessages.length === 0 && messagesPending ? (
          // First open: hold the shape of a thread instead of flashing
          // "No messages yet" before the real history pops in.
          <div className="flex h-full flex-col justify-end gap-3" aria-busy="true" aria-label="Loading messages">
            {[["w-2/3", "start"], ["w-1/2", "end"], ["w-3/5", "start"], ["w-2/5", "end"]].map(([w, side], i) => (
              <div key={i} className={cn("flex", side === "end" ? "justify-end" : "justify-start")}>
                <div className={cn("h-10 jf-skeleton rounded-2xl", w, side === "end" ? "bg-primary/20" : "bg-secondary")} />
              </div>
            ))}
          </div>
        ) : visibleMessages.length === 0 && (messagesState === "error" || messagesState === "offline") ? (
          <div className="grid h-full place-items-center px-4">
            {messagesState === "offline" ? (
              <OfflineState what="your messages" />
            ) : (
              <ErrorState error={messagesQ.error} what="your messages" onRetry={() => messagesQ.refetch()} retrying={messagesQ.isFetching} />
            )}
          </div>
        ) : visibleMessages.length === 0 ? (
          <div className="grid h-full place-items-center text-sm text-muted-foreground">
            {role === "client" ? "Send your coach a message to start the conversation." : "No messages yet."}
          </div>
        ) : visibleMessages.map((m) => {
          if (formHistory.hidden.has(m.id)) return null;
          const historyGroup = formHistory.leaders.get(m.id);
          if (historyGroup) {
            return (
              <div key={m.id} id={`message-${m.id}`} className={cn("w-full min-w-0 rounded-2xl transition-[background-color,box-shadow] duration-500", flashMessageId === m.id && FLASH_ROW)}>
                <FormHistoryGroup
                  group={historyGroup}
                  role={role === "admin" ? "admin" : "client"}
                  linkedWorkClientId={linkedWork ? clientId : undefined}
                />
              </div>
            );
          }
          const pending = m.id.startsWith("optimistic-") ? outbox.entries.find((entry) => `optimistic-${entry.id}` === m.id) : undefined;
          const mine = m.sender_role === role;
          const isDeleted = !!m.deleted_at;
          // Admins: the words (and files) a deleted or edited message had, kept by the database.
          const kept = isAdmin && isDeleted ? history?.deleted[m.id] : undefined;
          const keptShown = !!kept && shownHistory.has(`${m.id}:deleted`);
          const priorVersions = isAdmin && !isDeleted && m.edited_at ? history?.edits[m.id] : undefined;
          const priorShown = !!priorVersions?.length && shownHistory.has(`${m.id}:edits`);
          const isEditing = editingId === m.id;
          const isSelected = selectedIds.has(m.id);
          // A reply to a story/post: its cover leads and the words sit under it (Instagram style).
          const replyCard = !isDeleted && !m.is_internal_note ? postReplyCard(m.attachments) : null;
          // a GIF / sticker on its own sits on the thread, not in a coloured bubble (like Instagram)
          const pickedOnly = !isDeleted && !m.is_internal_note && !replyCard && !(m.body ?? "").trim()
            && (m.attachments ?? []).length > 0 && (m.attachments ?? []).every((a: any) => isPickedMedia(a));
          // Structured cards are their own surface, not a card inside a padded bubble.
          // Explicit width gives nested percentage constraints a definite containing block.
          const standaloneCard = !isDeleted && !m.is_internal_note && !replyCard
            && m.attachments?.length === 1
            && ["workout_note", "cardio_plan", "nutrition_plan"].includes(m.attachments[0]?.kind ?? "");
          const canModify = mine && !isDeleted && !pending;
          const otherName = mine
            ? null
            : m.is_internal_note
            ? "Internal Note"
            : role === "admin"
            ? peerName ?? "Client"
            : peerName ?? "Coach Jared";
          // the other side's photo beside their messages: the client's for the
          // coach, the coach's for the client (the same face as the chat's header)
          const otherAvatar = mine || m.is_internal_note ? null : peerAvatarPath ?? null;
          return (
            <Fragment key={m.id}>
              {initialUnreadFirstIdRef.current === m.id && (
                <div className="my-1 flex items-center gap-2 px-1">
                  <span className="h-px flex-1 bg-primary/40" />
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest text-primary">
                    New
                  </span>
                  <span className="h-px flex-1 bg-primary/40" />
                </div>
              )}
              {formPlan.get(m.id)?.mode === "compact" ? (
                <div id={`message-${m.id}`} className={cn("w-full min-w-0 rounded-2xl transition-[background-color,box-shadow] duration-500", flashMessageId === m.id && FLASH_ROW)}>
                  <FormHistoryRow
                    p={formPlan.get(m.id)!}
                    role={role === "admin" ? "admin" : "client"}
                    linkedWorkClientId={linkedWork ? clientId : undefined}
                  />
                </div>
              ) : (
              <div
              id={`message-${m.id}`}
              className={cn(
                "relative flex w-full min-w-0 items-end gap-2 will-change-transform rounded-2xl transition-[background-color,box-shadow] duration-500",
                flashMessageId === m.id && FLASH_ROW,
                mine ? "justify-end" : "justify-start",
                selectionMode && "cursor-pointer",
                (() => {
                  const hasR = (reactionsByMsg.get(m.id)?.length ?? 0) > 0;
                  const hasReceipt = mine && pending?.status !== "failed" && !isDeleted && !selectionMode &&
                    (m.id === lastOwnMessageId || m.id === lastReadOwnMessageId);
                  if (hasR && hasReceipt) return "pb-8";
                  if (hasR) return "pb-3";
                  if (hasReceipt) return "pb-4";
                  return "";
                })(),
              )}
              style={{
                transform: swipeX !== 0 ? `translate3d(${swipeX}px,0,0)` : undefined,
                transition: swipeX === 0 ? "transform 220ms cubic-bezier(.2,.8,.2,1)" : "none",
              }}
              onClick={() => { if (selectionMode && canModify) toggleSelected(m.id); }}
            >
              {/* iMessage-style exact timestamp revealed by swiping left */}
              <div
                aria-hidden
                className="pointer-events-none absolute top-1/2 -translate-y-1/2 text-[10px] tabular-nums text-muted-foreground"
                style={{
                  right: -64,
                  width: 56,
                  opacity: Math.min(1, Math.max(0, -swipeX) / 48),
                  transition: swipeX === 0 ? "opacity 220ms ease" : "none",
                }}
              >
                {fmtTime(m.created_at)}
              </div>
              {selectionMode && (
                <div className={cn("self-center shrink-0", mine && "order-last")}>
                  {canModify ? (
                    isSelected
                      ? <CheckCircle2 className="h-5 w-5 text-primary" />
                      : <Circle className="h-5 w-5 text-muted-foreground/60" />
                  ) : (
                    <Circle className="h-5 w-5 text-muted-foreground/20" />
                  )}
                </div>
              )}
              {!mine && (
                <UserAvatar
                  src={otherAvatar}
                  name={otherName}
                  size={28}
                  tone={m.is_internal_note ? "accent" : "neutral"}
                  className="mb-1"
                />
              )}
              {isEditing && (
                <MessageEditRow
                  ref={editRowRef}
                  value={editingBody}
                  original={m.body ?? ""}
                  onChange={setEditingBody}
                  onCancel={cancelEdit}
                  onSave={() => void saveEdit(m)}
                  saving={editSaving}
                  label={mediaAttachments(m).length > 0 ? "Caption" : undefined}
                  media={(() => {
                    const thumbs = mediaAttachments(m).slice(0, 4);
                    if (!thumbs.length) return undefined;
                    return (
                      <span className="flex -space-x-2">
                        {thumbs.map(({ att, index }) => {
                          const media = {
                            type: att.type as "image" | "video",
                            path: att.storage_path || undefined,
                            url: att.storage_path ? undefined : att.url,
                            posterPath: att.type === "video" ? att.thumbnail_storage_path || undefined : undefined,
                          };
                          return (
                            <ReplyThumb
                              key={index}
                              media={media}
                              signedUrl={media.path ? signedUrlMap[media.path] : undefined}
                              posterUrl={media.posterPath ? signedUrlMap[media.posterPath] : undefined}
                              className="h-9 w-9 rounded-lg ring-2 ring-card"
                            />
                          );
                        })}
                      </span>
                    );
                  })()}
                />
              )}
              <div
                className={cn(
                  "group relative select-none touch-pan-y",
                  isEditing && "hidden",
                  "min-w-0 max-w-[80%] break-words rounded-2xl text-sm transition-shadow [overflow-wrap:anywhere]",
                  standaloneCard
                    ? "w-[320px] text-foreground"
                    : replyCard || pickedOnly
                    ? "text-foreground"
                    : m.is_internal_note
                    ? "border border-warning/40 bg-warning/10 px-3 py-2 shadow-sm"
                    : mine
                    ? "bg-primary text-primary-foreground rounded-br-md px-3 py-2 shadow-sm"
                    : "bg-secondary text-foreground px-3 py-2 shadow-sm",
                  !mine && !m.is_internal_note && !replyCard && !pickedOnly && !standaloneCard && "rounded-bl-md",
                  isDeleted && cn("italic", !keptShown && "opacity-70"),
                  selectionMode && isSelected && "ring-2 ring-primary ring-offset-2 ring-offset-background",
                )}
                style={{
                  WebkitUserSelect: "none",
                  WebkitTouchCallout: "none",
                  WebkitTapHighlightColor: "transparent",
                }}
                data-swipe-reply={!selectionMode && !isDeleted && !isEditing && !m.is_internal_note && !m.id.startsWith("optimistic-") ? m.id : undefined}
                onContextMenu={(e) => {
                  if (isDeleted || isEditing || fromPortal(e) || (e.target as HTMLElement).closest("textarea,input,select,audio,video[controls],[data-clip-reply]")) return;
                  e.preventDefault();
                  if (longPressRef.current?.fired || sheetForId === m.id) return;
                  const tile = (e.target as HTMLElement).closest<HTMLElement>("[data-media-index]");
                  cancelLongPress(); suppressClickRef.current = true;
                  if (selectionMode) toggleSelected(m.id);
                  else { setSheetClip(tile ? Number(tile.dataset.mediaIndex) : null); setSheetForId(m.id); }
                }}
                onPointerDown={(e) => {
                  // A new press is a new gesture: a long-press whose release
                  // never produced a click must not eat this tap (e.g. play).
                  if (!fromPortal(e)) suppressClickRef.current = false;
                  if (isEditing || (isDeleted && !isAdmin) || fromPortal(e)) return;
                  if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
                  const target = e.target as HTMLElement;
                  // Holding works on every part of a message, the same way: text,
                  // photos, videos, links, the reply quote. Tapping them still does
                  // their normal thing; the tap that ends a hold is swallowed below.
                  // Only fields and native player controls keep the press.
                  if (target.closest("textarea,input,select,audio,video[controls],[data-clip-reply]")) return;
                  // Several photos/videos: the actions are about the one that was held.
                  const tile = target.closest<HTMLElement>("[data-media-index]");
                  if (e.pointerType !== "mouse") guardNativeHold();
                  startLongPress(
                    m.id, e.clientX, e.clientY,
                    tile ? Number(tile.dataset.mediaIndex) : null,
                    e.currentTarget as HTMLElement,
                  );
                }}
                onPointerMove={onPointerMoveDuringHold}
                onPointerUp={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onPointerLeave={(e) => { if (e.pointerType === "mouse") cancelLongPress(); }}
                onTouchEnd={(e) => {
                  if (isDeleted || isEditing || selectionMode || fromPortal(e)) return;
                  const lp = longPressRef.current;
                  if (lp || suppressClickRef.current || swipeRef.current?.horizontal) return; // hold or swipe owns this gesture
                  const t = e.changedTouches[0];
                  if (!t) return;
                  if ((t.target as HTMLElement).closest("a,button,textarea,input,audio,video,img,[data-no-doubletap]")) return;
                  const now = Date.now();
                  const last = (m as any).__lastTap as { t: number; x: number; y: number } | undefined;
                  if (last && now - last.t < 320 && Math.hypot(t.clientX - last.x, t.clientY - last.y) < 14) {
                    (m as any).__lastTap = undefined;
                    e.preventDefault();
                    suppressClickRef.current = true;
                    onDoubleTapLike(m.id);
                  } else {
                    (m as any).__lastTap = { t: now, x: t.clientX, y: t.clientY };
                  }
                }}
                onDoubleClick={(e) => {
                  if (isDeleted || isEditing || selectionMode || fromPortal(e)) return;
                  if ((e.target as HTMLElement).closest("a,button,textarea,input,audio,video,img")) return;
                  try {
                    const sel = window.getSelection();
                    if (sel && !sel.isCollapsed) return;
                  } catch {}
                  onDoubleTapLike(m.id);
                }}
                onClickCapture={(e) => {
                  if (suppressClickRef.current && !fromPortal(e)) {
                    suppressClickRef.current = false;
                    e.stopPropagation();
                    e.preventDefault();
                  }
                }}
              >
                {!isDeleted && m.reply_to_message_id && m.reply_preview && (
                  <button
                    type="button"
                    data-no-doubletap
                    onClick={(e) => {
                      e.stopPropagation();
                      jumpToReplySource(m.reply_to_message_id, m.reply_preview?.attachment_index);
                    }}
                    className={cn(
                      "mb-2 block w-full rounded-xl border-l-2 px-2.5 py-2 text-left transition",
                      mine
                        ? "border-primary-foreground/60 bg-primary-foreground/10 hover:bg-primary-foreground/15"
                        : "border-primary/60 bg-background/55 hover:bg-background/80",
                    )}
                    title="Jump to original message"
                  >
                    <div className={cn(
                      "mb-0.5 text-[10px] font-bold",
                      mine ? "text-primary-foreground/80" : "text-primary",
                    )}>
                      {m.reply_preview.sender_role === role
                        ? "You"
                        : m.reply_preview.is_internal_note
                          ? "Internal note"
                          : role === "admin"
                            ? peerName ?? "Client"
                            : "Coach Jared"}
                    </div>
                    {(() => {
                      const media = replyMediaFor(m.reply_preview, replySourceFor(m.reply_to_message_id));
                      return (
                        <div className="flex items-center gap-2.5">
                          <div className={cn(
                            "line-clamp-2 min-w-0 flex-1 text-xs leading-snug",
                            mine ? "text-primary-foreground/80" : "text-muted-foreground",
                          )}>
                            {replyPreviewText(m.reply_preview)}
                          </div>
                          {media && <ReplyThumb media={media} signedUrl={media.path ? signedUrlMap[media.path] : undefined} posterUrl={media.posterPath ? signedUrlMap[media.posterPath] : undefined} />}
                        </div>
                      );
                    })()}
                  </button>
                )}
                {m.is_internal_note && (
                  <div className="mb-1 text-[10px] font-bold uppercase tracking-widest text-warning">Internal Coach Note</div>
                )}
                {isDeleted ? (
                  <>
                  <div className={cn("flex flex-wrap items-center gap-1.5 whitespace-pre-wrap break-words", keptShown && "opacity-70")}>
                    <Trash2 className="h-3 w-3 opacity-70" />
                    <span>This message was deleted</span>
                    {kept && (
                      <button
                        type="button"
                        data-no-doubletap
                        data-show-deleted
                        aria-pressed={keptShown}
                        onClick={(e) => { e.stopPropagation(); toggleHistory(`${m.id}:deleted`); }}
                        className="ml-1 inline-flex items-center gap-1 rounded-full border border-current/30 px-2 py-0.5 text-[10px] font-semibold not-italic opacity-80 active:scale-95"
                      >
                        {keptShown ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                        {keptShown ? "Hide" : "See it"}
                      </button>
                    )}
                    {role === "admin" && !m.id.startsWith("optimistic-") && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          // Same admin silent delete as Select → Delete: removes the row and keeps the audit copy.
                          void performAdminDelete([m.id]);
                        }}
                        className="ml-1 rounded-full border border-current/30 px-2 py-0.5 text-[10px] font-semibold not-italic opacity-80 active:scale-95"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  {keptShown && kept && (
                    <div data-deleted-original className="mt-2 space-y-2 rounded-lg border border-dashed border-current/30 px-2.5 py-2 not-italic">
                      <div className="flex items-center gap-1 text-[10px] font-semibold opacity-70">
                        <Lock className="h-3 w-3 shrink-0" /> Deleted {fmtTime(kept.deleted_at)} · only you can see this
                      </div>
                      {kept.body?.trim() && <div className="whitespace-pre-wrap break-words">{kept.body}</div>}
                      {(kept.attachments ?? []).map((a, i) => (
                        <AttachmentView key={i} att={a} mine={mine} message={m} role={role} clientId={clientId} />
                      ))}
                    </div>
                  )}
                  </>
                ) : replyCard ? (
                  <>
                    <CommunityPostChatCard att={replyCard} mine={mine} staff={role !== "client"} />
                    {m.body?.trim() && <PostReplyText body={m.body} mine={mine}>{renderBodyWithMeet(m.body, mine)}</PostReplyText>}
                  </>
                ) : (
                  // A session request's (or workout note's) card says it all; its text is for inbox previews.
                  m.body && !m.attachments?.some((a: any) => a?.kind === "session_request" || a?.kind === "session_change" || a?.kind === "session_booked" || (a?.kind === "session_confirm" && !m.attachments?.some((x: any) => x?.kind === "form_request")) || a?.kind === "workout_note" || formCardSaysIt(m.body, a)) && (standaloneCard
                    ? <div className={cn("mb-2 w-fit max-w-full rounded-2xl px-3 py-2", mine ? "ml-auto bg-primary text-primary-foreground" : "bg-secondary text-foreground")}>{renderBodyWithMeet(m.body, mine)}</div>
                    : renderBodyWithMeet(m.body, mine))
                )}
                {!isDeleted && !isEditing && m.attachments?.some((a) => a !== replyCard) && (
                  <div className={cn("min-w-0 max-w-full space-y-2 [&>*]:max-w-full", standaloneCard ? "w-full [&>*]:w-full" : "mt-2")}>
                    {(() => {
                      // Several photos/videos sent at once: each one can be
                      // replied to on its own (hold it, or the hover button).
                      const media = mediaAttachments(m);
                      const clipReplies = media.length > 1 && !m.is_internal_note && !m.id.startsWith("optimistic-");
                      const clipAt = new Map(media.map((x, k) => [x.index, k]));
                      return m.attachments.map((a, i) => {
                        if (a === replyCard) return null;
                        const view = (
                          <AttachmentView
                            key={i}
                            att={a}
                            mine={mine}
                            message={m}
                            role={role}
                            clientId={clientId}
                            onUseReply={(text) => useSuggestedReply(text, m)}
                          />
                        );
                        const k = clipAt.get(i);
                        if (!clipReplies || k === undefined) return view;
                        const noun = a.type === "video" ? "video" : "photo";
                        return (
                          <div
                            key={i}
                            id={`att-${m.id}-${i}`}
                            data-media-index={i}
                            className={cn(
                              "group/clip relative w-fit max-w-full rounded-md transition-shadow duration-500",
                              flashMessageId === `${m.id}#${i}` && "ring-2 ring-primary ring-offset-2 ring-offset-background",
                            )}
                          >
                            {view}
                            <button
                              type="button"
                              data-clip-reply
                              data-no-doubletap
                              onClick={(e) => { e.stopPropagation(); startReply(m, i); }}
                              aria-label={`Reply to ${noun} ${k + 1} of ${media.length}`}
                              title={`Reply to this ${noun}`}
                              className="absolute right-1.5 top-1.5 hidden h-8 w-8 place-items-center rounded-full bg-black/60 text-white opacity-0 ring-1 ring-white/30 backdrop-blur-sm transition-opacity hover:bg-black/75 focus-visible:opacity-100 group-hover/clip:opacity-100 [@media(hover:hover)]:grid"
                            >
                              <Reply className="h-4 w-4" />
                            </button>
                          </div>
                        );
                      });
                    })()}
                    {pending?.status === "sending" && pending.progress && pending.uploadIds.length > 0 && (
                      <DraftUploadStatus store={pending.progress} ids={pending.uploadIds} />
                    )}
                  </div>
                )}
                <div className={cn(
                  "mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px]",
                  replyCard || pickedOnly || standaloneCard ? cn("px-1 text-muted-foreground", mine && "justify-end") : mine ? "text-primary-foreground/70" : "text-muted-foreground",
                )}>
                  <span>{fmtTime(m.created_at)}</span>
                  {m.edited_at && !isDeleted && (priorVersions?.length ? (
                    <button
                      type="button"
                      data-no-doubletap
                      data-show-edits
                      aria-pressed={priorShown}
                      onClick={(e) => { e.stopPropagation(); toggleHistory(`${m.id}:edits`); }}
                      className="underline decoration-dotted underline-offset-2 active:opacity-60"
                    >
                      · edited{priorShown ? "" : " · see original"}
                    </button>
                  ) : <span>· edited</span>)}
                  {m.message_type !== "General" && <span>· {m.message_type}</span>}
                  {m.priority && <span>· {m.priority}</span>}
                </div>
                {priorShown && priorVersions && (
                  <div data-edit-history className="mt-1.5 space-y-1.5 border-t border-current/15 pt-1.5">
                    {priorVersions.map((v, i) => (
                      <div key={v.id}>
                        <div className="text-[10px] opacity-70">
                          {i === 0 ? `Original · ${fmtTime(m.created_at)}` : `Edit ${i} · ${fmtTime(priorVersions[i - 1].edited_at)}`}
                        </div>
                        <div className="whitespace-pre-wrap break-words text-[13px] leading-snug">{v.body}</div>
                      </div>
                    ))}
                    <div className="flex items-center gap-1 text-[10px] opacity-60"><Lock className="h-2.5 w-2.5" /> Only you can see this</div>
                  </div>
                )}
                {/* Reaction chips (grouped by emoji) */}
                {!isDeleted && (() => {
                  const list = reactionsByMsg.get(m.id) ?? [];
                  if (list.length === 0) return null;
                  const groups = new Map<string, MessageReaction[]>();
                  for (const r of list) {
                    const g = groups.get(r.emoji) ?? [];
                    g.push(r);
                    groups.set(r.emoji, g);
                  }
                  return (
                    <div className={cn(
                      "absolute -bottom-3 flex flex-wrap gap-1",
                      mine ? "right-2" : "left-2",
                    )}>
                      {Array.from(groups.entries()).map(([emoji, rs]) => {
                        const minePicked = rs.some((r) => r.user_id === actorId);
                        // just double-tapped: the heart springs in (again on every double-tap)
                        const popN = likePops.pops[m.id];
                        const popping = !!popN && minePicked && emoji === defaultReaction;
                        return (
                          <button
                            key={popping ? `${emoji}:${popN}` : emoji}
                            type="button"
                            aria-pressed={minePicked}
                            onClick={(e) => { e.stopPropagation(); void onToggleReaction(m.id, emoji); }}
                            className={cn(
                              "inline-flex items-center gap-0.5 rounded-full border border-transparent bg-background px-1.5 py-0.5 text-[13px] leading-none shadow-sm transition hover:bg-secondary",
                              popping ? "animate-like-pop" : "animate-reaction-pop",
                            )}
                          >
                            <span>{emoji}</span>
                            {rs.length > 1 && <span className="text-[10px] font-medium">{rs.length}</span>}
                          </button>
                        );
                      })}
                    </div>
                  );
                })()}
                {/* Read receipt, the same on both sides: under my latest message,
                    plus the latest one the other side has read. */}
                {pending?.status === "failed" && !selectionMode && (
                  <FailedMessageActions error={pending.error} onRetry={() => outbox.retry(pending.id)} onDiscard={() => { forgetUnsent(pending.id); outbox.discard(pending.id); }} />
                )}
                {mine && pending?.status !== "failed" && (m.id === lastOwnMessageId || m.id === lastReadOwnMessageId) && !selectionMode && (() => {
                  const readAt = role === "admin" ? m.read_by_client_at : m.read_by_admin_at;
                  const hasReactions = (reactionsByMsg.get(m.id)?.length ?? 0) > 0;
                  const status = m.delivery_status;
                  const label = status === "sending"
                    ? "Sending…"
                    : readAt
                    ? formatReadReceipt(readAt)
                    : "Delivered · not read yet";
                  return (
                    // One line, anchored to the bubble's right edge. Without nowrap
                    // the label is capped at the bubble's width, so on short
                    // messages it wraps and the extra lines climb into the bubble.
                    <div className={cn(
                      "absolute right-1 whitespace-nowrap text-[10px] text-muted-foreground",
                      hasReactions ? "-bottom-8" : "-bottom-4",
                    )}>
                      {label}
                    </div>
                  );
                })()}
                {mine && !pending && !isDeleted && !isEditing && !selectionMode && (
                  <div className={cn(
                    "absolute -top-2 right-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100",
                    actionsForId === m.id && "opacity-100",
                  )}>
                    <DropdownMenu open={actionsForId === m.id} onOpenChange={(o) => setActionsForId(o ? m.id : null)}>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" size="icon" variant="secondary"
                          className="h-8 w-8 rounded-full border border-border shadow-sm">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-56">
                        {!m.is_internal_note && !m.id.startsWith("optimistic-") && (() => {
                          const readAt = role === "admin" ? m.read_by_client_at : m.read_by_admin_at;
                          const sentAt = (m as any).sent_at ?? m.created_at;
                          return (
                            <>
                              <div className="space-y-0.5 px-2 py-1.5 text-[11px] leading-snug text-muted-foreground">
                                <div><span className="font-semibold text-foreground">Sent</span> {formatReceiptStamp(sentAt)}</div>
                                <div>
                                  <span className={cn("font-semibold", readAt ? "text-primary" : "text-foreground")}>Read</span>{" "}
                                  {readAt ? formatReceiptStamp(readAt) : "Not yet"}
                                </div>
                              </div>
                              <DropdownMenuSeparator />
                            </>
                          );
                        })()}
                        <div className="flex items-center justify-around px-1 py-1.5">
                          {REACTION_EMOJIS.map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              className="rounded-full p-1 text-lg hover:bg-secondary"
                              onClick={() => {
                                void onToggleReaction(m.id, emoji);
                                setActionsForId(null);
                              }}
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                        <DropdownMenuSeparator />
                        {!m.is_internal_note && !m.id.startsWith("optimistic-") && (
                          <DropdownMenuItem onClick={() => startReply(m)}>
                            <Reply className="mr-2 h-4 w-4" /> Reply
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          onClick={() => startEdit(m)}
                        >
                          <Pencil className="mr-2 h-4 w-4" /> Edit
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => { setActionsForId(null); setSelectionMode(true); setSelectedIds(new Set([m.id])); }}
                        >
                          <CheckSquare className="mr-2 h-4 w-4" /> Select
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onClick={() => {
                            setActionsForId(null);
                            setConfirmDelete({ ids: [m.id], label: isAdmin ? "Delete this message?" : "Delete this message for everyone?" });
                          }}
                        >
                          <Trash2 className="mr-2 h-4 w-4" /> {isAdmin ? "Delete" : "Delete for everyone"}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
                {/* Desktop hover quick-react for incoming messages */}
                {!mine && (!isDeleted || isAdmin) && !isEditing && !selectionMode && (
                  <div className={cn(
                    "absolute -top-2 left-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100",
                    actionsForId === m.id && "opacity-100",
                  )}>
                    <DropdownMenu open={actionsForId === m.id} onOpenChange={(o) => setActionsForId(o ? m.id : null)}>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" size="icon" variant="secondary"
                          className="h-8 w-8 rounded-full border border-border shadow-sm">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-44">
                        <div className="flex items-center justify-around px-1 py-1.5">
                          {REACTION_EMOJIS.map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              className="rounded-full p-1 text-lg hover:bg-secondary"
                              onClick={() => {
                                void onToggleReaction(m.id, emoji);
                                setActionsForId(null);
                              }}
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={() => startReply(m)}>
                          <Reply className="mr-2 h-4 w-4" /> Reply
                        </DropdownMenuItem>
                        {isAdmin && (
                          <>
                            <DropdownMenuItem
                              onClick={() => { setActionsForId(null); setSelectionMode(true); setSelectedIds(new Set([m.id])); }}
                            >
                              <CheckSquare className="mr-2 h-4 w-4" /> Select
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="text-destructive focus:text-destructive"
                              onClick={() => {
                                setActionsForId(null);
                                setConfirmDelete({ ids: [m.id], label: "Delete this message?" });
                              }}
                            >
                              <Trash2 className="mr-2 h-4 w-4" /> Delete
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>
              {/* iOS Messages' save button beside a photo / video someone sent you */}
              {!mine && !isDeleted && !isEditing && !selectionMode && !m.id.startsWith("optimistic-") && (
                <SaveMediaButton items={saveItemsOf(m.attachments, { at: m.created_at, signed: signedUrlMap })} />
              )}
            </div>
              )}
            </Fragment>
          );
        })}
        {peerTyping && (
          <div className="flex items-end gap-2" aria-live="polite" aria-label="typing">
            <UserAvatar
              src={peerAvatarPath ?? null}
              name={peerName ?? (role === "admin" ? "Client" : "Coach Jared")}
              size={28}
              tone="neutral"
              className="mb-1"
            />
            <div className="rounded-2xl rounded-bl-md bg-secondary px-3 py-2 shadow-sm">
              <div className="flex items-center gap-1">
                <span className="h-1.5 w-1.5 animate-typing-bounce rounded-full bg-muted-foreground/70 [animation-delay:-0.32s]" />
                <span className="h-1.5 w-1.5 animate-typing-bounce rounded-full bg-muted-foreground/70 [animation-delay:-0.16s]" />
                <span className="h-1.5 w-1.5 animate-typing-bounce rounded-full bg-muted-foreground/70" />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Phase 4A — admin strip showing scheduled & failed messages with
          cancel/retry. RLS hides these rows from clients, so it's only
          rendered for the admin role. */}
      {role === "admin" && clientId && <ScheduledStrip clientId={clientId} />}
      {role === "admin" && clientId && <DeletedMessagesStrip clientId={clientId} />}

      <div inert={povClient} aria-label={povClient ? "Member composer preview" : undefined}
        className={cn(
          "space-y-2 border-t border-border transition-opacity duration-200",
          // Editing a message: the composer steps back like the rest of the chat.
          editingId && "pointer-events-none opacity-30",
          fullBleed
            ? "shrink-0 bg-background/95 px-3 pt-2 pb-[var(--composer-bottom-pad)] backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:px-6 sm:pt-3"
            : "bg-card p-2 sm:p-3",
        )}
      >
        {/* Quick replies removed — keeping the composer minimal. */}

        {replyingTo && (
          <div className="flex items-center gap-2 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2">
            <Reply className="h-4 w-4 shrink-0 text-primary" />
            <div className="min-w-0 flex-1 border-l-2 border-primary/50 pl-2">
              <div className="text-[10px] font-bold text-primary">
                Replying to {replyingTo.sender_role === role
                  ? "your message"
                  : role === "admin"
                    ? peerName ?? "client"
                    : "Coach Jared"}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {replyPreviewText(makeReplyPreview(replyingTo, replyAtt))}
              </div>
            </div>
            {(() => {
              const media = replyMediaFor(makeReplyPreview(replyingTo, replyAtt), replyingTo);
              return media ? <ReplyThumb media={media} signedUrl={media.path ? signedUrlMap[media.path] : undefined} posterUrl={media.posterPath ? signedUrlMap[media.posterPath] : undefined} /> : null;
            })()}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0 rounded-full"
              onClick={() => setReply(null)}
              aria-label="Cancel reply"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        )}

        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-1">
            {attachments.map((a, i) => (
              <Badge key={i} variant="outline" className="gap-1">
                {(() => { const Icon = attachIcon(a.type); return <Icon className="h-3 w-3" />; })()}
                <span className="max-w-[180px] truncate">{a.name ?? a.url}</span>
                <button onClick={() => setAttachments((arr) => arr.filter((_, j) => j !== i))}><X className="h-3 w-3" /></button>
              </Badge>
            ))}
          </div>
        )}

        <DraftUploadChips drafts={uploads.drafts} store={uploads.store} onRemove={uploads.cancel} />
        {trimmer.element}
        {filmCamera.element}
        {chatCamera.element}

        {/* Hidden file inputs */}
        <input ref={fileInputRef} type="file" multiple className="hidden"
          onChange={(e) => { void onPickFiles(e.target.files); e.currentTarget.value = ""; }} />
        <input ref={photoInputRef} type="file" accept="image/*,video/*" multiple className="hidden"
          onChange={(e) => { void onPickFiles(e.target.files); e.currentTarget.value = ""; }} />
        <input ref={cameraInputRef} type="file" accept="image/*,video/*" capture="environment" className="hidden"
          onChange={(e) => { void onPickFiles(e.target.files); e.currentTarget.value = ""; }} />

        {recorder.recording ? (
          <VoiceRecordingBar
            meter={recorder.meter}
            state={recorder.state}
            onCancel={recorder.cancel}
            onDone={() => void stopForPreview()}
            done="stop"
            doneLabel="Stop and listen back"
            className="rounded-full border border-border bg-muted/40 px-1"
          />
        ) : preview ? (
          <div className="flex items-center gap-2 rounded-full border border-border bg-secondary/40 px-3 py-2">
            <Button
              type="button" size="icon" variant="default"
              className="h-9 w-9 shrink-0 rounded-full"
              onClick={() => {
                const a = previewAudioRef.current; if (!a) return;
                if (a.paused) {
                  try {
                    const audioSession = (navigator as any).audioSession;
                    if (audioSession && "type" in audioSession) audioSession.type = "playback";
                  } catch {}
                  a.muted = false;
                  a.volume = 1;
                  void a.play().catch(() => toast.error("Preview couldn't play. Try recording again."));
                } else { a.pause(); setPreviewPlaying(false); }
              }}
            >
              {previewPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-[1px]" />}
            </Button>
            <div className="flex-1">
              <WaveformBars peaks={preview.peaks.length ? preview.peaks : fakePeaks(40, preview.duration * 9)} progress={0} mine={false} />
              <div className="mt-0.5 text-[10px] text-muted-foreground">Preview · {fmtDuration(preview.duration)}</div>
            </div>
            <audio
              ref={previewAudioRef} src={preview.url} preload="metadata"
              onEnded={() => setPreviewPlaying(false)}
              onPause={() => setPreviewPlaying(false)}
              onPlay={() => setPreviewPlaying(true)}
            />
            <Button type="button" variant="ghost" size="sm" className="h-8 shrink-0 px-2 text-muted-foreground" onClick={discardPreview} title="Discard">
              <Trash2 className="h-4 w-4" />
            </Button>
            <Button type="button" size="sm" className="h-8 shrink-0 bg-primary" onClick={sendPreview}>
              <Send className="mr-1 h-3.5 w-3.5" /> Send
            </Button>
          </div>
        ) : (
          <div className="flex items-end gap-1.5">
            <ComposerPlusMenu
              role={role}
              surface="dm"
              clientIds={[clientId]}
              defaultClientId={clientId}
              clientName={peerName ? peerName.trim().split(/\s+/)[0] : null}
              canSendGifs={canSendGifs}
              canSendSounds={canSendSounds}
              onPickCamera={() => {
                // where a web page can't use the camera, the phone's own, as before
                if (!chatCamera.start()) cameraInputRef.current?.click();
              }}
              onPickVideo={() => {
                // where a web page can't film, the phone's own camera, as before
                if (!filmCamera.start()) cameraInputRef.current?.click();
              }}
              onPickPhotos={() => photoInputRef.current?.click()}
              onPickFiles={() => fileInputRef.current?.click()}
              onInsertText={role === "admin" ? (text) =>
                setBody((b) => (b ? `${b.replace(/\s+$/, "")} ${text}` : text))
              : undefined}
              onAttach={role === "admin" ? async (att, noteBody) => {
                // a request card goes on its own: the coach's typed message stays in the box
                const sent = await doSend({
                  body: noteBody,
                  extraAttachments: [att as unknown as MessageAttachment],
                  standalone: true,
                  messageType: (att as any)?.kind === "form_request" ? "Form" : undefined,
                });
                if (!sent && att.kind === "form_request") throw new Error("The form was not delivered. Check the chat for a failed message and retry it, or try sending again.");
              } : undefined}
              onPickGif={async (m) => {
                if (!user) return;
                // View-as-client: ask by name (doSend then doesn't ask again)
                if (!(await povGuard.confirm(m.kind === "sticker" ? `Sticker: ${m.title}` : `GIF: ${m.title}`))) return;
                // optimistic like any message: shows now, marked failed (with retry) if it can't send
                await doSend({ body: "", extraAttachments: [mediaAttachment(m) as MessageAttachment], mediaOnly: true, povConfirmed: true });
              }}
              onPickSound={!canSendSounds ? undefined : async (sound) => {
                if (!user || !(await povGuard.confirm(`Sound: ${sound.title}`))) return;
                const sent = await doSend({ body: "", mediaOnly: true, povConfirmed: true, extraAttachments: [{
                  type: "audio", kind: "sound", url: sound.media_url, name: sound.title, mime: sound.mime,
                  duration: sound.duration_ms ? sound.duration_ms / 1000 : undefined,
                }] });
                if (sent) void markSoundRecent(user.id, sound.id).catch(() => {});
              }}
            />


            {!body.trim() && !attachments.length && !uploads.drafts.length && !replyingTo && !internalNote && !povClient && user && (
              <ChatPhotoShortcut
                key={JSON.stringify([user.id, clientId, role, linkedWork, retainedMemberChat])}
                recipient={peerName ?? (role === "client" ? "Coach Jared" : undefined)}
                onSend={async (file) => {
                  if (!(await povGuard.confirm("Photo"))) return false;
                  const draft = uploads.create(file, upload);
                  void doSend({ body: "", pickedDrafts: [draft], mediaOnly: true, povConfirmed: true });
                }}
              />
            )}

            {/* Textarea */}
            <AutoGrowTextarea
              ref={composerRef}
              value={body}
              onHeightChange={keepLatestVisible}
              onChange={(e) => {
                setBody(e.target.value);
                if (e.target.value.trim().length > 0) broadcastTyping(false);
                else broadcastTyping(true);
              }}
              onBlur={() => broadcastTyping(true)}
              placeholder={role === "client" ? "Message Coach Jared…" : "Reply to client…"}
              enterKeyHint="enter"
              className="min-h-9 max-h-40 flex-1 resize-none rounded-[20px] border-border/60 bg-background/60 px-4 py-[7px] text-base leading-5 md:text-sm md:leading-5 focus-visible:ring-1 focus-visible:ring-border focus-visible:border-border"
              onFocus={() => {
                // When the on-screen keyboard opens (composer focus), the
                // outer chat container shrinks via --vv-h. Pin the scroller
                // to the bottom across the next few frames so the latest
                // message stays glued above the keyboard.
                const el = scrollerRef.current;
                if (!el) return;
                const pin = () => { el.scrollTop = el.scrollHeight; };
                pin();
                requestAnimationFrame(pin);
                setTimeout(pin, 150);
                setTimeout(pin, 350);
              }}
              onKeyDown={(e) => {
                if (shouldSendOnEnter(e)) {
                  e.preventDefault(); onSend();
                }
              }}
            />

            {/* Voice or Send */}
            {body.trim() || attachments.length > 0 || uploads.drafts.length > 0 ? (
              <>
              {role === "admin" && body.trim() && attachments.length === 0 && uploads.drafts.length === 0 && !replyingTo && (
                <ScheduleButton
                  clientId={clientId}
                  body={body}
                      onScheduled={() => { setBody(""); }}
                />
              )}
              <Button
                type="button"
                onClick={onSend}
                  size="icon"
                className="relative h-9 w-9 shrink-0 rounded-full bg-primary transition-transform active:scale-90"
              >
                <Send className="h-4 w-4" />
                <HapticTap />
              </Button>
              </>
            ) : (
              <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0 rounded-full"
                onClick={async () => {
                  try { await recorder.start(); }
                  catch (e: any) { toast.error(micErrorMessage(e)); }
                }}>
                <Mic className="h-5 w-5" />
              </Button>
            )}
          </div>
        )}

        {/* Message-type + internal-note row removed for simplicity. */}
      </div>

      {/* iMessage-style selection action bar — pinned above the composer on mobile/tablet/desktop. */}
      {selectionMode && (
        <div
          className="phone-column fixed inset-x-0 z-40 flex items-center gap-2 border-t border-border bg-background/95 px-3 py-2 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-background/85"
          style={{
            bottom: 0,
            paddingBottom: "calc(max(env(safe-area-inset-bottom), 0.5rem))",
          }}
        >
          <Button type="button" variant="ghost" size="sm" className="h-9" onClick={exitSelection}>
            Cancel
          </Button>
          <div className="flex-1 text-center text-sm font-semibold">
            {selectedIds.size} selected
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-9"
            onClick={() => {
              if (allMineSelected) setSelectedIds(new Set());
              else setSelectedIds(new Set(myIds));
            }}
            disabled={myIds.size === 0}
          >
            {allMineSelected ? "Deselect all" : "Select all"}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="h-9 gap-1"
            disabled={selectedDeletable.length === 0}
            onClick={() => {
              const blocked = selectedIds.size - selectedDeletable.length;
              if (blocked > 0) toast.message(`Skipping ${blocked} message${blocked === 1 ? "" : "s"} you can't delete`);
              setConfirmDelete({
                ids: selectedDeletable,
                label: `Delete ${selectedDeletable.length} message${selectedDeletable.length === 1 ? "" : "s"}${isAdmin ? "" : " for everyone"}?`,
              });
            }}
          >
            <Trash2 className="h-4 w-4" /> Delete ({selectedDeletable.length})
          </Button>
        </div>
      )}

      {/* Mobile/tablet long-press action sheet. */}
      <Sheet open={!!sheetForId} onOpenChange={(o) => { if (!o) { setSheetForId(null); setSheetClip(null); } }}>
        <SheetContent
          side="bottom"
          hideCloseButton
          // Don't hand focus back to the composer on close: that popped the keyboard up.
          // (Reply focuses it on purpose.)
          onCloseAutoFocus={(e) => e.preventDefault()}
          className="rounded-t-2xl pb-[calc(max(env(safe-area-inset-bottom),0.75rem))] pt-5"
        >
          {(() => {
            const m = visibleMessages.find((x) => x.id === sheetForId);
            if (!m) return null;
            const canEdit = m.sender_role === role && !m.deleted_at && (!linkedWork || m.sender_id === actorId) && (m.body?.length ?? 0) > 0;
            const canDelete = canDeleteMessage(m);
            const canReact = !m.deleted_at;
            const canReply = !m.deleted_at && !m.is_internal_note && !m.id.startsWith("optimistic-");
            // Several photos/videos at once: reply to one clip, not the batch.
            const allMedia = m.deleted_at ? [] : mediaAttachments(m);
            const media = canReply ? allMedia : [];
            const clipPick = media.length > 1;
            const held = clipPick && sheetClip != null ? media.findIndex((x) => x.index === sheetClip) : -1;
            const nounOf = (a: MessageAttachment) => (a.type === "video" ? "video" : "photo");
            const pickNoun = media.every((x) => x.att.type === "video")
              ? "video"
              : media.every((x) => x.att.type === "image") ? "photo" : "photo or video";
            return (
              <>
                {(() => {
                  // What was held, so it's obvious which message the actions are for.
                  const heldAt = sheetClip == null ? -1 : allMedia.findIndex((x) => x.index === sheetClip);
                  const shown = heldAt >= 0 ? allMedia[heldAt] : allMedia[0];
                  const thumb = shown
                    ? {
                        type: shown.att.type as "image" | "video",
                        path: shown.att.storage_path || undefined,
                        url: shown.att.storage_path ? undefined : shown.att.url,
                        posterPath: shown.att.type === "video" ? shown.att.thumbnail_storage_path || undefined : undefined,
                      }
                    : null;
                  const kind = (a: MessageAttachment) => (a.type === "video" ? "Video" : "Photo");
                  const mediaLabel = !shown
                    ? null
                    : allMedia.length > 1
                      ? heldAt >= 0
                        ? `${kind(shown.att)} ${heldAt + 1} of ${allMedia.length}`
                        : allMedia.every((x) => x.att.type === "video")
                          ? `${allMedia.length} videos`
                          : allMedia.every((x) => x.att.type === "image")
                            ? `${allMedia.length} photos`
                            : `${allMedia.length} photos & videos`
                      : shown.att.type === "video" && shown.att.duration
                        ? `Video · ${fmtDuration(shown.att.duration)}`
                        : kind(shown.att);
                  const other = m.attachments?.find((a) => a && a.type !== "image" && a.type !== "video");
                  const text = m.deleted_at
                    ? "This message was deleted."
                    : m.body?.trim() || mediaLabel || other?.title || other?.name || "Attachment";
                  const who = m.sender_role === role
                    ? "You"
                    : role === "admin" ? peerName ?? "Client" : "Coach Jared";
                  return (
                    <SheetHeader className="min-h-0 space-y-0 pl-0 text-left">
                      <SheetTitle className="sr-only">Message actions</SheetTitle>
                      <div className="flex items-center gap-3">
                        {thumb && (
                          <ReplyThumb
                            media={thumb}
                            signedUrl={thumb.path ? signedUrlMap[thumb.path] : undefined}
                            posterUrl={thumb.posterPath ? signedUrlMap[thumb.posterPath] : undefined}
                            className="h-14 w-14 rounded-xl"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-muted-foreground">
                            {who} · {fmtTime(m.created_at)}
                          </div>
                          <SheetDescription className="mt-0.5 line-clamp-2 text-sm text-foreground">
                            {text}
                          </SheetDescription>
                          {m.body?.trim() && mediaLabel && (
                            <div className="mt-0.5 text-xs text-muted-foreground">{mediaLabel}</div>
                          )}
                        </div>
                      </div>
                    </SheetHeader>
                  );
                })()}
                {canReact && (
                  <div className="mt-3 flex items-center justify-around rounded-full border border-border bg-secondary/40 px-2 py-2">
                    {REACTION_EMOJIS.map((emoji) => {
                      const minePicked = myReactions.some(
                        (r) => r.message_id === m.id && r.emoji === emoji,
                      );
                      return (
                        <button
                          key={emoji}
                          type="button"
                          className={cn(
                            "rounded-full p-1 text-2xl transition active:scale-90",
                            minePicked && "bg-primary/15 ring-1 ring-primary",
                          )}
                          onClick={() => {
                            void onToggleReaction(m.id, emoji);
                            setSheetForId(null);
                          }}
                        >
                          {emoji}
                        </button>
                      );
                    })}
                  </div>
                )}
                {held >= 0 && (
                  // Held one clip: replying to exactly that one is the first thing on offer.
                  <Button
                    type="button"
                    data-testid="reply-held-clip"
                    className="mt-3 h-12 w-full justify-start rounded-xl text-base font-semibold"
                    onClick={() => startReply(m, media[held].index)}
                  >
                    <Reply className="mr-3 h-5 w-5" /> Reply to {nounOf(media[held].att)} {held + 1}
                    <span className="ml-auto text-sm font-normal opacity-80">of {media.length}</span>
                  </Button>
                )}
                {clipPick && held < 0 && (
                  <div className="mt-3">
                    <div className="mb-1.5 px-1 text-xs font-semibold text-muted-foreground">
                      Reply to one {pickNoun}
                    </div>
                    <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 pt-1">
                      {media.map(({ att, index }, k) => {
                        const thumb = {
                          type: att.type as "image" | "video",
                          path: att.storage_path || undefined,
                          url: att.storage_path ? undefined : att.url,
                          posterPath: att.type === "video" ? att.thumbnail_storage_path || undefined : undefined,
                        };
                        return (
                          <button
                            key={index}
                            type="button"
                            onClick={() => startReply(m, index)}
                            aria-label={`Reply to ${nounOf(att)} ${k + 1} of ${media.length}`}
                            className={cn(
                              "relative shrink-0 rounded-xl transition active:scale-95",
                              k === held && "ring-2 ring-primary ring-offset-2 ring-offset-background",
                            )}
                          >
                            <ReplyThumb
                              media={thumb}
                              signedUrl={thumb.path ? signedUrlMap[thumb.path] : undefined}
                              posterUrl={thumb.posterPath ? signedUrlMap[thumb.posterPath] : undefined}
                              className="h-16 w-16 rounded-xl"
                            />
                            <span className="absolute bottom-1 left-1 rounded-full bg-black/65 px-1.5 text-[10px] font-semibold tabular-nums text-white">
                              {k + 1}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="mt-3 grid gap-1">
                  {canReply && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-12 justify-start text-base"
                      onClick={() => startReply(m)}
                    >
                      <Reply className="mr-3 h-5 w-5" /> {clipPick ? "Reply to whole message" : "Reply"}
                    </Button>
                  )}
                  {(() => {
                    // The one photo / video held, else everything in the message.
                    if (m.deleted_at || m.id.startsWith("optimistic-")) return null;
                    const heldAtt = sheetClip != null ? m.attachments?.[sheetClip] : undefined;
                    const items = saveItemsOf(heldAtt ? [heldAtt] : m.attachments, { at: m.created_at, signed: signedUrlMap });
                    if (!items.length) return null;
                    return (
                      <Button
                        type="button"
                        variant="ghost"
                        data-testid="save-media"
                        className="h-12 justify-start text-base"
                        onPointerDown={() => warmSave(items)}
                        onClick={() => {
                          void saveMedia(items);
                          setSheetForId(null);
                          setSheetClip(null);
                        }}
                      >
                        <ArrowDownToLine className="mr-3 h-5 w-5" /> {saveLabel(items)}
                      </Button>
                    );
                  })()}
                  {canEdit && (
                    <Button
                      type="button" variant="ghost" className="h-12 justify-start text-base"
                      onClick={() => startEdit(m)}
                    >
                      <Pencil className="mr-3 h-5 w-5" /> Edit
                    </Button>
                  )}
                  {!m.deleted_at && (m.body?.length ?? 0) > 0 && (
                    <Button
                      type="button" variant="ghost" className="h-12 justify-start text-base"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(m.body || "");
                          toast.success("Copied to clipboard");
                        } catch {
                          toast.error("Couldn't copy");
                        }
                        setSheetForId(null);
                      }}
                    >
                      <Copy className="mr-3 h-5 w-5" /> Copy Text
                    </Button>
                  )}
                  <Button
                    type="button" variant="ghost" className="h-12 justify-start text-base"
                    onClick={() => {
                      setSheetForId(null);
                      setSelectionMode(true);
                      setSelectedIds(new Set(canDeleteMessage(m) ? [m.id] : []));
                    }}
                  >
                    <CheckSquare className="mr-3 h-5 w-5" /> Select
                  </Button>
                  {canDelete && (
                    <Button
                      type="button" variant="ghost"
                      className="h-12 justify-start text-base text-destructive hover:text-destructive"
                      onClick={() => {
                        setSheetForId(null);
                        setConfirmDelete({ ids: [m.id], label: isAdmin ? "Delete this message?" : "Delete this message for everyone?" });
                      }}
                    >
                      <Trash2 className="mr-3 h-5 w-5" /> {isAdmin ? "Delete" : "Delete for everyone"}
                    </Button>
                  )}
                  {!canEdit && !canDelete && !canReact && (
                    <div className="rounded-md bg-secondary/40 p-3 text-center text-xs text-muted-foreground">
                      No actions available for this message.
                    </div>
                  )}
                  <Button
                    type="button" variant="outline" className="mt-2 h-11"
                    onClick={() => setSheetForId(null)}
                  >
                    Cancel
                  </Button>
                </div>
              </>
            );
          })()}
        </SheetContent>
      </Sheet>


      {/* Single/bulk delete confirmation. */}
      <AlertDialog open={!!confirmDelete} onOpenChange={(o) => { if (!o) setConfirmDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmDelete?.label ?? "Delete?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {isAdmin
                ? "Removed for everyone with no trace — the client won't see a placeholder or timestamp. Only admins can see it under “deleted”."
                // Said at the moment it matters (Privacy Policy section 8, Coaching Agreement 2.3): the words leave the chat, not JF Effect's records.
                : "This can't be undone. You'll both see “This message was deleted”, and a copy is kept in JF Effect's message records."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={async () => {
                const ids = confirmDelete?.ids ?? [];
                setConfirmDelete(null);
                if (isAdmin) {
                  await performAdminDelete(ids);
                  return;
                }
                if (ids.length === 1) {
                  try {
                    await remove(ids[0]);
                    qc.invalidateQueries({ queryKey: threadKey });
                    toast.success("Message deleted");
                  } catch (err: any) {
                    toast.error(err?.message ?? "Failed to delete");
                  }
                  return;
                }
                await performBulkDelete(ids);
              }}
            >
              {isAdmin ? "Delete" : "Delete for everyone"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
    </SignedUrlContext.Provider>
  );
}

export function UnreadBadge({ count }: { count: number }) {
  if (!count) return null;
  return <Badge className="h-5 min-w-5 rounded-full bg-primary px-1.5 text-[10px] font-bold text-primary-foreground">{count > 99 ? "99+" : count}</Badge>;
}

export function PriorityChip({ priority }: { priority?: string | null }) {
  if (!priority || priority === "Normal") return null;
  return <Badge variant="outline" className={priorityTone(priority)}>{priority}</Badge>;
}

export { Card };
