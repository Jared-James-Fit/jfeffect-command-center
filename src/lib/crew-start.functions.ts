import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { CrewStartResult } from "./crew-start.server";

export const startCrewChat = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => z.object({
    requestId: z.string().uuid(),
    name: z.string().trim().max(60).nullable(),
    userIds: z.array(z.string().uuid()).min(1).max(29),
  }).parse(value))
  .handler(async ({ context, data }): Promise<CrewStartResult> => {
    const { startMemberCrew } = await import("./crew-start.server");
    return startMemberCrew(context, data);
  });
