import { VerifiedBadge } from "@/components/verified-badge";
import { nameMarks } from "@/lib/membership-badge";
import { useMembershipBadge } from "@/lib/use-membership-badges";
import { cn } from "@/lib/utils";

/**
 * What sits beside a person's name everywhere they show (posts, comments, stories, profiles,
 * likes, search, chats, League): the verification check for the admin and the coach, and nothing
 * for anyone else. Small, inline, never a banner.
 *
 * Give it the author card when there is one (`person`); else a `userId`, and whether they are the
 * coach is looked up in one batched call for the screen (community_badges).
 */
export function NameMarks({
  person,
  userId,
  size = 14,
  className,
}: {
  person?: { is_coach?: boolean | null } | null;
  userId?: string | null;
  size?: number;
  className?: string;
  /** Kept so callers on a dark surface read the same; the check works on both. */
  onDark?: boolean;
}) {
  // Look it up only when the card didn't say (an older payload, a people search row).
  const looked = useMembershipBadge(person?.is_coach === undefined || person?.is_coach === null ? userId ?? null : null);
  const { verified } = nameMarks({ is_coach: person?.is_coach ?? looked?.is_coach });
  if (!verified) return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center", className)} data-name-marks>
      <VerifiedBadge size={size < 15 ? 14 : size} />
    </span>
  );
}
