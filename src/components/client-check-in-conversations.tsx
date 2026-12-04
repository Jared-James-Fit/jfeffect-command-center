import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ChevronDown, ChevronRight, Send } from "lucide-react";
import { listManualReviewsForClient } from "@/lib/manual-check-in-reviews";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { SubmissionSheet } from "@/components/forms/submission-review";
import { RequestActions } from "@/components/forms/request-actions";
import type { FormSubmission } from "@/lib/form-submissions";
import type { TrackedRequest } from "@/lib/form-requests";
import { CheckInReviewThread } from "@/components/check-in-review-thread";

export function ClientCheckInConversations({
  clientId,
  onCompose,
  settings,
  requests,
}: {
  clientId: string;
  onCompose: () => void;
  settings?: ReactNode;
  requests: TrackedRequest[];
}) {
  const { data: reviews = [], isLoading } = useQuery({
    queryKey: ["manual-reviews-for-client", clientId],
    queryFn: () => listManualReviewsForClient(clientId),
  });

  const { viewOnly } = useAuth();
  const [openId, setOpenId] = useState<string | null>(null);
  const [submission, setSubmission] = useState<FormSubmission | null>(null);
  const submitted = useQuery({
    queryKey: ["form-submissions", "client-check-ins", clientId],
    queryFn: async (): Promise<FormSubmission[]> => {
      const { data, error } = await supabase.from("messenger_checkins")
        .select("id, client_id, submitted_at, reviewed_at, superseded_at")
        .eq("client_id", clientId).eq("task_type", "weekly_checkin").eq("status", "completed")
        .not("submitted_at", "is", null).order("submitted_at", { ascending: false }).limit(30);
      if (error) throw error;
      return (data ?? []).flatMap((row) => row.submitted_at ? [{
        id: row.id, key: `checkin:${row.id}`, clientId: row.client_id, clientName: "",
        source: "checkin", kind: "weekly_checkin", title: "Weekly check-in",
        submittedAt: row.submitted_at, reviewed: !!row.reviewed_at, superseded: !!row.superseded_at,
        photo: null, detail: null, formId: null,
      }] : []);
    },
  });
  const [latest, ...older] = submitted.data ?? [];
  const pending = requests.filter((request) => request.source === "checkin" && request.state === "open");
  const checkInRow = (row: FormSubmission) => (
    <button key={row.id} type="button" className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted/40" onClick={() => setSubmission(row)}>
      <span>{new Date(row.submittedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</span>
      <span className="text-xs text-muted-foreground">{row.superseded ? "Superseded" : row.reviewed ? "Reviewed" : "Needs coach review"}</span>
    </button>
  );

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Weekly check-ins</h3>
        {!viewOnly && <Button variant="outline" size="sm" onClick={onCompose}>
          <Send className="mr-1 h-4 w-4" /> New check-in response
        </Button>}
      </div>
      {pending.map((request) => (
        <div key={request.key} className="space-y-1 rounded-xl border border-border p-3">
          <p className="text-sm">Awaiting response · sent {new Date(request.sentAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</p>
          <RequestActions request={request} canResend={!viewOnly} />
        </div>
      ))}
      {latest && (
        <div className="rounded-xl border border-border">
          <h4 className="px-3 pt-2 text-xs font-medium text-muted-foreground">Latest check-in</h4>
          {checkInRow(latest)}
        </div>
      )}
      {submitted.isError && <Button variant="ghost" size="sm" onClick={() => void submitted.refetch()}>Retry loading check-ins</Button>}
      {!!older.length && (
        <details className="rounded-xl border border-border">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Earlier check-ins</summary>
          <div className="divide-y divide-border">{older.map(checkInRow)}</div>
        </details>
      )}
      {!isLoading && reviews.length > 0 && (
        <details className="rounded-xl border border-border">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Coach responses and conversations</summary>
          <ul className="divide-y divide-border">
          {reviews.map((r) => {
            const open = openId === r.id;
            return (
              <li key={r.id} className="bg-background/50">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpenId(open ? null : r.id)}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/40 rounded-xl"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold">{r.title || "Check-In Response"}</div>
                      <div className="text-[11px] text-muted-foreground">
                        Sent {new Date(r.created_at).toLocaleString([], { month: "short", day: "numeric", year: "numeric" })}
                      </div>
                    </div>
                  </div>
                  <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
                    {r.read_at ? "Read" : r.seen_at ? "Seen" : "Sent"}
                  </Badge>
                </button>
                {open && (
                  <div className="px-3 pb-3">
                    <CheckInReviewThread review={r} viewerRole="coach" />
                  </div>
                )}
              </li>
            );
          })}
          </ul>
        </details>
      )}
      {!latest && !pending.length && !reviews.length && !isLoading && !submitted.isLoading && !submitted.isError && (
        <p className="text-sm text-muted-foreground">No check-ins on record.</p>
      )}
      {settings}
      {submission && <SubmissionSheet s={submission} onClose={() => setSubmission(null)} />}
    </section>
  );
}