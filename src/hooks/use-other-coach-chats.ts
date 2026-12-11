import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { otherCoachesClientIds } from "@/lib/coach-chat-routing";

const EMPTY = new Set<string>();

/**
 * For an admin login: the clients whose chat belongs to another active coach
 * (coach-chat-routing.ts), left out of the inbox. A coach's own reads are
 * already only their clients, so it's empty for anyone else.
 */
export function useOtherCoachChats(userId: string | undefined, isAdmin: boolean): Set<string> {
  const q = useQuery({
    queryKey: ["other-coach-chats", userId],
    enabled: !!userId && isAdmin,
    staleTime: 60_000,
    queryFn: () => otherCoachesClientIds(supabase, userId!),
  });
  return isAdmin ? q.data ?? EMPTY : EMPTY;
}
