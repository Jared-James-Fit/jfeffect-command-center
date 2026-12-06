import { useEntitlement } from "@/lib/service-tier";
import { useWorkoutSetAutofill } from "@/lib/workouts/set-autofill-preference";
import { QuickLogTips } from "./quick-log-tips";

/** Outside a workout, replay the same logging mode and tools the athlete sees on their card. */
export function QuickLogTipsReplay({ onClose }: { onClose: () => void }) {
  const { enabled } = useWorkoutSetAutofill();
  const videoOn = useEntitlement("lift_review");
  return <QuickLogTips onClose={onClose} autoFillUpcomingSets={enabled} videoOn={videoOn} />;
}
