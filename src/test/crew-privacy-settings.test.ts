import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

describe("privacy lives in Crew settings", () => {
  const edit = read("src/components/community/profile-edit.tsx");
  const privacy = read("src/components/community/privacy-settings.tsx");
  const settings = read("src/components/community/crew-settings.tsx");
  const profile = read("src/components/community/profile-view.tsx");

  it("athletes get the private account switch there; a coach sees that coach accounts are always public", () => {
    expect(edit).not.toContain('<Field label="Privacy">');
    expect(settings).toContain("{isCoach ? <CoachPublicRow /> : <PrivateAccountRow />}");
    expect(privacy).toContain("Coach accounts are always public, so everything you post reaches the whole crew.");
    // asks first, like Instagram, and says your coach still sees your posts
    expect(privacy).toContain('"Switch to private account?"');
    expect(privacy).toContain("`Only followers you approve see your posts and stories. ${staff} always can.`");
    // members have no coach: they never see coach wording
    expect(privacy).toContain('const staff = isSelfServe ? "The JF Effect team" : "Your coach";');
  });

  it("every coach post stays on the crew; there are no automatic workout stories to explain any more (Nov 18 2026)", () => {
    expect(privacy).not.toContain("Automatic workout stories");
    expect(privacy).not.toContain("ShareWorkoutsRow");
    const sql = read("supabase/migrations/20261130090000_crew_private_accounts_close_friends.sql");
    expect(sql).toContain("NOT coalesce(NEW.auto_shared, false) AND public.community_is_private(NEW.author_user_id)");
    expect(sql).toContain("AND NOT public.community_is_coach(NEW.author_user_id)");
  });

  it("the profile page itself is just the profile: no settings cards between the bio and the posts", () => {
    expect(profile).not.toContain("<PrivateSwitch");
    expect(profile).not.toContain("<PulseSwitch");
    expect(edit).not.toContain("ShareWorkoutsRow");
  });
});
