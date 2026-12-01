import { useState } from "react";
import type { GroupAttachment } from "@/lib/group-chats";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ClipboardCheck, ClipboardList, Loader2 } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { sendNutritionRequestFn } from "@/lib/nutrition-ai-plans.functions";
import { NUTRITION_PHASES, PHASE_GOAL } from "@/lib/nutrition-cardio";
import { NUTRITION_REQUEST_FORM_ID, type WorkoutMealsMode } from "@/lib/nutrition-request";
import { WorkoutMealsSelect } from "@/components/nutrition/WorkoutMealsSelect";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { durationFor } from "@/components/messages/messenger-checkin-card";
import {
  getRequestStatus,
  sendMessengerCheckinRequest,
  type MessengerCheckinTaskType,
} from "@/lib/messenger-checkins.functions";
import { requestWarnings, type RequestStatus } from "@/lib/checkin-coordination/plan";

export function MessengerCheckinRequestDialog({
  open,
  onOpenChange,
  clientId,
  onRequestCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientId: string;
  onRequestCreated?: (att: GroupAttachment, body: string) => Promise<void>;
}) {
  const send = useServerFn(sendMessengerCheckinRequest);
  const sendNutrition = useServerFn(sendNutritionRequestFn);
  const qc = useQueryClient();
  const [taskType, setTaskType] = useState<MessengerCheckinTaskType | "nutrition_update">("weekly_checkin");
  const [phase, setPhase] = useState<string>("__auto");
  const [workoutMeals, setWorkoutMeals] = useState<WorkoutMealsMode>("auto");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [pendingDelivery, setPendingDelivery] = useState<{ attachment: GroupAttachment; body: string } | null>(null);
  // what's already out for them: the dialog warns, the coach decides
  const readStatus = useServerFn(getRequestStatus);
  const statusQ = useQuery({
    queryKey: ["checkin-request-status", clientId],
    enabled: open,
    staleTime: 30_000,
    queryFn: () => readStatus({ data: { clientId } }) as Promise<{ today: string; status: RequestStatus }>,
  });
  const warnings = statusQ.data ? requestWarnings(taskType, statusQ.data.status, statusQ.data.today) : [];

  async function handleSend() {
    setSending(true);
    try {
      let delivery = pendingDelivery;
      if (!delivery) {
        if (taskType === "nutrition_update") {
          const created = await sendNutrition({ data: { clientId, note: note.trim() || null, phase: phase === "__auto" ? null : phase, workoutMeals } });
          qc.invalidateQueries({ queryKey: ["nutrition-requests", clientId] });
          if (onRequestCreated) delivery = {
            attachment: { type: "link", kind: "form_request", url: `/portal/check-ins/${NUTRITION_REQUEST_FORM_ID}`,
              form_id: NUTRITION_REQUEST_FORM_ID, assignment_client_ids: [clientId], request_title: "Nutrition Update Request",
              request_note: note.trim() || undefined, source_message_id: created.messageId },
            body: note.trim() || "Please complete your nutrition update.",
          };
        } else {
          const created = await send({
            data: { clientId, taskType, note: note.trim() || null },
          });
          if (onRequestCreated) delivery = {
            attachment: { type: "file", url: "", kind: "checkin_request", client_id: clientId,
              checkin_submission_id: created.id, checkin_task_type: taskType, source_message_id: created.request_message_id },
            body: note.trim() || "Please complete your check-in.",
          };
        }
      }
      if (onRequestCreated && delivery) {
        setPendingDelivery(delivery);
        try {
          await onRequestCreated(delivery.attachment, delivery.body);
        } catch {
          toast.error("Request created, but not delivered in this chat. Tap Retry delivery to send the same request.");
          return;
        }
        setPendingDelivery(null);
      }
      await qc.invalidateQueries({ queryKey: ["messages", clientId, "admin"] });
      void qc.invalidateQueries({ queryKey: ["checkin-request-status", clientId] });
      toast.success(
        taskType === "weekly_checkin" ? "Check-in sent" : "Nutrition update request sent",
      );
      setNote("");
      setTaskType("weekly_checkin");
      setPhase("__auto");
      setWorkoutMeals("auto");
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e?.message ?? "Could not send check-in");
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send a check-in or form</DialogTitle>
          <DialogDescription>
            The client answers it right inside Messages. No form page or external link.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setTaskType("weekly_checkin")}
            className={cn(
              "col-span-2 rounded-2xl border p-4 text-left transition active:scale-[0.98]",
              taskType === "weekly_checkin"
                ? "border-primary bg-primary/10"
                : "border-border bg-card",
            )}
          >
            <ClipboardCheck className="h-5 w-5 text-primary" />
            <div className="mt-3 text-sm font-bold">Weekly Check-In</div>
            <div className="text-xs text-muted-foreground">{durationFor("weekly_checkin")}</div>
            <div className="mt-1 text-xs text-muted-foreground">Training, nutrition, recovery + new-week focus.</div>
          </button>

          <button
            type="button"
            onClick={() => setTaskType("nutrition_update")}
            className={cn(
              "col-span-2 rounded-2xl border p-4 text-left transition active:scale-[0.98]",
              taskType === "nutrition_update"
                ? "border-primary bg-primary/10"
                : "border-border bg-card",
            )}
          >
            <div className="flex items-center gap-2">
              <ClipboardList className="h-5 w-5 text-primary" />
              <div className="text-sm font-bold">Nutrition Update</div>
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-bold text-foreground">Plan written for you</span>
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              About 3–4 minutes · new calorie, macro and cardio targets and a meal plan are written from it, ready for you to check.
            </div>
          </button>
        </div>

        {taskType === "nutrition_update" && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-muted-foreground">Phase / goal</div>
            <Select value={phase} onValueChange={setPhase}>
              <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__auto">Let the client's answer decide</SelectItem>
                {NUTRITION_PHASES.filter((p) => p !== "Custom").map((p) => (
                  <SelectItem key={p} value={p}>{p}<span className="text-muted-foreground"> · {PHASE_GOAL[p]}</span></SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="mb-1.5 mt-3 text-xs font-medium text-muted-foreground">Pre / Post-Workout meals</div>
            <WorkoutMealsSelect value={workoutMeals} onChange={setWorkoutMeals} />
          </div>
        )}

        <div>
          <div className="mb-1.5 text-xs font-medium text-muted-foreground">Add a note (optional)</div>
          <Textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Anything specific you want them to think about?"
            className="resize-none"
          />
        </div>

        {warnings.length > 0 && (
          <ul className="space-y-1 rounded-xl border border-warning/40 px-3 py-2 text-xs text-warning" data-request-warnings>
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}

        <DialogFooter>
          <Button
            className="h-12 w-full font-bold"
            onClick={handleSend}
            disabled={sending}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : pendingDelivery ? "Retry delivery" : "Send in Messages"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
