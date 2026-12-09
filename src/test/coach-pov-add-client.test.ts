import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { canEditCoachPov } from "@/lib/pov/coach-pov-browser";
import { COACH_POV_SERVER_FNS, allowedCoachPovRequest } from "@/lib/pov/coach-pov-transport";

const read = (path:string) => readFileSync(path,"utf8");
const now=Date.parse("2026-12-08T20:00:00Z");
const grant={id:"grant",coachId:"coach",coachUserId:"user",name:"Coach A",
  mode:"edit" as const,targetRole:"coach" as const,
  expiresAt:"2026-12-08T20:10:00Z",editUntil:"2026-12-08T20:05:00Z"};

describe("coach POV client creation",()=>{
  it("only enables the action for a live coach edit grant",()=>{
    expect(canEditCoachPov(grant,now)).toBe(true);
    expect(canEditCoachPov({...grant,mode:"view"},now)).toBe(false);
    expect(canEditCoachPov({...grant,targetRole:"finance"},now)).toBe(false);
    expect(canEditCoachPov(grant,now+5*60_000)).toBe(false);
    expect(canEditCoachPov({...grant,expiresAt:"2026-12-08T19:59:00Z"},now)).toBe(false);
    expect(canEditCoachPov(null,now)).toBe(false);
  });
  it("uses a dedicated server action without opening generic writes",()=>{
    expect(COACH_POV_SERVER_FNS.has("prepareCoachPovClientFn")).toBe(true);
    expect(COACH_POV_SERVER_FNS.has("prepareAccount")).toBe(false);
    expect(allowedCoachPovRequest("/rest/v1/clients","POST")).toBe(false);
    expect(allowedCoachPovRequest("/rest/v1/rpc/coach_pov_prepare_client","POST")).toBe(false);
    const fn=read("src/lib/pov/coach-pov-session.functions.ts");
    expect(fn).toContain('rpc("coach_pov_prepare_client"');
    const sql=read("drizzle/migrations/0042_coach_pov_add_client.sql");
    expect(sql).toContain("public._coach_pov_require_edit(_session)");
    expect(sql).toContain("'coachId',s.coach_id");
    expect(sql).toContain("assigned_coach_id=s.coach_id");
    expect(sql).toContain("'client_create',c.id");
    expect(sql).toContain("s.actor_user_id");
    const journal=JSON.parse(read("drizzle/migrations/meta/_journal.json"));
    expect(journal.entries.some((entry:{tag:string})=>entry.tag==="0042_coach_pov_add_client")).toBe(true);
  });
});
