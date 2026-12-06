import type { LiftAnalysis } from "./analyze";
import type { StoredAnalysis } from "./queries";
import type { LoggedSet } from "./verdict";
import { isLegacyAutomaticEstimate } from "./worker-result";

/** A fresh target is safe when no one placed a tracking key or edited the repetitions. */
export function automaticTarget(read: LiftAnalysis): boolean {
  return (
    read.plate?.source === "auto" &&
    !read.exclude?.length &&
    !read.track?.keys?.some((k) => k.source !== "auto")
  );
}

type ReviewRow = StoredAnalysis & { reviewed?: boolean };
type ReviewSet = LoggedSet & {
  velocity_selected_video_id?: string | null;
  velocity_excluded?: boolean;
};

export function needsTargetReview(row: ReviewRow | null, set?: ReviewSet | null): boolean {
  if (!row || !isLegacyAutomaticEstimate(row.result) || !automaticTarget(row.result)) return false;
  return (
    row.source !== "tap" &&
    !row.excluded &&
    !row.reviewed &&
    !row.velocity_accepted &&
    !row.result.velocity?.accepted &&
    !row.result.plate.confirmed &&
    !set?.velocity_excluded &&
    set?.velocity_selected_video_id !== row.set_video_id &&
    set?.velocity_set_video_id !== row.set_video_id
  );
}
