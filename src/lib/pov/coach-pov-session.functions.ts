import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireCoachPovTarget } from "./coach-pov-target.server";
import { COACH_POV_HEADER } from "./coach-pov-transport";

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
    // Do not enter a workspace until the deployed read transport proves its identity.
    const { getRequest } = await import("@tanstack/react-start/server");
    const { scopedCoachRead } = await import("./coach-pov-transport.server");
    try {
      const probe = await scopedCoachRead(getRequest()?.headers.get("authorization") ?? null, parsed.data.id, {
        path:"/rest/v1/rpc/coach_pov_read_identity",method:"GET",headers:{},
      });
      const identity = JSON.parse(probe.body ?? "null");
      if (probe.status !== 200 || identity?.coachUserId !== target.coachUserId || identity?.sessionId !== parsed.data.id) throw unavailable();
    } catch {
      await (context.supabase as any).rpc("coach_pov_end", { _session: parsed.data.id });
      throw unavailable();
    }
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

export const readCoachPovRestFn = createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((value:unknown)=>z.object({
    sessionId:z.string().uuid(),
    request:z.object({
      path:z.string().max(24000),method:z.enum(["GET","HEAD","POST"]),
      headers:z.record(z.string(),z.string()).default({}),body:z.string().max(100000).optional(),
    }),
  }).parse(value))
  .handler(async ({data})=>{
    const {getRequest}=await import("@tanstack/react-start/server");
    const req=getRequest();
    if (req?.headers.get(COACH_POV_HEADER)!==data.sessionId) throw unavailable();
    const {scopedCoachRead}=await import("./coach-pov-transport.server");
    return scopedCoachRead(req.headers.get("authorization"),data.sessionId,data.request);
  });
