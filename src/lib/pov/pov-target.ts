import { z } from "zod";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { usePovCrewRead } from "./pov-crew-read";

export const povTargetInput = z.object({ sessionId: z.string().uuid(), clientId: z.string().uuid(), userId: z.string().uuid() });
export type PovTarget = z.infer<typeof povTargetInput>;

/** Read-only target for server calls. An unlinked or opening preview never becomes a self request. */
export function usePovTarget() {
  const { client } = useClientImpersonation();
  const { user, loading } = useAuth();
  const { isPov, ready, key } = usePovCrewRead();
  const pov = client?.pov?.id && client.user_id
    ? { sessionId: client.pov.id, clientId: client.id, userId: client.user_id }
    : null;
  return {
    pov, isPov,
    ready: isPov ? ready && !!user : !!user && !loading,
    key: (base: readonly unknown[]) => isPov ? key(base) : [...base, user?.id ?? null],
  };
}
