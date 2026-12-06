import { z } from "zod";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { povTargetInput } from "./pov-target";

export const getPovAthletePrograms = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({
    pov: povTargetInput, scope: z.enum(["mine","community"]),
    filters: z.object({ q: z.string().max(200).optional(), goal: z.enum(["strength","muscle","fat_loss","powerlifting","general","athletic"]).nullish(),
      level: z.enum(["beginner","intermediate","advanced"]).nullish(), days: z.number().int().min(1).max(7).nullish(), sort: z.enum(["popular","new"]).optional() }),
  }).parse(d))
  .handler(async ({ context, data }) => {
    const { requirePovTarget } = await import("./require-pov-target.server");
    await requirePovTarget(context, data.pov);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { povPrograms } = await import("./athlete-programs.server");
    return povPrograms(supabaseAdmin, context.supabase, data.pov, data.scope, data.filters);
  });

export const getPovAthleteProgram = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ pov: povTargetInput, id: z.string().uuid() }).parse(d))
  .handler(async ({ context, data }) => {
    const { requirePovTarget } = await import("./require-pov-target.server");
    await requirePovTarget(context, data.pov);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { povProgram } = await import("./athlete-programs.server");
    return povProgram(supabaseAdmin, context.supabase, data.pov, data.id);
  });
