import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { RecapLeagueActivity } from "./recap-league";

const db = supabase as any;

export function useRecapLeagueActivity(viewer: string, completionId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["workout-recap-league", viewer, completionId],
    enabled: enabled && !!completionId,
    staleTime: 30_000,
    refetchOnMount: "always",
    retry: false,
    queryFn: async (): Promise<RecapLeagueActivity | null> => {
      const { data, error } = await db.rpc("get_workout_recap_league", { _completion: completionId });
      if (error) throw error;
      return data;
    },
  });
}

export function useRefreshRecapLeague() {
  const cache = useQueryClient();
  return async (refreshActivity = true) => {
    await Promise.all([
      refreshActivity ? cache.invalidateQueries({ queryKey: ["workout-recap-league"] }) : undefined,
      cache.invalidateQueries({ queryKey: ["athlete-rankings-monthly-view"] }),
      cache.invalidateQueries({ queryKey: ["athlete-rankings-monthly"] }),
      cache.invalidateQueries({ queryKey: ["league-week-spotlight"] }),
      cache.invalidateQueries({ queryKey: ["league-weekly-checkin"] }),
    ]);
  };
}

export async function savePersonalLeagueCheckin(training: number, recovery: number, focus: string): Promise<boolean> {
  const { data, error } = await db.rpc("save_league_personal_checkin", { _training: training, _recovery: recovery, _focus: focus });
  if (error) throw error;
  return data === true;
}

export function useLeagueWeeklyCheckin(viewer: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["league-weekly-checkin", viewer],
    enabled: !!viewer && enabled,
    staleTime: 30_000,
    retry: false,
    queryFn: async (): Promise<{ clientId: string; checkinId: string | null; earned: boolean } | null> => {
      const { data, error } = await db.rpc("get_league_weekly_checkin");
      if (error) throw error;
      return data;
    },
  });
}
