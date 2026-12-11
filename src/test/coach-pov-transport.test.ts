import {describe,it,expect,vi,beforeEach,afterEach} from "vitest";
import {allowedCoachPovRequest,coachPovReadHeaders,COACH_POV_PROOF} from "@/lib/pov/coach-pov-transport";
import {scopedCoachRead} from "@/lib/pov/coach-pov-transport.server";
const id="40000000-0000-0000-0000-000000000001";
beforeEach(()=>{vi.stubEnv("SUPABASE_URL","https://db.example.test");vi.stubEnv("SUPABASE_PUBLISHABLE_KEY","public-key");});
afterEach(()=>vi.unstubAllEnvs());
describe("coach POV read transport",()=>{
 it("allows ordinary reads and exact reviewed RPCs only",()=>{
  expect(allowedCoachPovRequest("/rest/v1/clients?select=id","GET")).toBe(true);
  expect(allowedCoachPovRequest("/rest/v1/rpc/admin_clients_directory","POST")).toBe(true);
  for (const rpc of ["community_admin_pulse","community_series_overview","community_comments","community_reports_open","crew_people","task_team_members"]) expect(allowedCoachPovRequest("/rest/v1/rpc/"+rpc,"POST")).toBe(true);
  for (const rpc of ["community_mark_seen","community_create_note","community_moderate","community_moderation_settings_set","crew_invite","task_create"]) expect(allowedCoachPovRequest("/rest/v1/rpc/"+rpc,"POST")).toBe(false);
  for (const [path,method] of [["/rest/v1/clients","PATCH"],["/rest/v1/clients","POST"],["/rest/v1/rpc/mark_read","GET"],["/rest/v1/rpc/admin_pov_start","POST"],["/auth/v1/user","GET"],["/storage/v1/object/private/a","GET"],["/rest/v1/../auth/v1/user","GET"],["//other.example/rest/v1/clients","GET"]]) expect(allowedCoachPovRequest(path,method)).toBe(false);
 });
 it("drops actor/finance/schema override and write preference headers",()=>{
  const h=coachPovReadHeaders(new Headers({"authorization":"secret","x-jf-admin-view":"1","accept-profile":"private","prefer":"return=representation,count=exact","range":"0-9"}));
  expect(h).toEqual({prefer:"count=exact",range:"0-9"});
 });
 it("never returns unscoped admin results if the hook is missing or wrong",async()=>{
  for (const proof of [undefined,"different"]){
   const send=vi.fn(async()=>new Response('[{"private":"admin data"}]',{headers:proof?{[COACH_POV_PROOF]:proof}:{}}));
   const result=await scopedCoachRead("Bearer admin",id,{path:"/rest/v1/clients",method:"GET",headers:{}},send);
   expect(result.status).toBe(403);expect(result.body).not.toContain("admin data");
  }
 });
 it("keeps the optional legacy service table missing without exposing unproved data",async()=>{
  const req={path:"/rest/v1/client_service_organization?select=client_id,settings",method:"GET" as const,headers:{}};
  const result=await scopedCoachRead("Bearer admin",id,req,vi.fn(async()=>new Response("private-error",{status:404})));
  expect(result.status).toBe(404);
  expect(JSON.parse(result.body!).code).toBe("PGRST205");
  expect(result.body).not.toContain("private-error");
  for(const [status,proof] of [[200,undefined],[401,undefined],[403,undefined],[404,"different"]] as const){
   const refused=await scopedCoachRead("Bearer admin",id,req,vi.fn(async()=>new Response("private-data",{status,headers:proof?{[COACH_POV_PROOF]:proof}:{}})));
   expect(refused.status).toBe(403);
   expect(refused.body).not.toContain("private-data");
  }
  const other=await scopedCoachRead("Bearer admin",id,{...req,path:"/rest/v1/clients"},vi.fn(async()=>new Response("private-error",{status:404})));
  expect(other.status).toBe(403);
 });
 it("returns only the response proved by the same grant",async()=>{
  const send=vi.fn(async()=>new Response('[{"name":"Coach client"}]',{headers:{[COACH_POV_PROOF]:id,"content-type":"application/json","content-range":"0-0/1"}}));
  const result=await scopedCoachRead("Bearer admin",id,{path:"/rest/v1/clients",method:"GET",headers:{}},send);
  expect(result.status).toBe(200);expect(result.body).toContain("Coach client");
  expect(result.headers["content-range"]).toBe("0-0/1");
 });
 it("does not contact the database for mutations",async()=>{
  const send=vi.fn();
  const result=await scopedCoachRead("Bearer admin",id,{path:"/rest/v1/clients",method:"POST",headers:{},body:"{}"},send);
  expect(result.status).toBe(403);expect(send).not.toHaveBeenCalled();
 });
 it("works on Workers that reject redirect:error before any network request",async()=>{
  const send=vi.fn(async (_url:RequestInfo|URL, init?:RequestInit)=>{
   if(init?.redirect==="error")throw new TypeError("redirect:error is not supported");
   expect(init?.redirect).toBe("manual");
   expect(init?.cache).toBe("no-store");
   expect(new Headers(init?.headers).get("cache-control")).toBe("private, no-store, no-cache");
   return new Response(JSON.stringify({coachUserId:"fixture-coach",sessionId:id}),{headers:{[COACH_POV_PROOF]:id}});
  });
  const result=await scopedCoachRead("Bearer admin",id,{path:"/rest/v1/rpc/coach_pov_read_identity",method:"GET",headers:{}},send as typeof fetch);
  expect(result.status).toBe(200);
  expect(JSON.parse(result.body!)).toEqual({coachUserId:"fixture-coach",sessionId:id});
  expect(send).toHaveBeenCalledTimes(1);
 });
 it("never follows a redirect or accepts a response with even a valid proof on a redirect",async()=>{
  const send=vi.fn(async()=>new Response("private-data",{status:302,headers:{location:"https://example.invalid/",[COACH_POV_PROOF]:id}}));
  const result=await scopedCoachRead("Bearer admin",id,{path:"/rest/v1/clients",method:"GET",headers:{}},send);
  expect(result.failure).toBe("redirect");expect(result.upstreamStatus).toBe(302);
  expect(result.body).not.toContain("private-data");
  expect(send).toHaveBeenCalledTimes(1);
 });
 it("distinguishes safe diagnostics without returning upstream errors or unscoped data",async()=>{
  const req={path:"/rest/v1/rpc/coach_pov_read_identity",method:"GET" as const,headers:{}};
  const network=await scopedCoachRead("Bearer admin",id,req,vi.fn(async()=>{throw Error("secret bearer or URL");}));
  const upstream=await scopedCoachRead("Bearer admin",id,req,vi.fn(async()=>new Response("private-error",{status:401})));
  const missing=await scopedCoachRead("Bearer admin",id,req,vi.fn(async()=>new Response("private-data",{status:200})));
  expect(network.failure).toBe("network");
  expect(upstream.failure).toBe("upstream");expect(upstream.upstreamStatus).toBe(401);
  expect(missing.failure).toBe("scope_proof");expect(missing.upstreamStatus).toBe(200);
  for(const result of [network,upstream,missing]){
   expect(result.status).toBe(403);expect(result.body).not.toMatch(/secret|private-data|private-error/);
  }
 });
});

it("only sends the finance admin-view request through the verified scope hook when explicitly requested",async()=>{
 const calls:Headers[]=[];
 const send=vi.fn(async (_input:RequestInfo|URL,init?:RequestInit)=>{
  calls.push(new Headers(init?.headers));
  return new Response("[]",{headers:{[COACH_POV_PROOF]:id}});
 });
 await scopedCoachRead("Bearer admin",id,{path:"/rest/v1/clients",method:"GET",headers:{"x-jf-admin-view":"1"}},send as typeof fetch);
 await scopedCoachRead("Bearer admin",id,{path:"/rest/v1/clients",method:"GET",headers:{},adminView:true},send as typeof fetch);
 expect(calls[0].get("x-jf-admin-view")).toBeNull();
 expect(calls[1].get("x-jf-admin-view")).toBe("1");
 expect(calls[1].get("x-jf-coach-pov")).toBe(id);
});
