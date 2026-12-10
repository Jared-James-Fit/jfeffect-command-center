import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { MembershipEmblem, MembershipBadgeLabel } from "@/components/membership-emblem";
import { BADGE_LABEL, emblemTier, nameMarks } from "@/lib/membership-badge";

describe("membership emblems", () => {
  it("three emblems: coaching gold, member / premium platinum, free graphite", () => {
    expect(emblemTier("coaching")).toBe("coaching");
    expect(emblemTier("premium")).toBe("member");
    expect(emblemTier("member")).toBe("member");
    expect(emblemTier("free")).toBe("free");
    expect(emblemTier(null)).toBeNull();
    expect(emblemTier("gold")).toBeNull();
  });

  it("tells the tiers apart by stroke count and finish, not colour alone", () => {
    const strokes = (b: string) => (renderToStaticMarkup(createElement(MembershipEmblem, { badge: b })).match(/stroke-linecap="round"/g) ?? []).length;
    expect(strokes("free")).toBe(1);
    expect(strokes("member")).toBe(2);
    expect(strokes("coaching")).toBe(3);
    const free = renderToStaticMarkup(createElement(MembershipEmblem, { badge: "free" }));
    expect(free).toContain('fill="none"');
    expect(free).not.toContain("linearGradient");
    expect(renderToStaticMarkup(createElement(MembershipEmblem, { badge: "coaching" }))).toContain("var(--emblem-coach-a)");
  });

  it("is an accessible image by default, decorative beside its own word, and nothing for no badge", () => {
    const html = renderToStaticMarkup(createElement(MembershipEmblem, { badge: "coaching", size: 12 }));
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Coaching membership"');
    expect(html).toContain('width="12"');
    const labelled = renderToStaticMarkup(createElement(MembershipBadgeLabel, { badge: "premium" }));
    expect(labelled).toContain('aria-hidden="true"');
    expect(labelled).toContain("Premium");
    expect(renderToStaticMarkup(createElement(MembershipEmblem, { badge: null }))).toBe("");
  });

  it("an original mark: no crowns, stars, shields or icon-library glyphs", () => {
    const src = readFileSync("src/components/membership-emblem.tsx", "utf8");
    expect(src).not.toMatch(/lucide-react/);
    expect(src).not.toMatch(/Crown|Star|Shield/);
    expect(src).not.toMatch(/animate-|@keyframes/);
  });

  it("has light and dark tokens", () => {
    const css = readFileSync("src/styles.css", "utf8");
    for (const t of ["--emblem-coach-a", "--emblem-member-a", "--emblem-free"]) {
      expect(css.match(new RegExp(`${t}:`, "g"))?.length).toBe(2);
    }
  });

  it("the public mark is the verification check for staff and nothing for anyone else", () => {
    expect(nameMarks({ is_coach: true })).toEqual({ verified: true });
    expect(nameMarks({ is_coach: false })).toEqual({ verified: false });
    expect(nameMarks({})).toEqual({ verified: false });
    expect(BADGE_LABEL.coaching).toBe("Coaching");
  });
});

describe("the badge is decided from actual access, in one place", () => {
  const sql = readFileSync("supabase/migrations/20270601090000_accounts_directory_badges_pov_virtual.sql", "utf8");
  const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public._membership_badge"), sql.indexOf("REVOKE ALL ON FUNCTION public._membership_badge"));
  it("coaching first, then premium, then a paid or complimentary membership, else free", () => {
    const order = ["'coaching'", "'premium'", "THEN 'member'", "ELSE 'free'"].map((s) => fn.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(fn).toContain("NOT cp.show_membership_badge");
    expect(fn).toContain("'Complimentary'");
  });
  it("an archived, deactivated or lead record is never a coaching badge", () => {
    expect(fn).toContain("NOT IN ('Deactivated', 'Deleted', 'Lead', 'Archived')");
  });
  it("the author card no longer carries it (20271206090000) and the Crew draws NameMarks beside every name", () => {
    const later = readFileSync("supabase/migrations/20271206090000_one_verified_mark.sql", "utf8");
    expect(later).toContain("'badge', NULL,");
    expect(later).toContain("'virtual', false)");
    // the profile draws them through CoachMark, which renders NameMarks for every author
    expect(readFileSync("src/components/community/profile-view.tsx", "utf8")).toContain("<CoachMark author={profile.author}");
    expect(readFileSync("src/components/community/coach-snapshot.tsx", "utf8")).toContain("if (!author.is_coach) return <NameMarks person={author}");
    for (const f of ["post-card", "comments-sheet", "post-sheet", "reactors-sheet", "crew-list", "discover", "mentions", "suggested-athletes", "crew-stories"]) {
      expect(readFileSync(`src/components/community/${f}.tsx`, "utf8")).toContain("<NameMarks");
    }
    expect(readFileSync("src/components/messages/chat-list-row.tsx", "utf8")).toContain("<NameMarks userId={storyUserId}");
  });
});
