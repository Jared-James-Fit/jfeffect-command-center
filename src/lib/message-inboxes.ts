import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { ChatPrefPatch, ChatPrefs } from "@/lib/chat-prefs";

export const OWNER_PERSONAL_LOGIN = "3d502a48-303a-48cd-97d6-fad7ca5cc7e3";

export const MESSAGE_INBOXES = ["Work", "Personal"] as const;
export type MessageInbox = typeof MESSAGE_INBOXES[number];

export function conversationInbox(prefs: ChatPrefs, key: string, automatic: MessageInbox) {
  return prefs.get(key)?.inbox ?? automatic;
}

export function coachThreadKey(clientId: string) {
  return `client:${clientId}`;
}

/** An established coaching conversation is the canonical row for its login. */
export function coachThreadsByLogin<T extends { client: { id: string; user_id: string | null } }>(rows: T[]) {
  return new Map(rows.flatMap(({ client }) =>
    client.user_id ? [[client.user_id, client.id] as const] : []));
}

export function contactInboxKey(userId: string) {
  return `contact:${userId}`;
}

export function useLinkedMessageInboxes(userId: string | undefined, enabled: boolean) {
  // Only these logins need the capability lookup. The server verifies the link.
  const eligible = userId === "0076110b-cd9c-4459-9ac4-42df8bee5ca5"
    || userId === "3d502a48-303a-48cd-97d6-fad7ca5cc7e3";
  const query = useQuery({
    queryKey: ["linked-messaging-preferences", userId],
    enabled: enabled && eligible,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("linked_messaging_preference_peer");
      return !error && !!data;
    },
  });
  return enabled && eligible && query.data === true;
}

export async function moveConversation(
  save: (key: string, patch: ChatPrefPatch) => Promise<void>,
  prefs: ChatPrefs,
  key: string,
  next: MessageInbox,
) {
  const previous = prefs.get(key)?.inbox ?? null;
  await save(key, { inbox: next });
  toast.success(`Moved to ${next}`, {
    action: {
      label: "Undo",
      onClick: () => void save(key, { inbox: previous }).catch((error) => toast.error(error.message)),
    },
  });
}
