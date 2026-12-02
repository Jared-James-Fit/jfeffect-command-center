import { Suspense } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Skeleton } from "@/components/ui/skeleton";
import { lazyWithRetry } from "@/lib/lazy-chunk";

/**
 * A meeting's presentation editor (Dec 2 2026): the slides the coach shows on
 * the shared screen, made from the meeting's plan and then the coach's to
 * change (coaching-sessions/deck-editor.tsx). Coach only, like the meeting.
 */
const DeckEditor = lazyWithRetry(() => import("@/components/coaching-sessions/deck-editor").then((m) => ({ default: m.DeckEditor })));

export const Route = createFileRoute("/_authenticated/admin/meetings/$sessionId/deck")({
  component: DeckRoute,
});

function DeckRoute() {
  const { sessionId } = Route.useParams();
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-5xl space-y-3 px-4 py-6">
          <Skeleton className="h-10 w-1/2" />
          <Skeleton className="aspect-video" />
        </div>
      }
    >
      <DeckEditor sessionId={sessionId} />
    </Suspense>
  );
}
