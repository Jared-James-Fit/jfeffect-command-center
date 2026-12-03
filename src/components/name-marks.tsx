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
  showCoach = true,
}: {
  person?: { is_coach?: boolean | null } | null;
  userId?: string | null;
  size?: number;
  className?: string;
  /** Kept so callers on a dark surface read the same; the check works on both. */
  onDark?: boolean;
  /** The small "Coach" word beside the check. On by default; pass false in tight spots. */
  showCoach?: boolean;
}) {
  // Look it up only when the card didn't say (an older payload, a people search row).
  const looked = useMembershipBadge(person?.is_coach === undefined || person?.is_coach === null ? userId ?? null : null);
  const { verified } = nameMarks({ is_coach: person?.is_coach ?? looked?.is_coach });
  if (!verified) return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", className)} data-name-marks>
      <VerifiedBadge size={size < 15 ? 14 : size} />
      {showCoach ? (
        <span className="text-[10px] font-medium leading-none text-muted-foreground" data-coach-tag>
          Coach
        </span>
      ) : null}
    </span>
  );
}
