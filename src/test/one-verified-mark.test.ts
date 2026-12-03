import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { VerifiedBadge } from "@/components/verified-badge";
import { NameMarks } from "@/components/name-marks";
import { BIO_POOL, STARTER_BIOS, pickBio } from "@/lib/virtual-accounts/bios";
import { STARTER_PERSONAS } from "@/lib/virtual-accounts/personas";

const read = (p: string) => readFileSync(p, "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?)$/.test(f)) out.push(p);
  }
  return out;
}

describe("one verification mark", () => {
  it("the check is one component with the brand styling", () => {
    const html = renderToStaticMarkup(createElement(VerifiedBadge));
    expect(html).toContain("data-verified-badge");
    expect(html).toContain("fill-primary");
    expect(html).toContain('aria-label="Verified"');
  });

  it("NameMarks draws it for staff only, and never an emblem or a virtual tag", () => {
    const render = (person: any) =>
      renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(NameMarks, { person })));
    expect(render({ is_coach: true })).toContain("data-verified-badge");
    for (const person of [{ is_coach: false }, { is_coach: false, badge: "coaching", virtual: true }]) {
      expect(render(person)).toBe("");
    }
  });

  it("no public screen draws a role word, a membership emblem or a virtual label", () => {
    const publicDirs = ["src/components/community", "src/components/messages", "src/components/portal"];
    for (const f of publicDirs.flatMap((d) => walk(d))) {
      const s = read(f);
      expect(s, f).not.toMatch(/MembershipEmblem|MembershipBadgeLabel|VirtualTag|CoachTag|CoachBadge|data-virtual/);
      expect(s, f).not.toContain("Coach · JF Effect");
      expect(s, f).not.toContain("not a real person");
    }
  });

  it("a coach's check carries the small Coach word, and only theirs", () => {
    const s = read("src/components/name-marks.tsx");
    expect(s).toContain("data-coach-tag");
    expect(s).toContain("showCoach");
  });

  it("only admin screens draw account classes", () => {
    for (const f of walk("src/components").filter((p) => !p.includes("/admin/") && !p.includes("/members/"))) {
      expect(read(f), f).not.toContain("AccountClassMarks");
    }
    expect(read("src/components/members/members-directory.tsx")).toContain("AccountClassMarks");
    expect(read("src/components/admin/virtual-accounts/virtual-accounts-page.tsx")).toContain("virtual");
  });

  it("the database stops sending the badge and the virtual flag to members", () => {
    const sql = read("supabase/migrations/20271206090000_one_verified_mark.sql");
    expect(sql).toContain("'badge', NULL,");
    expect(sql).toContain("'virtual', false)");
    expect(sql).toMatch(/community_badges[\s\S]*NULL::text,\s*false,/);
    // nothing about an account's real class, role or permission moves
    expect(sql).not.toMatch(/virtual_accounts\s+(SET|DROP)|DELETE FROM|ALTER TABLE|user_roles/i);
  });
});

describe("virtual account bios", () => {
  const bios = [...STARTER_PERSONAS.map((p) => p.bio), ...BIO_POOL];
  it("are natural, unique, within 150 characters and say nothing about being automated", () => {
    expect(new Set(bios).size).toBe(bios.length);
    for (const b of bios) {
      expect(b.length).toBeLessThanOrEqual(150);
      expect(b).not.toMatch(/\b(AI|virtual|bot|fictional|automated|account run)\b/i);
    }
  });

  it("the personas use the starter bios the migration writes", () => {
    const sql = read("supabase/migrations/20271206090000_one_verified_mark.sql");
    for (const p of STARTER_PERSONAS) {
      expect(p.bio).toBe(STARTER_BIOS[p.slug].bio);
      expect(sql).toContain(STARTER_BIOS[p.slug].bio.replace(/'/g, "''"));
    }
    for (const b of BIO_POOL) expect(sql).toContain(b.replace(/'/g, "''"));
  });

  it("an added account gets a pool bio nobody else has", () => {
    const b = pickBio([BIO_POOL[0]], 0);
    expect(b).toBe(BIO_POOL[1]);
    expect(pickBio([], 5)).toBe(BIO_POOL[5]);
  });
});
