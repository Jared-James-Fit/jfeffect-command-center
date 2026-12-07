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
