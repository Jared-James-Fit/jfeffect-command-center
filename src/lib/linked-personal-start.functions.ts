import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { PersonalStartResult } from "./linked-personal-start.server";

export const startLinkedPersonalDirect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({
    userId: z.string().uuid(), body: z.string().trim().min(1).max(2000),
  }).parse(data))
  .handler(async ({ context, data }): Promise<PersonalStartResult> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { startPersonalRequest } = await import("./linked-personal-start.server");
    return startPersonalRequest(context, supabaseAdmin, data.userId, data.body);
  });
