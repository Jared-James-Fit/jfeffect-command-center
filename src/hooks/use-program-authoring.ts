import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getProgramAuthoringFn } from "@/lib/program-ai/authoring.functions";

export function useProgramAuthoring(clientId?: string | null, focusBlockId?: string | null, enabled = true) {
  const read = useServerFn(getProgramAuthoringFn);
  return useQuery({
    queryKey: ["program-authoring", clientId, focusBlockId],
    enabled: enabled && !!clientId && !!focusBlockId,
    queryFn: () => read({ data: { clientId: clientId!, focusBlockId: focusBlockId! } }),
    staleTime: 30_000,
  });
}
