import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Mic } from "lucide-react";
import { toast } from "sonner";
import { ComposerPlusMenu } from "@/components/composer-plus-menu";
import { AttachmentView, prepareChatFiles, uploadChatAttachment, useVoiceRecorder, type SharedAttachment, type RecordedVoiceTake } from "@/components/chat-shared";
import { ChatPhotoShortcut } from "@/components/messages/chat-photo-shortcut";
import { DraftUploadChips, DraftUploadStatus } from "@/components/messages/draft-upload-chips";
import { FailedMessageActions } from "@/components/messages/failed-message-actions";
import { useVideoTrimmer } from "@/components/video-trimmer";
import { VoiceRecordingBar } from "@/components/voice/voice-recorder";
import { useChatOutbox, type OutboxEntry } from "@/hooks/use-chat-outbox";
import { releaseDraft, useDraftUploads, type DraftUpload } from "@/hooks/use-draft-uploads";
import { chatDeliveryError } from "@/lib/chat-delivery";
import { getChatSettings } from "@/lib/chat-settings";
import { feedback } from "@/lib/feedback";
import { uploadLiftFileToStorage } from "@/lib/lift-video-storage-upload";
import { mediaAttachment } from "@/lib/media/attachment";
import { signSupportUpload } from "@/lib/member-support.functions";
import type { SupportMsg } from "@/lib/member-support";

type SupportContent = { id: string; body: string; attachments: SharedAttachment[] };
type StaffTarget = { threadId?: string; clientId?: string };

