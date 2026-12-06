import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { sameProgramScope } from "@/lib/program-ai/planning-threads.server";
import {
  AI_CONSENT_MARKER,
  AI_CONSENT_ONCE_KEY,
  AI_CONSENT_VERSION,
  AI_PROVIDERS,
  aiConsentAllows,
  aiConsentNeedsAsking,
  aiConsentState,
  checkboxDecision,
  coachConsentMessage,
  consentErrorWords,
  isAiConsentError,
  selfConsentMessage,
} from "@/lib/ai-consent/consent";

const src = (p: string) => readFileSync(p, "utf8");

describe("AI consent rules (App Store 5.1.2(i))", () => {
  it("only an explicit yes to the current wording allows sharing", () => {
    expect(aiConsentAllows(null)).toBe(false);
    expect(aiConsentAllows(undefined)).toBe(false);
    expect(aiConsentAllows({ granted: false, text_version: AI_CONSENT_VERSION })).toBe(false);
    expect(aiConsentAllows({ granted: true, text_version: AI_CONSENT_VERSION - 1 })).toBe(false);
    expect(aiConsentAllows({ granted: true, text_version: AI_CONSENT_VERSION })).toBe(true);
  });

  it("asks again when unanswered or the wording changed, never after a no", () => {
    expect(aiConsentState(null)).toBe("unasked");
    expect(aiConsentNeedsAsking(null)).toBe(true);
    expect(aiConsentState({ granted: true, text_version: 0 })).toBe("outdated");
    expect(aiConsentNeedsAsking({ granted: true, text_version: 0 })).toBe(true);
    expect(aiConsentState({ granted: false, text_version: AI_CONSENT_VERSION })).toBe("declined");
    expect(aiConsentNeedsAsking({ granted: false, text_version: AI_CONSENT_VERSION })).toBe(false);
  });

  it("names every provider the data goes to", () => {
    const names = AI_PROVIDERS.map((p) => p.name);
    expect(names).toContain("OpenAI");
    expect(names.some((n) => n.startsWith("Google"))).toBe(true);
    expect(coachConsentMessage("Sam")).toContain("External AI is off for Sam");
    expect(coachConsentMessage(null)).toContain("this client");
  });

  it("tells a refusal the person can fix apart from one a coach reads", () => {
    const self = new Error(selfConsentMessage());
    expect(isAiConsentError(self)).toBe(true);
    expect(consentErrorWords(self)).not.toContain(AI_CONSENT_MARKER);
    expect(consentErrorWords(self)).toContain("Privacy & data");
    expect(isAiConsentError(new Error(coachConsentMessage("Sam")))).toBe(false);
    expect(isAiConsentError("network down")).toBe(false);
    expect(isAiConsentError(null)).toBe(false);
  });
});

