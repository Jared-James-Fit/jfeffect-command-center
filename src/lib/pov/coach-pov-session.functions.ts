import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireCoachPovTarget } from "./coach-pov-target.server";
import { COACH_POV_EDIT_OFF, COACH_POV_HEADER, COACH_POV_UPLOAD_MAX } from "./coach-pov-transport";

const grant = z.object({
  id: z.string().uuid(),
  coachId: z.string().uuid(),
  coachUserId: z.string().uuid(),
  name: z.string(),
  expiresAt: z.string(),
  email: z.string().nullable().optional(),
  mode: z.enum(["view","edit"]),
  targetRole: z.enum(["coach","finance"]).default("coach"),
  editUntil: z.string().nullable().optional(),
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
const openFailure = (stage: string) => new Error(`Couldn't verify the coach view. Please retry. (POV-${stage})`);

export const startCoachPovFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => z.object({ coachId: z.string().uuid() }).parse(value))
  .handler(async ({ data, context }): Promise<CoachPovGrant> => {
    const target = await requireCoachPovTarget(context, data.coachId);
    const result = await (context.supabase as any).rpc("coach_pov_start", { _coach: target.coachId });
    const parsed = grant.safeParse(result.data);
    if (result.error || !parsed.success || parsed.data.mode !== "view" || parsed.data.targetRole !== "coach" || parsed.data.coachUserId !== target.coachUserId ||
        parsed.data.coachId !== target.coachId) throw unavailable();
    // Do not enter a workspace until the deployed read transport proves its identity.
    const { getRequest } = await import("@tanstack/react-start/server");
    const { scopedCoachRead } = await import("./coach-pov-transport.server");
    let failure = "TRANSPORT";
    try {
      const probe = await scopedCoachRead(getRequest()?.headers.get("authorization") ?? null, parsed.data.id, {
        path:"/rest/v1/rpc/coach_pov_read_identity",method:"GET",headers:{},
      });
      if (probe.failure) {
        failure = probe.failure.toUpperCase() + (probe.upstreamStatus !== undefined ? `-${probe.upstreamStatus}` : "");
        throw openFailure(failure);
      }
      if (probe.status !== 200) {
        failure = `HTTP-${probe.status}`;
        throw openFailure(failure);
      }
      failure = "IDENTITY";
      const identity = JSON.parse(probe.body ?? "null");
      if (identity?.coachUserId !== target.coachUserId || identity?.sessionId !== parsed.data.id || (identity?.targetRole ?? "coach") !== "coach") throw openFailure(failure);
    } catch {
      // Keep the failure actionable without leaking token, IDs or upstream data.
      console.warn("[coach-pov] opening identity verification failed", {stage: failure});
      try {
        await (context.supabase as any).rpc("coach_pov_end", { _session: parsed.data.id });
      } catch {
        console.warn("[coach-pov] failed grant cleanup; expiry will revoke it");
      }
      throw openFailure(failure);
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
      headers:z.record(z.string(),z.string()).default({}),body:z.string().max(100000).optional(),adminView:z.boolean().optional(),
    }),
  }).parse(value))
  .handler(async ({data})=>{
    const {getRequest}=await import("@tanstack/react-start/server");
    const req=getRequest();
    if (req?.headers.get(COACH_POV_HEADER)!==data.sessionId) throw unavailable();
    const {scopedCoachRead}=await import("./coach-pov-transport.server");
    return scopedCoachRead(req.headers.get("authorization"),data.sessionId,data.request);
  });

/**
 * Edit mode: one change the admin makes inside the coach view (a write the read transport
 * refuses), sent as the admin themselves while the database confirms Edit is on for this grant.
 */
