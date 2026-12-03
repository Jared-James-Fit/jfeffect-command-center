import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type MyBusiness = {
  org_id: string; name: string; kind: "jf_effect" | "independent" | "coaching"; is_test: boolean; plan_key: string | null;
  role: "owner" | "admin" | "coach" | null; coach_id: string | null; members: number;
  permissions: Record<string, boolean>; onboarded_at: string | null;
} | null;

/** The signed-in coach's business and what they may do in it (database function my_business). */
export function useMyBusiness(enabled = true) {
  return useQuery({
    queryKey: ["my-business"],
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<MyBusiness> => {
      const { data, error } = await (supabase as any).rpc("my_business");
      if (error) throw error;
      return (data ?? null) as MyBusiness;
    },
  });
}
