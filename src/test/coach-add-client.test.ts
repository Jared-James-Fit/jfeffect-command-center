import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { FakeDb } from "./helpers/fake-supabase";
const { adminRpc, adminFrom } = vi.hoisted(() => ({adminRpc: vi.fn(), adminFrom: vi.fn()}));
vi.mock("@/integrations/supabase/client.server", () => ({supabaseAdmin: {rpc: adminRpc, from: adminFrom, auth: {admin: {}}}}));
import { prepare, readOnboarding, manageInvitation } from "@/lib/account-onboarding.server";
import { clientSetupScope, requireOwnClientSetup } from "@/lib/client-setup-scope.server";

const own = "own-client", other = "other-client", actor = "coach-login";
function fixture(role = "coach", status = "Active", verified = true) {
  const db = new FakeDb({
    user_roles:[{user_id: actor,role}],
    coaches:[{id:"own-roster",user_id:actor,status,archived:false},{id:"other-roster",user_id:"other-login",status:"Active",archived:false},{id:"gone",user_id:null,status:"Archived",archived:true}],
    clients:[
      {id:own,assigned_coach_id:"own-roster",status:"Active",service_tier:"coaching",archived:false,prepared_member_id:null,email:"client@example.test",phone:null,user_id:null,onboarding:{}},
      {id:other,assigned_coach_id:"other-roster",status:"Active",service_tier:"coaching",archived:false,prepared_member_id:null},
      {id:"archived",assigned_coach_id:"own-roster",status:"Archived",service_tier:"coaching",archived:true,prepared_member_id:null},
      {id:"member",assigned_coach_id:"own-roster",status:"Member",service_tier:"self_serve",archived:false,prepared_member_id:null},
    ],
  });
  vi.spyOn(db,"rpc").mockResolvedValue({data:verified,error:null} as any);
  adminFrom.mockImplementation(table=>db.from(table));
  return {ctx:{supabase:db,userId:actor} as any,db};
}
beforeEach(()=>vi.resetAllMocks());
describe("coach adds and invites their own clients",()=>{
  it("keeps the coach's own roster by default and ignores callAccess/handling",async()=>{
    const {ctx}=fixture();
    adminRpc.mockResolvedValue({data:{kind:"client",id:own,existing:false},error:null});
    await expect(prepare(ctx,{kind:"client",id:own,name:"New client",callAccess:true,handling:true})).resolves.toMatchObject({id:own});
    expect(adminRpc).toHaveBeenCalledWith("prepare_account",expect.objectContaining({_kind:"client",_actor:actor,_fields:expect.objectContaining({coachId:"own-roster",callAccess:false})}));
    expect(adminRpc.mock.calls[0][1]._fields.handling).toBeUndefined();
  });
  it("does not reveal duplicate accounts outside the roster",async()=>{
    const {ctx}=fixture();
    adminRpc.mockResolvedValue({data:{kind:"client",id:other,existing:true},error:null});
    await expect(prepare(ctx,{kind:"client",id:own,name:"Client"})).rejects.toThrow("existing account");
    adminRpc.mockResolvedValue({data:{kind:"staff",id:"another",existing:true},error:null});
    await expect(prepare(ctx,{kind:"client",id:own,name:"Client"})).rejects.toThrow("existing account");
  });
  it("denies noncoaches, suspended coaches, unverified sessions, and team-account creation",async()=>{
    for(const [role,status,verified] of [["client","Active",true],["coach","Suspended",true],["coach","Active",false]] as const){
      await expect(clientSetupScope(fixture(role,status,verified).ctx)).rejects.toThrow();
    }
    const {ctx}=fixture();
    await expect(prepare(ctx,{kind:"staff",id:"new",name:"Staff"})).rejects.toThrow("administrator");
    expect(adminRpc).not.toHaveBeenCalled();
  });
  it("opens own invitations without access to any other account or member",async()=>{
    const {ctx}=fixture();
    await expect(readOnboarding(ctx,{kind:"client",id:own})).resolves.toMatchObject({action:"Send invitation",canEditContact:false});
    for(const id of [other,"archived","member","missing"]){
      await expect(requireOwnClientSetup(ctx,id,"own-roster")).rejects.toThrow();
      await expect(manageInvitation(ctx,{kind:"client",id},"copy")).rejects.toThrow();
    }
    await expect(readOnboarding(ctx,{kind:"member",id:own})).rejects.toThrow();
  });
  it("lets a coach hand a brand-new client to another active coach, never an unavailable one",async()=>{
    const {ctx}=fixture();
    adminRpc.mockResolvedValue({data:{kind:"client",id:"fresh",existing:false},error:null});
    await expect(prepare(ctx,{kind:"client",id:"fresh",name:"C",coachId:"other-roster"})).resolves.toMatchObject({id:"fresh"});
    expect(adminRpc.mock.calls[0][1]._fields.coachId).toBe("other-roster");
    await expect(prepare(ctx,{kind:"client",id:"x",name:"C",coachId:"gone"})).rejects.toThrow("not available");
    adminRpc.mockResolvedValue({data:{kind:"client",id:own,existing:true},error:null});
    await expect(prepare(ctx,{kind:"client",id:"y",name:"C",coachId:"other-roster"})).rejects.toThrow("existing account");
  });
  it("defaults an admin's new client to the default coach",async()=>{
    const {ctx}=fixture("admin");
    const db=new FakeDb({business_owners:[{user_id:actor,created_at:"2026-01-01"}],coaches:[{id:"own-roster",user_id:actor,status:"Active",archived:false}]});
    adminFrom.mockImplementation(t=>db.from(t));
    adminRpc.mockResolvedValue({data:{kind:"client",id:"n",existing:false},error:null});
    await prepare(ctx,{kind:"client",id:"n",name:"A"});
    expect(adminRpc.mock.calls[0][1]._fields.coachId).toBe("own-roster");
  });
  it("preserves the admin path",async()=>{
    const {ctx}=fixture("admin");
    adminRpc.mockResolvedValue({data:{kind:"client",id:other,existing:false},error:null});
    await expect(prepare(ctx,{kind:"client",id:other,name:"Admin client",coachId:"other-roster"})).resolves.toMatchObject({id:other});
    expect(adminRpc.mock.calls[0][1]._fields.coachId).toBe("other-roster");
  });
  it("exposes Add client and the same invitation setup on the real coach screens",()=>{
    const read=(p:string)=>readFileSync(p,"utf8");
    expect(read("src/routes/_authenticated/admin/clients.index.tsx")).toContain('(isAdmin || role === "coach") && (!viewOnly || canEditCoachPov(coachPov))');
    expect(read("src/components/clients/add-client-dialog.tsx")).toContain('const coachCreating = role === "coach"');
    expect(read("src/route-pages/_authenticated/admin/clients.$id.tsx")).toContain('loginRole === "coach" && !form.prepared_member_id');
  });
});
