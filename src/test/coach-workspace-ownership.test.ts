import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { FakeDb } from "./helpers/fake-supabase";
import { clientSetupScope, requireOwnClientSetup } from "@/lib/client-setup-scope.server";
import { requireStaffGroup, requireOwnGroupRecipients } from "@/lib/staff-group-scope.server";
import { allowedGroup, canManageOwnedGroup } from "@/lib/group-workspace-scope";
import { shouldPersistQueryKey } from "@/lib/query-persister";

function world(role = "coach", status = "Active", verified = true) {
  const db = new FakeDb({
    user_roles: [{ user_id:"coach-login", role }],
    coaches: [{ id:"own-roster", user_id:"coach-login", status, archived:false }],
    clients: [
      {id:"own", user_id:"own-login", assigned_coach_id:"own-roster", status:"Active", service_tier:"coaching", archived:false, prepared_member_id:null},
      {id:"other", user_id:"other-login", assigned_coach_id:"other-roster", status:"Active", service_tier:"coaching", archived:false, prepared_member_id:null},
      {id:"archived", user_id:"archived-login", assigned_coach_id:"own-roster", status:"Archived", service_tier:"coaching", archived:true, prepared_member_id:null},
      {id:"member", user_id:"member-login", assigned_coach_id:"own-roster", status:"Member", service_tier:"self_serve", archived:false, prepared_member_id:null},
    ],
    chat_groups:[
      {id:"3", created_by:"owner", kind:"group", archived:false, permission_mode:"everyone"},
      {id:"owned", created_by:"coach-login", kind:"group", archived:false, permission_mode:"everyone"},
      {id:"shared", created_by:"owner", kind:"group", archived:false, permission_mode:"everyone"},
      {id:"shared-admin", created_by:"owner", kind:"group", archived:false, permission_mode:"admins_only"},
      {id:"read-only", created_by:"coach-login", kind:"group", archived:false, permission_mode:"read_only"},
    ],
    chat_group_members:[
      {group_id:"shared", user_id:"coach-login", role:"member"},
      {group_id:"shared-admin", user_id:"coach-login", role:"admin"},
    ],
  });
  vi.spyOn(db,"rpc").mockResolvedValue({data:verified,error:null} as any);
  return { ctx:{supabase:db,userId:"coach-login"} as any,db };
}
describe("coach workspace ownership",()=>{
  it("uses only the authenticated active coach's roster", async ()=>{
    const {ctx}=world();
    expect(await clientSetupScope(ctx)).toEqual({admin:false,coachId:"own-roster"});
    await expect(requireOwnClientSetup(ctx,"own","own-roster")).resolves.toMatchObject({id:"own"});
    for(const id of ["other","archived","member","missing"]) await expect(requireOwnClientSetup(ctx,id,"own-roster")).rejects.toThrow();
    await expect(requireOwnClientSetup(ctx,"other","other-roster")).rejects.toThrow();
    await expect(clientSetupScope(world("coach","Suspended").ctx)).rejects.toThrow();
    await expect(clientSetupScope(world("coach","Active",false).ctx)).rejects.toThrow();
    await expect(clientSetupScope(world("client").ctx)).rejects.toThrow();
    expect(await clientSetupScope(world("admin").ctx)).toEqual({admin:true,coachId:null});
  });
  it("does not disclose or manage unrelated groups, even if old RLS returns them", async ()=>{
    const {ctx}=world();
    await expect(requireStaffGroup(ctx,"3","manage")).rejects.toThrow();
    await expect(requireStaffGroup(ctx,"3","post")).rejects.toThrow();
    await expect(requireStaffGroup(ctx,"owned","manage")).resolves.toMatchObject({coachId:"own-roster"});
    await expect(requireStaffGroup(ctx,"shared","post")).resolves.toBeDefined();
    await expect(requireStaffGroup(ctx,"shared","manage")).rejects.toThrow();
    await expect(requireStaffGroup(ctx,"shared-admin","manage")).resolves.toBeDefined();
    await expect(requireStaffGroup(ctx,"read-only","post")).rejects.toThrow();
  });
  it("limits recipient selection to active assigned coaching clients", async ()=>{
    const {ctx}=world();
    await expect(requireOwnGroupRecipients(ctx,["own-login","coach-login"])).resolves.toBeUndefined();
    for(const id of ["other-login","archived-login","member-login","unknown"]) await expect(requireOwnGroupRecipients(ctx,[id])).rejects.toThrow();
  });
  it("keeps group ownership, membership, and management distinct",()=>{
    const g={id:"3",created_by:"owner"};
    expect(allowedGroup(g,"coach-login",[])).toBe(false);
    expect(allowedGroup(g,"coach-login",[{group_id:"3",role:"member"}])).toBe(true);
    expect(canManageOwnedGroup(g,"coach-login",[{group_id:"3",role:"member"}])).toBe(false);
    expect(canManageOwnedGroup(g,"coach-login",[{group_id:"3",role:"admin"}])).toBe(true);
    expect(allowedGroup(g,"owner",[])).toBe(true);
    expect(allowedGroup(g,undefined,[],true)).toBe(false);
  });
  it("does not restore private group caches from disk",()=>{
    for(const key of ["chat-groups","group-messages","group-members","group-last-messages","mass-groups"]) expect(shouldPersistQueryKey([key,"coach-login"])).toBe(false);
  });
  it("offers Add client on the actual coach directory without granting administrative account creation",()=>{
    const read=(p:string)=>readFileSync(p,"utf8");
    expect(read("src/routes/_authenticated/admin/clients.index.tsx")).toContain('(isAdmin || role === "coach") && !viewOnly && kind === "clients"');
    expect(read("src/lib/account-onboarding.server.ts")).toContain('coachId: scope.coachId');
    expect(read("src/lib/account-onboarding.server.ts")).toContain('!scope.admin && kind !== "client"');
    expect(read("src/route-pages/_authenticated/admin/messages.tsx")).toContain('listViewerCoachingGroups(user!.id, true)');
    expect(read("src/routes/_authenticated/admin/settings.tsx")).not.toContain("Make me admin");
  });
});
