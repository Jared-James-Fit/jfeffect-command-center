import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MessageThread } from "@/components/message-thread";
import { CHAT_ROW_AVATAR, ChatListRow } from "@/components/messages/chat-list-row";
import { UserAvatar } from "@/components/user-avatar";
import { listLinkedWorkChats, type LinkedWorkChat } from "@/lib/linked-inbox.functions";

const POLL_MS = 15_000;

/** The staff login's coaching chats, read through the verified owner link. */
export function useLinkedWorkChats(enabled: boolean, userId: string | null) {
  const list = useServerFn(listLinkedWorkChats);
  return useQuery({ queryKey: ["messages-linked-work-chats", userId], enabled: enabled && !!userId, queryFn: () => list(), refetchInterval: POLL_MS, staleTime: 5_000 });
}

export function LinkedWorkRow({ chat, onOpen, selected, pinned, muted }: { chat: LinkedWorkChat; onOpen: () => void; selected?: boolean; pinned: boolean; muted: boolean }) {
  return (
    <ChatListRow
      avatar={<UserAvatar name={chat.name} size={CHAT_ROW_AVATAR} expandable={false} />}
      name={chat.name}
      selected={selected}
      muted={muted}
      pinned={pinned}
      preview={chat.preview}
      at={chat.last_at}
      unread={chat.unread}
      onClick={onOpen}
    />
  );
}

export function LinkedWorkThread({ chat, onBack, focusMessageId }: { chat: LinkedWorkChat; onBack: () => void; focusMessageId?: string }) {
  return (
    <div className="flex h-full min-h-0 min-w-0 w-full max-w-full flex-col overflow-hidden">
      <header className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <Button size="icon" variant="ghost" className="h-9 w-9 shrink-0" onClick={onBack} aria-label="Back">
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="truncate font-semibold">{chat.name}</div>
      </header>
      <MessageThread clientId={chat.client_id} role="admin" peerName={chat.name} fullBleed linkedWork linkedStaffId={chat.staff_id} focusMessageId={focusMessageId} />
    </div>
  );
}