describe("AI consent is enforced on the server before data reaches a model", () => {
  it("the metered features (meal estimates) check it before taking a credit", () => {
    const s = src("src/lib/ai-credits/meter.server.ts");
    expect(s.indexOf("requireOwnAiConsent(userId)")).toBeGreaterThan(-1);
    // every credit is taken by spendAiCredits (option B's native check, native-purchases.ts)
    expect(s.indexOf("requireOwnAiConsent(userId)")).toBeLessThan(s.indexOf("await spendAiCredits(userId, feature, ref, allowed)"));
  });

  it("imports check it before every credit they take", () => {
    for (const p of ["src/lib/program-import/import.functions.ts", "src/lib/nutrition-import/import.functions.ts"]) {
      const s = src(p);
      const uses = s.split(".spendAiCredits(").length - 1;
      expect(uses).toBeGreaterThan(0);
      expect(s.split("requireOwnAiConsent(").length - 1).toBe(uses);
    }
  });

  it("coach-side drafting from a client's records checks the client's", () => {
    const gated: [string, string][] = [
      ["src/lib/program-intel/intel.functions.ts", "requireClientAiConsent(data.clientId)"],
      ["src/lib/program-intel/intel.functions.ts", "requireClientAiConsent(job.client_id)"],
      ["src/lib/program-ai/worker.server.ts", "scope: clientId ? { clientId } : null"],
      ["src/lib/nutrition-ai-plans.functions.ts", "requireClientAiConsent(clientId)"],
      ["src/lib/nutrition-ai-plans.functions.ts", "requireClientAiConsent(data.clientId)"],
      ["src/lib/nutrition-ai-plans.server.ts", "clientAllowsAi(subRow.client_id)"],
      ["src/lib/cardio/cleo.server.ts", "scope: { clientId: x.clientId }"],
      ["src/lib/client-brief.functions.ts", "scope: { clientId: data.clientId }"],
      ["src/lib/submission-reviews.functions.ts", "scope: { clientId: row.client_id }"],
      ["src/lib/messenger-checkins.functions.ts", "scope: { clientId }"],
      ["src/lib/recovery-automation/reply-draft.server.ts", "scope: { clientId: client.id }"],
      ["src/lib/summer.server.ts", "const authorizeTurn = () => requireAiTransfer(scope)"],
      ["src/lib/voice-transcribe.functions.ts", "await requireAiTransfer(speaker)"],
      ["src/lib/pain/describe.functions.ts", "userAllowsAi(userId)"],
    ];
    for (const [p, needle] of gated) expect(src(p), `${p} → ${needle}`).toContain(needle);
  });

  it("checks client-record AI availability before the program builder offers a run", () => {
    const server = src("src/lib/program-intel/intel.functions.ts");
    const preflight = server.slice(server.indexOf("export const programIntelAiAccessFn"), server.indexOf("export const queueIntelJobFn"));
    expect(preflight).toContain("await assertCoach(context, data.clientId)");
    expect(preflight).toContain("clientAllowsAi(data.clientId)");
    expect(preflight).toContain("return { allowed: access.ok }");
    const ui = src("src/components/program-intel/generator/workstation.tsx");
    expect(ui).toContain("checkAiAccess({ data: { clientId } })");
    expect(ui).toContain("access.data?.allowed === false");
    expect(ui).toContain("const useInternalFirst = recordAccessLimited && !!intel?.firstProgram");
    expect(ui).toContain("const useHistory = recordAccessLimited && (historyAvailable || useInternalFirst)");
    expect(ui).toContain("const buildDisabled = (!recordAccessReady && !useHistory)");
    const pipeline = src("src/lib/program-intel/pipeline.server.ts");
    expect(pipeline).toContain('firstInternalDraft(intel, requestedSetup, await libraryCatalog(admin))');
    expect(pipeline).toContain('if (first || restrictions.length)');
    expect(src("src/lib/program-intel/first-internal-draft.ts")).not.toMatch(/\b(?:fetch|callAi|generateText)\s*\(/);
    expect(ui).toContain('useHistory ? { engine: "history" } : {}');
    expect(ui).toContain('disabled={!recordAccessReady || buildDisabled}');
    expect(server).toContain('data.kind !== "generate" || data.scope.kind !== "history"');
    expect(src("src/lib/program-intel/jobs.server.ts")).toContain("canContinueInternally && aiFallbackReason(e)");
    expect(ui).toContain("qc.setQueryData(accessKey, { allowed: false })");
    expect(ui).toContain("<GeneralProgramDraft key={clientId} />");
    const draft = src("src/components/program-intel/generator/general-program-draft.tsx");
    expect(draft).toContain('visibility: "private"');
    expect(draft).toContain('target={{ kind: "template", templateId: draft.id }}');
    expect(draft).not.toContain("personalizeClientId");
    expect(draft).not.toContain("coachNotes");
    expect(draft).not.toContain("loadIntelRecords");
    const edits = src("src/lib/program-ai/program-ai.functions.ts");
    expect(edits).toContain('q.is("personalize_client_id", null)');
    expect(edits).toContain("sameProgramScope(prior.scope, target)");
    const template = { target_kind: "template", template_id: "template-a" };
    const personalized = { ...template, personalize_client_id: "client-a" };
    expect(sameProgramScope(template, { ...template, personalize_client_id: null })).toBe(true);
    expect(sameProgramScope(template, personalized)).toBe(false);
    expect(sameProgramScope(personalized, { ...personalized, personalize_client_id: "client-b" })).toBe(false);
    const worker = src("src/lib/program-ai/worker.server.ts");
    expect(worker).toContain("(row.personalize_client_id ?? null) === (edit.personalize_client_id ?? null)");
  });

  it("fails closed and is written only by the person", () => {
    const server = src("src/lib/ai-consent/consent.server.ts");
    expect(server).toContain("if (error || data !== true) return false;");
    const sql = src("supabase/migrations/20270527107000_ai_data_consent.sql");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("user_id = (SELECT auth.uid())");
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.ai_consent_ok\(uuid, integer\) FROM PUBLIC, anon, authenticated/);
    expect(sql).not.toMatch(/FOR (INSERT|UPDATE|DELETE|ALL)/);
  });

  it("can be withdrawn in Account → Privacy & data", () => {
    expect(src("src/routes/_authenticated/portal/account.tsx")).toContain("<AiConsentPanel />");
    expect(src("src/components/ai-consent/ai-consent.tsx")).toContain("data-ai-consent-withdraw");
  });
});

