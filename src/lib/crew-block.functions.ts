import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const blockCrewInvitation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => z.object({ groupId: z.string().uuid() }).strict().parse(value))
  .handler(async ({ context, data }) => {
    const { blockInviter } = await import("./crew-block.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return blockInviter(context, supabaseAdmin, data.groupId);
  });
