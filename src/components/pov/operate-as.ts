/** Start Operate as from any admin screen: the admin's two-step first when a real account needs it. */
import { toast } from "sonner";
import { askStepUp } from "@/components/pov/pov-start";
import { startOperateAs, type OperateTarget } from "@/lib/pov/operate-client";

export async function operateAsWithStepUp(target: OperateTarget, opts?: { reason?: string; returnTo?: string }): Promise<void> {
  let r = await startOperateAs(target, opts);
  if (r.status === "confirm") {
    if (!(await askStepUp())) return;
    r = await startOperateAs(target, opts);
  }
  if (r.status === "refused") toast.error(r.reason);
  else if (r.status === "confirm") toast.error("Confirm your two-step sign-in first.");
}
