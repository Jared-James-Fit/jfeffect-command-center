import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("Crew settings navigation", () => {
  it("has a gear, not the global app menu, and a back path for each private section", () => {
    const screen = read("src/components/community/community-screen.tsx");
    expect(screen).toContain('<BarButton label="Crew settings" onClick={openCrewSettings}');
    expect(screen).toContain("<Settings className=");
    expect(screen).not.toContain("openAppMore");
    expect(screen).toContain('"crew-settings": "you", "crew-privacy": "crew-settings", saved: "crew-settings", archived: "crew-settings"');
  });

  it("keeps private collections off public profile grids and only mounts them on the owner's settings pages", () => {
    const profile = read("src/components/community/profile-view.tsx");
    const settings = read("src/components/community/crew-settings.tsx");
    expect(profile).not.toContain("<SavedView");
    expect(profile).not.toContain("useMyArchived(");
    expect(settings).toContain("if (!profile.data.is_me || profile.data.blocked)");
    expect(settings).toContain('<SavedView unit={unit} onOpenPost={onOpenPost} readOnly={!!readOnly}');
    expect(settings).toContain('kind: "archived", ids: gridPostIds(posts, "archived")');
    expect(settings).toContain("!readOnly && <SettingRow icon={UserX}");
  });
});
