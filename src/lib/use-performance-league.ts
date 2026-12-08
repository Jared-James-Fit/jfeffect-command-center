import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { usePortalUserId } from "@/lib/client-impersonation";
import { previousLeagueMonth } from "@/lib/league-recap";
import type { LeagueRow } from "@/lib/league-boost";
import type { RankingsAudience } from "@/lib/rankings-audience";
import { useBlockedClientIds, withoutBlocked } from "@/lib/crew-safety";

export type PerformanceLeagueRow = LeagueRow & {
  is_coach?: boolean;
  bodyweight_value: number | null;
  bodyweight_unit: string | null;
};

const n = (v: unknown) => Number(v ?? 0) || 0;
const nOrNull = (v: unknown) => (v == null ? null : Number(v));

/** One get_performance_league() row with every number a number (rank stays null when unranked). */
export function normalizeLeagueRow(r: any): PerformanceLeagueRow {
  return {
    ...r,
    rank: r.rank == null ? null : Number(r.rank),
    qualified: Boolean(r.qualified),
    is_me: Boolean(r.is_me),
    total_points: n(r.total_points),
    workout_points: n(r.workout_points),
    logging_points: n(r.logging_points),
    bodyweight_points: n(r.bodyweight_points),
    improvement_points: n(r.improvement_points),
    match_points: n(r.match_points),
    community_points: n(r.community_points),
    water_points: n(r.water_points),
    checkin_points: n(r.checkin_points),
    ranked_population: nOrNull(r.ranked_population),
    scoring_starts: r.scoring_starts ?? null,
    adherence_starts: r.adherence_starts ?? null,
    cardio_points: n(r.cardio_points),
    crew_engagement_points: n(r.crew_engagement_points),
    eligible_fully_logged: nOrNull(r.eligible_fully_logged),
    community_posts: n(r.community_posts),
    workouts_completed: n(r.workouts_completed),
    fully_logged: n(r.fully_logged),
    needed_workouts: n(r.needed_workouts),
    projected_total: nOrNull(r.projected_total),
    projected_match: nOrNull(r.projected_match),
    eligible_workouts: nOrNull(r.eligible_workouts),
    completed_eligible: nOrNull(r.completed_eligible),
    open_workouts: nOrNull(r.open_workouts),
    adherence_pct: nOrNull(r.adherence_pct),
    match_target: nOrNull(r.match_target),
    atpr_lifts: n(r.atpr_lifts),
    program_pr_lifts: n(r.program_pr_lifts),
    block_pr_lifts: n(r.block_pr_lifts),
    bodyweight_value: nOrNull(r.bodyweight_value),
  };
}

/**
 * This month's League (or last month's final standings), points by source.
 * One cache for Home's Rankings card, the Monthly board and its sheets, and
 * the key every bodyweight / workout / post save already refreshes.
 */
export function usePerformanceLeague(view: "current" | "previous" = "current", audience: RankingsAudience = "community", enabled = true, freshOnOpen = false, recap = false) {
  const viewerId = usePortalUserId() ?? null;
  // never someone blocked either way (their row leaves; everyone keeps the rank the database gave)
  const blockedQuery = useBlockedClientIds();
  const blocked = blockedQuery.data;
  const hideBlocked = useCallback((rows: PerformanceLeagueRow[]) => withoutBlocked(rows, blocked), [blocked]);
  return useQuery({
    enabled,
    refetchOnMount: freshOnOpen ? "always" : true,
    select: blocked?.length ? hideBlocked : undefined,
    queryKey: ["athlete-rankings-monthly-view", view, viewerId, audience, ...(recap ? ["recap"] : [])],
    staleTime: 60_000,
    queryFn: async () => {
      const db = supabase as any;
      const args = {
        _month: view === "previous" ? previousLeagueMonth() : null,
        _audience: audience,
        ...(viewerId ? { _as_user: viewerId } : {}),
      };
      const latest = await db.rpc("get_performance_league_v3", { ...args, _recap: recap });
      const first = latest.error?.code === "PGRST202" || latest.error?.code === "42883"
        ? await db.rpc("get_performance_league_v2", { ...args, _recap: recap }) : latest;
      const { data, error } = first.error?.code === "PGRST202" || first.error?.code === "42883"
        ? await db.rpc("get_performance_league", args)
        : first;
      if (error) throw error;
      return ((data ?? []) as any[]).map(normalizeLeagueRow);
    },
  });
}
