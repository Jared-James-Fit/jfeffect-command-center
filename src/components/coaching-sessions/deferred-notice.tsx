import { MEETINGS_UNAVAILABLE } from "@/lib/coaching-sessions/release";

export function DeferredMeetingNotice() {
  return <p role="status" className="text-sm text-muted-foreground">{MEETINGS_UNAVAILABLE}</p>;
}