import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");

// The owner asked for a team account's profile read like a client's: one
// full-screen workspace over the list, tailored to a coach.
describe("a coach's profile opens over the Team list like a client's", () => {
  it("every coach row opens the shared overlay by coach record, even without a login", () => {
    const dir = read("src/components/account/team-directory.tsx");
    expect(dir).toContain("const openCoach = useOpenTeamCoach();");
    expect(dir).not.toContain('navigate({ to: "/admin/coaches/$id"');
    const open = read("src/lib/open-client-profile.ts");
    expect(open).toMatch(/export function useOpenTeamCoach\(\)[\s\S]*?captureClientDirectoryPlace\(\);[\s\S]*?teamUserId: undefined, teamCoachId,/);
    expect(open).toContain("teamCoachId: _coach");
    expect(read("src/routes/_authenticated/admin/team.tsx")).toContain("teamCoachId: raw.teamCoachId");
  });

  it("the overlay renders the coach workspace, and the old page renders the same one", () => {
    const overlay = read("src/components/clients/profile/client-profile-overlay.tsx");
    expect(overlay).toContain("<CoachWorkspace key={teamCoachId} coachId={teamCoachId} onClose={close} />");
    expect(overlay).toContain("const isOpen = !!(clientId || teamUserId || teamCoachId);");
    expect(read("src/routes/_authenticated/admin/coaches.$id.tsx")).toContain("<CoachWorkspace coachId={id}");
  });

  it("the workspace is tailored to a coach: access first, clients, details, record", () => {
    const ws = read("src/components/account/coach-workspace.tsx");
    expect(ws).toContain('[["summary", "Summary"], ["clients", "Clients"], ["details", "Details"], ["record", "History"]]');
    expect(ws).toMatch(/data-coach-access-setup>\s*<AccountOnboarding kind="coach"/);
    // before they're in: an admin-set password (no email needed) or the invitation
    expect(ws).toMatch(/coach\.status === "Active" && !ownLogin && \([\s\S]*?View as/);
    expect(ws).toContain("WorkspaceIdentityHeader");
    // View as before they set up opens on a preview login; the server checks again
    expect(ws).toMatch(/const canViewAs = coach\.status === "Active" && !protectedAccount/);
    expect(ws).toContain("viewCoach(coach.id, !coach.user_id)");
  });

  it("a coach with a team login gets the coaching card and View as in their team workspace", () => {
    const staff = read("src/route-pages/_authenticated/admin/staff.tsx");
    expect(staff).toContain("data-team-coaching-card");
    expect(staff).toContain("openCoachProfile(coach.id)");
    expect(staff).toMatch(/const canViewCoach = !!coach && role === "admin" && !viewOnly && coach\.status === "Active" && !!coach\.user_id && !m\.owner/);
  });
});
