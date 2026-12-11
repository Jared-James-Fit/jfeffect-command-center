import { createFileRoute, useNavigate, useParams } from "@tanstack/react-router";
import { CoachWorkspace } from "@/components/account/coach-workspace";

export const Route = createFileRoute("/_authenticated/admin/coaches/$id")({
  component: CoachDetailPage,
});

/** A coach's profile on its own page (old links); the Team list opens the same workspace over the list. */
function CoachDetailPage() {
  const { id } = useParams({ from: "/_authenticated/admin/coaches/$id" });
  const navigate = useNavigate();
  return <CoachWorkspace coachId={id} onClose={() => void navigate({ to: "/admin/coaches" })} />;
}
