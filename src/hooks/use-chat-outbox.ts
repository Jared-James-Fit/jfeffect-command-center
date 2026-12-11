import { useCallback, useSyncExternalStore } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DraftProgressStore } from "./use-draft-uploads";
import { chatDeliveryError } from "@/lib/chat-delivery";

export type OutboxEntry<Message> = {
  id: string;
  message: Message;
  uploadIds: string[];
  progress?: DraftProgressStore;
  status: "sending" | "failed";
  error?: string;
  run: (atStage: (stage: "upload" | "send") => Promise<void>) => Promise<void>;
  dispose: () => void;
};

/** Keep pending messages apart from server history so polling and realtime cannot erase a failed send. */
export function useChatOutbox<Message>(scope: readonly [string | undefined, ...unknown[]]) {
  const queryClient = useQueryClient();
  const key = ["chat-outbox", ...scope];
  const { data: entries } = useQuery<OutboxEntry<Message>[]>({
    queryKey: key, queryFn: () => [], initialData: [], enabled: false,
    staleTime: Infinity, gcTime: Infinity, structuralSharing: false,
  });
  const update = (fn: (entries: OutboxEntry<Message>[]) => OutboxEntry<Message>[]) =>
    queryClient.setQueryData<OutboxEntry<Message>[]>(key, (prev) => fn(prev ?? []));
  const attempt = async (entry: OutboxEntry<Message>) => {
    let stage: "upload" | "send" = entry.uploadIds.length ? "upload" : "send";
    const assertSession = async () => {
      const { data } = await supabase.auth.getSession();
      if (!scope[0] || scope[0] !== data.session?.user.id) throw new Error("Your session expired. Sign in again.");
    };
    try {
      await assertSession();
      await entry.run(async (next) => {
        stage = next;
        await assertSession();
      });
      update((prev) => prev.filter((e) => e.id !== entry.id));
      entry.dispose();
      return true;
    } catch (error) {
      update((prev) => prev.map((e) => e.id === entry.id
        ? { ...e, status: "failed", error: chatDeliveryError(stage, error) }
        : e));
      return false;
    }
  };
  return {
    entries,
    enqueue: (entry: Omit<OutboxEntry<Message>, "status">) => {
      const sending = { ...entry, status: "sending" as const };
      update((prev) => [...prev, sending]);
      return attempt(sending);
    },
    retry: (id: string) => {
      const entry = queryClient.getQueryData<OutboxEntry<Message>[]>(key)?.find((e) => e.id === id);
      if (entry?.status !== "failed") return;
      update((prev) => prev.map((e) => e.id === id ? { ...e, status: "sending", error: undefined } : e));
      void attempt(entry);
    },
    discard: (id: string) => {
      const entry = queryClient.getQueryData<OutboxEntry<Message>[]>(key)?.find((e) => e.id === id);
      if (entry?.status !== "failed") return;
      update((prev) => prev.filter((e) => e.id !== id));
      entry.dispose();
    },
  };
}


export function useHasPendingChatMessages(userId: string | undefined) {
  const cache = useQueryClient().getQueryCache();
  const subscribe = useCallback((notify: () => void) => cache.subscribe((event) => {
    if (event.query.queryKey[0] === "chat-outbox") notify();
  }), [cache]);
  const read = useCallback(() => !!userId && cache.findAll({ queryKey: ["chat-outbox", userId] })
    .some((query) => !!(query.state.data as OutboxEntry<unknown>[] | undefined)?.length), [cache, userId]);
  return useSyncExternalStore(subscribe, read, () => false);
}
