import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, Send, FileText } from "lucide-react";
import type { MessageAttachment } from "@/lib/messages";
import { WorkoutNoteCard } from "@/components/messages/workout-note-card";
import type { WorkoutNoteCardAttachment } from "@/lib/workout-notes";
import { CardioPlanChatCard } from "@/components/messages/cardio-plan-chat-card";
import type { CardioMessageAttachment } from "@/lib/cardio/plan-message";
import { NutritionPlanChatCard } from "@/components/messages/nutrition-plan-chat-card";
import type { PlanMessageAttachment } from "@/lib/nutrition-targets/plan-message";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CHAT_ROW_AVATAR, ChatListRow } from "@/components/messages/chat-list-row";
import { UserAvatar } from "@/components/user-avatar";
import {
  listLinkedWorkChats, markLinkedWorkRead, readLinkedWorkChat, sendLinkedWorkMessage,
  type LinkedWorkChat,
} from "@/lib/linked-inbox.functions";
import { notifyNewMessage } from "@/lib/push/events.functions";
import { cn } from "@/lib/utils";

const POLL_MS = 15_000;

/** The staff login's coaching chats, read through the verified owner link. */
export function useLinkedWorkChats(enabled: boolean, userId: string | null) {
  const list = useServerFn(listLinkedWorkChats);
  return useQuery({ queryKey: ["messages-linked-work-chats", userId], enabled: enabled && !!userId, queryFn: () => list(), refetchInterval: POLL_MS, staleTime: 5_000 });
}

export function LinkedWorkRow({ chat, onOpen, selected }: { chat: LinkedWorkChat; onOpen: () => void; selected?: boolean }) {
  return (
    <ChatListRow
      avatar={<UserAvatar name={chat.name} size={CHAT_ROW_AVATAR} expandable={false} />}
      name={chat.name}
      selected={selected}
      preview={chat.preview}
      at={chat.last_at}
      unread={chat.unread}
      onClick={onOpen}
    />
  );
}

function LinkedAttachment({ att, messageId, clientId }: { att: MessageAttachment; messageId: string; clientId: string }) {
  const [mediaUrl, setMediaUrl] = useState(att.url);
  const issued = useRef(Date.now());
  useEffect(() => {
    if (att.url && (!mediaUrl || Date.now() - issued.current > 12 * 60_000)) {
      setMediaUrl(att.url); issued.current = Date.now();
    }
  }, [att.url, mediaUrl]);
  const recover = () => { if (att.url !== mediaUrl) { setMediaUrl(att.url); issued.current = Date.now(); } };
  if (att.kind === "workout_note") return <WorkoutNoteCard att={att as unknown as WorkoutNoteCardAttachment} messageId={messageId} role="admin" clientId={clientId} snapshotOnly />;
  if (att.kind === "cardio_plan") return <CardioPlanChatCard att={att as unknown as CardioMessageAttachment} staff clientId={clientId} snapshotOnly />;
  if (att.kind === "nutrition_plan") return <NutritionPlanChatCard att={att as unknown as PlanMessageAttachment} staff clientId={clientId} snapshotOnly />;
  if (mediaUrl && att.type === "image") return <a href={mediaUrl} target="_blank" rel="noreferrer" className="block max-w-full"><img src={mediaUrl} onError={recover} alt={att.name || "Shared image"} loading="lazy" className="h-auto max-h-80 w-auto max-w-full rounded-xl object-contain" /></a>;
  if (mediaUrl && att.type === "video") return <video src={mediaUrl} onError={recover} controls playsInline preload="metadata" className="max-h-80 w-full max-w-full rounded-xl bg-black" />;
  if (mediaUrl && att.type === "audio") return <audio src={mediaUrl} onError={recover} controls preload="none" className="w-full max-w-full" />;
  const label = att.request_title || att.title || att.name || (att.kind ? att.kind.replace(/_/g, " ") : "Attachment");
  return <div className="flex min-w-0 max-w-full items-center gap-2 rounded-xl border border-border bg-card p-2.5 text-card-foreground">
    <FileText className="h-4 w-4 shrink-0" />
    {mediaUrl ? <a href={mediaUrl} target="_blank" rel="noreferrer" className="min-w-0 flex-1 break-words text-sm underline [overflow-wrap:anywhere]">{label}</a> : <span className="min-w-0 flex-1 break-words text-sm capitalize [overflow-wrap:anywhere]">{label}</span>}
  </div>;
}

