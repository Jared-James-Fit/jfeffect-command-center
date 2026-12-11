import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { usePortalUserId } from "@/lib/client-impersonation";
import { getMySetupStatus, previewMemberSetup } from "@/lib/member-setup.functions";
import { MEMBER_SETUP_STATUS_KEY } from "@/lib/member-setup-steps";
import { usePovTarget } from "@/lib/pov/pov-target";

/** Read the same member setup steps for the banner and wizard. A preview never calls the holder's endpoint. */
export function useMemberSetupStatus(enabled = true) {
  const uid = usePortalUserId();
  const target = usePovTarget();
  const self = useServerFn(getMySetupStatus);
  const preview = useServerFn(previewMemberSetup);
  return useQuery({
    queryKey: target.key(MEMBER_SETUP_STATUS_KEY),
    enabled: enabled && !!uid && target.ready,
    queryFn: () => {
      if (!target.isPov) return self();
      if (!target.pov) throw new Error("Select a linked client account.");
      return preview({ data: target.pov });
    },
    staleTime: 60_000,
  });
}
