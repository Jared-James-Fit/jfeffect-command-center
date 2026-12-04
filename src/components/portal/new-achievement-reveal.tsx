import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BadgeIcon } from "@/components/portal/achievements-card";
import { RARITY_STYLE, markAchievementsSeen, useBadgeCatalog, useUnseenAchievements } from "@/lib/athlete-achievements";
import { feedback } from "@/lib/feedback";

/** Show recent, unseen achievements for the athlete who completed the workout. */
export function NewAchievementReveal({ clientId }: { clientId: string }) {
  const { data: catalog = [] } = useBadgeCatalog();
  const { data = [], isFetchedAfterMount } = useUnseenAchievements(clientId, catalog, true);
  const cutoff = useRef(Date.now() - 10 * 60_000);
  const rows = isFetchedAfterMount
    ? data.filter((badge) => Date.parse(badge.earned_at) >= cutoff.current).slice(0, 3)
    : [];
  const qc = useQueryClient();
  const shownKey = rows.map((badge) => badge.badge_key).join(",");
  useEffect(() => {
    if (!shownKey) return;
    feedback("milestone");
    void markAchievementsSeen(clientId, shownKey.split(","))
      .then(() => qc.invalidateQueries({ queryKey: ["athlete-achievements-unseen", clientId], refetchType: "none" }))
      .catch(() => {});
  }, [clientId, shownKey, qc]);
  if (!rows.length) return null;
  // Compact: one line a milestone (its badge, its name, how rare), its description on a long press / hover.
  return (
    <section className="animate-in fade-in rounded-2xl border border-white/15 bg-white/10 px-3 py-2.5 text-left duration-500" data-recap-milestone>
      <div className="mb-1.5 text-[12px] font-medium text-white/75">{rows.length === 1 ? "New milestone" : `${rows.length} new milestones`}</div>
      <div className="space-y-1.5">
        {rows.map((b) => {
          return (
            <div key={b.badge_key} className="flex min-w-0 items-center gap-2.5" title={b.description}>
              <BadgeIcon icon={b.icon_key} rarity={b.rarity} size="sm" />
              <span className="min-w-0 flex-1 truncate text-[14px] font-semibold leading-tight">{b.name}</span>
              <span className="shrink-0 text-[12px] font-medium text-white/75">{RARITY_STYLE[b.rarity]?.label}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
