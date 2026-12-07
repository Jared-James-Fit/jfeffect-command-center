import { describe, expect, it } from "vitest";
import { availableRecipients, incomingCount, type RosterBoard } from "@/lib/coach-roster";

const base: RosterBoard = { teamName: "JF Effect", ownerName: "Owner", isAdmin: false, selfCoachId: "a",
  coaches: [{ id:"a",name:"Ana",role:"coach",avatar:null,count:1 },{ id:"b",name:"Ben",role:"coach",avatar:null,count:0 }],
  clients: [{id:"client",name:"Client",coachId:"a"}],
  requests: [{id:"one",name:"Client",fromName:"Ben",toName:"Ana",createdAt:"2026-12-06",status:"pending",canRespond:true,canCancel:false},
    {id:"two",name:"Client 2",fromName:"Ana",toName:"Ben",createdAt:"2026-12-06",status:"pending",canRespond:false,canCancel:true},
    {id:"three",name:"Client 3",fromName:"Ben",toName:"Ana",createdAt:"2026-12-06",status:"accepted",canRespond:true,canCancel:false}]
};
describe("coaching roster",()=>{
  it("offers other coaches, not the current coach or a client outside the roster",()=>{
    expect(availableRecipients(base,"client").map(c=>c.id)).toEqual(["b"]);
    expect(availableRecipients(base,"unknown")).toEqual([]);
  });
  it("allows the owner to request an unassigned client for their own roster",()=>{
    const board={...base,isAdmin:true,clients:[{id:"client",name:"Client",coachId:null}]};
    expect(availableRecipients(board,"client").map(c=>c.id)).toEqual(["a","b"]);
  });
  it("counts only actionable incoming requests",()=>expect(incomingCount(base)).toBe(1));
});