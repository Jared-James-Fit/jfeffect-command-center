import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { buildProgramGaps, EMPTY_PROGRAM_GAPS, strengthReadClientIds, type ClientProgramGaps, type ProgramGapsData } from "@/lib/program-gaps";
import { fetchStrengthReadInputs, strengthDayFor, strengthRefsAsOf } from "@/lib/workouts/card-suggestion-reads";
import type { StrengthRefs } from "@/lib/strength-intel/planning";

/** Every read of missing program data starts with this key: invalidate it after editing a program. */
export const PROGRAM_GAPS_KEY = ["program-gaps"] as const;

/**
 * Missing program data for the signed-in coach's clients (an admin: every
 * coaching client), or one client's: one database read (`program_gaps`),
 * decided by program-gaps.ts. Messages, the Brief, the Training tab and the
 * Missing program data page all read it, so they always agree. A client with
 * a % of their strength read and nothing else to go by has that read fetched
 * too (the logger's own query, shared and cached), so the set is judged the
 * way the logger would show it; a read that fails leaves those sets unjudged.
 */
export function useProgramGaps({ clientId = null, enabled = true, fresh = false }: { clientId?: string | null; enabled?: boolean; fresh?: boolean } = {}) {
  const { role } = useAuth();
  const qc = useQueryClient();
  const allowed = role === "admin" || role === "coach";
  const query = useQuery({
    queryKey: [...PROGRAM_GAPS_KEY, clientId ?? "all"],
    enabled: enabled && allowed,
    staleTime: fresh ? 0 : 60_000,
    refetchOnMount: fresh ? "always" : true,
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<ClientProgramGaps[]> => {
      const { data, error } = await (supabase as any).rpc("program_gaps", clientId ? { _client: clientId } : {});
      if (error) throw error;
      const raw = (data as ProgramGapsData | null) ?? EMPTY_PROGRAM_GAPS;
      const ids = strengthReadClientIds(raw);
      const refs: Record<string, StrengthRefs | null> = {};
      await Promise.all(
        ids.map(async (id) => {
          try {
            const inputs = await qc.fetchQuery({ queryKey: ["logged-e1rm", "v3", id], staleTime: 5 * 60_000, queryFn: () => fetchStrengthReadInputs(id) });
            refs[id] = strengthRefsAsOf(inputs, strengthDayFor(null));
          } catch {
            /* not judged: never flagged on a read that isn't in */
          }
        }),
      );
      return buildProgramGaps({ ...raw, refs });
    },
  });
  const byClient = useMemo(() => new Map((query.data ?? []).map((g) => [g.clientId, g])), [query.data]);
  return { ...query, gaps: query.data ?? [], byClient, allowed };
}
