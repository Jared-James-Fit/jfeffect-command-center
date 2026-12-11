import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { PageHeader } from "@/components/app-shell";
import { StaffPage } from "@/route-pages/_authenticated/admin/staff";

type TabKey = "people" | "staff-media";
export const Route = createFileRoute("/_authenticated/admin/team")({
  validateSearch: (raw: Record<string, unknown>): { tab: TabKey; addCoach?: boolean; staffDraft?: string; teamUserId?: string; teamCoachId?: string } => {
    const t = raw?.tab;
    if (t === "people" || t === "staff-media") return { tab: t,
      ...(t === "people" && raw.addCoach === true ? { addCoach: true } : {}),
      ...(t === "staff-media" && typeof raw.staffDraft === "string" ? { staffDraft: raw.staffDraft } : {}),
      ...(typeof raw.teamUserId === "string" ? { teamUserId: raw.teamUserId } : {}),
      ...(typeof raw.teamCoachId === "string" ? { teamCoachId: raw.teamCoachId } : {}),
    };
    return { tab: "people" };
  },
  component: TeamWorkspace,
});

function TeamWorkspace() {
  const { addCoach, staffDraft } = Route.useSearch();
  const navigate = useNavigate();
  const clearAddCoach = useCallback(() => { void navigate({ to: "/admin/team", search: { tab: "people" }, replace: true }); }, [navigate]);
  return <>
    <PageHeader title="Team" />
    <StaffPage embedded staffDraft={staffDraft} openAddCoach={addCoach} onAddCoachHandled={clearAddCoach} />
  </>;
}
