import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { RequirementStatus } from "@/lib/requirements/engine";

export type StaffFormRequirement = {
  key: string; clientId: string; name: string; title: string;
  complete: boolean; status?: RequirementStatus; occurrence?: string; acceptedAt?: string | null; recordId?: string;
};

/** Read-only view of account requirements from the one requirements engine
 * (src/lib/requirements), never an assignment or an acceptance. Authorization
 * is checked before any privileged cross-account read. Native form requests
 * retain form-response-status.ts as their source of truth. */
export const listStaffFormRequirements = createServerFn({method:"GET"})
  .middleware([requireSupabaseAuth])
  .inputValidator((input:unknown)=>z.object({clientId:z.string().uuid().optional()}).parse(input))
  .handler(async ({context,data})=>{
    const {readStaffFormRequirements}=await import("@/lib/staff-form-requirements.server");
    return readStaffFormRequirements(context,data);
  });

/** Read one accepted document for an account the caller may see (team documents: the admin only). */
export const getStaffFormAcceptanceEvidence=createServerFn({method:"GET"})
  .middleware([requireSupabaseAuth])
  .inputValidator((input:unknown)=>z.object({clientId:z.string().uuid(),id:z.string().uuid()}).parse(input))
  .handler(async({context,data})=>{
    const {whoIsAsking,assertStaffReader}=await import("@/lib/requirements/requirements.server");
    const caller=await whoIsAsking(context);
    assertStaffReader(caller);
    if(!caller.admin && !caller.viewer && !caller.coachedClientIds.has(data.clientId)) throw new Error("Forbidden");
    const {supabaseAdmin}=await import("@/integrations/supabase/client.server");
    const db=supabaseAdmin as any;
    const {data:target,error}=await db.from("clients").select("user_id").eq("id",data.clientId).maybeSingle();
    if(error || !target?.user_id) throw new Error("Account not available");
    const {data:record,error:recordError}=await db.from("legal_acceptances").select("rendered_snapshot,signature_method,acknowledgement_text,typed_name,document:legal_documents(audience)").eq("id",data.id).eq("user_id",target.user_id).single();
    if(recordError || !record) throw new Error("Accepted document not available");
    const doc=Array.isArray(record.document)?record.document[0]:record.document;
    if(doc?.audience==="staff" && !caller.admin) throw new Error("Forbidden");
    return {snapshot:record.rendered_snapshot as string|null,method:record.signature_method as string|null,acknowledgement:record.acknowledgement_text as string|null,typedName:(record.typed_name as string|null)??null};
  });
