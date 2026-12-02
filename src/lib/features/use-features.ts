import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { getMyFeaturesFn } from "@/lib/features/features.functions";
import { FEATURE_KEYS, type PlatformFeature } from "@/lib/features/catalog";

/**
 * The signed-in person's platform features. The admin has every feature at
 * once (no request); a coach asks the server (`my_features`). Hiding a button
 * is never the lock: the server checks the same feature on every call.
 */
export function useFeatures(): { has: (key: PlatformFeature) => boolean; loading: boolean } {
  const { role, accountRole, loading } = useAuth();
  const fn = useServerFn(getMyFeaturesFn);
  const admin = accountRole === "admin";
  const staff = role === "admin" || role === "coach";
  const q = useQuery({
    queryKey: ["my-features"],
    queryFn: () => fn(),
    enabled: !loading && staff && !admin,
    staleTime: 5 * 60_000,
  });
  const set = new Set<string>(admin ? FEATURE_KEYS : (q.data?.features ?? []));
  return { has: (key) => set.has(key), loading: loading || (staff && !admin && q.isLoading) };
}

export function useFeature(key: PlatformFeature): boolean {
  return useFeatures().has(key);
}