export function useSupportDelivery(
  userId: string | undefined,
  target: StaffTarget | undefined,
  enabled: boolean,
  send: (content: SupportContent) => Promise<void>,
) {
  const sign = useServerFn(signSupportUpload);
  const drafts = useDraftUploads<SharedAttachment>();
  const outbox = useChatOutbox<SupportMsg>([userId, "support", target?.threadId ?? target?.clientId ?? "me"]);
  const trimmer = useVideoTrimmer();
  const composerSending = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const photosRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const upload = (file: File, onProgress: (pct: number) => void, signal: AbortSignal) => {
    if (!userId) throw new Error("Your session expired. Please sign in again.");
    return uploadChatAttachment("support", file, onProgress, signal, "dm", {
      userId, support: true,
      uploader: async (input) => {
        if (!input.path) throw new Error("Missing attachment path");
        const uploadSignature = await sign({ data: { path: input.path, staff: target } });
        return uploadLiftFileToStorage({ ...input, uploadSignature });
      },
    });
  };
  const queue = (
    body: string,
    ready: SharedAttachment[] = [],
    standaloneFiles?: DraftUpload<SharedAttachment>[],
  ) => {
    if (!enabled || !userId || (!standaloneFiles && composerSending.current)) return Promise.resolve(false);
    if (!standaloneFiles) {
      composerSending.current = true;
      window.requestAnimationFrame(() => { composerSending.current = false; });
    }
    const files = standaloneFiles ?? drafts.take();
    if (!body && !files.length && !ready.length) return Promise.resolve(false);
    const id = crypto.randomUUID();
    return outbox.enqueue({
      id,
      message: {
        id, pending: true, body, created_at: new Date().toISOString(), sender_role: target ? "team" : "member",
        attachments: [...ready, ...files.map((draft) => ({ type: draft.kind, url: draft.previewUrl ?? "", name: draft.name }))],
      },
      uploadIds: files.map((file) => file.id),
      progress: drafts.store,
      dispose: () => window.setTimeout(() => files.forEach(releaseDraft), 5000),
      run: async (atStage) => {
        const attachments = [...ready, ...await Promise.all(files.map((file) => file.retry()))];
        await atStage("send");
        await send({ id, body, attachments });
        feedback("send");
      },
    });
  };
  const pick = async (files: File[]) => {
    if (!enabled) return;
    const allowed = files.filter((file) => {
      if (file.size <= 50 * 1024 * 1024 || file.type.startsWith("video/")) return true;
      toast.error("This attachment is too large. Use a smaller file.");
      return false;
    });
    const prepared = await prepareChatFiles(allowed, "dm", trimmer.request);
    if (prepared.length) drafts.add(prepared, upload, (_draft, error) => toast.error(chatDeliveryError("upload", error)));
  };
  const { data: settings } = useQuery({ queryKey: ["chat-settings"], queryFn: getChatSettings, staleTime: 60_000 });
  const attachVoice = (take: RecordedVoiceTake) => {
    if (take.duration < 0.5) return;
    const ext = take.blob.type.includes("mp4") ? "m4a" : "webm";
    const file = new File([take.blob], `voice-${Date.now()}.${ext}`, { type: take.blob.type });
    drafts.add([file], async (...args) => ({
      ...await upload(...args), type: "audio", duration: take.duration, peaks: take.peaks,
    }), (_draft, error) => toast.error(chatDeliveryError("upload", error)));
  };
  const recorder = useVoiceRecorder({ onAutoStop: attachVoice });
  const quickPhoto = enabled && userId && !recorder.recording && !drafts.drafts.length && (
    <ChatPhotoShortcut
      key={JSON.stringify([userId, target?.threadId, target?.clientId])}
      recipient={target ? undefined : "Support"}
      onSend={(file) => {
        if (file.size > 50 * 1024 * 1024) throw new Error("This attachment is too large. Use a smaller photo.");
        void queue("", [], [drafts.create(file, upload)]);
      }}
    />
  );
  const controls = enabled && (
    <>
      <ComposerPlusMenu role="member" surface="dm" clientIds={[]} canSendGifs={!!target || !!settings?.clientsCanSendGifs}
        onPickCamera={() => cameraRef.current?.click()} onPickPhotos={() => photosRef.current?.click()}
        onPickFiles={() => fileRef.current?.click()}
        onPickGif={async (media) => { await queue("", [mediaAttachment(media)], []); }} />
      {!recorder.recording && <button type="button" aria-label="Record voice message" className="grid h-10 w-8 shrink-0 place-items-center rounded-full"
        onClick={() => { void recorder.start().catch(() => toast.error("Allow microphone access to record a voice message.")); }}>
        <Mic className="h-5 w-5" />
      </button>}
      <input ref={fileRef} type="file" multiple className="hidden" aria-label="Choose attachments"
        onChange={(event) => { void pick(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ""; }} />
      <input ref={photosRef} type="file" accept="image/*,video/*" multiple className="hidden"
        onChange={(event) => { void pick(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ""; }} />
      <input ref={cameraRef} type="file" accept="image/*,video/*" capture="environment" className="hidden"
        onChange={(event) => { void pick(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ""; }} />
    </>
  );
  const tray = enabled && (
    <>
      {trimmer.element}
      {recorder.recording && <VoiceRecordingBar meter={recorder.meter} state={recorder.state}
        onCancel={recorder.cancel} onDone={() => { void recorder.stop().then((take) => { if (take) attachVoice(take); }); }}
        done="stop" doneLabel="Stop recording" />}
      <DraftUploadChips drafts={drafts.drafts} store={drafts.store} onRemove={drafts.cancel} />
    </>
  );
  return { ...outbox, queue, controls, quickPhoto, tray, hasFiles: drafts.drafts.length > 0 };
}

export function SupportAttachments({ message, mine, entry }: { message: SupportMsg; mine: boolean; entry?: OutboxEntry<SupportMsg> }) {
  return (
    <>
      {message.attachments?.map((attachment, index) => (
        <AttachmentView key={index} att={attachment} mine={mine} messageId={message.id} />
      ))}
      {entry?.status === "sending" && entry.progress && <DraftUploadStatus store={entry.progress} ids={entry.uploadIds} />}
    </>
  );
}

export function SupportSendError({ id, delivery }: { id: string; delivery: ReturnType<typeof useSupportDelivery> }) {
  const entry = delivery.entries.find((pending) => pending.id === id);
  if (entry?.status !== "failed") return null;
  return <FailedMessageActions error={entry.error} onRetry={() => delivery.retry(id)} onDiscard={() => delivery.discard(id)} />;
}
