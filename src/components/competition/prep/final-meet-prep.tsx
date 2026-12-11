import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FormResponsesSheet } from "@/components/forms/form-responses";
import { useAuth } from "@/lib/auth";
import { FINAL_MEET_PREP_FORM } from "@/lib/competition/final-meet-prep";
import type { PrepRead } from "@/lib/competition/prep.server";
import { sendMessage } from "@/lib/messages";
import { sendNativeFormFn } from "@/lib/native-forms.functions";

export function FinalMeetPrep({ prep, onChanged }: { prep: PrepRead; onChanged: () => void }) {
  const [review, setReview] = useState(false);
  const { user } = useAuth();
  const qc = useQueryClient();
  const assign = useServerFn(sendNativeFormFn);
  const competition = prep.competition;
  const status = prep.finalPrep?.status;
  const submissionId = prep.finalPrep?.submissionId;
  const send = useMutation({
    mutationFn: async () => {
      if (!user || !prep.client.hasLogin) throw new Error("This athlete needs to activate their login first.");
      await assign({ data: { formId: FINAL_MEET_PREP_FORM, clientIds: [competition.client_id], competitionId: competition.id } });
      await sendMessage({
        clientId: competition.client_id,
        senderId: user.id,
        senderRole: "admin",
        messageType: "Form",
        body: submissionId ? `Please update your meet preparation for ${competition.name} when you can.`
          : `When you have a minute, share how you’re feeling for ${competition.name}.`,
        attachments: [{
          kind: "form_request",
          type: "link",
          url: `/portal/check-ins/${FINAL_MEET_PREP_FORM}?competition=${competition.id}`,
          form_id: FINAL_MEET_PREP_FORM,
          assignment_client_ids: [competition.client_id],
          competition_id: competition.id,
          competition_name: competition.name,
          competition_date: competition.meet_date,
          request_title: "Final Meet Preparation",
        }],
      });
    },
    onSuccess: () => {
      onChanged();
      void qc.invalidateQueries({ queryKey: ["messages", competition.client_id] });
      void qc.invalidateQueries({ queryKey: ["client-forms-overview", competition.client_id] });
      toast.success(submissionId ? "Update requested" : "Form sent in chat");
    },
    onError: (error: Error) => toast.error(error.message || "Couldn’t send the form"),
  });
  return (
    <section className="flex flex-wrap items-center gap-2 border-b border-border pb-2.5">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold">Final Meet Preparation Form</h3>
        <p className="text-xs text-muted-foreground">{status ?? "Status unavailable"} · Recommended</p>
      </div>
      {submissionId ? <Button size="sm" variant="outline" onClick={() => setReview(true)}>Review submission</Button> : null}
      <Button size="sm" variant={submissionId ? "ghost" : "outline"} loading={send.isPending} disabled={!status || !prep.client.hasLogin} onClick={() => send.mutate()}>
        {submissionId ? "Request an update" : status === "Awaiting response" ? "Remind" : "Send"}
      </Button>
      {!prep.client.hasLogin ? <span className="basis-full text-xs text-muted-foreground">Waiting for athlete login</span> : null}
      {review && submissionId ? <FormResponsesSheet formId={FINAL_MEET_PREP_FORM} title="Final Meet Preparation" submissionId={submissionId} open onOpenChange={open => { setReview(open); if (!open) onChanged(); }} /> : null}
    </section>
  );
}
