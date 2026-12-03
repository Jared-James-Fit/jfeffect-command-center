// The JF Membership Agreement a self-serve member accepts in the app. The
// text itself is the published `membership-agreement` legal document (Admin →
// Legal), so a new version there is what asks every member to accept again.

export const MEMBERSHIP_AGREEMENT_SLUG = "membership-agreement";

/** The ticks a member gives, each recorded word for word with the authenticated account identity. */
export const MEMBERSHIP_AGREEMENT_ACKS = [
  {
    id: "terms",
    text: "I have read and agree to the JF Membership Agreement, the Terms of Service and the Privacy Policy.",
  },
  {
    id: "health",
    text: "I am healthy enough to train, or a doctor has cleared me to. I will stop and get help if something feels wrong, and I will check with a professional about any health condition, injury, medication or pregnancy before I train.",
  },
  {
    id: "risk",
    text: "I understand training can cause injury, that plans, targets and app tools are general and not made for me, and that I give up claims against JF Effect (including for negligence) as far as the law allows.",
  },
] as const;

export type MembershipAckId = (typeof MEMBERSHIP_AGREEMENT_ACKS)[number]["id"];

/** The short version shown above the full text. */
export const MEMBERSHIP_AGREEMENT_SUMMARY = [
  "Self-serve: you pick the plan, the days and the weights. No coach writes or reviews your program.",
  "Plans, nutrition targets and app tools are general guides, not medical advice.",
  "Training carries risk. You train within your limits and accept that risk.",
  "Crew is a community: be decent, and what you post is seen by the audience you pick.",
  "JF Membership is free. Optional paid services have their own terms and are never charged without your agreement.",
] as const;

export function membershipAckText(ids: readonly string[]): string | null {
  const all = MEMBERSHIP_AGREEMENT_ACKS.map((a) => a.id as string);
  if (all.some((id) => !ids.includes(id))) return null;
  return MEMBERSHIP_AGREEMENT_ACKS.map((a) => `[x] ${a.text}`).join("\n");
}

/** The immutable, method-only v7 revision; only this version honors a v6 signature. */
export const CLICK_ACCEPTANCE_VERSION_ID = "a3b82fe0-06e8-4d27-9c64-7b04567e71d2";

export function isMemberAppAcceptance(row: {
  signature_method: string; context_ref: string | null;
  checkbox_checked: boolean | null; acknowledgement_text: string | null;
}): boolean {
  if (row.context_ref !== "member_app" || row.checkbox_checked !== true) return false;
  // Historical typed-name signatures remain valid. Checkbox records must contain every exact acknowledgement.
  if (row.signature_method === "typed_name") return true;
  return row.signature_method === "checkbox" &&
    row.acknowledgement_text === membershipAckText(MEMBERSHIP_AGREEMENT_ACKS.map(a => a.id));
}

/**
 * Whether a member's acceptances satisfy the live Membership Agreement, by the
 * one rule every reader uses (getMyMembershipAgreement, the staff tracker,
 * src/lib/requirements): an in-app acceptance of the live version; or, only on
 * the method-only v7 revision (CLICK_ACCEPTANCE_VERSION_ID, published without
 * re-acceptance), an in-app acceptance of v6. No other older acceptance ever
 * carries to a later version. Pure.
 */
export function memberAgreementSatisfied<T extends {
  version_id: string; version_number: number | null; accepted_at: string; revoked_at?: string | null;
  signature_method: string; context_ref: string | null; checkbox_checked: boolean | null; acknowledgement_text: string | null;
}>(current: { id: string; requires_reacceptance: boolean }, acceptances: readonly T[]): { row: T; carried: boolean } | null {
  const ok = acceptances.filter((a) => !a.revoked_at && isMemberAppAcceptance(a)).sort((a, b) => b.accepted_at.localeCompare(a.accepted_at));
  const exact = ok.find((a) => a.version_id === current.id);
  if (exact) return { row: exact, carried: false };
  if (current.id === CLICK_ACCEPTANCE_VERSION_ID && !current.requires_reacceptance) {
    const v6 = ok.find((a) => a.version_number === 6);
    if (v6) return { row: v6, carried: true };
  }
  return null;
}
