import { linkedChatAttachment } from "@/lib/linked-chat-attachment";
import { uploadLiftFileToStorage } from "@/lib/lift-video-storage-upload";
import { useChatOutbox } from "@/hooks/use-chat-outbox";
import { forgetUnsent, rememberUnsent, takeUnsent, unsentScope } from "@/lib/chat-unsent";
import { chatDeliveryError } from "@/lib/chat-delivery";
import { FailedMessageActions } from "@/components/messages/failed-message-actions";
import { useServerFn } from "@tanstack/react-start";
import { notifyNewGroupMessage } from "@/lib/push/events.functions";
import { changeLinkedDirect, getLinkedDirect, signLinkedDirectUpload } from "@/lib/linked-direct.functions";
import { guardNativeHold } from "@/lib/hold-guard";
import { ErrorState, OfflineState, ThreadSkeleton } from "@/components/loading";
import { queryView } from "@/lib/loading/load-state";
import { flushSync } from "react-dom";
import { MessageEditRow, type MessageEditRowHandle } from "@/components/message-edit-row";
import { CommunityPostChatCard, PostReplyText, postReplyCard } from "@/components/community/post-chat-card";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { adminDeleteMessages } from "@/lib/messages";
import { DeletedMessagesStrip, deletionsQueryKey } from "@/components/messages/deleted-messages-strip";
import { UserAvatar } from "@/components/user-avatar";
import { LiveAvatar } from "@/components/live-indicator";
import { Button } from "@/components/ui/button";
import { AutoGrowTextarea, focusComposerAtEnd } from "@/components/ui/auto-grow-textarea";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator,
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
import {
  type GroupAttachment, type GroupMessage, type GroupReaction,
  listGroupMessages, listGroupReactions, listGroupMembers,
  sendGroupMessage, editGroupMessage, deleteGroupMessageForEveryone,
  toggleGroupReaction, markGroupRead, listGroupMemberProfiles,
  GROUP_REACTION_EMOJIS,
} from "@/lib/group-chats";
import { useGroupPresence } from "@/hooks/use-group-presence";
import { getChatSettings, DEFAULT_REACTION } from "@/lib/chat-settings";
import { markRecent as markSoundRecent } from "@/lib/chat-sounds";
import { isPickedMedia, mediaAttachment } from "@/lib/media/attachment";
import {
  AttachmentView, WaveformBars, useVoiceRecorder, type RecordedVoiceTake,
  attachIcon, fakePeaks, fmtDuration, fmtTime,
  uploadChatAttachment, prepareChatFiles, LINK_RE, renderBodyWithMeet, type SharedAttachment,
} from "@/components/chat-shared";
import { VoiceRecordingBar } from "@/components/voice/voice-recorder";
import { micErrorMessage } from "@/lib/voice/voice-meter";
import { useDraftUploads, releaseDraft, type DraftUpload } from "@/hooks/use-draft-uploads";
import { usePortalUserId, useViewingAsClient } from "@/lib/client-impersonation";
import { usePovSendGuard } from "@/components/pov/pov-send-guard";
import { useResyncOnResume, onRealtimeRejoin } from "@/hooks/use-resync-on-resume";
import { DraftUploadChips, DraftUploadStatus } from "@/components/messages/draft-upload-chips";
import { ChatPhotoShortcut } from "@/components/messages/chat-photo-shortcut";
import { GroupSeenByRow, GroupSeenBySheet } from "@/components/messages/group-seen-by";
import { readStampFor, seenStateFor } from "@/lib/group-read-receipts";
import { MeetQuickAction } from "@/components/meet-quick-action";
import { ComposerPlusMenu } from "@/components/composer-plus-menu";
import { MessengerCheckinRequestCard } from "@/components/messages/messenger-checkin-card";
import {
  Paperclip, Send, X, Image as ImageIcon, Camera, File as FileIcon,
  Mic, Trash2, Play, Pause, Square, Loader2, MoreHorizontal, Pencil, Check,
  CheckCircle2, Circle, CheckSquare, Copy, Eye, ArrowDownToLine, Reply,
} from "lucide-react";
import { SaveMediaButton, useSaveMedia } from "@/components/messages/save-media";
import { saveItemsOf, saveLabel, warmSave } from "@/lib/save-media";
import { toast } from "sonner";
import { feedback } from "@/lib/feedback";
import { doubleTapAdds, useLikePops } from "@/lib/message-like";
import { useUnsavedWarning } from "@/hooks/use-unsaved-warning";
import { listenChannel } from "@/lib/realtime-channel";
import { useVideoTrimmer } from "@/components/video-trimmer";
import type { VideoContext } from "@/lib/video-edit/limits";
import { useFilmCamera } from "@/components/camera/use-film-camera";
import { videoLimit } from "@/lib/video-edit/limits";
import { HapticTap } from "@/components/haptic-tap";

async function uploadGroupFile(
  groupId: string,
  file: File,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
  videoContext: VideoContext = "coach",
): Promise<GroupAttachment> {
  const att = await uploadChatAttachment(`group/${groupId}`, file, onProgress, signal, videoContext);
  return att as GroupAttachment;
}

