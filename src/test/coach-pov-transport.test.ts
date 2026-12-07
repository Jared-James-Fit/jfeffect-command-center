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
});
