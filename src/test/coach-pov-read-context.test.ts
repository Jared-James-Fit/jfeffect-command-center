import {describe,expect,it,vi} from "vitest";
import {scopeCoachPovRead} from "@/lib/pov/coach-pov-read-context.server";
const session="10000000-0000-0000-0000-000000000001";
const coachId="20000000-0000-0000-0000-000000000001";
const coachUserId="30000000-0000-0000-0000-000000000001";
const actorUserId="40000000-0000-0000-0000-000000000001";
function fixture(patch:Record<string,unknown>={},error:unknown=null){
 const rpc=vi.fn(async()=>({data:{id:session,coachId,coachUserId,expiresAt:"2099-01-01T00:00:00Z",...patch},error}));
 const actor={supabase:{rpc} as any,userId:actorUserId,claims:{sub:actorUserId}};
 const scoped={from:vi.fn()} as any;
 const make=vi.fn(()=>scoped);
 return {rpc,actor,scoped,make};
}
describe("reviewed server reads in coach POV",()=>{
 it("leaves ordinary callers unchanged",async()=>{
  const {actor,rpc,make}=fixture();
  expect(await scopeCoachPovRead(actor,null,null,make)).toEqual({context:actor,grant:null});
  expect(rpc).not.toHaveBeenCalled();expect(make).not.toHaveBeenCalled();
 });
 it("uses the verified target, never an arbitrary id or actor client",async()=>{
  const {actor,rpc,make,scoped}=fixture();
  const result=await scopeCoachPovRead(actor,session,"Bearer actor",make);
  expect(rpc).toHaveBeenCalledWith("coach_pov_check",{_session:session});
  expect(result.context.userId).toBe(coachUserId);
  expect(result.context.supabase).toBe(scoped);
  expect(result.context.claims.sub).toBe(actorUserId);
  expect(make).toHaveBeenCalledWith("Bearer actor",session);
 });
 it("fails closed on missing, expired, replaced or invalid grants",async()=>{
  for(const bad of [{id:coachId},{coachUserId:actorUserId},{coachId:"other"},{expiresAt:"2000-01-01T00:00:00Z"},{expiresAt:"bad"}]){
   const {actor,make}=fixture(bad);
   await expect(scopeCoachPovRead(actor,session,"Bearer actor",make)).rejects.toThrow("unavailable");
   expect(make).not.toHaveBeenCalled();
  }
  const {actor,make}=fixture({},Error("revoked"));
  await expect(scopeCoachPovRead(actor,session,"Bearer actor",make)).rejects.toThrow("unavailable");
  await expect(scopeCoachPovRead(actor,"invalid","Bearer actor",make)).rejects.toThrow("unavailable");
  await expect(scopeCoachPovRead(actor,session,null,make)).rejects.toThrow("unavailable");
  expect(make).not.toHaveBeenCalled();
 });
});

describe("finance grants are limited to reviewed reads",()=>{
 it("rejects finance by default and creates isolated finance clients only on opt-in",async()=>{
  const {actor,make}=fixture({targetRole:"finance",coachId:coachUserId});
  await expect(scopeCoachPovRead(actor,session,"Bearer actor",make)).rejects.toThrow("Finance POV");
  expect(make).not.toHaveBeenCalled();
  const read=await scopeCoachPovRead(actor,session,"Bearer actor",make,true);
  expect(read.context.userId).toBe(coachUserId);
  expect(read.context.povScoped).toBe(true);
  expect(read.context.povAdminRead).toBeDefined();
  expect(make).toHaveBeenCalledWith("Bearer actor",session);
  expect(make).toHaveBeenCalledWith("Bearer actor",session,true);
 });
});
