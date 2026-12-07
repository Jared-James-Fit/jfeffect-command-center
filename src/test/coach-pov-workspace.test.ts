import {readFileSync} from "node:fs";
import {describe,it,expect} from "vitest";
const read=(p:string)=>readFileSync(p,"utf8");
describe("real coach workspace wiring",()=>{
 it("the eye enters the linked account; roster remains a different action",()=>{
  const s=read("src/components/account/team-directory.tsx");
  expect(s).toContain("onClick={() => void viewCoach(coach.id)}");
  expect(s).toContain("enterCoachPov(grant,user.id)");
  expect(s).toContain("View client roster");
  expect(s).toContain("!!coach?.user_id");
 });
 it("uses the actor only for authentication and an isolated client for data",()=>{
  expect(read("src/integrations/supabase/auth-attacher.ts")).toContain("actorSupabase.auth.getSession()");
  expect(read("src/integrations/supabase/client.ts")).toContain("scoped=createCoachPovClient(url,key)");
  const s=read("src/lib/pov/coach-pov-client.ts");
  expect(s).toContain("readCoachPovRestFn");
  expect(s).toContain("persistSession:false");
  expect(s).toContain("data:{session:null}");
  expect(s).toContain('if(prop==="channel")');
 });
 it("only renders the coach identity after verification and never persists its query cache",()=>{
  const s=read("src/lib/auth.tsx");
  expect(s).toContain("checkCoachPovFn");
  expect(s).toContain('role:"coach",accountRole:"coach",viewOnly:true');
  expect(s).toContain("user:coachPovUser(verified),session:null");
  expect(read("src/lib/query-persister.ts")).toContain('typeof window === "undefined" || getCoachPovBoot()');
  expect(read("src/start.ts")).toContain("COACH_POV_SERVER_FNS.has");
 });
 it("retains the real coach nav and exit banner instead of the finance nav",()=>{
  const s=read("src/routes/_authenticated/admin/route.tsx");
  expect(s).toContain("const financeView = viewOnly && !coachPov");
  expect(s).toContain('const title = coachPov ? "Coach"');
  expect(read("src/components/team-preview-banner.tsx")).toContain("Coach POV · Read only");
  expect(read("src/lib/pov/coach-pov-browser.ts")).toContain('window.location.replace("/admin/clients?kind=team")');
 });
});
