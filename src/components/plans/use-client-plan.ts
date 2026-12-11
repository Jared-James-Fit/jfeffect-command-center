import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { adminGetClientPlan } from "@/lib/plans/plans.functions";

export function useClientPlan(clientId: string, enabled = true) {
  const getPlan = useServerFn(adminGetClientPlan);
  return useQuery({
    queryKey: ["client-plan", clientId],
    queryFn: () => getPlan({ data: { clientId } }),
    enabled,
    staleTime: 30_000,
  });
}
