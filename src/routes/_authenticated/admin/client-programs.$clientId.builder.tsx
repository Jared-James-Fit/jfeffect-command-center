import { createFileRoute } from "@tanstack/react-router";
import { CoachProgramBuilder } from "@/components/coach-builder/coach-program-builder";

export const Route = createFileRoute("/_authenticated/admin/client-programs/$clientId/builder")({
  component: BuilderRoute,
});

function BuilderRoute() {
  const { clientId } = Route.useParams();
  return <CoachProgramBuilder clientId={clientId} />;
}
