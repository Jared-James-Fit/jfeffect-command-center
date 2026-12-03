import { MembershipEmblem } from "@/components/membership-emblem";
import { isMembershipBadge } from "@/lib/membership-badge";
import { cn } from "@/lib/utils";

/**
 * Admin-only account classification beside a name: the membership emblem and an "Automated" tag for
 * a virtual Crew account. Only the admin's own screens (Member Management, the virtual accounts
 * page) draw it; nothing the community sees does.
 */
export function AccountClassMarks({
  badge,
  virtual,
  size = 14,
  className,
}: {
  badge?: string | null;
  virtual?: boolean;
  size?: number;
  className?: string;
}) {
  const emblem = isMembershipBadge(badge) ? badge : null;
  if (!emblem && !virtual) return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", className)} data-account-marks>
      {emblem && <MembershipEmblem badge={emblem} size={size} />}
      {virtual && (
        <span
          className="inline-flex h-4 shrink-0 items-center rounded bg-muted px-1 text-[10px] font-semibold uppercase leading-none tracking-wide text-muted-foreground"
          title="A virtual account run by JF Effect. Only admins see this."
          data-virtual-tag
        >
          Virtual
        </span>
      )}
    </span>
  );
}
