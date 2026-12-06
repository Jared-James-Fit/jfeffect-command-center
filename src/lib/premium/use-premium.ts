import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useDigitalPaidAllowed } from "@/lib/service-tier";
import { getMyPremium, getMyNutritionPlanningAccess } from "./premium.functions";

/** undefined while resolving. A direct link can wait without flashing a paid feature. */
export function usePremiumAccess(feature?: "nutrition"): boolean | undefined {
  const { user, loading } = useAuth();
  const allowed = useDigitalPaidAllowed();
  const fn = useServerFn(feature === "nutrition" ? getMyNutritionPlanningAccess : getMyPremium);
  const q = useQuery({
    queryKey: feature ? ["my-premium", user?.id ?? null, feature] : ["my-premium", user?.id ?? null],
    queryFn: () => fn(),
    enabled: !!user?.id && allowed,
    staleTime: 10 * 60_000,
  });
  if (loading && !user?.id) return undefined;
  if (!allowed || !user?.id) return false;
  if (q.isPending && !q.isPaused) return undefined;
  return q.data?.premium === true;
}