export const writeCoachPovRestFn = createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((value:unknown)=>z.object({
    sessionId:z.string().uuid(),
    request:z.object({
      path:z.string().max(24000),method:z.enum(["POST","PATCH","PUT","DELETE"]),
      headers:z.record(z.string(),z.string()).default({}),body:z.string().max(2_000_000).optional(),
    }),
  }).parse(value))
  .handler(async ({data,context})=>{
    const {getRequest}=await import("@tanstack/react-start/server");
    const req=getRequest();
    const authorization=req?.headers.get("authorization")??null;
    if (req?.headers.get(COACH_POV_HEADER)!==data.sessionId || !authorization) throw unavailable();
    const {coachPovEditGrant,forwardCoachPovWrite}=await import("./coach-pov-act.server");
    const g=await coachPovEditGrant(authorization,data.sessionId);
    if (!g) throw new Error(COACH_POV_EDIT_OFF);
    console.info("[coach-pov] change",{actor:context.userId,coach:g.coachUserId,session:g.id,method:data.request.method,target:data.request.path.split("?")[0]});
    return forwardCoachPovWrite(authorization,data.request);
  });

/** Edit mode file storage: an upload, signed link, download or removal, sent as the admin while Edit is on. */
export const storageCoachPovFn = createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((value:unknown)=>z.object({
    sessionId:z.string().uuid(),
    request:z.object({
      path:z.string().max(4000),method:z.enum(["GET","HEAD","POST","PUT","DELETE"]),
      headers:z.record(z.string(),z.string()).default({}),
      bodyBase64:z.string().max(Math.ceil(COACH_POV_UPLOAD_MAX/3)*4+16).optional(),
    }),
  }).parse(value))
  .handler(async ({data,context})=>{
    const {getRequest}=await import("@tanstack/react-start/server");
    const req=getRequest();
    const authorization=req?.headers.get("authorization")??null;
    if (req?.headers.get(COACH_POV_HEADER)!==data.sessionId || !authorization) throw unavailable();
    const {coachPovEditGrant,forwardCoachPovStorage}=await import("./coach-pov-act.server");
    const g=await coachPovEditGrant(authorization,data.sessionId);
    if (!g) throw new Error(COACH_POV_EDIT_OFF);
    if (data.request.method!=="GET" && data.request.method!=="HEAD") console.info("[coach-pov] file",{actor:context.userId,coach:g.coachUserId,session:g.id,method:data.request.method,target:data.request.path.split("?")[0]});
    return forwardCoachPovStorage(authorization,data.request);
  });

/** Edit mode uploads of any size (videos): a one-time upload link for one file, made as the admin while Edit is on. */
export const signCoachPovUploadFn = createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((value:unknown)=>z.object({
    sessionId:z.string().uuid(),
    bucket:z.string().regex(/^[A-Za-z0-9._-]+$/).max(100),
    object:z.string().min(1).max(1000),
    upsert:z.boolean().default(false),
  }).parse(value))
  .handler(async ({data,context})=>{
    const {getRequest}=await import("@tanstack/react-start/server");
    const req=getRequest();
    const authorization=req?.headers.get("authorization")??null;
    if (req?.headers.get(COACH_POV_HEADER)!==data.sessionId || !authorization) throw unavailable();
    const {coachPovEditGrant,signCoachPovUpload}=await import("./coach-pov-act.server");
    const g=await coachPovEditGrant(authorization,data.sessionId);
    if (!g) throw new Error(COACH_POV_EDIT_OFF);
    console.info("[coach-pov] upload",{actor:context.userId,coach:g.coachUserId,session:g.id,target:`${data.bucket}/${data.object}`.slice(0,300)});
    return signCoachPovUpload(authorization,{bucket:data.bucket,object:data.object,upsert:data.upsert});
  });

/** Dedicated reviewed mutations. The database grant is revalidated and the
 * actual write and access history commit atomically. Do not proxy arbitrary writes. */
export const setCoachPovModeFn = createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((i:unknown)=>sessionInput.extend({mode:z.enum(["view","edit"])}).parse(i))
  .handler(async({data,context}):Promise<CoachPovGrant>=>{
    const result=await (context.supabase as any).rpc("coach_pov_set_mode",{_session:data.sessionId,_mode:data.mode});
    const parsed=grant.safeParse(result.data);
    if(result.error || !parsed.success || parsed.data.id!==data.sessionId)throw unavailable();
    return parsed.data;
  });