export function GroupMessageThread({
  groupId, canPost, canManage, groupName, initialDraft, memberPreview = false, staffDirectClientId, linkedStaffId,
  canReact = true, textOnly = false, hidePresence = false, footer, placeholder, oneToOne = false, videoContext = "coach",
}: {
  groupId: string;
  memberPreview?: boolean;
  canPost: boolean;
  canManage: boolean;
  /** Authorized staff recipient in a personal DM; never grants group moderation. */
  staffDirectClientId?: string;
  /** Verified linked account viewing the original staff direct-message history. */
  linkedStaffId?: string;
  groupName: string;
  initialDraft?: string;
  /** Direct chats before they're accepted: a heart would say "seen". */
  canReact?: boolean;
  /** A message request: words only, no photos, files or voice notes. */
  textOnly?: boolean;
  /** Previewing a request: don't show up as "active now" to the sender. */
  hidePresence?: boolean;
  /** Shown in place of the composer when you can't post (e.g. Accept / Delete). */
  footer?: ReactNode;
  placeholder?: string;
  /** Two people: no name over every bubble, it's always them. */
  oneToOne?: boolean;
  /** Video length here: a coach-run group 10 minutes ("coach"), a member 1:1 or crew 5 ("dm"). The database holds it to the same. */
  videoContext?: VideoContext;
}) {
  const { user, role: signedInRole } = useAuth();
  const targetUserId = usePortalUserId();
  const authRole = memberPreview ? "client" : signedInRole;
  // Admins can silently delete any group message (no placeholder for anyone).
  const isAdmin = authRole === "admin" && !linkedStaffId;
  const displayUserId = memberPreview ? targetUserId : linkedStaffId ?? user?.id;
  const qc = useQueryClient();

  // Composer state
  const [body, setBody] = useState(initialDraft ?? "");
  const [replySource, setReplySource] = useState<GroupMessage | null>(null);
  const replyComposer = useRef<HTMLTextAreaElement>(null);
  const [attachments, setAttachments] = useState<GroupAttachment[]>([]);
  // Picked media uploads in the background; Send clears the composer right
  // away and the message posts once its uploads land.
  const uploads = useDraftUploads<GroupAttachment>();
  const trimmer = useVideoTrimmer();
  // the + menu's Video: filmed in the app's own camera, then sent like a picked video (Library inside it)
  const filmCamera = useFilmCamera({
    maxSeconds: videoLimit(videoContext),
    onClip: (f) => void onPickFiles([f]),
    onLibrary: () => photoInputRef.current?.click(),
  });
  // the + menu's Camera: the app's own camera (a tap for a photo, a hold for a video), the shared capture layer's chat defaults
  const chatCamera = useFilmCamera({
    purpose: "chat",
    maxSeconds: videoLimit(videoContext),
    onClip: (f) => void onPickFiles([f]),
    onLibrary: () => photoInputRef.current?.click(),
  });
  const outbox = useChatOutbox<GroupMessage>([user?.id, "group", groupId, linkedStaffId]);
  // Words of a send that never landed come back into the composer (lib/chat-unsent.ts).
  const unsentKey = unsentScope([user?.id, "group", groupId, linkedStaffId]);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  // a take that ended by itself (the 5-minute cap, the app backgrounded, a call) still opens its preview
  const showPreviewRef = useRef<(take: RecordedVoiceTake) => void>(() => {});
  const recorder = useVoiceRecorder({ onAutoStop: (take) => showPreviewRef.current(take) });
  const [preview, setPreview] = useState<{ blob: Blob; url: string; duration: number; peaks: number[] } | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  useUnsavedWarning(
    body.trim().length > 0 || uploads.drafts.length > 0 || outbox.entries.some((entry) => entry.status === "sending"),
    { warnOnUnload: false },
  );

  // Editing / actions
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const editRowRef = useRef<MessageEditRowHandle | null>(null);
  const [actionsForId, setActionsForId] = useState<string | null>(null);
  const [sheetForId, setSheetForId] = useState<string | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<{ ids: string[]; label: string } | null>(null);

  // Long-press + swipe gesture
  const longPressRef = useRef<{ id: string; t: any; x: number; y: number; fired?: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  const likePops = useLikePops();
  const [swipeX, setSwipeX] = useState(0);
  const swipeRef = useRef<{ x: number; y: number; decided: boolean; horizontal: boolean; replyId?: string; dx?: number } | null>(null);

  // Pointer-events safety net (Radix Sheet quirk)
  useEffect(() => {
    if (sheetForId || actionsForId) return;
    const t = window.setTimeout(() => {
      try {
        if (document.body.style.pointerEvents === "none") document.body.style.pointerEvents = "";
        document.body.style.removeProperty("overflow");
        document.body.removeAttribute("data-scroll-locked");
      } catch {}
    }, 350);
    return () => window.clearTimeout(t);
  }, [sheetForId, actionsForId]);

  /* ---------------- Data ---------------- */

  const readLinkedDirect = useServerFn(getLinkedDirect);
  const changeDirect = useServerFn(changeLinkedDirect);
  const signDirectUpload = useServerFn(signLinkedDirectUpload);
  const upload = (file: File, onProgress?: (pct: number) => void, signal?: AbortSignal) => {
    if (!linkedStaffId || !user) return uploadGroupFile(groupId, file, onProgress, signal, videoContext);
    return uploadChatAttachment(`group/${groupId}`, file, onProgress, signal, videoContext, {
      userId: user.id, groupId,
      uploader: async (input) => {
        if (!input.path) throw new Error("Missing attachment path");
        const uploadSignature = await signDirectUpload({ data: { groupId, path: input.path } });
        return uploadLiftFileToStorage({ ...input, uploadSignature });
      },
    }) as Promise<GroupAttachment>;
  };

  const refreshLinked = async () => {
    void qc.invalidateQueries({ queryKey: ["messages-linked-direct", user?.id] });
    await qc.invalidateQueries({ queryKey: ["messages-linked-direct-history", user?.id, groupId] });
  };
  const removeGroupMessage = async (messageId: string) => {
    if (memberPreview) return;
    if (!linkedStaffId) return deleteGroupMessageForEveryone(messageId);
    await changeDirect({ data: { groupId, change: { action: "delete", messageId } } });
    refreshLinked();
  };
  const linkedThreadQ = useQuery({
    queryKey: ["messages-linked-direct-history", user?.id, groupId],
    enabled: !!linkedStaffId,
    queryFn: async () => {
      const snapshot = await readLinkedDirect({ data: { groupId } });
      if (snapshot.thread.group_id !== groupId || snapshot.thread.linkedStaffId !== linkedStaffId) {
        throw new Error("Chat unavailable");
      }
      return snapshot;
    },
    refetchInterval: 45_000,
  });
  const linkedSnapshot = !linkedThreadQ.isError ? linkedThreadQ.data : undefined;
  const groupMessagesQ = useQuery({
    queryKey: ["group-messages", groupId],
    queryFn: () => listGroupMessages(groupId),
    enabled: !linkedStaffId,
    // Cached history shows instantly; re-check because realtime for this
    // group only ran while it was open.
    refetchOnMount: "always",
    refetchInterval: 300_000,
  });
  const rawMessages = linkedStaffId ? linkedSnapshot?.messages : groupMessagesQ.data;
  const messageQuery = linkedStaffId ? linkedThreadQ : groupMessagesQ;
  // A first open waits in the shape of a thread; a failed or offline one says so (never "say hi" over history that didn't load)
  const groupMessagesState = queryView(messageQuery as any).kind;

  const { data: rawReactions = [] } = useQuery({
    queryKey: ["group-reactions", groupId],
    queryFn: () => listGroupReactions(groupId),
    enabled: !linkedStaffId,
    refetchInterval: 45_000,
  });

  const { data: rawMembers = [] } = useQuery({
    queryKey: ["group-members", groupId],
    queryFn: () => listGroupMembers(groupId),
    enabled: !linkedStaffId,
  });

  const { data: rawMemberProfiles = [] } = useQuery({
    queryKey: ["group-member-profiles", groupId],
    queryFn: () => listGroupMemberProfiles(groupId),
    enabled: !linkedStaffId,
    staleTime: 5 * 60_000,
  });
  const messages = Array.isArray(rawMessages) ? rawMessages : [];
  const restoredUnsentFor = useRef<string | null>(null);
  useEffect(() => {
    if (!user?.id || memberPreview || !messageQuery.isSuccess || restoredUnsentFor.current === unsentKey) return;
    restoredUnsentFor.current = unsentKey;
    const ids = new Set(messages.map((m) => m.id));
    const times = messages.map((m) => Date.parse(m.created_at)).filter(Number.isFinite);
    const back = takeUnsent(unsentKey, {
      inThread: (id) => ids.has(id),
      inOutbox: (id) => outbox.entries.some((e) => e.id === id),
      oldestLoaded: times.length ? Math.min(...times) : null,
    });
    if (!back.length) return;
    setBody((b) => [b.trim(), ...back.map((m) => m.text)].filter(Boolean).join("\n"));
    toast(back.length === 1 ? "Your message didn't send. It's back in the box." : "Your messages didn't send. They're back in the box.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, memberPreview, messageQuery.isSuccess, unsentKey]);
  const reactions = linkedStaffId ? linkedSnapshot?.reactions ?? [] : rawReactions;
  // Invitees haven't joined yet: they aren't "not seen" (and their read time is private anyway).
  const members = (linkedStaffId ? linkedSnapshot?.members ?? [] : rawMembers).filter((m: any) => m.status !== "invited");
  const memberProfiles = linkedStaffId && linkedSnapshot ? [{
    user_id: linkedSnapshot.thread.other.user_id, full_name: linkedSnapshot.thread.other.name,
    avatar_url: linkedSnapshot.thread.other.avatar_url, role: "member",
  }] : rawMemberProfiles;

  const { data: chatSettings } = useQuery({
    queryKey: ["chat-settings"],
    queryFn: getChatSettings,
    staleTime: 60_000,
  });
  const defaultReaction = chatSettings?.defaultReaction || DEFAULT_REACTION;
  const canSendGifs = authRole === "admin" ? true : authRole === "coach" ? true : !!chatSettings?.clientsCanSendGifs;
  const canSendSounds = authRole === "admin" ? true : authRole === "coach" ? true : !!chatSettings?.clientsCanSendSounds;

  const myPresenceRole: "admin" | "coach" | "client" | "member" =
    authRole === "admin" ? "admin" : authRole === "coach" ? "coach" : "client";
  // Coach viewing as a client: don't appear as an active group member, and don't mark anything seen.
  const viewingAsClient = useViewingAsClient();
  const directClientId = oneToOne && canPost && !textOnly && !viewingAsClient && (authRole === "admin" || authRole === "coach") ? staffDirectClientId : undefined;
  // Coach "View as client": confirm before anything goes out under the member's name.
  const povGuard = usePovSendGuard();
  const { others: livePeers } = useGroupPresence(viewingAsClient || hidePresence ? null : groupId, myPresenceRole);
  const liveUserIds = useMemo(() => new Set(livePeers.map((p) => p.user_id)), [livePeers]);

  /* ---------------- Realtime ---------------- */

  const resyncGroup = () => {
    if (linkedStaffId) { void linkedThreadQ.refetch(); return; }
    qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
    qc.invalidateQueries({ queryKey: ["group-reactions", groupId] });
    qc.invalidateQueries({ queryKey: ["group-members", groupId] });
  };
  useResyncOnResume(resyncGroup);

  useEffect(() => {
    if (linkedStaffId) return;
    const ch = listenChannel(`group-thread:${groupId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "group_messages", filter: `group_id=eq.${groupId}` }, () => {
        qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
        qc.invalidateQueries({ queryKey: ["group-unread"] });
      })
      // DELETE events can't be filtered by group_id (only the id is sent).
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "group_messages" }, (payload: any) => {
        const id = payload.old?.id;
        const cached = qc.getQueryData<any[]>(["group-messages", groupId]);
        if (id && Array.isArray(cached) && cached.some((m) => m?.id === id)) {
          qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
        }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "group_message_reactions" }, () => {
        qc.invalidateQueries({ queryKey: ["group-reactions", groupId] });
      })
      // Members' last_read_at drives "Seen by": refresh it live as people open the group.
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "chat_group_members", filter: `group_id=eq.${groupId}` }, () => {
        qc.invalidateQueries({ queryKey: ["group-members", groupId] });
      })
      .subscribe(onRealtimeRejoin(() => {
        qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
        qc.invalidateQueries({ queryKey: ["group-reactions", groupId] });
        qc.invalidateQueries({ queryKey: ["group-members", groupId] });
      }));
    return () => { supabase.removeChannel(ch); };
  }, [groupId, qc, linkedStaffId]);

  // Mark read, but only while the thread is actually on screen: other members
  // see this as "Seen", so a group left open in a background tab mustn't count.
  const latestCreatedAt = messages[messages.length - 1]?.created_at ?? null;
  useEffect(() => {
    if (!user || !latestCreatedAt || viewingAsClient) return;
    let cancelled = false;
    const run = () => {
      const marking = linkedStaffId
        ? changeDirect({ data: { groupId, change: { action: "read" } } })
        : markGroupRead(groupId, user.id, readStampFor(latestCreatedAt));
      void marking.then(() => {
        if (cancelled) return;
        qc.invalidateQueries({ queryKey: ["group-unread"] });
        qc.invalidateQueries({ queryKey: ["group-memberships"] });
        qc.invalidateQueries({ queryKey: ["direct-threads"] });
        if (linkedStaffId) refreshLinked();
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
  }, [groupId, user?.id, latestCreatedAt, qc, viewingAsClient, linkedStaffId]);

  // autoscroll: before paint, so the group never flashes at the top and then jumps down.
  useLayoutEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = scrollerRef.current.scrollHeight;
  }, [messages.length]);

  /* ---------------- Derived ---------------- */

  const memberById = useMemo(() => new Map(members.map((mb) => [mb.user_id, mb])), [members]);

  // Resolve which group members map to client records (for Form/Signature/Recipe fan-out).
  const memberUserIds = useMemo(() => members.map((m) => m.user_id).filter(Boolean), [members]);
  const { data: memberClients = [] } = useQuery({
    queryKey: ["group-member-clients", groupId, memberUserIds.slice().sort().join(",")],
    enabled: canManage && memberUserIds.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("id, user_id, archived, status")
        .in("user_id", memberUserIds)
        .eq("archived", false);
      if (error) throw error;
      return (data ?? []).map((r: any) => r.id as string);
    },
    staleTime: 60_000,
  });

  // Check-in requests are created in the existing coaching workflow first.
  // Their interactive card must also land in this exact DM, not a hidden
  // coach chat. The source message ID makes delivery retries idempotent.
  const deliverDirectRequest = async (att: GroupAttachment, noteBody: string) => {
    if (!user || !directClientId) throw new Error("Client messaging access unavailable.");
    if (att.source_message_id) {
      const { data: existing, error } = await (supabase.from("group_messages") as any)
        .select("id").eq("group_id", groupId).eq("sender_id", user.id)
        .contains("attachments", JSON.stringify([{ source_message_id: att.source_message_id }])).limit(1);
      if (error) throw error;
      if (existing?.length) {
        await qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
        return;
      }
    }
    await sendGroupMessage({ groupId, senderId: user.id, senderRole: "admin", body: noteBody, attachments: [att] });
    void qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
    void qc.invalidateQueries({ queryKey: ["direct-threads"] });
  };

  const profileById = useMemo(() => {
    const m = new Map<string, { full_name: string | null; avatar_url: string | null; role: string }>();
    for (const p of memberProfiles) m.set(p.user_id, { full_name: p.full_name, avatar_url: p.avatar_url, role: p.role });
    return m;
  }, [memberProfiles]);

  const reactionsByMsg = useMemo(() => {
    const m = new Map<string, GroupReaction[]>();
    for (const r of reactions) {
      const arr = m.get(r.message_id) ?? [];
      arr.push(r);
      m.set(r.message_id, arr);
    }
    return m;
  }, [reactions]);

  const myReactions = useMemo(
    () => reactions.filter((r) => r.user_id === displayUserId),
    [reactions, displayUserId],
  );

  // First-incoming-unread divider
  const initialUnreadFirstIdRef = useRef<string | null>(null);
  const initialUnreadCapturedRef = useRef(false);
  useEffect(() => {
    if (initialUnreadCapturedRef.current) return;
    if (!messages.length || !displayUserId) return;
    initialUnreadCapturedRef.current = true;
    const myMembership = members.find((mb) => mb.user_id === displayUserId);
    const lastRead = myMembership?.last_read_at ? new Date(myMembership.last_read_at).getTime() : 0;
    const first = messages.find((m) =>
      m.sender_id !== displayUserId &&
      !m.deleted_at &&
      new Date(m.created_at).getTime() > lastRead,
    );
    initialUnreadFirstIdRef.current = first?.id ?? null;
  }, [messages, members, displayUserId]);
  useEffect(() => {
    initialUnreadCapturedRef.current = false;
    initialUnreadFirstIdRef.current = null;
  }, [groupId]);

  const lastOwnMessageId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].sender_id === displayUserId && !messages[i].deleted_at) return messages[i].id;
    }
    return null;
  }, [messages, displayUserId]);

  // "Seen by" shows under the newest message, and under my newest one when
  // others have posted since (so a coach can still see who read their post).
  const latestMessageId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (!messages[i].deleted_at) return messages[i].id;
    }
    return null;
  }, [messages]);
  const [seenForId, setSeenForId] = useState<string | null>(null);
  const saveMedia = useSaveMedia();
  const seenForMessage = seenForId ? messages.find((x) => x.id === seenForId) ?? null : null;

  /* ---------------- Reactions (optimistic) ---------------- */

  const onToggleReaction = (messageId: string, emoji: string) => {
    if (memberPreview || !user || !canReact) return;
    if (linkedStaffId) {
      const same = reactions.some((reaction) => reaction.user_id === linkedStaffId && reaction.message_id === messageId && reaction.emoji === emoji);
      void changeDirect({ data: { groupId, change: { action: "react", messageId, emoji: same ? null : emoji } } })
        .then(refreshLinked, () => toast.error("Reaction could not be saved"));
      return;
    }
    const key = ["group-reactions", groupId] as const;
    const prev = qc.getQueryData<GroupReaction[]>(key) ?? reactions;
    const mineOnMsg = prev.filter((r) => r.user_id === displayUserId && r.message_id === messageId);
    const samePicked = mineOnMsg.find((r) => r.emoji === emoji);

    let next: GroupReaction[];
    if (samePicked) {
      next = prev.filter((r) => r.id !== samePicked.id);
    } else {
      const mineIds = new Set(mineOnMsg.map((r) => r.id));
      next = prev.filter((r) => !mineIds.has(r.id));
      next.push({
        id: `optimistic-${messageId}-${user.id}-${Date.now()}`,
        message_id: messageId,
        user_id: user.id,
        emoji,
        created_at: new Date().toISOString(),
      });
    }
    qc.setQueryData(key, next);

    void (async () => {
      try {
        await toggleGroupReaction(messageId, user.id, emoji, mineOnMsg);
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
    if (memberPreview || !user || !canReact || !likePops.pop(messageId)) return;
    feedback("like");
    const mine = (qc.getQueryData<GroupReaction[]>(["group-reactions", groupId]) ?? reactions).filter(
      (r) => r.user_id === displayUserId && r.message_id === messageId,
    );
    if (doubleTapAdds(mine, defaultReaction)) onToggleReaction(messageId, defaultReaction);
  };

  /* ---------------- Long-press + swipe + selection ---------------- */

  // Edit in place, iMessage style (same editor as the coach chat). Closing the
  // sheet synchronously first lets the editor take focus inside this tap.
  const startEdit = (message: GroupMessage) => {
    if (memberPreview) return;
    flushSync(() => {
      setSheetForId(null);
      setActionsForId(null);
      setEditingId(message.id);
      setEditingBody(message.body ?? "");
    });
    editRowRef.current?.focus();
  };
  const cancelEdit = () => { setEditingId(null); setEditSaving(false); };
  const saveEdit = async (message: GroupMessage) => {
    if (memberPreview) return;
    const next = editingBody.trim();
    if (!next || next === (message.body ?? "").trim()) { cancelEdit(); return; }
    setEditSaving(true);
    try {
      if (linkedStaffId) {
        await changeDirect({ data: { groupId, change: { action: "edit", messageId: message.id, body: next } } });
        refreshLinked();
      } else await editGroupMessage(message.id, next);
      qc.setQueriesData<GroupMessage[]>({ queryKey: ["group-messages", groupId] }, (prev) =>
        Array.isArray(prev) ? prev.map((x) => (x.id === message.id ? { ...x, body: next, edited_at: new Date().toISOString() } : x)) : prev);
      cancelEdit();
      qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
    } catch (err: any) {
      setEditSaving(false);
      toast.error(err?.message ?? "Couldn't save the edit");
    }
  };

  const startReply = (m: GroupMessage) => {
    if (!canPost || textOnly || m.deleted_at || m.id.startsWith("optimistic-")) return;
    flushSync(() => { setSheetForId(null); setActionsForId(null); setReplySource(m); });
    focusComposerAtEnd(replyComposer.current);
  };
  const startLongPress = (id: string, x: number, y: number) => {
    if (longPressRef.current?.t) clearTimeout(longPressRef.current.t);
    const t = setTimeout(() => {
      if (longPressRef.current) longPressRef.current.fired = true;
      suppressClickRef.current = true;
      feedback("press");
      if (selectionMode) toggleSelected(id);
      else setSheetForId(id);
    }, 450);
    longPressRef.current = { id, t, x, y };
  };
  const cancelLongPress = () => {
    if (longPressRef.current?.t) clearTimeout(longPressRef.current.t);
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

  const onSwipeTouchStart = (e: React.TouchEvent) => {
    if (!(e.currentTarget as Node).contains(e.target as Node) || e.touches.length !== 1) return;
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
      if (longPressRef.current?.fired) { swipeRef.current = null; return; }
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
    const gesture = swipeRef.current; swipeRef.current = null; setSwipeX(0);
    if (gesture?.horizontal && gesture.replyId && (gesture.dx ?? 0) > 48) {
      const source = messages.find((m) => m.id === gesture.replyId);
      if (source) startReply(source);
    }
  };

  const myIds = useMemo(
    () => new Set(messages.filter((m) => m.sender_id === displayUserId && !m.deleted_at).map((m) => m.id)),
    [messages, displayUserId],
  );
  const deletableIds = useMemo(
    () => new Set(messages
      .filter((m) => isAdmin || ((m.sender_id === displayUserId || canManage) && !m.deleted_at))
      .map((m) => m.id)),
    [messages, displayUserId, canManage, isAdmin],
  );
  const selectedDeletable = useMemo(
    () => Array.from(selectedIds).filter((id) => deletableIds.has(id)),
    [selectedIds, deletableIds],
  );
  const allMineSelected = myIds.size > 0 && Array.from(myIds).every((id) => selectedIds.has(id));

  const performAdminDelete = async (ids: string[]) => {
    try {
      await adminDeleteMessages(ids, "group");
      qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
      qc.invalidateQueries({ queryKey: deletionsQueryKey({ groupId }) });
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
      try { await removeGroupMessage(id); } catch { failed++; }
    }
    qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
    if (failed) toast.error(`${failed} message${failed === 1 ? "" : "s"} could not be deleted`);
    else toast.success(`${ids.length} message${ids.length === 1 ? "" : "s"} deleted`);
    exitSelection();
  };

  /* ---------------- Composer actions ---------------- */

  const onPickFiles = async (files: FileList | File[] | null) => {
    if (!files || !files.length) return;
    const ok = Array.from(files).filter((f) => {
      // Videos are trimmed and shrunk on the phone before upload, so only other files are capped.
      if (f.size > 50 * 1024 * 1024 && !f.type.startsWith("video/")) { toast.error(`${f.name} is over 50MB`); return false; }
      return true;
    });
    // a video longer than this chat allows opens the trimmer first
    const list = await prepareChatFiles(ok, videoContext, trimmer.request);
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

  const queueSend = (text: string, ready: GroupAttachment[], drafts: DraftUpload<GroupAttachment>[], source?: GroupMessage | null) => {
    if (!user || memberPreview) return Promise.resolve(false);
    const id = crypto.randomUUID();
    const senderRole = canManage ? "admin" : "member";
    const reference: GroupAttachment[] = source && !source.deleted_at
      ? [{ type: "link", kind: "message_reply", url: "", source_message_id: source.id }] : [];
    const message: GroupMessage = {
      id, group_id: groupId, sender_id: displayUserId ?? user.id, sender_role: senderRole,
      body: text, attachments: [...ready, ...drafts.map((draft) => ({
        type: draft.kind, name: draft.name, url: draft.previewUrl ?? "", size: draft.file.size,
      }))], created_at: new Date().toISOString(), edited_at: null, deleted_at: null,
    };
    if (text) rememberUnsent(unsentKey, id, text);
    return outbox.enqueue({
      id, message, uploadIds: drafts.map((draft) => draft.id), progress: uploads.store,
      dispose: () => window.setTimeout(() => drafts.forEach(releaseDraft), 5000),
      run: async (atStage) => {
        const uploaded = await Promise.all(drafts.map((draft) => draft.retry()));
        await atStage("send");
        if (linkedStaffId) {
          const messageId = await changeDirect({ data: { groupId, change: {
            action: "send", id, body: text, replyTo: source?.id, attachments: [...ready, ...uploaded].map((attachment) => linkedChatAttachment.parse(attachment)),
          } } });
          if (messageId) void notifyNewGroupMessage({ data: { messageId } }).catch(() => {});
          await refreshLinked();
        } else {
          const sent = await sendGroupMessage({
            id, groupId, senderId: user.id, senderRole, body: text, attachments: [...reference, ...ready, ...uploaded],
          });
          qc.setQueryData<GroupMessage[]>(["group-messages", groupId], (prev) => {
            const list = prev ?? [];
            return list.some((row) => row.id === sent.id) ? list : [...list, sent];
          });
          void qc.invalidateQueries({ queryKey: ["chat-groups"] });
        }
        forgetUnsent(id);
        feedback("send");
      },
    });
  };

  const composerSending = useRef(false);
  const confirmSend = async (summary: string) => {
    if (composerSending.current) return false;
    composerSending.current = true;
    const allowed = await povGuard.confirm(summary).catch(() => false);
    if (!allowed) composerSending.current = false;
    return allowed;
  };
  const releaseComposer = () => {
    window.requestAnimationFrame(() => { composerSending.current = false; });
  };

  const canSendQuickPhoto = !!user && canPost && !textOnly && !memberPreview;
  const emptyComposer = !body.trim() && !replySource && !attachments.length && !uploads.drafts.length;
  const sendQuickPhoto = async (file: File) => {
    if (!canSendQuickPhoto) return false;
    if (file.size > 50 * 1024 * 1024) throw new Error("Choose a photo under 50 MB.");
    if (!(await confirmSend("Photo"))) return false;
    try {
      const photo = uploads.create(file, upload);
      void queueSend("", [], [photo]);
      return true;
    } finally {
      releaseComposer();
    }
  };

  const sendPreview = async () => {
    if (!preview || !user || !(await confirmSend("Voice message"))) return;
    const take = preview;
    const ext = take.blob.type.includes("mp4") ? "m4a" : "webm";
    const file = new File([take.blob], `voice-${Date.now()}.${ext}`, { type: take.blob.type });
    const draft = uploads.create(file, async (file, onProgress, signal) => ({
      ...await upload(file, onProgress, signal), type: "audio", duration: take.duration, peaks: take.peaks,
    }));
    discardPreview();
    releaseComposer();
    await queueSend("", [], [draft]);
  };

  const doSend = async () => {
    if (memberPreview || !user || !canPost) return;
    const text = body.trim();
    if (!text && attachments.length === 0 && uploads.drafts.length === 0) return;
    const mediaCount = attachments.length + uploads.drafts.length;
    if (!(await confirmSend(text || `${mediaCount} attachment${mediaCount === 1 ? "" : "s"}`))) return;
    const ready = [...attachments];
    const source = replySource && !replySource.deleted_at ? replySource : null;
    const drafts = uploads.take();
    if (!textOnly) {
      for (const url of (text.match(LINK_RE) ?? []).slice(0, 3)) {
        if (!ready.some((a) => a.url === url)) ready.push({ type: "link", url });
      }
    }
    setBody("");
    setReplySource(null);
    setAttachments([]);
    releaseComposer();
    await queueSend(text, ready, drafts, source);
  };

  /* ---------------- Render ---------------- */

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      {povGuard.dialog}
      {/* Messages */}
      <div
        ref={scrollerRef}
        className="flex-1 min-h-0 space-y-3 overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] px-3 py-4 sm:px-6"
        data-editing-thread={editingId ? "" : undefined}
        onClick={() => { if (editingId && !editSaving) cancelEdit(); }}
        onTouchStart={onSwipeTouchStart}
        onTouchMove={onSwipeTouchMove}
        onTouchEnd={onSwipeTouchEnd}
        onTouchCancel={() => { swipeRef.current = null; setSwipeX(0); }}
      >
        {messages.length === 0 && groupMessagesState === "loading" ? (
          <ThreadSkeleton className="h-full justify-end" />
        ) : messages.length === 0 && (groupMessagesState === "error" || groupMessagesState === "offline") ? (
          <div className="grid h-full place-items-center px-4">
            {groupMessagesState === "offline" ? (
              <OfflineState what="this chat" />
            ) : (
              <ErrorState error={messageQuery.error} what="this chat" onRetry={() => messageQuery.refetch()} retrying={messageQuery.isFetching} />
            )}
          </div>
        ) : messages.length === 0 ? (
          <div className="grid h-full place-items-center text-sm text-muted-foreground">
            No messages yet — say hi 👋
          </div>
        ) : messages.map((m) => {
          const mine = m.sender_id === displayUserId;
          const isDeleted = !!m.deleted_at;
          const isEditing = editingId === m.id;
          // A reply to a story/post: its cover leads and the words sit under it (Instagram style).
          const replyCard = !m.deleted_at ? postReplyCard(m.attachments) : null;
          // a GIF / sticker on its own sits on the thread, not in a coloured bubble (like Instagram)
          const pickedOnly = !m.deleted_at && !replyCard && !(m.body ?? "").trim()
            && (m.attachments ?? []).length > 0 && (m.attachments ?? []).every((a: any) => isPickedMedia(a));
          const isSelected = selectedIds.has(m.id);
          const canModify = mine && !isDeleted;
          const mem = m.sender_id ? memberById.get(m.sender_id) : undefined;
          const profile = m.sender_id ? profileById.get(m.sender_id) : undefined;
          const isManagerSender =
            mem?.role === "admin" || m.sender_role === "admin" || m.sender_role === "coach";
          const otherName = mine ? null : (profile?.full_name ?? (isManagerSender ? "Coach" : "Member"));
          const otherAvatar = mine ? null : (profile?.avatar_url ?? null);
          const isLive = m.sender_id ? liveUserIds.has(m.sender_id) : false;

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
              <div
                id={`group-message-${m.id}`}
                className={cn(
                  "relative flex w-full min-w-0 items-end gap-2 will-change-transform",
                  mine ? "justify-end" : "justify-start",
                  selectionMode && "cursor-pointer",
                  (() => {
                    const hasR = (reactionsByMsg.get(m.id)?.length ?? 0) > 0;
                    if (hasR) return "pb-3";
                    return "";
                  })(),
                )}
                style={{
                  transform: swipeX !== 0 ? `translate3d(${swipeX}px,0,0)` : undefined,
                  transition: swipeX === 0 ? "transform 220ms cubic-bezier(.2,.8,.2,1)" : "none",
                }}
                onClick={() => { if (selectionMode && canModify) toggleSelected(m.id); }}
              >
                {/* swipe-revealed timestamp */}
                <div
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 -translate-y-1/2 text-[10px] tabular-nums text-muted-foreground"
                  style={{
                    right: -64, width: 56,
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
                  <div className="relative shrink-0 mb-1">
                    {/* here now: the app's one live look, the turning ring */}
                    <LiveAvatar live={isLive} size={28} tag={false}>
                      <UserAvatar
                        src={otherAvatar}
                        name={otherName}
                        size={28}
                        tone="neutral"
                      />
                    </LiveAvatar>
                  </div>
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
                    label={(m.attachments?.length ?? 0) > 0 ? "Caption" : undefined}
                  />
                )}
                <div
                  className={cn(
                    "group relative select-none touch-pan-y",
                    isEditing && "hidden",
                    "min-w-0 max-w-[80%] break-words rounded-2xl text-sm transition-shadow [overflow-wrap:anywhere]",
                    replyCard || pickedOnly
                      ? "text-foreground"
                      : mine
                      ? "bg-primary text-primary-foreground rounded-br-md px-3 py-2 shadow-sm"
                      : "bg-secondary text-foreground rounded-bl-md px-3 py-2 shadow-sm",
                    isDeleted && "italic opacity-70",
                    selectionMode && isSelected && "ring-2 ring-primary ring-offset-2 ring-offset-background",
                  )}
                  style={{
                    WebkitUserSelect: "none",
                    WebkitTouchCallout: "none",
                    WebkitTapHighlightColor: "transparent",
                  }}
                  data-swipe-reply={canPost && !textOnly && !selectionMode && !isDeleted && !isEditing ? m.id : undefined}
                  onContextMenu={(e) => {
                    if (isDeleted || isEditing || !(e.currentTarget as Node).contains(e.target as Node) || (e.target as HTMLElement).closest("textarea,input,select,audio,video[controls]")) return;
                    e.preventDefault();
                    if (longPressRef.current?.fired || sheetForId === m.id) return;
                    cancelLongPress(); suppressClickRef.current = true;
                    if (selectionMode) toggleSelected(m.id); else setSheetForId(m.id);
                  }}
                  onPointerDown={(e) => {
                    if (!(e.currentTarget as Node).contains(e.target as Node)) return;
                    suppressClickRef.current = false;
                    if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0) || isEditing || (isDeleted && !isAdmin)) return;
                    if ((e.target as HTMLElement).closest("textarea,input,select,audio,video[controls],[data-swipe-ignore]")) return;
                    if (e.pointerType !== "mouse") guardNativeHold();
                    startLongPress(m.id, e.clientX, e.clientY);
                  }}
                  onPointerMove={onPointerMoveDuringHold}
                  onPointerUp={cancelLongPress}
                  onPointerCancel={cancelLongPress}
                  onPointerLeave={(e) => { if (e.pointerType === "mouse") cancelLongPress(); }}
                  onTouchEnd={(e) => {
                    if (isDeleted || isEditing || selectionMode) return;
                    const lp = longPressRef.current;
                    if (lp || suppressClickRef.current || swipeRef.current?.horizontal) return;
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
                    if (isDeleted || isEditing || selectionMode) return;
                    if ((e.target as HTMLElement).closest("a,button,textarea,input,audio,video,img")) return;
                    try {
                      const sel = window.getSelection();
                      if (sel && !sel.isCollapsed) return;
                    } catch {}
                    onDoubleTapLike(m.id);
                  }}
                  onClickCapture={(e) => {
                    if (suppressClickRef.current && (e.currentTarget as Node).contains(e.target as Node)) {
                      suppressClickRef.current = false;
                      e.stopPropagation();
                      e.preventDefault();
                    }
                  }}
                >
                  {/* Sender label (incoming only) */}
                  {!mine && !isDeleted && !oneToOne && (
                    <div className={cn(
                      "mb-0.5 flex items-center gap-1 text-[10px] font-semibold",
                      "text-muted-foreground",
                    )}>
                      <span className="truncate">{otherName}</span>
                      {isManagerSender && (
                        <span className="rounded bg-primary/15 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-primary">
                          Coach
                        </span>
                      )}
                    </div>
                  )}

                  {!isDeleted && m.attachments?.some((a) => a.kind === "message_reply") && (() => {
                    const id = m.attachments.find((a) => a.kind === "message_reply")?.source_message_id;
                    const source = messages.find((item) => item.id === id && !item.deleted_at);
                    return <button type="button" data-no-doubletap className="mb-2 block w-full rounded-lg border-l-2 border-current/40 bg-background/10 px-2 py-1 text-left text-xs" onClick={() => { if (source) document.getElementById(`group-message-${source.id}`)?.scrollIntoView({ block: "center" }); }}>
                      <span className="block font-semibold opacity-80">Reply</span><span className="line-clamp-2">{source ? source.body || "Attachment" : "Original message unavailable"}</span>
                    </button>;
                  })()}
                  {isDeleted ? (
                    <div className="flex items-center gap-1.5 whitespace-pre-wrap break-words">
                      <Trash2 className="h-3 w-3 opacity-70" />
                      <span>This message was deleted</span>
                    </div>
                  ) : replyCard ? (
                    <>
                      <CommunityPostChatCard att={replyCard} mine={mine} staff={authRole === "admin" || authRole === "coach"} />
                      {m.body?.trim() && <PostReplyText body={m.body} mine={mine}>{renderBodyWithMeet(m.body, mine)}</PostReplyText>}
                    </>
                  ) : (
                    m.body && renderBodyWithMeet(m.body, mine)
                  )}

                  {!isDeleted && !isEditing && m.attachments?.some((a) => a !== replyCard && a.kind !== "message_reply") && (
                    <div className="mt-2 min-w-0 max-w-full space-y-2 [&>*]:max-w-full">
                      {m.attachments.map((a, i) => (
                        a === replyCard || a.kind === "message_reply" ? null : a.kind === "checkin_request" && a.checkin_submission_id && a.checkin_task_type && a.client_id ? (
                          <MessengerCheckinRequestCard key={i} submissionId={a.checkin_submission_id} taskType={a.checkin_task_type}
                            clientId={a.client_id} role={authRole === "admin" || authRole === "coach" ? "admin" : "client"} />
                        ) : <AttachmentView key={i} att={a as SharedAttachment} mine={mine} messageId={m.id} />
                      ))}
                    </div>
                  )}

                  <div className={cn(
                    "mt-1 flex items-center gap-2 text-[10px]",
                    replyCard || pickedOnly ? cn("px-1 text-muted-foreground", mine && "justify-end") : mine ? "text-primary-foreground/70" : "text-muted-foreground",
                  )}>
                    <span>{fmtTime(m.created_at)}</span>
                    {m.edited_at && !isDeleted && <span>· edited</span>}
                  </div>

                  {/* Reaction chips */}
                  {!isDeleted && (() => {
                    const list = reactionsByMsg.get(m.id) ?? [];
                    if (list.length === 0) return null;
                    const groups = new Map<string, GroupReaction[]>();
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
                          const minePicked = rs.some((r) => r.user_id === displayUserId);
                          // just double-tapped: the heart springs in (again on every double-tap)
                          const popN = likePops.pops[m.id];
                          const popping = !!popN && minePicked && emoji === defaultReaction;
                          return (
                            <button
                              key={popping ? `${emoji}:${popN}` : emoji}
                              type="button"
                              aria-pressed={minePicked}
                              disabled={!canReact}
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

                  {/* Desktop hover quick-react / actions */}
                  {!isDeleted && !isEditing && !selectionMode && (
                    <div className={cn(
                      "absolute -top-2 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100",
                      mine ? "right-1" : "left-1",
                      actionsForId === m.id && "opacity-100",
                    )}>
                      <DropdownMenu open={actionsForId === m.id} onOpenChange={(o) => setActionsForId(o ? m.id : null)}>
                        <DropdownMenuTrigger asChild>
                          <Button type="button" size="icon" variant="secondary"
                            className="h-8 w-8 rounded-full border border-border shadow-sm">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align={mine ? "end" : "start"} className="w-44">
                          {canReact && (<>
                          <div className="flex items-center justify-around px-1 py-1.5">
                            {GROUP_REACTION_EMOJIS.map((emoji) => (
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
                          </>)}
                          <DropdownMenuItem onClick={() => { setActionsForId(null); setSeenForId(m.id); }}>
                            <Eye className="mr-2 h-4 w-4" /> Seen by
                          </DropdownMenuItem>
                          {canModify && (m.body?.length ?? 0) > 0 && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onClick={() => startEdit(m)}
                              >
                                <Pencil className="mr-2 h-4 w-4" /> Edit
                              </DropdownMenuItem>
                            </>
                          )}
                          {deletableIds.has(m.id) && (
                            <>
                              {!(mine && (m.body?.length ?? 0) > 0) && <DropdownMenuSeparator />}
                              <DropdownMenuItem
                                onClick={() => { setActionsForId(null); setSelectionMode(true); setSelectedIds(new Set([m.id])); }}
                              >
                                <CheckSquare className="mr-2 h-4 w-4" /> Select
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                className="text-destructive focus:text-destructive"
                                onClick={() => {
                                  setActionsForId(null);
                                  setConfirmDelete({ ids: [m.id], label: isAdmin ? "Delete this message?" : "Delete this message for everyone?" });
                                }}
                              >
                                <Trash2 className="mr-2 h-4 w-4" /> {isAdmin ? "Delete" : "Delete for everyone"}
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  )}
                </div>
                {/* iOS Messages' save button beside a photo / video someone sent */}
                {!mine && !isDeleted && !isEditing && !selectionMode && (
                  <SaveMediaButton items={saveItemsOf(m.attachments, { at: m.created_at })} />
                )}
              </div>
              {!selectionMode && !isDeleted && (m.id === latestMessageId || m.id === lastOwnMessageId) && (
                <GroupSeenByRow
                  state={seenStateFor(m, members, displayUserId)}
                  profileById={profileById}
                  align={mine ? "end" : "start"}
                  onOpen={() => setSeenForId(m.id)}
                />
              )}
            </Fragment>
          );
        })}
        {(!linkedStaffId || linkedSnapshot) && outbox.entries
          .filter((entry) => !messages.some((message) => message.id === entry.id))
          .map((entry) => (
            <div key={entry.id} className="flex justify-end">
              <div className="max-w-[85%]">
                <div className="space-y-1 whitespace-pre-wrap break-words rounded-2xl bg-primary px-3 py-2 text-sm text-primary-foreground">
                  {entry.message.body && <div>{entry.message.body}</div>}
                  {entry.message.attachments.map((attachment, index) => (
                    <AttachmentView key={index} att={attachment as SharedAttachment} mine />
                  ))}
                  {entry.status === "sending" && entry.progress && (
                    <DraftUploadStatus store={entry.progress} ids={entry.uploadIds} />
                  )}
                </div>
                {entry.status === "failed" ? (
                  <FailedMessageActions error={entry.error} onRetry={() => outbox.retry(entry.id)} onDiscard={() => { forgetUnsent(entry.id); outbox.discard(entry.id); }} />
                ) : <p className="mt-0.5 text-right text-[10px] text-muted-foreground">Sending…</p>}
              </div>
            </div>
          ))}
      </div>

      {(isAdmin || authRole === "coach") && <DeletedMessagesStrip groupId={groupId} />}

      {/* Composer */}
      {!canPost && footer ? footer : canPost ? (
        <div inert={memberPreview} aria-label={memberPreview ? "Member composer preview" : undefined}
          className={cn(
            "space-y-2 border-t border-border bg-background/95 px-3 pt-2 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:px-6 sm:pt-3 pb-[max(env(safe-area-inset-bottom),0.5rem)] transition-opacity duration-200",
            editingId && "pointer-events-none opacity-30",
          )}
        >
          {replySource && <div className="flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs"><Reply className="h-4 w-4 shrink-0 text-primary" /><span className="min-w-0 flex-1 truncate">{replySource.body || "Attachment"}</span><Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Cancel reply" onClick={() => setReplySource(null)}><X className="h-4 w-4" /></Button></div>}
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
                  if (a.paused) { a.play(); setPreviewPlaying(true); } else { a.pause(); setPreviewPlaying(false); }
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
              {!textOnly && <ComposerPlusMenu
                role={canManage || directClientId ? "admin" : "member"}
                surface={directClientId ? "dm" : "group"}
                clientIds={directClientId ? [directClientId] : memberClients}
                defaultClientId={directClientId}
                clientName={directClientId ? groupName.trim().split(/\s+/)[0] : null}
                onCheckinCreated={directClientId ? deliverDirectRequest : undefined}
                onInsertText={directClientId ? (text) => setBody((b) => (b ? `${b.replace(/\s+$/, "")} ${text}` : text)) : undefined}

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
                onAttach={directClientId ? (att, noteBody) => deliverDirectRequest(att as unknown as GroupAttachment, noteBody) : canManage ? async (att, noteBody) => {
                  if (!user) return;
                  try {
                    await sendGroupMessage({
                      groupId,
                      senderId: user.id,
                      senderRole: "admin",
                      body: noteBody,
                      attachments: [att as unknown as GroupAttachment],
                    });
                    qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
                  } catch (e: any) {
                    toast.error(e?.message ?? "Failed to send");
                  }
                } : undefined}
                onPickGif={async (media) => {
                  if (!user || !(await povGuard.confirm(media.kind === "sticker" ? `Sticker: ${media.title}` : `GIF: ${media.title}`))) return;
                  const source = replySource;
                  setReplySource(null);
                  await queueSend("", [mediaAttachment(media)], [], source);
                }}
                onPickSound={!canSendSounds ? undefined : async (sound) => {
                  if (!user || !(await povGuard.confirm(`Sound: ${sound.title}`))) return;
                  const sent = await queueSend("", [{
                    type: "audio", kind: "sound", url: sound.media_url, name: sound.title, mime: sound.mime,
                    duration: sound.duration_ms ? sound.duration_ms / 1000 : undefined,
                  }], []);
                  if (sent) void markSoundRecent(user.id, sound.id).catch(() => {});
                }}
              />}

              {canManage && (
                <MeetQuickAction
                                    onInsert={(text) =>
                    setBody((b) => (b ? `${b.replace(/\s+$/, "")} ${text}` : text))
                  }
                />
              )}

              <AutoGrowTextarea
                ref={replyComposer}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                onHeightChange={() => {
                  const el = scrollerRef.current;
                  if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
                }}
                placeholder={placeholder ?? `Message ${groupName}…`}
                enterKeyHint="enter"
                className="min-h-10 min-w-0 max-h-40 flex-1 resize-none rounded-[20px] border-input bg-background px-4 py-[9px] text-base leading-5 sm:text-sm sm:leading-5"
                onFocus={() => {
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
                    e.preventDefault();
                    void doSend();
                  }
                }}
              />

              {canSendQuickPhoto && emptyComposer && (
                <ChatPhotoShortcut
                  key={`${user.id}:${linkedStaffId ?? ""}:${groupId}`}
                  recipient={groupName}
                  onSend={sendQuickPhoto}
                />
              )}
              {body.trim() || attachments.length > 0 || uploads.drafts.length > 0 ? (
                <Button
                  type="button"
                  onClick={doSend}
                  size="icon"
                  className="relative h-10 w-10 shrink-0 rounded-full bg-primary transition-transform active:scale-90"
                >
                  <Send className="h-4 w-4" />
                  <HapticTap />
                </Button>
              ) : textOnly ? (
                <Button type="button" size="icon" disabled className="h-10 w-10 shrink-0 rounded-full bg-primary" aria-label="Send">
                  <Send className="h-4 w-4" />
                </Button>
              ) : (
                <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0 rounded-full"
                  onClick={async () => {
                    try { await recorder.start(); }
                    catch (e: any) { toast.error(micErrorMessage(e)); }
                  }}>
                  <Mic className="h-5 w-5" />
                </Button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="border-t border-border bg-secondary/30 px-4 py-3 text-center text-xs text-muted-foreground">
          Only the coach can post in this group.
        </div>
      )}

      {/* Bulk selection action bar */}
      {selectionMode && (
        <div
          className="phone-column fixed inset-x-0 z-40 flex items-center gap-2 border-t border-border bg-background/95 px-3 py-2 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-background/85"
          style={{ bottom: 0, paddingBottom: "calc(max(env(safe-area-inset-bottom), 0.5rem))" }}
        >
          <Button type="button" variant="ghost" size="sm" className="h-9" onClick={exitSelection}>
            Cancel
          </Button>
          <div className="flex-1 text-center text-sm font-semibold">{selectedIds.size} selected</div>
          <Button
            type="button" variant="ghost" size="sm" className="h-9"
            onClick={() => {
              if (allMineSelected) setSelectedIds(new Set());
              else setSelectedIds(new Set(myIds));
            }}
            disabled={myIds.size === 0}
          >
            {allMineSelected ? "Deselect all" : "Select all"}
          </Button>
          <Button
            type="button" variant="destructive" size="sm" className="h-9 gap-1"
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

      {/* Mobile long-press action sheet */}
      <Sheet open={!!sheetForId} onOpenChange={(o) => { if (!o) setSheetForId(null); }}>
        <SheetContent side="bottom" className="rounded-t-2xl pb-[calc(max(env(safe-area-inset-bottom),0.75rem))]">
          {(() => {
            const m = messages.find((x) => x.id === sheetForId);
            if (!m) return null;
            const mine = m.sender_id === displayUserId;
            const canEdit = mine && !m.deleted_at && (m.body?.length ?? 0) > 0;
            const canDelete = deletableIds.has(m.id);
            const canReactHere = canReact && !m.deleted_at;
            return (
              <>
                <SheetHeader className="text-left">
                  <SheetTitle>Message actions</SheetTitle>
                  <SheetDescription className="line-clamp-2">
                    {m.deleted_at ? "This message was deleted." : m.body || (m.attachments?.length ? "Attachment" : "")}
                  </SheetDescription>
                </SheetHeader>
                {canReactHere && (
                  <div className="mt-3 flex items-center justify-around rounded-full border border-border bg-secondary/40 px-2 py-2">
                    {GROUP_REACTION_EMOJIS.map((emoji) => {
                      const minePicked = myReactions.some((r) => r.message_id === m.id && r.emoji === emoji);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          className={cn(
                            "rounded-full p-1 text-2xl transition active:scale-90",
                            minePicked && "bg-primary/15 ring-1 ring-primary",
                          )}
                          onClick={() => { void onToggleReaction(m.id, emoji); setSheetForId(null); }}
                        >
                          {emoji}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="mt-3 grid gap-1">
                  {canPost && !textOnly && !m.deleted_at && !m.id.startsWith("optimistic-") && <Button type="button" variant="ghost" className="h-12 justify-start text-base" onClick={() => startReply(m)}><Reply className="mr-3 h-5 w-5" /> Reply</Button>}
                  {!m.deleted_at && (
                    <Button
                      type="button" variant="ghost" className="h-12 justify-start text-base"
                      onClick={() => { setSheetForId(null); setSeenForId(m.id); }}
                    >
                      <Eye className="mr-3 h-5 w-5" /> Seen by
                    </Button>
                  )}
                  {canEdit && (
                    <Button
                      type="button" variant="ghost" className="h-12 justify-start text-base"
                      onClick={() => startEdit(m)}
                    >
                      <Pencil className="mr-3 h-5 w-5" /> Edit
                    </Button>
                  )}
                  {(() => {
                    const items = m.deleted_at ? [] : saveItemsOf(m.attachments, { at: m.created_at });
                    if (!items.length) return null;
                    return (
                      <Button
                        type="button" variant="ghost" data-testid="save-media" className="h-12 justify-start text-base"
                        onPointerDown={() => warmSave(items)}
                        onClick={() => { void saveMedia(items); setSheetForId(null); }}
                      >
                        <ArrowDownToLine className="mr-3 h-5 w-5" /> {saveLabel(items)}
                      </Button>
                    );
                  })()}
                  {!m.deleted_at && (m.body?.length ?? 0) > 0 && (
                    <Button
                      type="button" variant="ghost" className="h-12 justify-start text-base"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(m.body || "");
                          toast.success("Copied to clipboard");
                        } catch { toast.error("Couldn't copy"); }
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
                      setSelectedIds(new Set(deletableIds.has(m.id) ? [m.id] : []));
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
                  <Button type="button" variant="outline" className="mt-2 h-11" onClick={() => setSheetForId(null)}>
                    Cancel
                  </Button>
                </div>
              </>
            );
          })()}
        </SheetContent>
      </Sheet>

      <GroupSeenBySheet
        open={!!seenForMessage}
        onOpenChange={(o) => { if (!o) setSeenForId(null); }}
        state={seenForMessage ? seenStateFor(seenForMessage, members, user?.id) : null}
        profileById={profileById}
        preview={seenForMessage ? (seenForMessage.body || (seenForMessage.attachments?.length ? "Attachment" : "")) : undefined}
      />

      {/* Confirm delete */}
      <AlertDialog open={!!confirmDelete} onOpenChange={(o) => { if (!o) setConfirmDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmDelete?.label ?? "Delete?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {isAdmin
                ? "Removed for everyone with no trace — members won't see a placeholder or timestamp. Only coaches and admins can see it under “deleted”."
                : "This cannot be undone. Everyone in the group will see a \"This message was deleted\" placeholder."}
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
                    await removeGroupMessage(ids[0]);
                    qc.invalidateQueries({ queryKey: ["group-messages", groupId] });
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
  );
}
