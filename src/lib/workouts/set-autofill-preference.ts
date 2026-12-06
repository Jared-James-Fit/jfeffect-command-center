import { useCallback, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { usePovTarget } from "@/lib/pov/pov-target";
import { getWorkoutSetAutofill, setWorkoutSetAutofill } from "./set-autofill.functions";
import { autofillValue, cachedAutofill, flushAutofill, ownAutofill, queueAutofill, subscribeAutofill, syncAutofill } from "./set-autofill-state";

/** The account owns its preference. A coach can try either mode inside a preview for that visit. */
export function useWorkoutSetAutofill() {
  const { user } = useAuth();
  const { client } = useClientImpersonation();
  const target = usePovTarget();
  const get = useServerFn(getWorkoutSetAutofill);
  const set = useServerFn(setWorkoutSetAutofill);
  const qc = useQueryClient();
  const ownerId = user?.id;
  const self = target.isPov ? undefined : ownerId;
  const remoteKey = target.key(["workout-set-autofill"]);
  const overrideKey = target.key(["workout-set-autofill-preview"]);
  const cached = useSyncExternalStore(subscribeAutofill, () => cachedAutofill(self), () => null);
  const save = useCallback(async (enabled: boolean) => {
    if (self) await set({ data: { ownerId: self, enabled } });
  }, [self, set]);
  const remote = useQuery({
    queryKey: remoteKey,
    enabled: target.ready && !!ownerId,
    staleTime: 30_000,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    queryFn: async () => {
      if (!ownerId) throw new Error("Sign in to read logging preferences");
      const read = () => get({ data: { ownerId, pov: target.pov } });
      if (target.isPov) {
        if (!target.pov) throw new Error("Select a linked client account");
        return (await read()) ?? true;
      }
      await syncAutofill(ownerId, read, save);
      return autofillValue(cachedAutofill(ownerId)) ?? false;
    },
  });
  // This key begins with pov-crew in preview, which the app excludes from disk persistence.
  const override = useQuery<boolean>({ queryKey: overrideKey, queryFn: () => false, enabled: false });
  const change = (next: boolean) => {
    if (target.isPov) {
      qc.setQueryData(overrideKey, next);
    } else if (self) {
      queueAutofill(self, next);
      void flushAutofill(self, save).catch(() => {
        // Keep the pending switch on-device until this account reconnects.
        void qc.invalidateQueries({ queryKey: remoteKey });
      });
    }
  };
  const validPreview = !!ownerId && !!client?.pov?.id;
  // Only the real login can use its own metadata when opening offline.
  const enabled = target.isPov
    ? override.data ?? remote.data ?? (validPreview && !client?.user_id)
    : ownAutofill(cached, remote.data, user?.user_metadata);
  return { enabled, setEnabled: (target.isPov ? validPreview : !!self) ? change : undefined };
}
