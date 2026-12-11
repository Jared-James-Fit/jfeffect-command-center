import { createFileRoute, useParams } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/app-shell";
import { Card } from "@/components/ui/card";
import { ProgressSection, type ProgressInitialAction } from "@/components/progress/progress-section";
import { CheckInScheduleCard } from "@/components/progress/check-in-schedule-card";
import { useAuth } from "@/lib/auth";

export const Route = createFileRoute("/_authenticated/admin/clients/$id/progress")({
  component: AdminClientProgress,
  validateSearch: (s: Record<string, unknown>): { action?: ProgressInitialAction } => {
    const a = s.action as string | undefined;
    const allowed: ProgressInitialAction[] = ["photo", "weight", "bodyweight", "measure", "history"];
    return { action: (allowed as string[]).includes(a ?? "") ? (a as ProgressInitialAction) : undefined };
  },
});

function AdminClientProgress() {
  const { id } = useParams({ from: "/_authenticated/admin/clients/$id/progress" });
  const { action } = Route.useSearch();
  const { role } = useAuth();
  const { data: client } = useQuery({
    queryKey: ["admin-client-progress", id],
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
    queryFn: async () => {
      const { data } = await supabase
        .from("clients")
        .select("id, full_name, user_id, preferred_weight_unit, assigned_coach_id")
        .eq("id", id).maybeSingle();
      return data;
    },
  });

  if (!client) {
    return (
      <>
        <PageHeader title="Client Progress" backTo={`/admin/clients/${id}`} />
        <div className="p-6"><Card className="p-6 text-center text-sm text-muted-foreground">Loading…</Card></div>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={`${client.full_name ?? "Client"} — Progress`}
        subtitle="Photos, videos, weight, measurements."
        backTo={`/admin/clients/${id}`}
        backLabel="Back to client"
      />
      <ProgressSection
        initialAction={action}
        ctx={{
          userId: (client as any).user_id,
          ownerType: "client",
          clientId: client.id,
          memberId: null,
          assignedCoachId: (client as any).assigned_coach_id,
          viewerRole: role === "admin" ? "admin" : "coach",
          preferredWeightUnit: ((client as any).preferred_weight_unit as any) ?? "lb",
          canRequestReview: false,
        }}
      />
      {(client as any).user_id ? (
        <div className="px-3 md:px-6 pb-6">
          <CheckInScheduleCard
            userId={(client as any).user_id}
            readOnly={role !== "admin"}
            subtitle={role === "admin"
              ? "Photos and measurements switched on here become a step in their weekly check-in when due, skipped when already on file. Bodyweight is read from their log. Never a separate form or reminder."
              : "Set by an admin. Read-only."}
          />
        </div>
      ) : null}
    </>
  );
}
