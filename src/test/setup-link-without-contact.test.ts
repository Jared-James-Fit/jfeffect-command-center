import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Coaches who are also clients add their own details: the admin copies a setup
// link with no email or phone on file, and the coach finishes with an email or a
// mobile number. View as works before they set up, on a preview login that
// steps aside for the real setup.
const server = readFileSync("src/lib/account-onboarding.server.ts", "utf8");
const card = readFileSync("src/components/account/account-onboarding.tsx", "utf8");
const page = readFileSync("src/components/account/activate-account-invitation.tsx", "utf8");

describe("setup link without contact details", () => {
  it("copying a link needs no contact; sending still does", () => {
    expect(server).toContain('if (!method && action !== "copy")');
  });

  it("with no contact, the card's main action is Copy setup link", () => {
    expect(card).toContain('const noContact = data.action === "Set up access";');
    expect(card).toMatch(/noContact \? \(\s*<Button[^>]*onClick=\{\(\) => void run\("copy"\)\}/);
    expect(card).toContain("Add email or phone");
  });

  it("a team link with no email on file can finish with a mobile number on the team side", () => {
    expect(server).toContain("phoneAllowed: isTeamKind(ref.kind) && !cleanInviteEmail(row.email)");
    expect(server).toMatch(/activateInvitationWithPhone[\s\S]*?if \(!isTeamKind\(ref\.kind\)\)[\s\S]*?phoneLoginEmail\(phone, "team"\)[\s\S]*?rateOk/);
    expect(page).toContain("Use my mobile number instead");
  });
});

describe("View as before setup", () => {
  it("opens on a preview login nobody knows the password to", () => {
    expect(server).toContain("await startTeamTest(context, ref, crypto.randomUUID() + crypto.randomUUID(), true);");
    expect(server).toContain("...(preview ? { test_preview: true } : {})");
  });

  it("the preview keeps the setup link and hands it back when retired", () => {
    expect(server).toContain("...(preview ? { preview: true, restore } : {})");
    expect(server).toContain("const restore = held?.userId === id && held.preview ? (held.restore ?? {}) : {};");
  });

  it("the person's own setup, and every admin access action, retire the preview first", () => {
    expect(server).toMatch(/async function invitation\(token: string, claim = false\)[\s\S]*?claim \? await endPreview\(ref, row\) : behindPreview\(row, test\)/);
    expect(server).toContain("const { ref, row } = await invitation(token, true);");
    expect(server).toContain("const row = scope.admin ? await endPreview(ref, authorized.row) : authorized.row;");
    expect(server.match(/await endPreview\(ref, await rowFor\(ref\)\)/g)?.length).toBe(2);
  });
});
