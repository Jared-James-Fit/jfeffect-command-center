import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireCoachPovTarget } from "./coach-pov-target.server";

const grant = z.object({
  id: z.string().uuid(),
  coachId: z.string().uuid(),
  coachUserId: z.string().uuid(),
  name: z.string(),
  expiresAt: z.string(),
  mode: z.literal("view"),
});
export type CoachPovGrant = z.infer<typeof grant>;

const roster = z.array(z.object({
  id: z.string().uuid(),
  full_name: z.string().nullable(),
  status: z.string(),
  archived: z.boolean(),
  service_tier: z.string().nullable(),
  assigned_coach_id: z.string().uuid().nullable(),
}));
const sessionInput = z.object({ sessionId: z.string().uuid() });
const unavailable = () => new Error("Coach POV unavailable. Exit and reopen the coach's account.");

export const startCoachPovFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => z.object({ coachId: z.string().uuid() }).parse(value))
  .handler(async ({ data, context }): Promise<CoachPovGrant> => {
    const target = await requireCoachPovTarget(context, data.coachId);
    const result = await (context.supabase as any).rpc("coach_pov_start", { _coach: target.coachId });
    const parsed = grant.safeParse(result.data);
    if (result.error || !parsed.success || parsed.data.coachUserId !== target.coachUserId ||
        parsed.data.coachId !== target.coachId) throw unavailable();
    return parsed.data;
  });

export const checkCoachPovFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => sessionInput.parse(value))
  .handler(async ({ data, context }): Promise<CoachPovGrant> => {
    const result = await (context.supabase as any).rpc("coach_pov_check", { _session: data.sessionId });
    const parsed = grant.safeParse(result.data);
    if (result.error || !parsed.success || parsed.data.id !== data.sessionId) throw unavailable();
    return parsed.data;
  });

export const getCoachPovRosterFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => sessionInput.parse(value))
  .handler(async ({ data, context }) => {
    const result = await (context.supabase as any).rpc("coach_pov_roster", { _session: data.sessionId });
    const parsed = roster.safeParse(result.data);
    if (result.error || !parsed.success) throw unavailable();
    return parsed.data;
  });

export const endCoachPovFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => sessionInput.parse(value))
  .handler(async ({ data, context }) => {
    const result = await (context.supabase as any).rpc("coach_pov_end", { _session: data.sessionId });
    if (result.error) throw unavailable();
    return { ended: result.data === true };
  });
