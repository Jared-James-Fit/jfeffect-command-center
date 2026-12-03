import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchLeagueRecap, hasSeenFeature, markFeatureSeen, previousLeagueMonth, recapRankingsSeenKey } from "@/lib/league-recap";

/**
 * Rankings reminder is independent of the automatic story's seen key.
 * Confirm a recap actually exists; keep its cue for the whole month until
 * Rankings mounts for the real member. Callers disable this in staff POV.
 */
export function useLeagueRecapReminder(userId?: string | null, rankingsOpen = false): boolean {
  const qc = useQueryClient();
  const month = previousLeagueMonth();
  const key = recapRankingsSeenKey(month);
  const { data: seen } = useQuery({
    queryKey: ["feature-announcement", key, userId],
    enabled: !!userId,
    staleTime: 30_000,
    queryFn: () => hasSeenFeature(userId!, key, true),
  });
  const { data: recap } = useQuery({
    queryKey: ["league-recap", month, userId],
    enabled: !!userId && seen === false,
    staleTime: 10 * 60_000,
    queryFn: () => fetchLeagueRecap(month, userId),
  });
  const pending = !!userId && seen === false && recap?.month_start === month;
  useEffect(() => {
    if (!rankingsOpen || !pending || !userId) return;
    void markFeatureSeen(userId, key).then((saved) => {
      if (saved) qc.setQueryData(["feature-announcement", key, userId], true);
    });
  }, [rankingsOpen, pending, userId, key, qc]);
  return pending;
}
