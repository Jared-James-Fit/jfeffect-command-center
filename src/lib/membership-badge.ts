/**
 * Membership badges (pure). The database decides a person's badge from what they actually have
 * (`_membership_badge`: an active coaching client, Premium, a paid or complimentary membership,
 * else free), never stored, so a plan change shows at once. Internal: only admin screens draw it;
 * the public sees the verification check for staff and nothing for anyone else.
 */

export type MembershipBadge = "coaching" | "premium" | "member" | "free";
/** The three emblems. */
export type BadgeTier = "coaching" | "member" | "free";

export const BADGE_LABEL: Record<MembershipBadge, string> = {
  coaching: "Coaching",
  premium: "Premium",
  member: "Member",
  free: "Free",
};

export function emblemTier(badge: string | null | undefined): BadgeTier | null {
  if (badge === "coaching") return "coaching";
  if (badge === "premium" || badge === "member") return "member";
  if (badge === "free") return "free";
  return null;
}

export function isMembershipBadge(v: unknown): v is MembershipBadge {
  return v === "coaching" || v === "premium" || v === "member" || v === "free";
}

/**
 * What the public sees beside a name: the verification check for staff, nothing else. Membership
 * badges are internal (admin screens only), and so is anything that says an account is virtual.
 */
export function nameMarks(p: { is_coach?: boolean | null }): { verified: boolean } {
  return { verified: !!p.is_coach };
}
