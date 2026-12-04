import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { resendFormRequestsFn } from "@/lib/form-requests.functions";
import { toActionItem, type TrackedRequest } from "@/lib/form-requests";

export function RequestActions({ request, canResend }: { request: TrackedRequest; canResend: boolean }) {
  const resend = useServerFn(resendFormRequestsFn);
  const qc = useQueryClient();
  const [sending, setSending] = useState(false);
  const send = async () => {
    setSending(true);
    try {
      const result = await resend({ data: { items: [toActionItem(request)] } });
      if (!result.done) throw new Error(result.failed[0]?.reason ?? "Couldn’t resend the request");
      toast.success("Request resent");
      void qc.invalidateQueries({ queryKey: ["form-tracker"] });
      void qc.invalidateQueries({ queryKey: ["messages", request.clientId] });
      void qc.invalidateQueries({ queryKey: ["submission-message"] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn’t resend the request");
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button asChild variant="outline" size="sm">
        <Link to="/admin/communication" search={{ tab: "messages", client: request.clientId, msg: request.messageId }}>Open original conversation</Link>
      </Button>
      {canResend && <Button variant="ghost" size="sm" disabled={sending} onClick={() => void send()}>{sending ? "Sending…" : "Resend request"}</Button>}
    </div>
  );
}
