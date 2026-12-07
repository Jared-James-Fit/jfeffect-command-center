import { describe, expect, it } from "vitest";
import { mayEditProgram, mayManageProgram, programAudience } from "@/lib/programs/audience";
describe("coach program access", () => {
  const privateProgram = { owner_user_id: "jared", visibility: "private", archived: false };
  it("keeps personal programs private in the owner's library", () => {
    expect(programAudience(privateProgram, "jared", true, false)).toBe("personal");
    expect(programAudience(privateProgram, "other-admin", true, false)).toBeNull();
    expect(mayEditProgram(privateProgram, "jarrett", false, false)).toBe(false);
  });
  it("allows team content collaboration without giving away ownership", () => {
    const team = { ...privateProgram, visibility: "team" };
    expect(programAudience(team, "jarrett", false, false)).toBe("team");
    expect(mayEditProgram(team, "jarrett", false, false)).toBe(true);
    expect(mayManageProgram(team, "jarrett", false, false)).toBe(false);
  });
  it("community is reusable but not editable by another coach", () => {
    const community = { ...privateProgram, visibility: "community" };
    expect(programAudience(community, "jarrett", false, false)).toBe("community");
    expect(mayEditProgram(community, "jarrett", false, false)).toBe(false);
  });
  it("keeps membership-only plans out of the coach libraries and POV view-only", () => {
    expect(programAudience(privateProgram, "jared", true, true)).toBe("membership");
    expect(programAudience(privateProgram, "jarrett", false, true)).toBeNull();
    expect(mayEditProgram({ ...privateProgram, visibility: "team" }, "jarrett", false, true)).toBe(false);
  });
});
