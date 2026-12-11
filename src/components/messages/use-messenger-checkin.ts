import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { getMessengerCheckin } from "@/lib/messenger-checkins.functions";

export type LinkedCheckinLocation = {
  linkedWorkClientId?: string;
  linkedWorkMessageId?: string;
};

type View = LinkedCheckinLocation & { submissionId: string; role: "admin" | "client" };

export function checkinQueryKey(view: View, userId?: string) {
  return ["messenger-checkin", view.submissionId, userId, view.role, view.linkedWorkClientId, view.linkedWorkMessageId] as const;
}

export function useMessengerCheckin(view: View, { enabled = true, watchRecap = false } = {}) {
  const { user } = useAuth();
  const get = useServerFn(getMessengerCheckin);
  const { submissionId, linkedWorkClientId, linkedWorkMessageId } = view;
  const queryKey = checkinQueryKey(view, user?.id);
  const query = useQuery({
    queryKey,
    enabled: enabled && !!user?.id,
    retry: false,
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener("abort", cancel, { once: true });
      let timer: ReturnType<typeof setTimeout>;
      // Bound the whole read, including time spent waiting for the session on mobile.
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          cancel();
          reject(new Error("The check-in took too long to load."));
        }, 15_000);
      });
      try {
        return await Promise.race([
          get({ data: { submissionId, linkedWorkClientId, linkedWorkMessageId }, signal: controller.signal }),
          timeout,
        ]);
      } finally {
        clearTimeout(timer!);
        signal.removeEventListener("abort", cancel);
      }
    },
    refetchInterval: ({ state }) => {
      const row = state.data;
      if (!watchRecap || view.role !== "admin" || state.status === "error" ||
        row?.status !== "completed" || row.ai_status !== "pending") return false;
      // Work can read a recap while it finishes, but an old unfinished recap still has answers.
      if (linkedWorkClientId && !(Date.parse(row.submitted_at ?? "") + 120_000 > Date.now())) return false;
      return 4000;
    },
  });
  return {
    queryKey,
    data: query.isError && linkedWorkClientId ? undefined : query.data,
    fetching: query.isFetching,
    offline: query.isPaused,
    retry: () => { void query.refetch(); },
  };
}
