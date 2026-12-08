import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(path, "utf8");
const sql = read("supabase/migrations/20271215090000_linked_crew_profile_photos.sql");
const staff = read("src/lib/team-profile-photo.ts");
const capture = read("src/components/profile-picture-capture.tsx");
const headshot = read("src/components/headshots/headshot-ui.tsx");
const crew = read("src/lib/community.queries.ts");

describe("profile photos across linked logins", () => {
  it("uses the authenticated person's verified Crew identity, and only their own uploaded path", () => {
    expect(sql).toContain("uid uuid := auth.uid()");
    expect(sql).toContain("v_main := public.community_main_account(uid)");
    expect(sql).toContain("left(v_path, length(uid::text || '/community-'))");
    expect(sql).toContain("o.bucket_id = 'avatars' AND o.name = v_path");
    expect(sql).toContain("NOT public.can_view_community()");
    expect(sql).toContain("WHERE cp.user_id = v_main FOR UPDATE");
    expect(sql).toContain("WHERE user_id = v_main;");
    expect(sql).toContain("'avatar_url', public.community_avatar(v_main)");
    expect(sql).not.toMatch(/UPDATE public\.(clients|coaches|profiles)\b/);
  });

  it("does not allow a linked login to delete another login's storage object", () => {
    expect(sql).toContain("left(v_old, length(uid::text || '/community-'))");
    expect(sql).toContain("NOT EXISTS (SELECT 1 FROM public.community_profiles cp WHERE cp.avatar_path = v_old)");
  });

  it("uploads under the logged-in identity rather than the displayed profile", () => {
    expect(crew).toContain("uploadCommunityAvatar(file, actor)");
    expect(crew).toContain("if (!userId || !user?.id || coachPov || preview || isImpersonating)");
    expect(crew).toContain("saved.canonical_user_id");
  });

  it("only confirms team photo writes after checking both database rows", () => {
    expect(staff).toContain('.select("avatar_url").single()');
    expect(staff).toContain('.select("profile_picture_url").single()');
    expect(staff).toContain("profile.avatar_url !== path");
    expect(staff).toContain("data.profile_picture_url !== path");
    expect(staff).toContain('["app-shell-me", userId]');
    expect(capture.indexOf("await onUploaded(path);")).toBeLessThan(capture.indexOf("setProgress(100);"));
    for (const path of ["src/components/account-profile-settings.tsx", "src/components/settings-menu.tsx"]) {
      expect(read(path)).toContain("await saveOwnTeamProfilePhoto(");
      expect(read(path)).toContain("refreshOwnTeamPhoto(qc, user.id,");
    }
  });

  it("refreshes the personal navigation after the headshot flow completes", () => {
    expect(headshot).toContain('qc.invalidateQueries({ queryKey: ["app-shell-me"] })');
  });
});
