import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * Whose library an exercise belongs to, as the person looking at it sees it.
 *
 * The database (0059_custom_exercises) keeps three libraries in one table:
 *  - app:   the global App Library (no owner), managed by admins only;
 *  - user:  a member's or client's own exercises;
 *  - coach: a coach's exercises, shared with that coach's clients.
 * RLS already limits what a person can read; this only names it and keeps
 * other clients' private exercises out of pickers that aren't for them.
 */
export type ExerciseSource = "app" | "mine" | "coach" | "client";

export type ExerciseSourceFields = {
  library?: string | null;
  owner_user_id?: string | null;
};

export function exerciseSource(ex: ExerciseSourceFields, me: string | null | undefined): ExerciseSource {
  if (!ex.owner_user_id || !ex.library || ex.library === "app") return "app";
  if (me && ex.owner_user_id === me) return "mine";
  return ex.library === "coach" ? "coach" : "client";
}

export const EXERCISE_SOURCE_LABEL: Record<ExerciseSource, string> = {
  app: "App Library",
  mine: "My exercises",
  coach: "Coach exercises",
  client: "Client exercises",
};

/** The short tag a picker row shows; the App Library needs none. */
export const EXERCISE_SOURCE_TAG: Record<ExerciseSource, string | null> = {
  app: null,
  mine: "Mine",
  coach: "Coach",
  client: "Client's",
};

/**
 * What a picker may offer: the App Library, your own, your coach's, and a
 * client's own only when the picker is for that client (a coach sees every
 * client's exercises, but only the athlete's belong in the athlete's plan).
 */
export function pickableExercises<T extends ExerciseSourceFields>(
  list: readonly T[],
  me: string | null | undefined,
  athleteUserId?: string | null,
): T[] {
  return list.filter((ex) => {
    if (exerciseSource(ex, me) !== "client") return true;
    return !!athleteUserId && ex.owner_user_id === athleteUserId;
  });
}

/** The login behind a clients row (null for members and unknown ids). */
export function useClientUserId(clientId: string | null | undefined) {
  return useQuery({
    queryKey: ["client-user-id", clientId ?? null],
    enabled: !!clientId,
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const { data } = await supabase.from("clients").select("user_id").eq("id", clientId!).maybeSingle();
      return ((data as { user_id?: string | null } | null)?.user_id ?? null) as string | null;
    },
  }).data ?? null;
}
