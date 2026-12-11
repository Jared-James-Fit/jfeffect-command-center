import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const observation = z.object({
  account: z.string().uuid(),
  post: z.string().uuid(),
  events: z.array(z.string().regex(/^(view|offered|opened|slide-[1-9]\d?)$/)).min(1).max(12),
});

export const recordPostReading = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: z.infer<typeof observation>) => observation.parse(input))
  .handler(async ({ data, context }) => {
    if (data.account !== context.userId) return;
    const { savePostReading } = await import("./post-reading.server");
    await savePostReading(context.supabase, context.userId, data.post, data.events);
  });

export const getPostReading = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.rpc("is_community_staff");
    if (error || !data) throw new Error("Crew staff access required");
    const { loadPostReadingCohort } = await import("./post-reading.server");
    return loadPostReadingCohort();
  });
