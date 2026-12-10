import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { teamDirectory, type TeamCoach } from "@/lib/team-directory";
import type { TeamMember } from "@/lib/staff-invites.functions";

const read = (path: string) => readFileSync(path, "utf8");
const team = read("src/routes/_authenticated/admin/team.tsx");
const staff = read("src/route-pages/_authenticated/admin/staff.tsx");
const form = read("src/components/account/add-team-account-dialog.tsx");

describe("team directory", () => {
  it("opens the same add dialog from either directory and honors a direct Add coach link", () => {
    expect(team).toContain("<StaffPage embedded");
    expect(team).toContain("raw.addCoach === true");
    expect(staff).toContain('setAdding("coach")');
    expect(staff).toContain("<AddTeamAccountDialog kind={adding}");
    expect(form).toContain('<option value="coach">');
    expect(form).toContain("await sendInvitation({ kind, id: result.id }, sendNow)");
  });
  it("joins a coach to their team login by user id and preserves separate unclaimed records sharing an email", () => {
    const member = { user_id: "u", email: "coach@example.com" } as TeamMember;
    const coach = { id: "c", user_id: "u", email: member.email, status: "Active" } as TeamCoach;
    const draft = { ...coach, id: "draft", user_id: null };
    const rows = teamDirectory([member], [], [coach, draft, { ...coach, id: "archived", archived: true }]);
    expect(rows.map(row => [row.member?.user_id, row.coach?.id])).toEqual([["u", "c"], [undefined, "draft"]]);
  });
});


describe("coaching account creation with an existing identity", () => {
  const dialog = read("src/components/clients/add-client-dialog.tsx");
  it("keeps cross-account matches in the coaching form instead of navigating away", () => {
    expect(dialog).toContain('["coach", "staff", "team"].includes(match.kind)');
    expect(dialog).toContain("setMatch({ kind: result.kind, id: result.id });");
    expect(dialog).toContain("Use separate coaching login");
    expect(dialog).toContain("Open membership");
    expect(dialog).toContain("Open client profile");
    expect(dialog).toMatch(/setMatch\(\{ kind: result.kind, id: result.id \}\);\s*return;/);
  });
  it("requires a different valid personal email without bypassing the canonical account check", () => {
    expect(dialog).toContain("separateLogin && !cleanInviteEmail(email)");
    expect(dialog).toContain('setEmail(""); setPhone(""); setMatch(null); setSeparateLogin(true);');
    expect(dialog).toContain("const result = await createAccount");
    expect(dialog).toContain('kind: "client", id: requestId');
    expect(dialog).not.toContain("auth.admin.createUser");
  });
});


describe("admin coach roster view", () => {
  const directory = read("src/components/account/team-directory.tsx");
  const clients = read("src/routes/_authenticated/admin/clients.index.tsx");
  const server = read("src/lib/clients-directory.functions.ts");
  const extra = read("src/lib/clients-directory-members.server.ts");
  it("shows a scoped action for active coaches, not owners or pending changes", () => {
    expect(directory).toContain('const canViewRoster = canManage && !!coach && coach.status === "Active" && !pending && !m?.owner');
    expect(directory).toContain("viewCoachRoster(coach.id)");
    expect(directory).toContain('coachId: id, service: "all", page: 1, lifecycle: "active"');
  });
  it("reuses the server-side coach filter and labels the admin context honestly", () => {
    expect(clients).toContain('const effCoachId: string | null = search.coachId ?? (ownCoachId && search.scope !== "all" ? ownCoachId : null);');
    expect(clients).toContain("coachId: effCoachId,");
    expect(server).toContain("p_coach_id: data.coachId ?? null");
    expect(extra).toContain('q.eq("assigned_coach_id", filter.coachId)');
    expect(clients).toContain("Viewing assigned clients as admin. Your account and permissions are unchanged.");
    expect(clients).toContain("Exit roster view");
    expect(clients.match(/placeholderData: \(prev, previous\) => !effCoachId && !coachPov && previous\?\.queryKey\.includes\(user\?\.id\) \? prev : undefined/g)).toHaveLength(2);
    expect(clients).toContain('queryKey: ["clients-directory", user?.id, coachPov?.id, clientSearch, effCoachId]');
  });
});
