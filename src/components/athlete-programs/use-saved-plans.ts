import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { usePovTarget } from "@/lib/pov/pov-target";
import { supabase } from "@/integrations/supabase/client";
import { listSavedPlans, savePlanForLater, unsavePlan } from "@/lib/membership-library.functions";

export type SavedPlan = {
  id: string;
  name: string;
  public_title: string | null;
  cover_image_url: string | null;
  source_template_id: string | null;
  tags: string[] | null;
  description: string | null;
  weeks: number | null;
  days_per_week: number | null;
  difficulty: string | null;
  goal: string | null;
  training_style: string | null;
  est_minutes_per_workout: number | null;
  allow_full_program: boolean | null;
};


/**
 * JF Effect plans a member saved (member_plan_saved): their ids for the
 * library's Save buttons, the plans themselves for My programs, and one
 * toggle. Members only (a coaching client's coach writes their program).
 */
export function useSavedPlans(enabled = true) {
  const qc = useQueryClient();
  const view = usePovTarget();
  const savedKey = view.key(["m-saved-plans"]);
  const fetchSaved = useServerFn(listSavedPlans);
  const saveFn = useServerFn(savePlanForLater);
  const unsaveFn = useServerFn(unsavePlan);

  const ids = useQuery({
    queryKey: savedKey,
    enabled: enabled && view.ready,
    staleTime: 60_000,
    queryFn: async () => (await fetchSaved({ data: view.pov ?? undefined })).ids as string[],
  });
  const idList = ids.data ?? [];

  const plans = useQuery({
    queryKey: view.key(["m-saved-plan-cards", [...idList].sort().join(",")]),
    enabled: enabled && view.ready && idList.length > 0,
    staleTime: 60_000,
    queryFn: async (): Promise<SavedPlan[]> => {
      const { data, error } = await supabase
        .from("member_plans")
        .select(
          "id, name, public_title, description, source_template_id, cover_image_url, tags, weeks, days_per_week, difficulty, goal, training_style, est_minutes_per_workout, allow_full_program",
        )
        .in("id", idList)
        .eq("status", "Published")
        .eq("membership_status", "live");
      if (error) throw error;
      // in the saved list's order; a plan that's no longer published drops out
      const byId = new Map(((data ?? []) as SavedPlan[]).map((p) => [p.id, p]));
      return idList.map((id) => byId.get(id)).filter((p): p is SavedPlan => !!p);
    },
  });

  const toggle = useMutation({
    mutationFn: async ({ planId, save }: { planId: string; save: boolean }) => {
      if (view.isPov || !view.ready) throw new Error("Only the member can change saved programs.");
      if (save) await saveFn({ data: { planId } });
      else await unsaveFn({ data: { planId } });
      return save;
    },
    onMutate: async ({ planId, save }) => {
      if (view.isPov || !view.ready) return;
      await qc.cancelQueries({ queryKey: savedKey });
      const before = qc.getQueryData<string[]>(savedKey);
      qc.setQueryData<string[]>(savedKey, (cur = []) =>
        save ? (cur.includes(planId) ? cur : [planId, ...cur]) : cur.filter((x) => x !== planId),
      );
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(savedKey, ctx.before);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: savedKey });
    },
  });

  return {
    ids: idList,
    isSaved: (planId: string) => idList.includes(planId),
    plans: idList.length ? (plans.data ?? []) : [],
    error: ids.error ?? plans.error,
    loading: ids.isLoading || (idList.length > 0 && plans.isLoading),
    toggle,
  };
}
