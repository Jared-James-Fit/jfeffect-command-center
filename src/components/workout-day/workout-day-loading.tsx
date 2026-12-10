import { SlowNote } from "@/components/loading/load-states";

/**
 * The one placeholder a workout shows while it opens (Dec 10 2026): both while
 * the logger's code loads (the portal's Suspense) and while its day loads
 * (WorkoutDayView), so opening a workout never swaps one skeleton for another.
 * Shaped like the logger (its header row, then exercise cards) and invisible
 * for the first 200 ms (`jf-load-reveal`): a workout that opens at once shows
 * no skeleton at all, only the logger fading in.
 */
export function WorkoutDayLoading({ onRetry }: { onRetry?: () => unknown }) {
  return (
    <div className="jf-load-reveal" role="status" aria-busy="true" aria-label="Loading workout" data-workout-loading>
      <div className="border-b border-border/60 px-4 py-2 md:px-5 xl:px-6 xl:py-3">
        <div className="flex min-h-10 items-center gap-2">
          <div className="h-4 w-16 jf-skeleton rounded bg-muted" />
        </div>
        <div className="mt-1 h-6 w-1/2 jf-skeleton rounded bg-muted" />
        <div className="mt-2 h-3.5 w-1/3 jf-skeleton rounded bg-muted" />
      </div>
      <div className="grid grid-cols-1 gap-3.5 p-2 sm:p-4 lg:grid-cols-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="space-y-3 rounded-xl border border-border bg-card p-4">
            <div className="h-5 w-2/3 jf-skeleton rounded bg-muted" />
            <div className="h-4 w-1/3 jf-skeleton rounded bg-muted" />
            <div className="h-8 w-full jf-skeleton rounded bg-muted" />
          </div>
        ))}
      </div>
      <SlowNote active onRetry={onRetry} what="this workout" className="px-4" />
    </div>
  );
}
