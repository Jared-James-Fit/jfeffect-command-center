/**
 * The athlete's competition (Nov 24 2026): their meet, the game plan their coach
 * approved and every preparation update released to them
 * (components/competition/athlete-competition.tsx). Opened from the update's
 * card in their coach chat and its push (`?update=`).
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { PageHeader } from "@/components/app-shell";
import { AthleteCompetition } from "@/components/competition/athlete-competition";
import { shareMeta } from "@/lib/share-meta";

export const Route = createFileRoute("/_authenticated/portal/competition")({
  head: () => ({ meta: [
    { title: "Your competition gameplan · JF Effect" },
    { name: "description", content: "Your approved attempts, warm-ups and meet-day preparation in one place." },
    ...shareMeta({ title: "JF Effect Gameplan", description: "Your attempts, warm-ups and preparation for meet day." }),
  ] }),
  validateSearch: (s) =>
    z
      .object({
        update: z.string().uuid().optional(),
        meet: z.string().uuid().optional(),
        briefing: z.string().uuid().optional(),
        onboard: z.coerce.boolean().optional(),
      })
      .catch({})
      .parse(s),
  component: CompetitionPage,
});

function CompetitionPage() {
  const { update, meet, onboard, briefing } = Route.useSearch();
  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 pb-8">
      <PageHeader title="Competition" backTo="/portal" />
      <div className="px-4 md:px-5">
        <AthleteCompetition focusUpdate={update ?? null} focusMeet={meet ?? null} briefingId={briefing ?? null} onboard={!!onboard} />
      </div>
    </div>
  );
}
