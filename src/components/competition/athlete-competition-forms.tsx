import { useEffect, useId } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { listenChannel } from "@/lib/realtime-channel";
import { Button } from "@/components/ui/button";
import { competitionFormsFn } from "@/lib/competition/workspace-forms.functions";
import { ATTEMPT_CONFIRMATION_FORM } from "@/lib/competition/attempt-confirmation";

export function useCompetitionForms(competitionId: string | undefined) {
  const read = useServerFn(competitionFormsFn);
  const qc = useQueryClient();
  const id = useId();
  useEffect(() => {
    if (!competitionId) return;
    const channel = listenChannel(`meet-forms-${id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "nf_submissions", filter: `competition_id=eq.${competitionId}` }, () => {
        void qc.invalidateQueries({ queryKey: ["competition-forms", competitionId] });
        void qc.invalidateQueries({ queryKey: ["attempt-confirmation", competitionId] });
        void qc.invalidateQueries({ queryKey: ["competition-workspace"] });
      }).subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [competitionId, id, qc]);
  return useQuery({ queryKey: ["competition-forms", competitionId], enabled: !!competitionId, queryFn: () => read({ data: { competitionId: competitionId! } }),
    refetchOnMount: "always", refetchInterval: 30_000 });
}

export function AthleteCompetitionForms({ competitionId, historical }: { competitionId: string; historical: boolean }) {
  const q = useCompetitionForms(competitionId);
  const rows = (q.data ?? []).filter(row => !historical || row.submittedAt || row.messageId)
    .sort((a, b) => Number(!!a.submittedAt) - Number(!!b.submittedAt));
  if (!rows.length) return null;
  return <section className="space-y-1 rounded-xl border bg-card p-3" aria-label="Competition forms">
    <h3 className="text-sm font-semibold">Forms</h3>
    {rows.map(row => <div key={row.id} className="flex items-center justify-between gap-2 border-t py-1">
      <div className="min-w-0 text-sm">
        <p className="font-medium">{row.title}</p>
        <p className="text-xs text-muted-foreground">{row.submittedAt ? row.reviewedAt ? "Reviewed" : "Submitted" : row.status === "in_progress" ? "In progress" : "Ready to fill in"}</p>
      </div>
      {row.messageId ? <Button size="sm" variant="ghost" asChild><Link to="/portal/messages" search={{ msg: row.messageId }}>View in chat</Link></Button> : null}
      {row.canOpen && (!historical || row.submittedAt) ? <Button size="sm" variant={row.submittedAt ? "ghost" : "outline"} asChild>
        <Link to="/portal/check-ins/$formId" params={{ formId: row.id }} search={{ competition: competitionId }}>
          {row.id === ATTEMPT_CONFIRMATION_FORM
            ? row.submittedAt ? "View review" : row.status === "in_progress" ? "Continue review" : "Review gameplan"
            : row.submittedAt ? "View response" : row.status === "in_progress" ? "Continue form" : "Fill in form"}
        </Link>
      </Button> : null}
    </div>)}
  </section>;
}