export function LinkedWorkThread({ clientId, userId, onBack }: { clientId: string; userId: string; onBack: () => void }) {
  const qc = useQueryClient();
  const read = useServerFn(readLinkedWorkChat);
  const send = useServerFn(sendLinkedWorkMessage);
  const mark = useServerFn(markLinkedWorkRead);
  const notify = useServerFn(notifyNewMessage);
  const [text, setText] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);
  const thread = useQuery({
    queryKey: ["messages-linked-work-thread", userId, clientId],
    queryFn: () => read({ data: { clientId } }),
    refetchInterval: POLL_MS,
  });
  useEffect(() => {
    if (!thread.isSuccess || thread.isError || !thread.data?.messages.length) return;
    void mark({ data: { clientId } }).then(() => qc.invalidateQueries({ queryKey: ["messages-linked-work-chats", userId] }), () => {});
  }, [clientId, thread.isSuccess, thread.isError, thread.data?.messages.at(-1)?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const el = scroller.current; if (el && followBottom.current) el.scrollTop = el.scrollHeight; }, [thread.data?.messages.length, thread.data?.messages.at(-1)?.id]);
  const sending = useMutation({
    mutationFn: (body: string) => send({ data: { clientId, body } }),
    onSuccess: async (saved) => {
      setText("");
      void notify({ data: { messageId: saved.id } }).catch(() => {});
      await qc.invalidateQueries({ queryKey: ["messages-linked-work-thread", userId, clientId] });
      void qc.invalidateQueries({ queryKey: ["messages-linked-work-chats", userId] });
    },
    onError: (e: Error) => toast.error(e.message || "Message not sent"),
  });
  const submit = () => { const b = text.trim(); if (b && thread.isSuccess && !thread.isError && !sending.isPending) sending.mutate(b); };
  return (
    <div className="flex h-full min-h-0 min-w-0 w-full max-w-full flex-col overflow-hidden">
      <header className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <Button size="icon" variant="ghost" className="h-9 w-9 shrink-0" onClick={onBack} aria-label="Back"><ArrowLeft className="h-5 w-5" /></Button>
        <div className="min-w-0">
          <div className="truncate font-semibold">{thread.data?.name ?? "Chat"}</div>
          <div className="truncate text-xs text-muted-foreground">Work · sent as your coach account</div>
        </div>
      </header>
      <div ref={scroller} onScroll={() => { const el = scroller.current; if (el) followBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100; }} className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden overscroll-contain px-3 py-3">
        {thread.isError && <div className="text-center text-sm text-muted-foreground"><p>This chat couldn't be opened from this login.</p><Button variant="ghost" onClick={() => void thread.refetch()}>Try again</Button></div>}
        {thread.isLoading && <p className="text-center text-sm text-muted-foreground">Loading messages…</p>}
        {!thread.isError && thread.data?.messages.map((m) => {
          const mine = m.sender_role !== "client";
          const standaloneCard = !m.is_internal_note && m.attachmentDetails?.length === 1
            && ["workout_note", "cardio_plan", "nutrition_plan"].includes(m.attachmentDetails[0]?.kind ?? "");
          return (
            <div key={m.id} className={cn("flex w-full min-w-0", mine ? "justify-end" : "justify-start")}>
              <div className={cn("min-w-0 max-w-[80%] whitespace-pre-wrap break-words rounded-2xl text-[15px] [overflow-wrap:anywhere]",
                standaloneCard ? "w-[320px] text-foreground" : "px-3 py-2",
                standaloneCard ? "" : m.is_internal_note ? "border border-dashed border-border bg-muted text-muted-foreground"
                  : mine ? "bg-primary text-primary-foreground" : "bg-muted")}>
                {m.is_internal_note && <div className="text-[11px] font-medium">Internal note</div>}
                {!m.attachmentDetails?.some((a) => a.kind === "workout_note") && m.body && (standaloneCard ? <div className={cn("mb-2 w-fit max-w-full rounded-2xl px-3 py-2", mine ? "ml-auto bg-primary text-primary-foreground" : "bg-muted")}>{m.body}</div> : m.body)}
                {!!m.attachmentDetails?.length && <div className={cn("min-w-0 max-w-full space-y-2 [&>*]:max-w-full", standaloneCard ? "w-full [&>*]:w-full" : "mt-1")}>
                  {m.attachmentDetails.map((a, i) => <LinkedAttachment key={i} att={a} messageId={m.id} clientId={clientId} />)}
                </div>}
                <div className={cn("mt-1 text-[11px]", standaloneCard ? "px-1 text-muted-foreground" : "opacity-70", standaloneCard && mine && "text-right")}>{new Date(m.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex min-w-0 shrink-0 items-end gap-2 border-t border-border p-2 pb-[max(env(safe-area-inset-bottom),0.5rem)]">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
          rows={1}
          placeholder="Message"
          className="max-h-32 min-h-10 min-w-0 flex-1 resize-none rounded-2xl border border-border bg-background px-3 py-2 text-base"
        />
        <Button size="icon" className="h-10 w-10 shrink-0 rounded-full" disabled={!text.trim() || !thread.isSuccess || thread.isError} loading={sending.isPending} onClick={submit} aria-label="Send">
          <Send className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
