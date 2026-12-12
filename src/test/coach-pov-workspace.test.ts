import {readFileSync} from "node:fs";
import {describe,it,expect} from "vitest";
const read=(p:string)=>readFileSync(p,"utf8");
describe("real coach workspace wiring",()=>{
 it("the eye enters the linked account; roster remains a different action",()=>{
  const s=read("src/components/account/team-directory.tsx");
  expect(s).toContain("onClick={() => void viewCoach(coach.id, !coach.user_id)}");
  expect(s).toContain("enterCoachPov(grant,user.id)");
  expect(s).toContain("View client roster");
  expect(s).toContain("await previewCoach({data:{coachId:id}})");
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
  expect(s).toContain('role:finance?"admin":"coach",accountRole:finance?"finance":"coach",viewOnly:finance||!canEditCoachPov(verified)');
  expect(s).toContain("user:coachPovUser(verified),session:null");
  expect(read("src/lib/query-persister.ts")).toContain('typeof window === "undefined" || getCoachPovBoot()');
  expect(read("src/start.ts")).toContain("COACH_POV_SERVER_FNS.has");
 });
 it("retains the real coach nav and exit banner instead of the finance nav",()=>{
  const s=read("src/routes/_authenticated/admin/route.tsx");
  expect(s).toContain('const financeView = viewOnly && (!coachPov || coachPov.targetRole==="finance")');
  expect(s).toContain('coachPov.targetRole==="finance"?"Finance":"Coach"');
  expect(s).toContain("{coachPov && <CoachPovChrome />}");
  expect(s.indexOf("<CoachPovChrome />")).toBeLessThan(s.indexOf("<AppShell"));
  expect(read("src/components/pov/coach-pov-chrome.tsx")).toContain("Coach POV · View only");
  expect(read("src/lib/pov/coach-pov-browser.ts")).toContain(': "/admin/clients?kind=team");');
 });
 it("shares the client POV red frame, safe-area measurement and exit chrome",()=>{
  const client=read("src/components/client-pov-banner.tsx");
  const coach=read("src/components/pov/coach-pov-chrome.tsx");
  const shared=read("src/components/pov/account-pov-chrome.tsx");
  for(const screen of [client,coach]){
   expect(screen).toContain("<AccountPovFrame />");
   expect(screen).toContain("<AccountPovBanner");
  }
  expect(shared).toContain("data-pov-frame");
  expect(shared).toContain("var(--destructive)");
  expect(shared).toContain("pointer-events-none fixed inset-0");
  expect(shared).toContain('root.setAttribute("data-pov-banner-on", "")');
  expect(shared).toContain('root.style.setProperty("--pov-banner-h"');
  expect(shared).toContain('root.removeAttribute("data-pov-banner-on")');
  expect(shared).toContain("data-pov-exit");
  expect(coach).not.toContain("amber");
  expect(coach).toContain("data-coach-pov-edit-toggle");
  expect(coach).toContain('Coach POV · Editing as you');
 });
 it("does not replace a coach's Crew with the finance-only feed",()=>{
  const s=read("src/components/community/admin-community-hub.tsx");
  expect(s).toContain('const financeFeedOnly = viewOnly && (!coachPov || coachPov.targetRole==="finance");');
  expect(s).toContain("if (financeFeedOnly)");
  expect(s).toContain("if (coachPov) { toast.message");
  expect(s).toContain("manage: <CrewManage");
 });
 it("uses only reviewed mutation endpoints, never an unrestricted write proxy",()=>{
  const s=read("src/lib/pov/coach-pov-session.functions.ts");
  const sql=read("drizzle/migrations/0036_coach_pov_reviewed_edits.sql");
  const profile=read("src/components/account-profile-settings.tsx");
  const tasks=read("src/lib/tasks.ts");
  expect(s).toContain('rpc("coach_pov_set_mode"');
  expect(s).toContain('rpc("coach_pov_edit_profile"');
  expect(s).toContain('rpc("coach_pov_task_status"');
  expect(sql).toContain("public._coach_pov_require_edit(_session)");
  expect(sql).toContain("actor_user_id,coach_user_id,kind");
  expect(sql).toContain("UPDATE public.profiles SET full_name=v WHERE id=s.coach_user_id");
  expect(sql).toContain("t.owner_user_id=s.coach_user_id");
  expect(profile).toContain("readOnly={!canEditProfile}");
  expect(profile).toContain("editCoachPovProfileFn");
  expect(tasks).toContain("setCoachPovTaskStatusFn");
 });
 it("scopes reviewed dashboard and calendar server reads before accessing data",()=>{
  const paths=["src/lib/clients-directory.functions.ts","src/lib/form-submissions.functions.ts","src/lib/coaching-sessions/sessions.functions.ts","src/lib/competition/competition.functions.ts","src/lib/pain/pain.functions.ts","src/lib/calendar-upcoming.functions.ts","src/lib/google-cal.functions.ts"];
  for(const p of paths)expect(read(p)).toContain("coachPovReadContext(actorContext");
  const calendar=read("src/lib/calendar-upcoming.functions.ts");
  expect(calendar).toContain('if (grant) apptQ.eq("host_coach_id", grant.coachId)');
  expect(calendar).toContain("if (!grant) {");
  expect(read("src/lib/competition/competition.functions.ts")).toContain("if(grant)throw Error");
 });
});

describe("real finance workspace POV",()=>{
 it("has a separate owner-only View as entry for finance, using the verified grant",()=>{
  const dir=read("src/components/account/team-directory.tsx");
  expect(dir).toContain('canViewFinance = canManage && owner');
  expect(dir).toContain('onClick={() => void viewFinance(m.user_id)}');
  expect(dir).toContain('openFinancePov({data:{userId:uid}})');
  expect(read("src/lib/pov/coach-pov-session.functions.ts")).toContain('rpc("finance_pov_start",{_target:data.userId})');
  expect(read("src/components/pov/coach-pov-chrome.tsx")).toContain("Finance POV · View only");
  expect(read("src/lib/pov/coach-pov-browser.ts")).toContain('grant.targetRole==="finance"?"/admin/finance":"/admin/community"');
 });
 it("reads books with target permission and never materializes recurring expenses in POV",()=>{
  const books=read("src/lib/business-books.functions.ts");
  expect(books).toContain('coachPovReadContext(actorContext,true)');
  expect(books).toContain('if (!grant && books.recurring.some');
  expect(books).toContain('assertBooksAccess(context as any, "finance.read")');
  expect(read("src/lib/permissions.server.ts")).toContain('Unscoped admin reads are unavailable in POV.');
 });
});
