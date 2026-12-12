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

describe("Cleo knows the person's own account and answers like a coach, without building programs (Dec 12 2026)", () => {
  it("reads the account only after their permission, and never holds the answer up for it", () => {
    const srv = read("src/lib/support-cleo/cleo-support.server.ts");
    expect(srv.indexOf('return handOff("no_ai_consent")')).toBeLessThan(srv.indexOf("readAccountFacts(admin"));
    expect(srv).toContain("new Promise<string>((done) => setTimeout(() => done(\"\"), 8_000))");
    expect(srv).toContain("supportPrompt({ tier: person.tier, firstName: person.firstName, history, facts })");
  });

  it("the facts are the thread's own person, section by section, billing made client-safe", () => {
    const facts = read("src/lib/support-cleo/account-facts.server.ts");
    for (const name of ["Account", "App membership", "Program", "Training (last 30 days)", "Performance League (this month)", "Bodyweight", "Nutrition targets", "Billing"]) {
      expect(facts).toContain(`section("${name}"`);
    }
    expect(facts).toContain("readClientBilling(admin, clientId)");
    expect(facts).toContain("console.warn(`[support] account facts: ${name} unreadable`");
  });

  it("the prompt: facts first, coach brain, suggest and structure but never build, and what goes to the team", async () => {
    const { SUPPORT_SYSTEM, supportPrompt } = await import("@/lib/support-cleo/rules");
    expect(SUPPORT_SYSTEM).toContain("You never write or build a program");
    expect(SUPPORT_SYSTEM).toContain("Find why a lift is lagging before suggesting more volume");
    expect(SUPPORT_SYSTEM).toContain("Pain, injury, medical conditions");
    expect(SUPPORT_SYSTEM).toContain("State only numbers and dates that are there; never invent one.");
    const p = supportPrompt({ tier: "self_serve", firstName: "John", history: [{ role: "person", body: "hi" }], facts: "Bodyweight:\n- Latest 80 kg" });
    expect(p.indexOf("ACCOUNT FACTS")).toBeLessThan(p.indexOf("HELP ANSWERS"));
    expect(p).toContain("Latest 80 kg");
    expect(supportPrompt({ tier: "self_serve", firstName: null, history: [] })).toContain("(none available right now");
  });

  it("the empty chat offers the common questions, one tap each", () => {
    const chat = read("src/components/support/support-conversation.tsx");
    expect(chat).toContain("SUPPORT_SUGGESTIONS.map((q) =>");
    expect(chat).toContain("onClick={() => void delivery.queue(q)}");
  });
});

describe("Support shows who's on the app and read receipts, both sides (Dec 12 2026)", () => {
  const m = (o: Partial<import("@/lib/member-support").SupportMsg>) =>
    ({ id: "x", sender_role: "member", body: "hi", created_at: "2026-12-12T10:00:00Z", read_at: null, ...o }) as import("@/lib/member-support").SupportMsg;

  it("Delivered until read or answered, then Seen, under the viewer's newest own message", async () => {
    const { supportReceipt } = await import("@/lib/member-support");
    const member = (x: { sender_role: string }) => x.sender_role === "member";
    expect(supportReceipt([m({})], member)).toEqual({ id: "x", label: "Delivered" });
    expect(supportReceipt([m({ read_at: "t" })], member)).toEqual({ id: "x", label: "Seen" });
    expect(supportReceipt([m({}), m({ id: "c", sender_role: "cleo" })], member)).toEqual({ id: "x", label: "Seen" });
    expect(supportReceipt([m({ id: "a" }), m({ id: "b" })], member)?.id).toBe("b");
    expect(supportReceipt([m({ pending: true })], member)).toBeNull();
    const team = (x: { sender_role: string }) => x.sender_role !== "member";
    expect(supportReceipt([m({}), m({ id: "t", sender_role: "team" })], team)).toEqual({ id: "t", label: "Delivered" });
    expect(supportReceipt([m({ id: "t", sender_role: "team", read_at: "r" })], team)?.label).toBe("Seen");
  });

  it("Active now within 3 minutes, then how long ago, nothing after a week", async () => {
    const { activeLabel } = await import("@/lib/member-support");
    const now = Date.parse("2026-12-12T12:00:00Z");
    expect(activeLabel("2026-12-12T11:59:00Z", now)).toEqual({ now: true, label: "Active now" });
    expect(activeLabel("2026-12-12T11:45:00Z", now)?.label).toBe("Active 15m ago");
    expect(activeLabel("2026-12-12T09:00:00Z", now)?.label).toBe("Active 3h ago");
    expect(activeLabel("2026-12-10T12:00:00Z", now)?.label).toBe("Active 2d ago");
    expect(activeLabel("2026-11-01T12:00:00Z", now)).toBeNull();
    expect(activeLabel(null, now)).toBeNull();
  });

  it("both chats wear the live dot and the receipt", () => {
    const pane = read("src/components/support/member-support-pane.tsx");
    expect(pane).toContain('useChatPresence(personClientId, "admin", !!personClientId)');
    expect(pane).toContain("activeLabel(data?.person?.lastActiveAt)");
    expect(pane).toContain('supportReceipt(messages, (m) => m.sender_role !== "member")');
    const chat = read("src/components/support/support-conversation.tsx");
    expect(chat).toContain('useChatPresence(previewing ? null : thread?.client_id ?? null, "client", !previewing)');
    expect(chat).toContain('supportReceipt(messages, (m) => m.sender_role === "member")');
    expect(chat).toContain("The team is active now");
  });
});
