import { describe, expect, it } from "vitest";
import { coachMembershipTemplate, coachMembershipCopyInput } from "@/lib/programs/coach-membership-library";
import { isMembersProgram } from "@/lib/programs/library-view";
import { creatorLine, mayEditProgram, mayManageProgram, mayRequestEdit, programAudience, shareTargetsFor } from "@/lib/programs/audience";
describe("coach program access", () => {
  const privateProgram = { owner_user_id: "jared", visibility: "private", archived: false };
  it("keeps personal programs private in the owner's library", () => {
    expect(programAudience(privateProgram, "jared", true, false)).toBe("personal");
    expect(programAudience(privateProgram, "other-admin", true, false)).toBeNull();
    expect(mayEditProgram(privateProgram, "jarrett", false, false)).toBe(false);
  });
  it("shares with verified coaches without giving away editing or ownership", () => {
    const team = { ...privateProgram, visibility: "team" };
    expect(programAudience(team, "jarrett", false, false)).toBe("team");
    expect(mayEditProgram(team, "jarrett", false, false)).toBe(false);
    expect(mayManageProgram(team, "jarrett", false, false)).toBe(false);
    expect(mayRequestEdit(team, "jarrett", false, false)).toBe(true);
  });
  it("an approved request lets that coach edit, still never manage", () => {
    const team = { ...privateProgram, visibility: "team" };
    expect(mayEditProgram(team, "jarrett", false, false, true)).toBe(true);
    expect(mayRequestEdit(team, "jarrett", false, false, true)).toBe(false);
    expect(mayManageProgram(team, "jarrett", false, false)).toBe(false);
  });
  it("the creator and the admin edit without asking", () => {
    expect(mayEditProgram(privateProgram, "jared", false, false)).toBe(true);
    expect(mayRequestEdit(privateProgram, "jared", false, false)).toBe(false);
    expect(mayEditProgram(privateProgram, "admin", true, false)).toBe(true);
    expect(mayRequestEdit(privateProgram, "admin", true, false)).toBe(false);
  });
  it("only the admin publishes beyond verified coaches", () => {
    expect(shareTargetsFor(false)).toEqual(["private", "team"]);
    expect(shareTargetsFor(true)).toContain("community");
  });
  it("says who made a program", () => {
    expect(creatorLine({ owner_user_id: "jared" }, "jared", undefined)).toBe("By you");
    expect(creatorLine({ owner_user_id: "dana" }, "jared", { name: "Dana Lee", isAdmin: false })).toBe("By Dana Lee · Verified coach");
    expect(creatorLine({ owner_user_id: "x", owner_role: "admin" }, "jared", undefined)).toBe("By JF Effect");
  });
  it("community is reusable but not editable by another coach", () => {
    const community = { ...privateProgram, visibility: "community" };
    expect(programAudience(community, "jarrett", false, false)).toBe("community");
    expect(mayEditProgram(community, "jarrett", false, false)).toBe(false);
  });
  it("keeps private membership masters out of ordinary coach scopes and POV view-only", () => {
    expect(programAudience(privateProgram, "jared", true, true)).toBe("membership");
    expect(programAudience(privateProgram, "jarrett", false, true)).toBeNull();
    expect(mayEditProgram({ ...privateProgram, visibility: "team" }, "jarrett", false, true, true)).toBe(false);
  });
});

describe("published membership catalog", () => {
  const payload = { blocks_data: [{ name: "Block 1", weeks_data: [{ week_index: 1, days: [{ title: "Squat", rows: [] }, { title: "Recovery", is_optional: true, rows: [] }] }] }] };
  const listing = {
    id: "listing", name: "Strength", public_title: "Strength Development",
    training_style: "powerlifting", tags: ["JF Effect", "Athletes", "Intermediate"],
    status: "Published", membership_status: "live", published_payload: payload,
    source_template_id: "private-master", owner_user_id: "jared", notes: "private",
  };
  it("returns only live published snapshots and preserves optional days", () => {
    const tpl = coachMembershipTemplate(listing)!;
    expect(tpl.name).toBe("Strength Development");
    expect(tpl.payload).toEqual(payload);
    expect(tpl.template_type).toBe("full_prep");
    expect(tpl.days_per_week).toBe(2);
    expect(tpl).not.toHaveProperty("source_template_id");
    expect(tpl).not.toHaveProperty("owner_user_id");
    expect(tpl).not.toHaveProperty("notes");
    expect(coachMembershipTemplate({ ...listing, status: "Draft" })).toBeNull();
    expect(coachMembershipTemplate({ ...listing, membership_status: "unpublished" })).toBeNull();
    expect(coachMembershipTemplate({ ...listing, published_payload: null })).toBeNull();
  });
  it("creates an independent private, assignable coaching copy without a publication or master ID", () => {
    const copy = coachMembershipCopyInput(coachMembershipTemplate(listing)!);
    expect(copy.visibility).toBe("private");
    expect(copy.payload).toEqual(payload);
    expect(isMembersProgram(copy.tags)).toBe(false);
    expect(copy.tags).toEqual(["Athletes", "Intermediate"]);
    expect(copy).not.toHaveProperty("id");
    expect(copy).not.toHaveProperty("source_template_id");
    expect(listing.tags).toContain("JF Effect");
  });
});
