/** Partial release: enable only after the deferred Calls & Meetings schema is installed and verified. */
export const CALLS_MEETINGS_RELEASED: boolean = false;
export const MEETINGS_UNAVAILABLE = "New Calls & Meetings tools are temporarily unavailable. Existing meetings and calendar bookings remain available.";

export function requireMeetingRelease() {
  if (!CALLS_MEETINGS_RELEASED) throw new Error(MEETINGS_UNAVAILABLE);
}

/** Only the fields added by the deferred migration; legacy projections and filters stay unchanged. */
const DEFERRED_COLUMNS = new Set([
  "purpose", "suggestion_id", "deck", "deck_updated_at", "form_updates_at",
  "join_url", "meeting_method", "phone_direction", "host_coach_id", "gcal_account",
]);

export function meetingProjection(columns: string): string {
  return CALLS_MEETINGS_RELEASED ? columns : columns.split(",").filter((c) => !DEFERRED_COLUMNS.has(c.trim())).join(",");
}