describe("AI consent is asked in place, never by a popup (Nov 25 2026)", () => {
  const ui = src("src/components/ai-consent/ai-consent.tsx");

  it("has no automatic prompt, host sheet or dialog left", () => {
    expect(ui).not.toMatch(/AiConsentPrompt|AiConsentHost|AiConsentSheet|requestAiConsent|\bAiConsentChoice\b/);
    expect(ui).not.toMatch(/from "@\/components\/ui\/(sheet|dialog|alert-dialog)"/);
    expect(ui).not.toContain("sessionStorage");
    expect(src("src/routes/_authenticated/portal/route.tsx")).not.toContain("AiConsent");
    expect(src("src/routes/_authenticated/route.tsx")).not.toContain("AiConsent");
  });

  it("only a tick or a tap on Allow saves a yes; nothing is pre-ticked", () => {
    expect(ui).toContain("onClick={() => void answer(true)}");
    expect(ui).not.toMatch(/useEffect\([\s\S]{0,300}(answer|set|saveAiConsent)\(true/);
    expect(src("src/components/join/activate-page.tsx")).not.toContain("aiAllowed");
  });

  it("is never asked of staff or in View as client", () => {
    expect(ui).toMatch(/askable = !!userId && \(role === "client" \|\| role === "member"\) && !isImpersonating/);
    expect(ui).toMatch(/needsYes: askable &&/);
  });

  it("never interrupts signup, Home or agreement signing", () => {
    const activate = src("src/components/join/activate-page.tsx");
    expect(activate).not.toContain("AiConsentCheckbox");
    expect(src("src/routes/_authenticated/portal/index.tsx")).not.toContain("AiConsentHomeCard");
    // agreeing to the Terms never waits on it
    expect(activate).toContain("if (!agreed) return setError(SIGNUP_ACK_MISSING);");
    expect(activate).not.toMatch(/if \(!aiAllowed\)/);
    expect(activate).not.toContain("recordAiConsentChoice");
    const sign = src("src/components/coaching-agreement/agreement-sign-flow.tsx");
    expect(sign).not.toContain("AiConsentCheckbox");
    expect(sign).not.toContain("recordAiConsentChoice");
    expect(sign).not.toContain("useMyAiConsent");
    // the old onboarding cards are gone (one place to ask, not four)
    for (const p of ["src/components/member/member-setup-wizard.tsx", "src/components/client-goals/GoalsSetupFlow.tsx", "src/components/portal/setup-checklist-banner.tsx"]) {
      expect(src(p), p).not.toContain("AiConsent");
    }
  });

  it("an unticked box records a no only where there was no answer, never over one", () => {
    expect(checkboxDecision(true, null)).toBe(true);
    expect(checkboxDecision(false, null)).toBe(false);
    expect(checkboxDecision(true, { granted: true, text_version: AI_CONSENT_VERSION })).toBeNull();
    expect(checkboxDecision(false, { granted: true, text_version: AI_CONSENT_VERSION })).toBeNull();
    expect(checkboxDecision(false, { granted: false, text_version: AI_CONSENT_VERSION })).toBeNull();
    expect(checkboxDecision(true, { granted: false, text_version: AI_CONSENT_VERSION })).toBe(true);
    expect(checkboxDecision(false, { granted: true, text_version: AI_CONSENT_VERSION - 1 })).toBe(false);
  });

  it("features that send data ask once, beside their action", () => {
    expect(src("src/components/nutrition/DailyNutritionPanel.tsx")).toContain("<AiConsentGate");
    for (const p of [
      "src/components/program-import/import-start.tsx",
      "src/components/program-import/import-review.tsx",
      "src/components/nutrition-studio/plan-source-picker.tsx",
      "src/components/nutrition-studio/studio-start.tsx",
    ]) {
      expect(src(p), p).toContain("useAiConsentInline(");
    }
    // the pain report's mic asks in one line, at the tap, before anything records
    const pain = src("src/components/pain/pain-reporter.tsx");
    expect(pain).toContain("if (consent.needsYes) {");
    expect(pain).toContain("data-pain-voice-consent");
    // Routine check-ins never ask for permission to external processing.
    expect(src("src/components/messages/messenger-checkin-card.tsx")).not.toContain("AiConsentOnce");
    expect(AI_CONSENT_ONCE_KEY).toContain(`v${AI_CONSENT_VERSION}`);
    expect(ui).toContain("markFeatureSeen(userId, AI_CONSENT_ONCE_KEY)");
  });

  it("keeps the full disclosure in Account → Privacy & data", () => {
    const panel = ui.slice(ui.indexOf("export function AiConsentPanel"));
    expect(panel).toContain("<AiConsentDetails />");
    expect(ui).toContain("AI_PROVIDERS.map");
  });
});

describe("the documents say the same thing", () => {
  it("Terms and Privacy Policy drafts describe the optional, separate permission", () => {
    const sql = src("supabase/migrations/20270530100000_ai_consent_terms_privacy.sql");
    expect(sql).toContain("10.1 Optional AI features");
    expect(sql).toContain("Agreeing to these Terms is not that permission");
    expect(sql).toContain("it is never a condition of using JF Effect");
    expect(sql).toContain("the app asks you on a screen of its own"); // the wording it replaces
    // drafts for the owner to publish, and nobody is asked to accept again
    expect(sql.match(/'draft'/g)?.length).toBe(2);
    expect(sql).toMatch(/false, v_base\.reacceptance_audience/);
    expect(sql).not.toMatch(/status\s*=\s*'published'\s*,/);
  });

  it("the Coaching Agreement no longer makes AI tools part of signing", async () => {
    const { AGREEMENT_CONTENT_JSON, AGREEMENT_VERSION } = await import("@/lib/coaching-agreement/content");
    expect(AGREEMENT_VERSION).toBe("3.2");
    const content = JSON.parse(AGREEMENT_CONTENT_JSON);
    const health = content.acknowledgements.find((a: any) => a.id === "health").text as string;
    expect(health).toContain("Sending it to AI tools is a separate, optional choice.");
    expect(health).not.toMatch(/including by service providers and AI tools/);
    expect(AGREEMENT_CONTENT_JSON).toContain("AI tools (optional).");
  });
});
