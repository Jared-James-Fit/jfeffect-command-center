/**
 * Support: Cleo answers only with the member's permission (App Store 5.1.2(i)), and the
 * chat asks for it in place, once, so "AI answers are off" isn't a dead end (Dec 12 2026).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { handoffMessage } from "@/lib/support-cleo/rules";

const read = (p: string) => readFileSync(p, "utf8");

describe("Support asks for AI permission in the chat", () => {
  const chat = read("src/components/support/support-conversation.tsx");
  it("shows the one in-place request while Cleo would answer, or the chat went to the team only for want of it", () => {
    expect(chat).toContain('const waitingOnConsent = teamHasIt && thread?.escalation?.category === "no_ai_consent";');
    expect(chat).toContain("consent.needsYes && (cleoFirst || waitingOnConsent)");
    expect(chat).toContain("!previewing && !consentHidden");
    expect(chat).toContain("<AiConsentInline");
    expect(chat).toContain("onAllowed={() => void consentAllowed()}");
  });

  it("Allow hands a waiting chat back to Cleo, only if no person has answered since", () => {
    const srv = read("src/lib/support-cleo/cleo-support.server.ts");
    const fn = srv.slice(srv.indexOf("export async function resumeCleoAfterConsent"));
    expect(fn).toContain('?.category !== "no_ai_consent"');
    expect(fn).toContain("await userAllowsAi(userId)");
    expect(fn).toContain('.not("sender_role", "in", "(member,cleo)")');
    expect(fn).toContain('.eq("handler", "human")');
    expect(fn).toContain("return runCleoSupportTurn(admin, threadId, userId);");
    // the consent check before any model call stays
    expect(srv).toContain('if (!ownerId || !(await userAllowsAi(ownerId))) return handOff("no_ai_consent");');
  });

  it("Cleo reads the chat without the fixed 'AI answers are off' note, whatever name it greets", () => {
    const srv = read("src/lib/support-cleo/cleo-support.server.ts");
    const note = srv.match(/const NO_AI_CONSENT_NOTE = "([^"]+)"/)?.[1];
    expect(note).toBeTruthy();
    expect(handoffMessage("no_ai_consent", "John")).toContain(note!);
    expect(handoffMessage("no_ai_consent", null)).toContain(note!);
    expect(handoffMessage("billing", "John")).not.toContain(note!);
  });

  it("the member's chat never receives the team's notes about it", () => {
    const fns = read("src/lib/member-support.functions.ts");
    const getMine = fns.slice(fns.indexOf("export const getMySupportThread"), fns.indexOf("function memberThreadView"));
    expect(getMine).toContain("thread: memberThreadView(thread)");
    const view = fns.slice(fns.indexOf("function memberThreadView"), fns.indexOf("function memberThreadView") + 500);
    expect(view).toContain("escalation: t.escalation?.category ? { category: t.escalation.category as string } : null");
    expect(view).not.toMatch(/summary|next_action|owner_user_id/);
  });
});