export const editCoachPovProfileFn = createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((i:unknown)=>sessionInput.extend({field:z.enum(["full_name","phone"]),value:z.string().trim().min(1).max(120)}).parse(i))
  .handler(async({data,context}):Promise<CoachPovGrant>=>{
    const result=await (context.supabase as any).rpc("coach_pov_edit_profile",{_session:data.sessionId,_field:data.field,_value:data.value});
    const parsed=grant.safeParse(result.data);
    if(result.error || !parsed.success || parsed.data.id!==data.sessionId)throw new Error(result.error?.message??"Could not update coach profile");
    return parsed.data;
  });

export const setCoachPovTaskStatusFn = createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((i:unknown)=>sessionInput.extend({ids:z.array(z.string().uuid()).min(1).max(50),done:z.boolean()}).parse(i))
  .handler(async({data,context})=>{
    const result=await (context.supabase as any).rpc("coach_pov_task_status",{_session:data.sessionId,_ids:data.ids,_done:data.done});
    if(result.error || typeof result.data!=="number")throw new Error(result.error?.message??"Could not update coach tasks");
    return {changed:result.data};
  });

/** Create a prepared coaching client in the selected coach's roster.
 * The RPC owns assignment, live-grant authorization and the audit transaction.
 * Deliberately separate from general admin account preparation and invitations. */
export const prepareCoachPovClientFn = createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((value:unknown)=>sessionInput.extend({
    id:z.string().uuid(),
    name:z.string().trim().min(1).max(200),
    email:z.string().trim().max(254).optional(),
    phone:z.string().trim().max(50).optional(),
    coachingType:z.string().trim().min(1).max(80),
  }).parse(value))
  .handler(async({data,context})=>{
    const {getRequest}=await import("@tanstack/react-start/server");
    if(getRequest()?.headers.get(COACH_POV_HEADER)!==data.sessionId)throw unavailable();
    const {contactValues}=await import("@/lib/account-onboarding.server");
    const result=await (context.supabase as any).rpc("coach_pov_prepare_client",{
      _session:data.sessionId,
      _fields:{id:data.id,name:data.name,coachingType:data.coachingType,...contactValues(data)},
    });
    if(result.error)throw new Error(result.error.code==="42501"
      ? "Client could not be added. Verify Edit mode is active and the account belongs to this coach."
      : "Client could not be added. Review the details and try again.");
    const parsed=z.object({kind:z.literal("client"),id:z.string().uuid(),existing:z.boolean()}).safeParse(result.data);
    if(!parsed.success)throw unavailable();
    return parsed.data;
  });

/** Owner-only verified grant for the selected finance login, never the old
 * admin-backed team preview. All finance POV reads use the scope proof. */
export const startFinancePovFn = createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((value:unknown)=>z.object({userId:z.string().uuid()}).parse(value))
  .handler(async({data,context}):Promise<CoachPovGrant>=>{
    const result=await (context.supabase as any).rpc("finance_pov_start",{_target:data.userId});
    const parsed=grant.safeParse(result.data);
    if(result.error||!parsed.success||parsed.data.targetRole!=="finance"||
       parsed.data.coachUserId!==data.userId||parsed.data.coachId!==data.userId||parsed.data.mode!=="view")
      throw new Error("Finance POV is unavailable. The business owner must have a verified sign-in and the target must be an active finance login.");
    const {getRequest}=await import("@tanstack/react-start/server");
    const {scopedCoachRead}=await import("./coach-pov-transport.server");
    let stage="IDENTITY";
    try {
      const probe=await scopedCoachRead(getRequest()?.headers.get("authorization")??null,parsed.data.id,{
        path:"/rest/v1/rpc/coach_pov_read_identity",method:"GET",headers:{},adminView:true,
      });
      if(probe.failure)stage=probe.failure.toUpperCase()+(probe.upstreamStatus!==undefined?`-${probe.upstreamStatus}`:"");
      const identity=JSON.parse(probe.body??"null");
      if(probe.status!==200||identity?.coachUserId!==data.userId||identity?.sessionId!==parsed.data.id||identity?.targetRole!=="finance")
        throw Error("Finance identity not verified");
    } catch {
      try {await (context.supabase as any).rpc("coach_pov_end",{_session:parsed.data.id});} catch {/* grant expires */}
      throw Error(`Couldn't verify the finance workspace. Please retry. (POV-${stage})`);
    }
    return parsed.data;
  });
