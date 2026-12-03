import { Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { PageHeader } from "@/components/app-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { lazyWithRetry } from "@/lib/lazy-chunk";

const CallsMeetingsWorkspace = lazyWithRetry(() =>
  import("@/components/coaching-sessions/calls-meetings-workspace").then((m) => ({ default: m.CallsMeetingsWorkspace })),
);

/**
 * Calls & Meetings: every client conversation in one place (suggested,
 * upcoming, presentations, history). Coach and admin only; the tab and an
 * admin's coach filter are in the address so Back lands where they were.
 */
export const Route = createFileRoute("/_authenticated/admin/meetings/")({
  validateSearch: (s) =>
    z
      .object({
        tab: z.enum(["suggested", "upcoming", "presentations", "history"]).optional(),
        coach: z.string().uuid().optional(),
      })
      .catch({})
      .parse(s),
  component: MeetingsIndexRoute,
});

function MeetingsIndexRoute() {
  const { tab, coach } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <>
      <PageHeader title="Calls & Meetings" />
      <Suspense
        fallback={
          <div className="mx-auto max-w-4xl space-y-3 px-4 py-4 md:px-6">
            <Skeleton className="h-10 w-2/3" />
            <Skeleton className="h-10" />
            <Skeleton className="h-40" />
          </div>
        }
      >
        <CallsMeetingsWorkspace
          tab={tab}
          coach={coach ?? null}
          onTab={(t) => navigate({ search: (s: any) => ({ ...s, tab: t }), replace: true })}
          onCoach={(c) => navigate({ search: (s: any) => ({ ...s, coach: c ?? undefined }), replace: true })}
        />
      </Suspense>
    </>
  );
}
