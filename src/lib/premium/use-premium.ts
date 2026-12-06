import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { usePovAccess } from "@/lib/pov/use-pov-access";
import { usePovTarget } from "@/lib/pov/pov-target";
import { PREMIUM_KEY } from "./premium";
import { useAuth } from "@/lib/auth";
import { useDigitalPaidAllowed } from "@/lib/service-tier";
import { getMyPremium, getMyNutritionPlanningAccess } from "./premium.functions";

/** undefined while resolving. A direct link can wait without flashing a paid feature. */
export function usePremiumAccess(feature?: "nutrition", viewAsClientId?: string | null): boolean | undefined {
  const { user, loading } = useAuth();
  const allowed = useDigitalPaidAllowed();
  const preview = usePovAccess();
  const { pov, key: scopeKey } = usePovTarget();
  const planningClientId = preview.isPov ? pov?.clientId : viewAsClientId;
  const readPremium = useServerFn(getMyPremium);
  const readPlanning = useServerFn(getMyNutritionPlanningAccess);
  const key = ["my-premium", user?.id ?? null];
  if (feature) key.push(feature);
  if (feature && planningClientId) key.push(planningClientId);
  const q = useQuery({
    queryKey: preview.isPov ? scopeKey(key) : key,
    queryFn: () => feature ? readPlanning({ data: { viewAsClientId: planningClientId, pov } }) : readPremium(),
    enabled: !!user?.id && allowed && (!preview.isPov || (!!pov && !!feature)),
    staleTime: 10 * 60_000,
  });
  if (preview.isPov) {
    if (!pov || preview.isPending) return undefined;
    if (preview.isError || !allowed) return false;
    if (!feature) return preview.data?.access.some((grant) =>
      grant.access_level_key === PREMIUM_KEY && (!grant.expires_at || Date.parse(grant.expires_at) > Date.now()));
  }
  if (loading && !user?.id) return undefined;
  if (!allowed || !user?.id) return false;
  if (q.isPending && !q.isPaused) return undefined;
  return q.data?.premium === true;
}
