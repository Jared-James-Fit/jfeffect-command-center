import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { listActionCentre } from "@/lib/action-centre.functions";

export function useActionCentre(clientId: string | null | undefined) {
  const list = useServerFn(listActionCentre);
  return useQuery({
    queryKey: ["action-centre", clientId],
    enabled: !!clientId,
    staleTime: 30_000,
    queryFn: () => list({ data: { clientId: clientId! } }),
  });
}
