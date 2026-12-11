import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useNativeShell } from "@/lib/native-purchases";
import { usePovTarget } from "./pov-target";
import { getPovAccess } from "./pov-access.functions";

/** Share the target tier and member grants across every tab of this account view. */
export function usePovAccess() {
  const { pov, isPov, ready, key } = usePovTarget();
  const native = useNativeShell();
  const read = useServerFn(getPovAccess);
  const query = useQuery({
    queryKey: key(["pov-access", native]),
    enabled: isPov && ready && !!pov,
    staleTime: 30_000,
    queryFn: () => {
      if (!pov) throw new Error("Select a linked client account.");
      return read({ data: pov });
    },
  });
  return { ...query, isPov, ready };
}
