import { BadgeCheck } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The one verification mark: a brand-coloured check beside a name, for the admin and the coach
 * and nobody else. It is the only identity mark the public sees anywhere (posts, comments, replies,
 * profiles, member lists, chats, the League): no role words, no membership emblems.
 *
 * Whether to draw it is the database's call (`is_coach` on the author card, `community_is_coach`);
 * this only draws it. Spacing and alignment live here so every place reads the same.
 */
export function VerifiedBadge({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <BadgeCheck
      role="img"
      aria-label="Verified"
      data-verified-badge
      style={{ width: size, height: size }}
      className={cn("inline-block shrink-0 fill-primary text-primary-foreground", className)}
    />
  );
}
