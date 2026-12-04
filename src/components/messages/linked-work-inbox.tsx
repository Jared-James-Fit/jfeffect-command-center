import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, Send } from "lucide-react";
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

export function LinkedWorkThread({ clientId, userId, onBack }: { clientId: string; userId: string; onBack: () => void }) {
  const qc = useQueryClient();
  const read = useServerFn(readLinkedWorkChat);
  const send = useServerFn(sendLinkedWorkMessage);
  const mark = useServerFn(markLinkedWorkRead);
  const notify = useServerFn(notifyNewMessage);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const thread = useQuery({
    queryKey: ["messages-linked-work-thread", userId, clientId],
    queryFn: () => read({ data: { clientId } }),
    refetchInterval: POLL_MS,
  });
  useEffect(() => {
    if (!thread.isSuccess || thread.isError || !thread.data?.messages.length) return;
    void mark({ data: { clientId } }).then(() => qc.invalidateQueries({ queryKey: ["messages-linked-work-chats", userId] }), () => {});
  }, [clientId, thread.isSuccess, thread.isError, thread.data?.messages.at(-1)?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [thread.data?.messages.length]);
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
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Button size="icon" variant="ghost" className="h-9 w-9" onClick={onBack} aria-label="Back"><ArrowLeft className="h-5 w-5" /></Button>
        <div className="min-w-0">
          <div className="truncate font-semibold">{thread.data?.name ?? "Chat"}</div>
          <div className="text-xs text-muted-foreground">Work · sent as your coach account</div>
        </div>
      </header>
      <div className="flex-1 space-y-2 overflow-y-auto px-3 py-3">
        {thread.isError && <p className="text-center text-sm text-muted-foreground">This chat couldn't be opened from this login.</p>}
        {!thread.isError && thread.data?.messages.map((m) => {
          const mine = m.sender_role !== "client";
          return (
            <div key={m.id} className={cn("flex", mine ? "justify-end" : "justify-start")}>
              <div className={cn("max-w-[80%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-[15px]",
                m.is_internal_note ? "border border-dashed border-border bg-muted text-muted-foreground"
                  : mine ? "bg-primary text-primary-foreground" : "bg-muted")}>
                {m.is_internal_note && <div className="text-[11px] font-medium">Internal note</div>}
                {m.body || null}
                {m.attachments > 0 && (
                  <div className="mt-1 text-xs opacity-80">{m.attachments} attachment{m.attachments > 1 ? "s" : ""} · open in the coach inbox to view</div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <div className="flex items-end gap-2 border-t border-border p-2 pb-[max(env(safe-area-inset-bottom),0.5rem)]">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }}
          rows={1}
          placeholder="Message"
          className="max-h-32 min-h-10 flex-1 resize-none rounded-2xl border border-border bg-background px-3 py-2 text-base"
        />
        <Button size="icon" className="h-10 w-10 rounded-full" disabled={!text.trim() || !thread.isSuccess || thread.isError} loading={sending.isPending} onClick={submit} aria-label="Send">
          <Send className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
