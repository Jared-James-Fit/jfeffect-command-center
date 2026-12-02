/** The signed-in person's platform features (the database decides; see catalog.ts). */
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const getMyFeaturesFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { myFeatures } = await import("@/lib/features/features.server");
    const set = await myFeatures((context as any).supabase, (context as any).userId);
    return { features: [...set] };
  });
