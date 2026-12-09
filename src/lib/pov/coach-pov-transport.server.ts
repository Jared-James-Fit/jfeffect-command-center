import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { allowedCoachPovRequest, coachPovReadHeaders, COACH_POV_HEADER, COACH_POV_PROOF, COACH_POV_REFUSAL, COACH_POV_UUID, type CoachPovRestRequest } from "./coach-pov-transport";

export type ScopedReadFailure = "configuration" | "invalid_request" | "network" | "redirect" | "upstream" | "scope_proof" | "response_body";
export type ScopedResponse = { status: number; headers: Record<string,string>; body: string | null; failure?: ScopedReadFailure; upstreamStatus?: number };
const reject = (failure: ScopedReadFailure = "invalid_request", upstreamStatus?: number): ScopedResponse => ({
  status: 403,
  headers: {"content-type":"application/json","cache-control":"private, no-store"},
  body: JSON.stringify({code:"42501",message:COACH_POV_REFUSAL}),
  failure,
  ...(upstreamStatus === undefined ? {} : { upstreamStatus }),
});

/** Never return any data unless the real DB hook confirms this exact grant. */
export async function scopedCoachRead(
  authorization: string | null, grantId: string, request: CoachPovRestRequest,
  send: typeof fetch = fetch,
): Promise<ScopedResponse> {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!base || !key) return reject("configuration");
  if (!authorization?.startsWith("Bearer ") || !COACH_POV_UUID.test(grantId) ||
      !allowedCoachPovRequest(request.path,request.method) ||
      (request.body && (request.method !== "POST" || request.body.length > 100000))) return reject();
  const headers = new Headers(coachPovReadHeaders(new Headers(request.headers)));
  headers.set("authorization",authorization);
  headers.set("apikey",key);
  headers.set(COACH_POV_HEADER,grantId);
  // Only the verified finance grant may use the finance login's existing read capability.
  if(request.adminView)headers.set("x-jf-admin-view","1");
  headers.set("accept-profile","public");
  headers.set("cache-control","private, no-store, no-cache");
  headers.set("pragma","no-cache");
  if (request.method === "POST") {
    headers.set("content-profile","public");
    headers.set("content-type","application/json");
  }
  // Cloudflare Workers before the fetch_redirect_error compatibility flag
  // reject redirect:"error" before making even a successful HTTP request.
  // Manual mode is supported on older Workers. Reject ALL redirects without
  // following them, so the authenticated grant can never leave this origin.
  let response: Response;
  try {
    response = await send(new URL(request.path,base), {
      method:request.method, headers, body:request.method==="POST" ? request.body ?? "{}" : undefined,
      cache:"no-store", redirect:"manual",
    });
  } catch {
    // Never send the token, upstream body, URL or personal details to logs.
    return reject("network");
  }
  if (response.redirected || response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    return reject("redirect",response.status);
  }
  // Errors may be emitted before the database pre-request hook; preserve only
  // a sanitized diagnostic, never a potentially unscoped response body.
  if (response.headers.get(COACH_POV_PROOF) !== grantId) {
    // A deployment without the old service-organization table can return 404
    // before PostgREST runs the scope hook. The directory already treats this
    // optional legacy relation as absent (canonical settings live in activity
    // events). Preserve only a synthetic missing-table error, never its body.
    // All successful reads, wrong proofs and other errors still fail closed.
    if (response.status === 404 && !response.headers.has(COACH_POV_PROOF) &&
        request.method === "GET" &&
        request.path.split("?")[0] === "/rest/v1/client_service_organization") {
      return {
        status: 404,
        headers: {"content-type":"application/json","cache-control":"private, no-store"},
        body: JSON.stringify({code:"PGRST205",message:"Optional legacy service organization table unavailable"}),
        failure:"upstream", upstreamStatus:404,
      };
    }
    return reject(response.ok ? "scope_proof" : "upstream",response.status);
  }
  const out: Record<string,string> = {"cache-control":"private, no-store"};
  for (const h of ["content-type","content-range","range-unit","preference-applied"]) {
    const value=response.headers.get(h); if(value) out[h]=value;
  }
  try {
    return {status:response.status,headers:out,body:request.method==="HEAD" || response.status===204 || response.status===205 ? null : await response.text()};
  } catch {
    return reject("response_body",response.status);
  }
}

export function scopedResponse(value: ScopedResponse): Response {
  return new Response(value.body,{status:value.status,headers:value.headers});
}

/** A server-only Supabase client for the explicitly reviewed directory handler.
 * It has no target token or session; its REST requests always use the proxy.
 */
export function coachReadClient(authorization: string, grantId: string, adminView = false) {
  const base = process.env.SUPABASE_URL!;
  return createClient<Database>(base,process.env.SUPABASE_PUBLISHABLE_KEY!,{
    auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
    global:{fetch:async (input,init)=>{
      const request=new Request(input,init);
      const url=new URL(request.url);
      if (url.origin !== new URL(base).origin) return scopedResponse(reject());
      const method=request.method;
      if (method!=="GET" && method!=="HEAD" && method!=="POST") return scopedResponse(reject());
      return scopedResponse(await scopedCoachRead(authorization,grantId,{
        path:url.pathname+url.search,method,headers:coachPovReadHeaders(request.headers),adminView,
        ...(method==="POST"?{body:await request.text()}:{}),
      }));
    }},
  });
}
