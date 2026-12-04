import { createContext, useContext } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { readLinkedVideo, type LinkedVideoAccess } from "./linked-video.functions";

export const LinkedVideoContext = createContext<LinkedVideoAccess | null>(null);
export const useLinkedVideoAccess = () => useContext(LinkedVideoContext);

export function useLinkedVideo(videoId: string | undefined, watch = false) {
  const { user } = useAuth();
  const scope = useLinkedVideoAccess();
  const access = scope?.videoId === videoId ? scope : null;
  const read = useServerFn(readLinkedVideo);
  return {
    access,
    query: useQuery({
      queryKey: ["linked-video", user?.id, access?.clientId, access?.messageId, videoId],
      enabled: !!access,
      queryFn: () => read({ data: access! }),
      staleTime: 30_000,
      refetchInterval: (query) => {
        if (!watch || !access) return false;
        const job = query.state.data?.job;
        return job?.status === "queued" || job?.status === "running" ? 3000 : 15_000;
      },
    }),
  };
}
