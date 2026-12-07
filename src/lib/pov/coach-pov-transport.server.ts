import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { allowedCoachPovRequest, coachPovReadHeaders, COACH_POV_HEADER, COACH_POV_PROOF, COACH_POV_REFUSAL, COACH_POV_UUID, type CoachPovRestRequest } from "./coach-pov-transport";

export type ScopedResponse = { status: number; headers: Record<string,string>; body: string | null };
const reject = (): ScopedResponse => ({status:403,headers:{"content-type":"application/json"},body:JSON.stringify({code:"42501",message:COACH_POV_REFUSAL})});

/** Never return any data unless the real DB hook confirms this exact grant. */
export async function scopedCoachRead(
  authorization: string | null, grantId: string, request: CoachPovRestRequest,
  send: typeof fetch = fetch,
): Promise<ScopedResponse> {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!base || !key || !authorization?.startsWith("Bearer ") || !COACH_POV_UUID.test(grantId) ||
      !allowedCoachPovRequest(request.path,request.method) ||
      (request.body && (request.method !== "POST" || request.body.length > 100000))) return reject();
  const headers = new Headers(coachPovReadHeaders(new Headers(request.headers)));
  headers.set("authorization",authorization);
  headers.set("apikey",key);
  headers.set(COACH_POV_HEADER,grantId);
  headers.set("accept-profile","public");
  if (request.method === "POST") {
    headers.set("content-profile","public");
    headers.set("content-type","application/json");
  }
  const response = await send(new URL(request.path,base), {
    method:request.method, headers, body:request.method==="POST" ? request.body ?? "{}" : undefined,
    cache:"no-store", redirect:"error",
  });
  if (response.headers.get(COACH_POV_PROOF) !== grantId) return reject();
  const out: Record<string,string> = {"cache-control":"no-store"};
  for (const h of ["content-type","content-range","range-unit","preference-applied"]) {
    const value=response.headers.get(h); if(value) out[h]=value;
  }
  return {status:response.status,headers:out,body:request.method==="HEAD" || response.status===204 || response.status===205 ? null : await response.text()};
}

export function scopedResponse(value: ScopedResponse): Response {
  return new Response(value.body,{status:value.status,headers:value.headers});
}

/** A server-only Supabase client for the explicitly reviewed directory handler.
 * It has no target token or session; its REST requests always use the proxy.
 */
export function coachReadClient(authorization: string, grantId: string) {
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
        path:url.pathname+url.search,method,headers:coachPovReadHeaders(request.headers),
        ...(method==="POST"?{body:await request.text()}:{}),
      }));
    }},
  });
}
