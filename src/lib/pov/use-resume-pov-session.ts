import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { beginPov } from "./pov-client";
import { endPovFn } from "./pov-session.functions";
import { installPovFetchGuard, setPovPending } from "./pov-store";
import { purgeClientData } from "./purge-client-cache";

/** Older account views need a server session before the account gate can mount the portal. */
export function useResumePovSession() {
  const { user } = useAuth();
  const { client, returnTo, stop, updatePov } = useClientImpersonation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const clientId = client?.id;
  const targetUserId = client?.user_id;
  const sessionId = client?.pov?.id;

  useEffect(() => {
    if (!user?.id || !clientId || sessionId) return;
    let active = true;
    installPovFetchGuard((import.meta as any).env?.VITE_SUPABASE_URL);
    setPovPending(true);
    // Start after commit. A discarded effect never opens a second server session.
    void Promise.resolve().then(async () => {
      if (!active) return;
      try {
        const session = await beginPov(clientId);
        if (!active) {
          if (session) void endPovFn({ data: { sessionId: session.id, why: "exit" } }).catch(() => {});
          return;
        }
        if (session) {
          updatePov(session);
          return;
        }
      } catch (error) {
        if (!active) return;
        toast.error(error instanceof Error ? error.message : "Couldn't open the account");
        purgeClientData(qc, [clientId, targetUserId]);
      }
      stop();
      void navigate({ to: returnTo ?? `/admin/clients/${clientId}` });
    });
    return () => {
      active = false;
      setPovPending(false);
    };
  }, [user?.id, clientId, targetUserId, sessionId, returnTo, updatePov, stop, navigate, qc]);
}
